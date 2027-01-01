import {
  cancelPersonaFlowDispatch,
  cancelPersonaFlowDispatchById,
  PersonaFlowDispatchTimeoutError,
} from '@/backend/services/enduringAgents/personaDispatcher';
import { clearPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { clearPendingQuestions } from '@/backend/services/questionRegistry';
import { createLogger } from '@/utils/logger';
import { stopStart } from './chatDelivery';
import { holdMessages } from './chatOutbox';
import { isConversationExecutionLocked } from './conversationExecutionLock';
import { FlowExecutor } from './FlowExecutor';
import { loadConversationState } from './loadConversationState';
import { openPersonaWork } from './openPersonaWork';
import { isAnsweredByPersona } from './personaConversationOwnership';
import { hasRunHere } from './runsHere';
import { clearSteeringInbox } from './steeringInbox';
import { endStandingPersonaRun, holdGoalOnStop, isUnderWay, stopConversationRun, STOPPING_HOLDS_ANSWER_MS } from './stopConversationRun';
import { clearPendingApprovals } from './toolApprovalRegistry';
import { cancelAllToolCalls } from './toolCancelRegistry';
import { cancelDetachedTasksForChild } from './handlers/subflowDetachedInvocation';
import { stopWorkflowsOfChat } from './ultracode/workflowEngine';
import type { SharedState } from './types';
import { refusal } from '@/shared/refusal';

const log = createLogger('backend/execution/flow/stopChat');

/** The work an agent with memory does in this chat, as its dispatcher knows it. */
function attributedWork({ personaAttribution }: SharedState) {
  const { personaId, activityId, behaviorRevisionId } = personaAttribution ?? {};
  return personaId && activityId && behaviorRevisionId ? { personaId, activityId, behaviorRevisionId } : undefined;
}

export interface StopOutcome {
  status: number;
  body: { error?: string } & Record<string, unknown>;
}

const processed: StopOutcome = { status: 200, body: { success: true, message: 'Cancellation request processed.' } };

async function cancelOpenPersonaWorkOfChat(conversationId: string, personaId?: string): Promise<boolean> {
  const waiting = (await openPersonaWork(personaId).catch(() => [])).filter(item => item.conversationId === conversationId);
  if (!waiting.length) return false;
  await Promise.all(waiting.map(({ personaId: owner, dispatchId }) =>
    cancelPersonaFlowDispatchById(
      { personaId: owner, dispatchId, reason: 'Execution was cancelled by the user.' },
      { waitForCompletion: true, timeoutMs: STOPPING_HOLDS_ANSWER_MS },
    ).catch(error => {
      if (!(error instanceof PersonaFlowDispatchTimeoutError)) throw error;
    }),
  ));
  return true;
}

/** FLUJO was restarted in this meeting, and nothing of it works yet that could hear a Stop. So the meeting itself ends, and its chat hears from it. */
async function stopRestartedMeeting(meetingId: string): Promise<void> {
  const { meetingEngine } = await import('@/backend/execution/meeting');
  const { bringToRoom } = await import('@/backend/execution/meeting/room/meetingRoom');
  await holdMessages(meetingId);
  await meetingEngine.cancel(meetingId);
  await bringToRoom(meetingId);
}

/** Stop as the person means it: the work of this chat ends, whoever answers in it, and what waits to be sent waits on. */
export async function stopChat(conversationId: string, requestId: string): Promise<StopOutcome> {
  // 1. Load state (prefer memory, fallback to storage)
  let sharedState = FlowExecutor.conversationStates.get(conversationId);
  try {
    sharedState ??= await loadConversationState(conversationId, { throwOnReadError: true });
  } catch (storageError) {
    log.warn(`Error loading state from storage for cancellation`, { requestId, conversationId, error: storageError });
    return { status: 500, body: { error: 'Failed to load conversation state for cancellation' } };
  }

  // 2. Check if state exists
  if (!sharedState) {
    const [, stoppedQueued] = await Promise.all([
      cancelDetachedTasksForChild(conversationId),
      cancelOpenPersonaWorkOfChat(conversationId),
    ]);
    if (stoppedQueued) return processed;
    log.warn(`Conversation state not found for cancellation`, { requestId, conversationId });
    // If the conversation doesn't exist, cancellation is technically successful (it's not running)
    return { status: 200, body: { success: true, message: 'Conversation not found, assumed cancelled.' } };
  }

  if (sharedState.personaArchived) {
    return { status: 409, body: refusal('agent-deleted-chat', 'An anonymized Persona archive cannot be cancelled or resumed.') };
  }
  if (isAnsweredByPersona(sharedState)) {
    if (isUnderWay(sharedState) && !attributedWork(sharedState)) {
      return { status: 409, body: {
        error: 'Persona conversation attribution is incomplete; refusing an unfenced cancellation.',
      } };
    }
    const held = [holdMessages(conversationId), holdGoalOnStop(conversationId), stopWorkflowsOfChat(conversationId)];
    const notBegun = stopStart(conversationId);
    // These registries are process-local wake/abort aids only. The dispatcher
    // ends the Activity, and the run it works on saves the state of the chat.
    clearSteeringInbox(conversationId);
    cancelAllToolCalls(conversationId);
    clearPendingQuestions(conversationId);
    clearPendingElicitations(conversationId);
    clearPendingApprovals(conversationId);
    await Promise.all([...held, notBegun]);
    const now = FlowExecutor.conversationStates.get(conversationId) ?? sharedState;
    const work = isUnderWay(now) ? attributedWork(now) : undefined;
    if (!work) {
      await cancelOpenPersonaWorkOfChat(conversationId, now.personaAttribution?.personaId ?? now.personaTargetId);
      return processed;
    }
    const cancelled = cancelPersonaFlowDispatch({
      ...work,
      conversationId,
      reason: 'Execution was cancelled by the user.',
    }, { waitForCompletion: true, timeoutMs: STOPPING_HOLDS_ANSWER_MS });
    const isWorking = () => isConversationExecutionLocked(conversationId);
    if (!isWorking()) {
      void cancelled.catch(error => log.warn(`Could not end the Activity of chat ${conversationId}.`, error));
      await endStandingPersonaRun(conversationId, work.activityId);
      return processed;
    }
    try {
      const dispatch = await cancelled;
      if (!isWorking()) await endStandingPersonaRun(conversationId, work.activityId);
      return { status: dispatch.state === 'cancelled' ? 200 : 202, body: {
        success: true,
        message: 'Cancellation request processed.',
        dispatch_id: dispatch.id,
        dispatch_state: dispatch.state,
      } };
    } catch (error) {
      if (!(error instanceof PersonaFlowDispatchTimeoutError)) throw error;
      if (!isWorking()) await endStandingPersonaRun(conversationId, work.activityId);
      return { ...processed, status: 202 };
    }
  }

  // A meeting stop already revoked this participant's mutation authority.
  // Repeated Stop may still wake local work, but must not write through that
  // revoked fence (which turns an accepted owner cancellation into a 500).
  if (sharedState.meetingParticipant && sharedState.executionAuthority?.signal.aborted) {
    clearSteeringInbox(conversationId);
    cancelAllToolCalls(conversationId);
    clearPendingQuestions(conversationId);
    clearPendingElicitations(conversationId);
    clearPendingApprovals(conversationId);
    return { status: 202, body: {
      success: true,
      message: 'The meeting has already stopped this participant. Completion is managed by the meeting.',
      owner_stopped: true,
    } };
  }

  if (sharedState.meetingRoom && sharedState.status === 'running' && !hasRunHere(conversationId)) {
    await stopRestartedMeeting(conversationId);
    return processed;
  }
  if (await stopConversationRun(conversationId, sharedState, requestId) === 'save_failed') {
    return { status: 500, body: { error: 'Failed to save cancellation state' } };
  }
  await Promise.all([stopWorkflowsOfChat(conversationId), cancelDetachedTasksForChild(conversationId)]);

  // 5. Return success
  return processed;
}
