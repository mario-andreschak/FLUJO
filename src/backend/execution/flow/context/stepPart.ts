// The part of a chat that one model step works with. A step of a very long chat costs what it sends, not what the chat holds.
import type { FlujoChatMessage } from '@/shared/types/chat';
import { isClockLine } from '@/utils/shared/ownLines';
import { withoutDisabledMessages } from '../disabledMessages';
import type { SharedState } from '../types';
import { checkpointScope, type ContextCheckpoint } from './checkpoint';
import { isTurnStart, toolCalls } from './turns';

export type StepView = 'node-projected' | 'full-history';
type InputMode = 'full-history' | 'latest-message' | 'isolated';

export interface StepPart {
  view: StepView;
  /** Stands for everything before `messages`, except for the request of the turn it falls inside. */
  checkpoint?: ContextCheckpoint;
  /** What the step sees after its checkpoint, that request first. Without a checkpoint, the same as `all`. */
  messages: readonly FlujoChatMessage[];
  /** What the step sees without its checkpoint. */
  all: readonly FlujoChatMessage[];
  /** Messages of the chat that are not in `messages`. */
  leftOut: number;
}

type Fits = (message: FlujoChatMessage) => unknown;

function lastBefore(messages: readonly FlujoChatMessage[], end: number, fits: Fits): number {
  let index = end - 1;
  while (index >= 0 && !fits(messages[index])) index--;
  return index;
}

const isRequest: Fits = message => isTurnStart(message) && !message.injected && !message.disabled;
const tellsTheTime: Fits = message => isTurnStart(message) && !message.disabled && isClockLine(message.clock);
const isStepOfTools: Fits = message => message.role === 'tool' || toolCalls(message).length;

/** A step that sees only its newest request needs nothing before it, but an isolated one is told when the person last wrote. */
function startOfNewestRequest(chat: readonly FlujoChatMessage[], inputMode: InputMode): number {
  const request = lastBefore(chat, chat.length, isRequest);
  if (request < 0 || inputMode === 'latest-message') return Math.max(0, request);
  const told = lastBefore(chat, request + 1, tellsTheTime);
  return told < 0 ? request : told;
}

/** Whether such a step still sees everything after the checkpoint: its tool calls, and words of the person that steer it. */
function isUnderWay(messages: FlujoChatMessage[]): boolean {
  const after = withoutDisabledMessages(messages.filter(({ depth = 0 }) => depth === 0));
  const steered = after.findLastIndex(message => !message.injected) + 1;
  return after.slice(0, steered).every(isStepOfTools);
}

const without = <T>(entries: Record<string, T> | undefined, ...keys: string[]): Array<[string, T]> =>
  Object.entries(entries ?? {}).filter(([key]) => !keys.includes(key));
const asRecord = <T>(entries: Array<[string, T]>): Record<string, T> | undefined => (entries.length ? Object.fromEntries(entries) : undefined);

/**
 * The checkpoint the step goes on from, and where it ends in the chat. A step that sees the whole chat had two of them
 * in earlier versions, one for each way its request was put together; the one that reaches further stays. One whose end
 * is gone, because the chat went back before it, is removed.
 */
function takeCheckpoint(state: SharedState, nodeId: string | undefined, view: StepView): { checkpoint: ContextCheckpoint; boundary: number } | undefined {
  const scope = checkpointScope(nodeId, view), older = checkpointScope(nodeId, 'node-projected');
  const [found] = [...new Set([scope, older])].flatMap(key => {
    const checkpoint = state.contextCheckpoints?.[key];
    const boundary = checkpoint ? lastBefore(state.messages, state.messages.length, ({ id }) => id === checkpoint.boundaryId) : -1;
    return checkpoint && boundary >= 0 ? [{ checkpoint, boundary }] : [];
  }).sort((one, other) => other.boundary - one.boundary);
  if (view === 'full-history') state.preparedFolds = asRecord(without(state.preparedFolds, older));
  state.contextCheckpoints = asRecord([...without(state.contextCheckpoints, scope, older), ...(found ? [[scope, found.checkpoint] as [string, ContextCheckpoint]] : [])]);
  return found;
}

/**
 * The messages one model step has to look at: those its checkpoint does not cover, or its newest request. A step that
 * does not fold (`folds`) uses no checkpoint.
 */
export function partOfChat(state: SharedState, nodeId: string | undefined, inputMode: InputMode, folds: boolean): StepPart {
  const chat = state.messages;
  const seesAll = inputMode === 'full-history';
  const view: StepView = seesAll ? 'full-history' : 'node-projected';
  const start = seesAll ? 0 : startOfNewestRequest(chat, inputMode);
  const all = start ? chat.slice(start) : chat;
  if (!folds) return { view, messages: all, all, leftOut: start };
  const { checkpoint, boundary = -1 } = takeCheckpoint(state, nodeId, view) ?? {};
  let next = boundary + 1;
  while (checkpoint && next < chat.length && (chat[next].role === 'tool' || (chat[next].depth ?? 0) > 0)) next++;
  const after = chat.slice(next);
  if (!checkpoint || (!seesAll && (boundary < start || !isUnderWay(after)))) {
    state.contextCheckpoints = asRecord(without(state.contextCheckpoints, checkpointScope(nodeId, view)));
    return { view, messages: all, all, leftOut: start };
  }
  const request = checkpoint.open?.request ? lastBefore(chat, next, ({ id }) => id === checkpoint.open!.id) : -1;
  const first = [...new Set([seesAll ? -1 : start, request])].filter(index => index >= 0).map(index => chat[index]);
  return { view, checkpoint, messages: [...first, ...after], all, leftOut: chat.length - first.length - after.length };
}
