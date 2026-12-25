import { cancelPersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { clearPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { clearPendingQuestions } from '@/backend/services/questionRegistry';
import { createLogger } from '@/utils/logger';
import { stopStart } from './chatDelivery';
import { holdMessages } from './chatOutbox';
import { loadConversationFile } from './conversationFiles';
import { FlowExecutor } from './FlowExecutor';
import { isAnsweredByPersona } from './personaConversationOwnership';
import { clearSteeringInbox } from './steeringInbox';
import { closeCalledOffChat, stopConversationRun } from './stopConversationRun';
import { clearPendingApprovals, listPendingToolCalls } from './toolApprovalRegistry';
import { cancelAllToolCalls } from './toolCancelRegistry';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/stopChat');

const UNDER_WAY = new Set<SharedState['status']>(['running', 'awaiting_tool_approval', 'paused_debug']);

/** The work an agent with memory does in this chat, as its dispatcher knows it. */
function attributedWork({ personaAttribution }: SharedState) {
  const { personaId, activityId, behaviorRevisionId } = personaAttribution ?? {};
  return personaId && activityId && behaviorRevisionId ? { personaId, activityId, behaviorRevisionId } : undefined;
}

export interface StopOutcome {
  status: number;
  body: { error?: string } & Record<string, unknown>;
}

/** Stop as the person means it: the work of this chat ends, whoever answers in it, and what waits to be sent waits on. */
export async function stopChat(conversationId: string, requestId: string): Promise<StopOutcome> {
  let sharedState: SharedState | undefined = undefined;

  // 1. Load state (prefer memory, fallback to storage)
  if (FlowExecutor.conversationStates.has(conversationId)) {
    sharedState = FlowExecutor.conversationStates.get(conversationId);
    log.debug(`Loaded state from memory`, { requestId, conversationId });
  } else {
    try {
      sharedState = await loadConversationFile<SharedState | undefined>(conversationId, undefined);
      if (sharedState) {
        log.debug(`Loaded state from storage`, { requestId, conversationId });
        // Add to memory map if loaded from storage, so the flag is checked
        FlowExecutor.conversationStates.set(conversationId, sharedState);
      }
    } catch (storageError) {
      log.warn(`Error loading state from storage for cancellation`, { requestId, conversationId, error: storageError });
      // If we can't load state, we can't cancel, but maybe return success anyway?
      // Let's return an error for clarity.
      return { status: 500, body: { error: 'Failed to load conversation state for cancellation' } };
    }
  }

  // 2. Check if state exists
  if (!sharedState) {
    log.warn(`Conversation state not found for cancellation`, { requestId, conversationId });
    // If the conversation doesn't exist, cancellation is technically successful (it's not running)
    return { status: 200, body: { success: true, message: 'Conversation not found, assumed cancelled.' } };
  }

  if (sharedState.personaArchived) {
    return { status: 409, body: { error: 'An anonymized Persona archive cannot be cancelled or resumed.' } };
  }
  if (isAnsweredByPersona(sharedState)) {
    if (UNDER_WAY.has(sharedState.status) && !attributedWork(sharedState)) {
      return { status: 409, body: {
        error: 'Persona conversation attribution is incomplete; refusing an unfenced cancellation.',
      } };
    }
    const held = holdMessages(conversationId);
    const notBegun = stopStart(conversationId);
    // These registries are process-local wake/abort aids only. Durable state
    // finalization and Activity cancellation remain dispatcher-owned.
    clearSteeringInbox(conversationId);
    cancelAllToolCalls(conversationId);
    clearPendingQuestions(conversationId);
    clearPendingElicitations(conversationId);
    if (listPendingToolCalls(conversationId).length > 0) {
      clearPendingApprovals(conversationId);
    }
    await Promise.all([held, notBegun]);
    const now = FlowExecutor.conversationStates.get(conversationId) ?? sharedState;
    const work = UNDER_WAY.has(now.status) ? attributedWork(now) : undefined;
    if (!work) return { status: 200, body: { success: true, message: 'Cancellation request processed.' } };
    const dispatch = await cancelPersonaFlowDispatch({
      ...work,
      conversationId,
      reason: 'Execution was cancelled by the user.',
    }, { waitForCompletion: true });
    if (dispatch.state === 'cancelled') await closeCalledOffChat(conversationId);
    return { status: dispatch.state === 'cancelled' ? 200 : 202, body: {
      success: true,
      message: 'Cancellation request processed.',
      dispatch_id: dispatch.id,
      dispatch_state: dispatch.state,
    } };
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

  if (await stopConversationRun(conversationId, sharedState, requestId) === 'save_failed') {
    return { status: 500, body: { error: 'Failed to save cancellation state' } };
  }

  // 5. Return success
  return { status: 200, body: { success: true, message: 'Cancellation request processed.' } };
}
