import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { StorageKey } from '@/shared/types/storage';
import { listPendingToolCalls, clearPendingApprovals } from '@/backend/execution/flow/toolApprovalRegistry';
import { cancelAllToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import { clearPendingQuestions } from '@/backend/services/questionRegistry';
import { clearPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { repairDanglingToolCalls, appendRawForState } from '@/backend/execution/flow/conversationLog';
import { stopStart } from '@/backend/execution/flow/chatDelivery';
import { holdMessages } from '@/backend/execution/flow/chatOutbox';
import { clearSteeringInbox } from '@/backend/execution/flow/steeringInbox';
import { commitRecoveryTransition, setRecoveryTransition } from '@/backend/execution/flow/recoveryCheckpoint';
import { syncHumanTaskEntry, updateHumanTaskEntry } from '@/backend/services/humanTasks/humanTaskIndex';
import { dropWaitingChildSteps } from '@/backend/services/humanTasks/dropHumanTask';
import { delegatedHumanTasks } from '@/backend/execution/flow/humanTask';
import { dropPendingInputs } from '@/backend/execution/flow/pendingInputs';
import { stopWaitingRuns } from '@/backend/execution/flow/runParking';
import { pauseChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { saveBetweenRuns } from '@/backend/execution/flow/conversationChange';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/stopConversationRun');

const STOPPED_WITHOUT_ANSWER = 'The person stopped the run without an answer.';

const stoppedByPerson = () => ({
  failure: { category: 'user_cancelled' as const, message: 'Execution was cancelled by the user.', retryable: false },
  cancellationRequestedAt: Date.now(),
});

/**
 * Ends a run that only waits. Its open tool calls get a cancelled result, because every provider refuses a talk with
 * calls that nobody answered.
 */
function closeWaitingRun(state: SharedState, askingHelpers: ReturnType<typeof dropPendingInputs>) {
  state.status = 'error';
  state.pendingToolCalls = undefined;
  state.lastResponse = { success: false, error: 'Execution cancelled by user.' };
  // A cancelled run's Human step can no longer be answered, and a saved answer
  // that was not used yet must never continue it.
  const ownStep = state.humanTask;
  state.humanTask = undefined;
  const childSteps = [...delegatedHumanTasks(state), ...askingHelpers];
  const answeredCalls = repairDanglingToolCalls(state, 'Tool execution cancelled by user before it finished.');
  state.debugMode = false;
  state.debugPauseRequested = false;
  state.resumesPausedRun = false;
  state.debugPendingAction = undefined;
  state.debugPendingToolCalls = undefined;
  state.breakpoints = [];
  state.lastBreakNodeId = undefined;
  return { ownStep, childSteps, answeredCalls };
}

async function dropSteps({ ownStep, childSteps }: Pick<ReturnType<typeof closeWaitingRun>, 'ownStep' | 'childSteps'>): Promise<void> {
  if (ownStep) {
    await syncHumanTaskEntry(() => updateHumanTaskEntry(ownStep.requestId, {
      status: 'cancelled', finishedAt: new Date().toISOString(),
    }), 'run cancelled');
  }
  dropWaitingChildSteps(childSteps, 'The run that waited for this step was stopped.');
}

/** The work of an agent with memory was called off while it waited, so no run is left that could end its chat. */
export async function closeCalledOffChat(conversationId: string): Promise<void> {
  let closed: ReturnType<typeof closeWaitingRun> | undefined;
  await saveBetweenRuns(conversationId, (chat) => {
    if (chat.status !== 'awaiting_tool_approval' && chat.status !== 'paused_debug') return false;
    setRecoveryTransition(chat, 'cancelled', stoppedByPerson());
    chat.isCancelled = true;
    closed = closeWaitingRun(chat, dropPendingInputs(chat, STOPPED_WITHOUT_ANSWER));
    return true;
  });
  if (!closed) return;
  await dropSteps(closed);
  executionEventBus.emit(conversationId, { type: 'run:done', status: 'error' });
}

/**
 * Stop of a conversation that no Persona owns: the chat's Stop button
 * (POST /v1/chat/conversations/:id/cancel) and an outside app that stops a run
 * waiting for it. What waits to be sent waits on then, unless it is a new
 * message that ends what the chat asked. A live run sees the flag and its live waits are taken back;
 * a run parked for an approval or a debug pause ends here, and its open tool
 * calls get a cancelled result so the conversation stays well-formed.
 */
export async function stopConversationRun(
  conversationId: string,
  sharedState: SharedState,
  requestId: string,
  endedBy: 'stop' | 'new-message' = 'stop',
): Promise<'stopped' | 'save_failed'> {
  const storageKey = `conversations/${conversationId}` as StorageKey;
  const held = endedBy === 'stop' ? holdMessages(conversationId) : undefined;
  // Stop also holds the chat's goal (#1225), so FLUJO starts no new goal turn.
  // The person's next message lets it go on.
  await pauseChatGoal(conversationId, 'stopped').catch((error) =>
    log.warn('Could not pause the chat goal on Stop', { requestId, conversationId, error }));

  // 3. Durably record the cancellation request BEFORE signalling the live
  // state. The legacy isCancelled flag remains the cooperative abort signal;
  // recovery metadata distinguishes this from provider/tool failure.
  log.info(`Persisting cancellation transition for conversation`, { requestId, conversationId });
  await commitRecoveryTransition(storageKey, sharedState, 'cancelled', stoppedByPerson(), executionEventBus.emitterFor(conversationId));
  log.info(`Setting cancellation flag for conversation`, { requestId, conversationId });
  sharedState.isCancelled = true;
  if (endedBy === 'stop') void stopStart(conversationId);
  stopWaitingRuns(conversationId);
  const askingHelpers = dropPendingInputs(sharedState, STOPPED_WITHOUT_ANSWER);
  clearPendingQuestions(conversationId);
  clearPendingElicitations(conversationId);

  // Stopping the run also discards any mid-run steering message that has not
  // been folded in yet: the user stopped this run, so a correction aimed at it
  // must not silently resurface at the start of the next one.
  clearSteeringInbox(conversationId);

  // Issue #357: Stop must also interrupt tool calls that are ALREADY in
  // flight — the isCancelled flag alone is only polled before the next call,
  // so a stalling MCP request used to keep the run alive until its timeout.
  const abortedInFlight = cancelAllToolCalls(conversationId);
  if (abortedInFlight > 0) {
    log.info(`Aborted in-flight tool call(s) on cancel`, { requestId, conversationId, abortedInFlight });
  }

  // 3a. In-request agentic approvals (Claude subscription): the run is live,
  // blocked inside canUseTool. Reject every pending call so the adapter
  // unblocks; the run loop then observes isCancelled and terminates itself
  // (emitting its own run:done), so no state finalization is needed here.
  const hadLiveApprovals = listPendingToolCalls(conversationId).length > 0;
  if (hadLiveApprovals) {
    log.info(`Rejecting live in-request tool approvals on cancel`, { requestId, conversationId });
    clearPendingApprovals(conversationId);
  }

  // 3b. Parked runs (pause/resume tool approval, debug pause) have NO live
  // loop that could ever observe the flag — without finalizing here the
  // conversation stays 'awaiting_tool_approval'/'paused_debug' forever and
  // the approval prompt resurrects on the next detail fetch. Mirror the run
  // loop's own cancellation outcome (status 'error' + cancelled message).
  // The same holds for a conversation that still says 'running' while no run
  // of this process works on it: its run ended without saying so (#1802).
  const runEndedSilently = sharedState.status === 'running' && !isConversationExecutionLocked(conversationId);
  const wasParked =
    !hadLiveApprovals &&
    (sharedState.status === 'awaiting_tool_approval' || sharedState.status === 'paused_debug' || runEndedSilently);
  if (wasParked) {
    log.info(`Finalizing parked conversation on cancel`, { requestId, conversationId, parkedStatus: sharedState.status });
    const closed = closeWaitingRun(sharedState, askingHelpers);
    await dropSteps(closed);
    if (closed.answeredCalls.length) {
      await appendRawForState(sharedState, closed.answeredCalls.map(m => ({ type: 'message', message: m })))
        .catch((error) => log.warn(`Could not write the cancelled tool results into the chat log yet`, { requestId, conversationId, error }));
    }
  }

  await held;

  // 4. Save updated state (both memory and storage)
  getConversationStates().set(conversationId, sharedState); // Update memory map
  try {
    await persistConversationState(storageKey, sharedState); // Save to storage (trace stripped)
    log.info(`Saved updated state after setting cancel flag`, { requestId, conversationId });
  } catch (saveError) {
    log.error(`Failed to save cancelled state`, { requestId, conversationId, saveError });
    return 'save_failed';
  }

  // 4a. A parked run emits no events on its own, so broadcast the terminal
  // state — this is what flips the sidebar dot and closes any live view
  // (including other clients') without waiting for the next list poll.
  if (wasParked) {
    executionEventBus.emit(conversationId, { type: 'run:done', status: 'error' });
  }
  return 'stopped';
}
