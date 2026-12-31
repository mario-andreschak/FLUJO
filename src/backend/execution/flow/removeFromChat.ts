import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { dropWaitingChildSteps } from '@/backend/services/humanTasks/dropHumanTask';
import { requestCodexSessionFork } from '@/backend/services/model/adapters/codexSessionStore';
import { forgetCorrection } from './chatVersions';
import { delegatedHumanTasks } from './humanTask';
import { letGoOfLinkedWork } from './linkedAsk';
import { dropPendingInputs } from './pendingInputs';
import { usageOfMessages, usageSince } from './runUsage';
import type { SharedState } from './types';

/**
 * Takes the end of a chat out of it: `removed`, everything after `remaining`. The next turn goes
 * on from what remains, so nothing a run left behind is kept. The answer goes into the log.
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
  dropWaitingChildSteps(
    [...delegatedHumanTasks(state), ...dropPendingInputs(state, 'The person took this part out of the chat.')],
    'The part of the chat that waited for this step was taken out.',
  );
  state.pendingInputAnswers = undefined;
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
  letGoOfLinkedWork(state);
  forgetCorrection(state, removed);
  state.status = 'completed';
  state.usage = usageSince(usageOfMessages(removed), state.usage);
  state.currentNodeId = remaining.findLast(message => message.processNodeId)?.processNodeId;
  state.lastUserMessageAt = state.messages.findLast(message => message.role === 'user')?.timestamp;

  return Array.from(removedIds, messageId => ({ type: 'message:removed', messageId, fromChat: true }));
}
