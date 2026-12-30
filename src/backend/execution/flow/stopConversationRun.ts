import { loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import type { SharedState } from '@/backend/execution/flow/types';
import { persistConversationAtRest, persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { StorageKey } from '@/shared/types/storage';
import { clearPendingApprovals } from '@/backend/execution/flow/toolApprovalRegistry';
import { cancelAllToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import { clearPendingQuestions } from '@/backend/services/questionRegistry';
import { clearPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { answerStoppedCalls } from '@/backend/execution/flow/stoppedCalls';
import { CallStopped } from '@/shared/utils/stoppedCall';
import { stopStart } from '@/backend/execution/flow/chatDelivery';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { holdMessages } from '@/backend/execution/flow/chatOutbox';
import { abortConversationRuns } from '@/backend/execution/flow/cancellationCoordinator';
import { clearSteeringInbox } from '@/backend/execution/flow/steeringInbox';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { commitRecoveryTransition, setRecoveryTransition } from '@/backend/execution/flow/recoveryCheckpoint';
import { letGoOfLinkedWork } from '@/backend/execution/flow/linkedAsk';
import { savedNowOrLater } from '@/backend/execution/flow/saveChatLater';
import { syncHumanTaskEntry, updateHumanTaskEntry } from '@/backend/services/humanTasks/humanTaskIndex';
import { dropWaitingChildSteps } from '@/backend/services/humanTasks/dropHumanTask';
import { delegatedHumanTasks } from '@/backend/execution/flow/humanTask';
import { dropPendingInputs } from '@/backend/execution/flow/pendingInputs';
import { stopWaitingRuns } from '@/backend/execution/flow/runParking';
import { pauseChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { changeAtRest } from '@/backend/execution/flow/conversationChange';
import { isConversationExecutionLocked, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/stopConversationRun');

/** Somebody works in this chat, or stopped in the middle of the work. */
export const isUnderWay = ({ status }: Pick<SharedState, 'status'>): boolean =>
  status === 'running' || status === 'awaiting_tool_approval' || status === 'paused_debug';

/** Work that does not stop holds back the answer to Stop and Delete only this long. It ends behind it. */
export const STOPPING_HOLDS_ANSWER_MS = 1_000;

const STOPPED_BY_PERSON = {
  failure: {
    category: 'user_cancelled',
    message: 'Execution was cancelled by the user.',
    retryable: false,
  },
} as const;

/**
 * Ends work that nobody goes on with by itself: it waits for the person, stands in the debugger, or the FLUJO it ran in
 * has ended.
 */
async function endStandingRun(state: SharedState, askingHelpers: ReturnType<typeof dropPendingInputs>): Promise<void> {
  state.status = 'error';
  state.pendingToolCalls = undefined;
  state.lastResponse = { success: false, error: 'Execution cancelled by user.' };
  // A cancelled run's Human step can no longer be answered, and a saved answer
  // that was not used yet must never continue it.
  const cancelledStep = state.humanTask;
  letGoOfLinkedWork(state);
  state.humanTask = undefined;
  if (cancelledStep) {
    await syncHumanTaskEntry(() => updateHumanTaskEntry(cancelledStep.requestId, {
      status: 'cancelled', finishedAt: new Date().toISOString(),
    }), 'run cancelled');
  }
  // The same for the Human steps of sub-flows this run waited for.
  dropWaitingChildSteps([...delegatedHumanTasks(state), ...askingHelpers], 'The run that waited for this step was stopped.');
  state.debugMode = false;
  state.debugPauseRequested = false;
  state.resumesPausedRun = false;
  state.debugPendingAction = undefined;
  state.debugPendingToolCalls = undefined;
  state.breakpoints = [];
  state.lastBreakNodeId = undefined;
}

/**
 * Stop in the chat of an agent with memory whose work stands still. No dispatcher runs it, so nobody else closes the
 * chat. Its open tool calls get their result when the agent goes on.
 */
export async function endStandingPersonaRun(conversationId: string, activityId: string): Promise<void> {
  await withConversationExecutionLock(conversationId, async () => {
    const chat = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!chat || !isUnderWay(chat) || chat.personaAttribution?.activityId !== activityId) return;
    await changeAtRest(conversationId, chat, () => {
      setRecoveryTransition(chat, 'cancelled', { ...STOPPED_BY_PERSON, cancellationRequestedAt: Date.now() });
      return endStandingRun(chat, dropPendingInputs(chat));
    });
    if (chatRunOf(conversationId)) executionEventBus.emit(conversationId, { type: 'run:done', status: 'error' });
  });
}

export async function endStoppedMeetingGuest(
  conversationId: string,
  isSetAside: (state: Omit<SharedState, 'messages'> | undefined) => boolean,
): Promise<void> {
  const memory = getConversationStates().get(conversationId);
  const disk = await loadConversationFileMetadata<SharedState>(conversationId);
  if (!isSetAside(memory) && !isSetAside(disk)) return;
  clearPendingQuestions(conversationId);
  clearPendingElicitations(conversationId);
  clearPendingApprovals(conversationId);
  const settle = withConversationExecutionLock(conversationId, async () => {
    const chat = await loadConversationState(conversationId);
    const saved = await loadConversationFileMetadata<SharedState>(conversationId);
    if (!chat || (!isSetAside(chat) && !isSetAside(saved))) return;
    if (chat.executionAuthority?.signal.aborted) delete chat.executionAuthority;
    if (isAnsweredByPersona(chat) || !isUnderWay(chat)) {
      const wasUnderWay = isUnderWay(chat);
      await changeAtRest(conversationId, chat, () => {
        setRecoveryTransition(chat, 'cancelled', { ...STOPPED_BY_PERSON, cancellationRequestedAt: Date.now() });
        if (wasUnderWay) return endStandingRun(chat, dropPendingInputs(chat));
        if (chat.pendingInputs?.length) dropPendingInputs(chat);
      });
      if (wasUnderWay) executionEventBus.emit(conversationId, { type: 'run:done', status: 'error' });
      return;
    }
    await stopConversationRun(conversationId, chat, conversationId);
  });
  await Promise.race([settle, new Promise<void>((resolve) => setTimeout(resolve, STOPPING_HOLDS_ANSWER_MS).unref())]);
}

/** Stop also holds the goal of the chat (#1225), so FLUJO starts no new turn for it. The person's next message lets it go on. */
export const holdGoalOnStop = (conversationId: string) => pauseChatGoal(conversationId, 'stopped').catch((error: unknown) =>
  log.warn('Could not pause the chat goal on Stop', { conversationId, error }));

/**
 * The person leaves it at that: the work of an agent with memory had ended, so no dispatcher closes its chat. The caller
 * holds the lock of the chat.
 */
export async function closeEndedPersonaRun(conversationId: string, chat: SharedState): Promise<void> {
  await Promise.all([holdMessages(conversationId), holdGoalOnStop(conversationId)]);
  setRecoveryTransition(chat, 'cancelled', { ...STOPPED_BY_PERSON, cancellationRequestedAt: Date.now() });
  await savedNowOrLater(conversationId, persistConversationAtRest(conversationId, chat));
}

/**
 * Stop of a conversation that no Persona owns: the chat's Stop button
 * (POST /v1/chat/conversations/:id/cancel) and an outside app that stops a run
 * waiting for it. What waits to be sent waits on then, unless it is a new
 * message that ends what the chat asked. A deleted chat is not saved any more, so that "Undo" finds it as it stood
 * before. A live run sees the flag and its live waits are taken back;
 * a run parked for an approval or a debug pause ends here, and its open tool
 * calls get a cancelled result so the conversation stays well-formed.
 */
export async function stopConversationRun(
  conversationId: string,
  sharedState: SharedState,
  requestId: string,
  endedBy: 'stop' | 'new-message' | 'deletion' = 'stop',
): Promise<'stopped' | 'save_failed'> {
  const storageKey = `conversations/${conversationId}` as StorageKey;
  const held = endedBy === 'stop' ? holdMessages(conversationId) : undefined;
  if (endedBy !== 'deletion') await holdGoalOnStop(conversationId);

  // 3. Durably record the cancellation request BEFORE signalling the live
  // state. The legacy isCancelled flag remains the cooperative abort signal;
  // recovery metadata distinguishes this from provider/tool failure.
  log.info(`Persisting cancellation transition for conversation`, { requestId, conversationId });
  await savedNowOrLater(conversationId, commitRecoveryTransition(storageKey, sharedState, 'cancelled', {
    ...STOPPED_BY_PERSON, cancellationRequestedAt: Date.now(),
  }, executionEventBus.emitterFor(conversationId)));
  log.info(`Setting cancellation flag for conversation`, { requestId, conversationId });
  sharedState.isCancelled = true;
  if (sharedState.meetingRoom) abortConversationRuns(conversationId, new CallStopped('person'));
  if (endedBy === 'stop') void stopStart(conversationId);
  stopWaitingRuns(conversationId);
  const askingHelpers = dropPendingInputs(sharedState);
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
  const isWorking = isConversationExecutionLocked(conversationId);
  const endsItself = clearPendingApprovals(conversationId) && isWorking;

  // 3b. Parked runs (pause/resume tool approval, debug pause) have NO live
  // loop that could ever observe the flag — without finalizing here the
  // conversation stays 'awaiting_tool_approval'/'paused_debug' forever and
  // the approval prompt resurrects on the next detail fetch. Mirror the run
  // loop's own cancellation outcome (status 'error' + cancelled message).
  // The same holds for a conversation that still says 'running' while no run
  // of this process works on it: its run ended without saying so (#1802).
  const wasParked = !endsItself && isUnderWay(sharedState) && !(sharedState.status === 'running' && isWorking);
  if (wasParked) {
    log.info(`Finalizing parked conversation on cancel`, { requestId, conversationId, parkedStatus: sharedState.status });
    await endStandingRun(sharedState, askingHelpers);
    // Issue #256: clearing pendingToolCalls leaves the paused assistant
    // tool_calls turn unanswered in the transcript, which every provider 400s
    // on when the conversation is later continued. Synthesize a cancellation
    // result for each dangling call and fold it into the append-only log so
    // the conversation is left well-formed and the repair is auditable.
    try {
      const repaired = answerStoppedCalls(sharedState);
      if (repaired.length) {
        log.info(`Synthesized ${repaired.length} tool result(s) for cancelled parked run`, { requestId, conversationId });
        await appendRawForState(sharedState, repaired.map(m => ({ type: 'message', message: m })));
      }
    } catch (repairError) {
      log.warn(`Failed to synthesize tool results on cancel; continuing`, { requestId, conversationId, repairError });
    }
  }

  await held;

  // 4. Save updated state (both memory and storage)
  getConversationStates().set(conversationId, sharedState); // Update memory map
  try {
    await savedNowOrLater(conversationId, persistConversationState(storageKey, sharedState)); // Save to storage (trace stripped)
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
