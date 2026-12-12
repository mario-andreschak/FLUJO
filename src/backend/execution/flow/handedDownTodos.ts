import { createLogger } from '@/utils/logger';
import { getConversationStates } from './conversationStateRegistry';
import { executionEventBus } from './engine/ExecutionEventBus';
import type { FlowRunInput, FlowRunResult } from './runFlowContract';
import type { TodoItem } from './types';

/**
 * Handed-down to-do lists (#1706 step 6). When an agent starts a child
 * (`start_subflow_*`, `call_subflow_*` or a helper) with checklist items, the
 * child's `todo` list starts with them, and one item of the parent's own list
 * follows the child's progress ("2 of 4 done by researcher"). The link lives
 * on that parent item (`delegated.childConversationId`), so it is saved with
 * the parent's list and survives a restart without a registry of its own.
 * Items the child left unfinished come back with its result.
 */

const log = createLogger('backend/execution/flow/handedDownTodos');
const ITEM_TEXT_LIMIT = 500;
const ITEM_LIMIT = 100;

/** Checklist items as a model wrote them: short texts, duplicates and empties dropped. */
export function checklistFrom(value: unknown): string[] | { error: string } | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return { error: 'checklist is a list of short texts.' };
  const items = [...new Set(value.map((item) => (typeof item === 'string' ? item.trim() : typeof item === 'object' && item && typeof (item as { content?: unknown }).content === 'string' ? (item as { content: string }).content.trim() : '')).filter(Boolean))];
  if (items.some((item) => item.length > ITEM_TEXT_LIMIT)) return { error: `Keep each checklist item under ${ITEM_TEXT_LIMIT} characters.` };
  if (items.length > ITEM_LIMIT) return { error: `A checklist has at most ${ITEM_LIMIT} items; give the child a smaller part.` };
  return items.length ? items : undefined;
}

/**
 * runFlow that starts a NEW child conversation with these items on its `todo`
 * list. `onChildStart` learns the child's conversation id when it starts.
 */
export function withChecklist<T extends (input: FlowRunInput) => Promise<FlowRunResult>>(runFlow: T, checklist: string[] | undefined, onChildStart?: (childConversationId: string) => void): T {
  if (!checklist?.length) return runFlow;
  let started = false;
  return ((input: FlowRunInput) => {
    if (!started && input.conversationId) { started = true; try { onChildStart?.(input.conversationId); } catch { /* the list still starts */ } }
    return runFlow({ ...input, todos: checklist });
  }) as T;
}

function emitParentList(parentConversationId: string, todos: TodoItem[]): void {
  try { executionEventBus.emitterFor(parentConversationId)({ type: 'todo:update', todos } as never); }
  catch (error) { log.debug('Could not show the parent\'s list right away; it shows on its next update', { error }); }
}

/**
 * Ties one item of the parent's list to a child. `todoItem` names the parent's
 * item (its text, or its number from 1); without it a new item for the child
 * is added. The item is marked in progress.
 */
export function linkHandedDownTodo(input: {
  parentConversationId: string;
  childConversationId: string;
  childName?: string;
  task: string;
  checklist: string[];
  todoItem?: unknown;
}): void {
  const parent = getConversationStates().get(input.parentConversationId);
  if (!parent) return;
  const now = Date.now();
  const todos = [...(parent.todos ?? [])];
  const wanted = typeof input.todoItem === 'number' ? todos[input.todoItem - 1]
    : typeof input.todoItem === 'string' && /^\d+$/.test(input.todoItem.trim()) ? todos[Number(input.todoItem) - 1]
      : typeof input.todoItem === 'string' ? todos.find((item) => item.content.trim().toLowerCase() === input.todoItem!.toString().trim().toLowerCase())
        : undefined;
  const delegated = { childConversationId: input.childConversationId, ...(input.childName ? { name: input.childName } : {}), done: 0, total: input.checklist.length };
  if (wanted) {
    const index = todos.indexOf(wanted);
    todos[index] = { ...wanted, status: wanted.status === 'done' ? wanted.status : 'in_progress', delegated, updatedAt: now };
  } else {
    const label = input.task.split('\n')[0].trim().slice(0, 160) || input.childName || 'Child task';
    todos.push({ id: crypto.randomUUID(), content: input.childName ? `${input.childName}: ${label}` : label, status: 'in_progress', createdAt: now, updatedAt: now, delegated });
  }
  parent.todos = todos;
  parent.familyTodos = true;
  emitParentList(input.parentConversationId, todos);
}

/**
 * After a child changed its list: the parent's linked item shows the child's
 * progress now. Safe to call for any conversation; one without a linked parent
 * item changes nothing.
 */
export function syncHandedDownProgress(childConversationId: string, childTodos: TodoItem[] | undefined, parentConversationId: string | undefined): void {
  if (!parentConversationId) return;
  const parent = getConversationStates().get(parentConversationId);
  const index = parent?.todos?.findIndex((item) => item.delegated?.childConversationId === childConversationId) ?? -1;
  if (!parent?.todos || index < 0) return;
  const counted = (childTodos ?? []).filter((item) => item.status !== 'cancelled');
  const done = counted.filter((item) => item.status === 'done').length;
  const item = parent.todos[index];
  const todos = [...parent.todos];
  todos[index] = { ...item, delegated: { ...item.delegated!, done, total: counted.length }, updatedAt: Date.now() };
  parent.todos = todos;
  emitParentList(parentConversationId, todos);
}

/** The child's items still open (pending or in progress), for its result. */
export function unfinishedItems(childConversationId: string, todos?: TodoItem[]): string[] {
  const list = todos ?? getConversationStates().get(childConversationId)?.todos ?? [];
  return list.filter((item) => item.status === 'pending' || item.status === 'in_progress').map((item) => item.content);
}

/** "Unfinished checklist items: a; b" for a child's result, or '' when everything is done. */
export function unfinishedItemsText(childConversationId: string, todos?: TodoItem[]): string {
  const open = unfinishedItems(childConversationId, todos);
  return open.length ? `Unfinished checklist items: ${open.join('; ')}` : '';
}

/** The parent's item is done once the child finished with nothing left open. */
export function settleHandedDownTodo(parentConversationId: string, childConversationId: string, childTodos?: TodoItem[]): void {
  const parent = getConversationStates().get(parentConversationId);
  const index = parent?.todos?.findIndex((item) => item.delegated?.childConversationId === childConversationId) ?? -1;
  if (!parent?.todos || index < 0) return;
  const item = parent.todos[index];
  const list = childTodos ?? getConversationStates().get(childConversationId)?.todos;
  // Without the child's list (it is no longer loaded), the progress last seen decides.
  const counted = list ? list.filter((entry) => entry.status !== 'cancelled') : undefined;
  const done = counted ? counted.filter((entry) => entry.status === 'done').length : item.delegated!.done;
  const total = counted ? counted.length : item.delegated!.total;
  const todos = [...parent.todos];
  todos[index] = { ...item, status: done >= total ? 'done' : item.status, delegated: { ...item.delegated!, done, total }, updatedAt: Date.now() };
  parent.todos = todos;
  emitParentList(parentConversationId, todos);
}
