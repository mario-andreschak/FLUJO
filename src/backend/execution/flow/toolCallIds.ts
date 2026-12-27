// Gives every tool call of a conversation an id of its own. A call and its result are joined by id
// everywhere, but a model server may count its calls from zero again in every reply.
import { isDeepStrictEqual } from 'node:util';
import { parseToolArgs } from '@/backend/services/model/adapters/messageUtils';
import type { ModelStreamDelta } from '@/backend/services/model/adapters/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FlujoFunctionToolCall } from '@/shared/types/openai';
import { callsInChat, LookedThrough, resultsInChat } from './grownChat';
import { isHandoffToolCall } from './stagedHandoff';
import type { SharedState } from './types';

/**
 * Hands out ids that are not taken yet. A free id stays as it is; a taken one counts on from its own
 * number, so it keeps the form the server chose (`call_0` becomes `call_1`).
 */
function createIdClaimer(isUsed: (id: string) => boolean) {
  const claimedIds = new Set<string>();
  const isTaken = (id: string) => claimedIds.has(id) || isUsed(id);
  const lastNumbers = new Map<string, number>();
  return (id: string): string => {
    let claimed = id || 'call_0';
    if (isTaken(claimed)) {
      const digits = /\d{0,9}$/.exec(claimed)![0];
      const stem = digits ? claimed.slice(0, -digits.length) : `${claimed}_`;
      let number = lastNumbers.get(stem) ?? Number(digits || 1);
      do {
        number++;
        claimed = stem + String(number).padStart(digits.length, '0');
      } while (isTaken(claimed));
      lastNumbers.set(stem, number);
    }
    claimedIds.add(claimed);
    return claimed;
  };
}

/** Tells where an id stands first. Also that of a result whose call is gone: a new call with that id would look answered. */
function placeOfCallIn(messages: readonly FlujoChatMessage[]): (id: string) => number {
  const calls = callsInChat(messages), results = resultsInChat(messages);
  return id => Math.min(calls.first(id) ?? Infinity, results.first(id) ?? Infinity);
}

function sameCall(a: FlujoFunctionToolCall, b: FlujoFunctionToolCall): boolean {
  return a.function.name === b.function.name
    && isDeepStrictEqual(parseToolArgs(a.function.arguments), parseToolArgs(b.function.arguments));
}

/**
 * Earlier versions saved the hand-offs of a worker run a second time behind their results. Such a
 * copy is no call that lost its answer, so it leaves the history.
 */
function withoutHandoffCopies(messages: FlujoChatMessage[]): FlujoChatMessage[] {
  const asked = new Map<string, FlujoFunctionToolCall>();
  const answered = new Map<string, FlujoFunctionToolCall>();
  const answeredLater = (index: number, id: string) => messages.slice(index + 1).find(message =>
    message.role === 'tool' ? message.tool_call_id === id
      : message.role === 'assistant' && message.tool_calls?.some(call => call.id === id))?.role === 'tool';
  const kept = messages.filter((message, index) => {
    if (message.role === 'user') {
      asked.clear();
      answered.clear();
    } else if (message.role === 'tool') {
      const call = asked.get(message.tool_call_id);
      if (call) answered.set(message.tool_call_id, call);
    } else if (message.role === 'assistant' && message.tool_calls?.length) {
      const calls: FlujoFunctionToolCall[] = message.tool_calls;
      if (!message.content && calls.every(call => {
        const earlier = answered.get(call.id);
        return earlier && isHandoffToolCall(call) && sameCall(call, earlier) && !answeredLater(index, call.id);
      })) return false;
      calls.forEach(call => {
        asked.set(call.id, call);
        answered.delete(call.id);
      });
    }
    return true;
  });
  return kept.length === messages.length ? messages : kept;
}

/**
 * The ids of one new model reply, next to the conversation so far. The live pieces of a call and the
 * finished call get the same id.
 */
export function createReplyToolCallIds(history: readonly FlujoChatMessage[]) {
  let claim: ((id: string) => string) | undefined;
  const claimNew = (id: string) => {
    if (!claim) {
      const before = history.slice();
      claim = createIdClaimer(used => placeOfCallIn(before)(used) < before.length);
    }
    return claim(id);
  };
  const streamed = new Map<string, { messageId: string; sent: string; own: string }>();
  return {
    delta(delta: ModelStreamDelta): ModelStreamDelta {
      const { messageId, toolCallDelta } = delta;
      if (!toolCallDelta?.id) return delta;
      const key = JSON.stringify([messageId, toolCallDelta.index, toolCallDelta.id]);
      const call = streamed.get(key) ?? { messageId, sent: toolCallDelta.id, own: claimNew(toolCallDelta.id) };
      streamed.set(key, call);
      return { ...delta, toolCallDelta: { ...toolCallDelta, id: call.own } };
    },
    finished<Call extends { id: string }>(calls: readonly Call[], liveMessageId?: string): Call[] {
      const live = [...streamed.values()].filter(call => call.messageId === liveMessageId);
      return calls.map(call => {
        const index = live.findIndex(candidate => candidate.sent === call.id);
        return { ...call, id: index >= 0 ? live.splice(index, 1)[0].own : claimNew(call.id) };
      });
    },
  };
}

/**
 * The same history with an id of its own for every tool call that repeats an earlier one, also on its
 * result. A result belongs to the latest open call before it. Earlier calls keep their ids, so the
 * start of the conversation stays the same for the provider's prompt cache, and so does a message the
 * provider signed. The calls before `start`, which is the first message or one of the person, have
 * their own already.
 */
export function withOwnToolCallIds(messages: FlujoChatMessage[], start = 0): FlujoChatMessage[] {
  const placeOf = placeOfCallIn(messages);
  const claim = createIdClaimer(id => placeOf(id) < messages.length);
  const seen = new Set<string>();
  const latest = new Map<string, { open: string[]; last: string }>();
  let changed = false;
  const owned = messages.slice(start).map((message): FlujoChatMessage => {
    if (message.role === 'tool') {
      seen.add(message.tool_call_id);
      const calls = latest.get(message.tool_call_id);
      const own = calls?.open.shift() ?? calls?.last ?? message.tool_call_id;
      return own === message.tool_call_id ? message : { ...message, tool_call_id: own };
    }
    if (message.role !== 'assistant' || !message.tool_calls?.length) return message;
    const calls: FlujoFunctionToolCall[] = message.tool_calls;
    const ids = calls.map(({ id }) => {
      const own = message.providerMetadata || (id && !seen.has(id) && placeOf(id) >= start) ? id : claim(id);
      seen.add(id);
      return own;
    });
    calls.forEach(({ id }) => latest.delete(id));
    calls.forEach(({ id }, index) =>
      latest.set(id, { open: [...(latest.get(id)?.open ?? []), ids[index]], last: ids[index] }));
    if (calls.every(({ id }, index) => id === ids[index])) return message;
    changed = true;
    const { mcpToolCalls } = message;
    return {
      ...message,
      tool_calls: calls.map((call, index) => ({ ...call, id: ids[index] })),
      ...(mcpToolCalls ? { mcpToolCalls: Object.fromEntries(calls.flatMap(({ id }, index) =>
        mcpToolCalls[id] ? [[ids[index], mcpToolCalls[id]]] : [])) } : {}),
    };
  });
  return changed ? [...messages.slice(0, start), ...owned] : messages;
}

const chatsWithOwnIds = new LookedThrough();

/** No call or result before this message has the id of one of its calls. */
function hasOwnCallIds({ role, tool_calls: calls }: FlujoChatMessage, index: number, placeOf: (id: string) => number): boolean {
  if (role !== 'assistant' || !calls?.length) return true;
  return new Set(calls.map(({ id }) => id)).size === calls.length && calls.every(({ id }) => id && placeOf(id) === index);
}

function startOfTurn(messages: readonly FlujoChatMessage[], index: number): number {
  while (index > 0 && messages[index]?.role !== 'user') index--;
  return index;
}

/**
 * An approval/debug pause intentionally persists an unanswered assistant
 * tool-call turn. It is not crash damage: the parked state carries the exact
 * calls/action that resume must process. Repairing it would insert fake
 * "interrupted" results before Step/Continue and either duplicate execution
 * or erase the approval boundary.
 */
export function answersOpenToolCallsItself(state: SharedState): boolean {
  return (state.status === 'paused_debug'
      && (!!state.debugPendingAction || !!state.debugPendingToolCalls?.length))
    // A mixed tool batch keeps its handoff unanswered until all ordinary calls
    // finish. runFlow resumes this persisted staged operation deterministically.
    || !!state.handoffRequested
    // A person decided on a Static node's wait. The node answers the call when it
    // resumes, and a crash before that leaves this decision to be picked up.
    || (!!state.staticHold?.decision && state.staticHold.decision !== 'ended')
    // The same for a Human step: the node applies the saved answer when it resumes.
    || !!state.humanTask?.decision;
}

/**
 * Continue leaves the debugger before the run picks up its parked calls, so
 * the run is already `running` then. Those calls are still waiting, not lost
 * (#1649). A stopped run never runs them, so it answers them like any other.
 * A call that waits for a person waits in both states, and a chat that goes on goes on with its helpers and with the
 * calls that a linked machine works on.
 */
export function parkedToolCallIds(state: SharedState): Set<string> {
  if (state.status !== 'running' && state.status !== 'awaiting_tool_approval') return new Set();
  const waitsForPerson = (state.pendingInputs ?? []).flatMap(({ toolCallId }) => toolCallId ? [toolCallId] : []);
  const goesOn = state.status === 'running' ? state.debugPendingToolCalls : state.pendingToolCalls;
  return new Set([
    ...waitsForPerson, ...(goesOn ?? []).map((call) => call.id), ...(state.status === 'running' ? [] : [...Object.keys(state.helperCalls ?? {}), ...(state.callsElsewhere ?? [])]),
  ]);
}

/**
 * Turn start: a saved chat or a history another app sent may repeat a tool-call
 * id. Later calls get their own, so a call that lost its answer is found again.
 * Open calls a paused run answers itself keep the ids it saved.
 */
export function giveToolCallsOwnIds(state: SharedState): void {
  if (answersOpenToolCallsItself(state) || parkedToolCallIds(state).size > 0) return;
  const messages = state.messages ?? [];
  const placeOf = placeOfCallIn(messages);
  let known = chatsWithOwnIds.count(messages);
  while (known < messages.length && hasOwnCallIds(messages[known], known, placeOf)) known++;
  if (known < messages.length) {
    const start = startOfTurn(messages, known);
    const turns = messages.slice(start), kept = withoutHandoffCopies(turns);
    state.messages = withOwnToolCallIds(kept === turns ? messages : [...messages.slice(0, start), ...kept], start);
  }
  chatsWithOwnIds.note(state.messages ?? messages);
}

const chatsWithAnswers = new LookedThrough();
/** The lowest place of an answer that does not stand right below its call. */
const farAnswers = new WeakMap<FlujoChatMessage, number>();

/** The calls of a message that are not answered right below it. */
function openBelow(messages: readonly FlujoChatMessage[], index: number): Iterable<string> {
  const message = messages[index];
  if (message.role !== 'assistant' || !message.tool_calls?.length) return [];
  const open = new Set(message.tool_calls.map(call => call.id).filter(Boolean));
  for (let next = index + 1, answer = messages[next]; open.size > 0 && answer?.role === 'tool'; answer = messages[++next]) {
    open.delete(answer.tool_call_id);
  }
  return open;
}

/** The first message with a call that has no answer, or the end. */
export function answeredUpTo(messages: readonly FlujoChatMessage[]): number {
  if (messages.length === 0) return 0;
  const results = resultsInChat(messages);
  let index = chatsWithAnswers.count(messages);
  let far = farAnswers.get(messages[0]) ?? -1;
  if (index <= far) { index = 0; far = -1; }
  while (index > 0 && messages[--index].role === 'tool');
  for (; index < messages.length; index++) {
    let last = far;
    for (const id of openBelow(messages, index)) last = Math.max(last, results.first(id) ?? Infinity);
    if (last === Infinity) break;
    far = last;
  }
  chatsWithAnswers.note(messages, index);
  farAnswers.set(messages[0], far);
  return index;
}

export const hasUnansweredToolCalls = ({ messages }: Pick<SharedState, 'messages'>): boolean => answeredUpTo(messages) < messages.length;
