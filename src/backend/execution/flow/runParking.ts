// Ends a run that only waits for a person, without losing anything: its chat keeps what it asked and
// goes on in a new turn with the answer (docs/architecture/human-input-waiting.md).
import { createLogger } from '@/utils/logger';
import { runWithWorkspace } from '@/utils/workspace';
import { isWaitingForApp } from '@/backend/services/mcp/untilAppIsReady';
import { RunParkedError } from './cancellation';
import { abortConversationRuns } from './cancellationCoordinator';
import { enforceBounds } from './conversationStateCache';
import { getConversationStates, workspacesWithConversations } from './conversationStateRegistry';
import { ancestorsOf, isWaitingForPerson, waitingParentOf } from './pendingInputs';
import { onRunSlotsFull } from './runAdmission';
import { parkedToolCallIds } from './toolCallIds';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/runParking');

/** The chat a run works for in the end: itself, or the one that waits for this helper. */
function topOf(chat: SharedState): SharedState {
  const parent = waitingParentOf(chat);
  return parent ? topOf(parent.state) : chat;
}

/**
 * Ends the runs of a waiting chat, because the AI program let go of the call or FLUJO needs the place.
 * A helper is parked with the chats that wait for it.
 */
export function parkRun(conversationId: string | undefined): void {
  const state = conversationId ? getConversationStates().get(conversationId) : undefined;
  if (!state || state.isCancelled || !isWaitingForPerson(state)) return;
  const top = topOf(state);
  const chats = [...getConversationStates().values()].filter((chat) => chat.status === 'running' && topOf(chat) === top);
  const reason = new RunParkedError();
  for (const chat of chats) if (chat.conversationId) abortConversationRuns(chat.conversationId, reason);
  log.info('Parked a chat that waits for a person', { conversationId: top.conversationId });
}

function helpersOf(conversationId: string): SharedState[] {
  return [...getConversationStates().values()].filter((state) => ancestorsOf(state).some((parent) => parent.conversationId === conversationId));
}

/** The run of this chat can end while it waits and go on later. */
export function mayLetGo(chat: SharedState): boolean {
  const { conversationId, ephemeral, source, meetingParticipant } = topOf(chat);
  return Boolean(conversationId) && !ephemeral && source !== 'subflow' && !meetingParticipant;
}

/** Ends the runs of a chat in which nothing goes on any more. True when it did. */
export function parkWhenOnlyWaits(conversationId: string | undefined): boolean {
  const state = conversationId ? getConversationStates().get(conversationId) : undefined;
  if (!state || !onlyWaits(topOf(state))) return false;
  parkRun(conversationId);
  return true;
}

/**
 * Nobody watches an automation or a flow that an app started. Its run ends while it waits, so that
 * neither its next start nor the app has to wait for the person.
 */
export function parkUnwatchedRun(conversationId: string | undefined): void {
  const state = conversationId ? getConversationStates().get(conversationId) : undefined;
  const top = state && topOf(state);
  if (top && (top.unattended || (top.modelCaller === 'outside-app' && !top.linkedMachine))) parkWhenOnlyWaits(conversationId);
}

/** The chat was stopped or deleted: its run and its helpers stop waiting for a person, or for an app that is updated. */
export function stopWaitingRuns(conversationId: string): void {
  const state = getConversationStates().get(conversationId);
  for (const chat of [...(state ? [state] : []), ...helpersOf(conversationId)]) {
    if (chat.conversationId && (isWaitingForPerson(chat) || isWaitingForApp(chat.conversationId))) abortConversationRuns(chat.conversationId, new Error('The person stopped this chat.'));
  }
}

/** Each open call of this chat waits for a person. What its helpers do is not looked at. */
export function everyCallWaits(state: SharedState): boolean {
  if (!isWaitingForPerson(state)) return false;
  const waiting = parkedToolCallIds(state);
  for (const message of state.messages) if (message.role === 'tool') waiting.add(message.tool_call_id);
  return !state.messages.some((message) => message.role === 'assistant' && message.tool_calls?.some((call) => !waiting.has(call.id)));
}

/** Whether nothing goes on in this run any more: each of its open calls waits for a person, and so does each helper of it. */
function onlyWaits(state: SharedState): boolean {
  if (state.status !== 'running' || !mayLetGo(state) || !everyCallWaits(state)) return false;
  return helpersOf(state.conversationId!).every((helper) => helper.status !== 'running' || isWaitingForPerson(helper));
}

function parkLongestWaitingRun(): boolean {
  const askedAt = (state: SharedState) => Math.max(...state.pendingInputs!.map((input) => input.askedAt));
  const longest = [...getConversationStates().values()].filter(onlyWaits).sort((a, b) => askedAt(a) - askedAt(b))[0];
  parkRun(longest?.conversationId);
  return Boolean(longest);
}

onRunSlotsFull(({ reason }) => {
  if (reason === 'memory') for (const workspace of workspacesWithConversations()) runWithWorkspace(workspace, () => enforceBounds(0));
  return false;
});

// Another workspace's chat only gives way when that helps.
onRunSlotsFull(({ processFull, reason }) => parkLongestWaitingRun()
  || ((processFull || reason === 'memory') && workspacesWithConversations().some((workspace) => runWithWorkspace(workspace, parkLongestWaitingRun))));
