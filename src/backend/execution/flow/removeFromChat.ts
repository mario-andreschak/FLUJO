import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { requestCodexSessionFork } from '@/backend/services/model/adapters/codexSessionStore';
import type { SharedState } from './types';

/**
 * Takes the end of a chat out of it: `removed`, everything after `remaining`. The next turn goes
 * on from what remains, so nothing a run left behind is kept. The answer goes into the log, the
 * newest message first: a crash in the middle leaves a shorter chat, never one with a hole.
 */
export function removeFromChat(
  state: SharedState,
  remaining: readonly FlujoChatMessage[],
  removed: readonly FlujoChatMessage[],
): RawExecutionEvent[] {
  const removedIds = new Set(removed.map(message => message.id));
  state.messages = (state.messages ?? []).filter(message => !removedIds.has(message.id));

  // Fork at a verified completed boundary on the next ordinary dispatch. Older
  // sessions without checkpoints still rebuild from the canonical transcript.
  state.codexSessions = requestCodexSessionFork(state.codexSessions);
  state.responsesSessions = undefined;
  state.lastResponse = undefined;
  state.lastError = undefined;
  state.errorEventEmitted = undefined;
  state.pendingToolCalls = undefined;
  state.handoffRequested = undefined;
  state.pendingSubflowReturn = undefined;
  state.handoffInput = undefined;
  state.forceSummaryTurn = undefined;
  state.finishAnswerTurn = undefined;
  state.capped = undefined;
  state.cappedReason = undefined;
  state.isCancelled = false;
  state.recovery = undefined;
  state.status = 'completed';
  state.currentNodeId = remaining.findLast(message => message.processNodeId)?.processNodeId;
  state.lastUserMessageAt = state.messages.findLast(message => message.role === 'user')?.timestamp;

  return [...removedIds].reverse().map(messageId => ({ type: 'message:removed', messageId, fromChat: true }));
}
