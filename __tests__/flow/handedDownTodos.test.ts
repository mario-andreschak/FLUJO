import type { SharedState, TodoItem } from '@/backend/execution/flow/types';

const states = new Map<string, SharedState>();
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({ getConversationStates: () => states }));
const emitted: Array<{ conversationId: string; event: { type: string; todos: TodoItem[] } }> = [];
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { emitterFor: (conversationId: string) => (event: { type: string; todos: TodoItem[] }) => emitted.push({ conversationId, event }) },
}));

import { checklistFrom, linkHandedDownTodo, settleHandedDownTodo, syncHandedDownProgress, unfinishedItemsText, withChecklist } from '@/backend/execution/flow/handedDownTodos';
import { executeTodoTool, formatTodoBlock, normalizeTodos } from '@/backend/execution/flow/handlers/todoTool';

function item(content: string, status: TodoItem['status'] = 'pending'): TodoItem {
  return { id: content, content, status, createdAt: 1, updatedAt: 1 };
}

beforeEach(() => { states.clear(); emitted.length = 0; });

describe('handed-down to-do lists (#1706 step 6)', () => {
  it('reads checklist items as a model writes them', () => {
    expect(checklistFrom(undefined)).toBeUndefined();
    expect(checklistFrom([' a ', 'a', '', { content: 'b' }])).toEqual(['a', 'b']);
    const long = Array.from({ length: 400 }, (_, index) => `${index} ${'detail '.repeat(200)}`.trim());
    expect(checklistFrom(long)).toEqual(long);
    expect(checklistFrom('a')).toEqual({ error: 'checklist is a list of short texts.' });
    const backlog = Array.from({ length: 300 }, (_, index) => `${index} ${'word '.repeat(300)}`.trim());
    expect(checklistFrom(backlog)).toEqual(backlog);
  });

  it('starts only a new child conversation with the checklist, and tells who the child is', async () => {
    const seen: unknown[] = [];
    const run = withChecklist(async (input) => { seen.push(input); return { status: 'completed' } as never; }, ['Read', 'Write'], (id) => seen.push(`child:${id}`));
    await run({ conversationId: 'c1', prompt: 'go' } as never);
    expect(seen).toEqual(['child:c1', { conversationId: 'c1', prompt: 'go', todos: ['Read', 'Write'] }]);
  });

  it('follows the child on one item of the parent\'s list: named by text, by number, or added', () => {
    states.set('parent', { conversationId: 'parent', todos: [item('Research the market'), item('Write the report')] } as unknown as SharedState);
    linkHandedDownTodo({ parentConversationId: 'parent', childConversationId: 'kid-1', childName: 'researcher', task: 'Research', checklist: ['a', 'b', 'c', 'd'], todoItem: 'research the market' });
    linkHandedDownTodo({ parentConversationId: 'parent', childConversationId: 'kid-2', childName: 'writer', task: 'Write', checklist: ['x'], todoItem: 2 });
    linkHandedDownTodo({ parentConversationId: 'parent', childConversationId: 'kid-3', childName: 'checker', task: 'Check the numbers\nin detail', checklist: ['y'] });
    const todos = states.get('parent')!.todos!;
    expect(todos.map((todo) => [todo.content, todo.status, todo.delegated?.childConversationId, todo.delegated?.total])).toEqual([
      ['Research the market', 'in_progress', 'kid-1', 4],
      ['Write the report', 'in_progress', 'kid-2', 1],
      ['checker: Check the numbers', 'in_progress', 'kid-3', 1],
    ]);
    expect(states.get('parent')!.familyTodos).toBe(true);
    expect(emitted.at(-1)).toMatchObject({ conversationId: 'parent', event: { type: 'todo:update' } });
  });

  it('shows the child\'s progress in the parent\'s list block and live view, and keeps it when the parent rewrites its list', async () => {
    states.set('parent', { conversationId: 'parent', todos: [item('Research the market')] } as unknown as SharedState);
    states.set('kid-1', { conversationId: 'kid-1', parentRunId: 'parent', todos: [] } as unknown as SharedState);
    linkHandedDownTodo({ parentConversationId: 'parent', childConversationId: 'kid-1', childName: 'researcher', task: 'Research', checklist: ['a', 'b', 'c', 'd'], todoItem: 1 });
    // The child ticks off two of its four items with its own todo tool.
    const outcome = await executeTodoTool({ items: [{ content: 'a', status: 'done' }, { content: 'b', status: 'done' }, { content: 'c', status: 'in_progress' }, { content: 'd', status: 'pending' }] }, { conversationId: 'kid-1' });
    expect(outcome.success).toBe(true);
    expect(formatTodoBlock(states.get('parent')!.todos)).toContain('[~] Research the market (2 of 4 done by researcher)');
    expect(emitted.filter((entry) => entry.conversationId === 'parent').at(-1)?.event.todos[0].delegated).toMatchObject({ done: 2, total: 4, name: 'researcher' });
    const rewritten = normalizeTodos(states.get('parent')!.todos, [{ content: 'Research the market', status: 'in_progress' }, { content: 'New item', status: 'pending' }]);
    expect('todos' in rewritten && rewritten.todos[0].delegated).toMatchObject({ childConversationId: 'kid-1', done: 2 });
    expect(unfinishedItemsText('kid-1')).toBe('Unfinished checklist items: c; d');
    syncHandedDownProgress('kid-1', [item('a', 'done'), item('b', 'done'), item('c', 'done'), item('d', 'cancelled')], 'parent');
    settleHandedDownTodo('parent', 'kid-1', [item('a', 'done'), item('b', 'done'), item('c', 'done'), item('d', 'cancelled')]);
    expect(states.get('parent')!.todos![0]).toMatchObject({ status: 'done', delegated: { done: 3, total: 3 } });
  });
});
