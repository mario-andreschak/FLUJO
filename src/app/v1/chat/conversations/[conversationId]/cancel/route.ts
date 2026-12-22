import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { stopConversationRun } from '@/backend/execution/flow/stopConversationRun';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { SharedState } from '@/backend/execution/flow/types';
import { loadItem as loadItemBackend } from '@/utils/storage/backend';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { StorageKey } from '@/shared/types/storage';
import { listPendingToolCalls, clearPendingApprovals } from '@/backend/execution/flow/toolApprovalRegistry';
import { cancelAllToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import { clearPendingQuestions } from '@/backend/services/questionRegistry';
import { clearPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { repairDanglingToolCalls, appendRawForState } from '@/backend/execution/flow/conversationLog';
import { clearSteeringInbox } from '@/backend/execution/flow/steeringInbox';
import { commitRecoveryTransition } from '@/backend/execution/flow/recoveryCheckpoint';
import { cancelPersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { syncHumanTaskEntry, updateHumanTaskEntry } from '@/backend/services/humanTasks/humanTaskIndex';
import { dropWaitingChildSteps } from '@/backend/services/humanTasks/dropHumanTask';
import { delegatedHumanTasks } from '@/backend/execution/flow/humanTask';
import { pauseChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';

const log = createLogger('app/v1/chat/conversations/[conversationId]/cancel/route');

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const requestId = `conv-cancel-${Date.now()}`;
  log.info('Handling POST request to cancel conversation execution', { requestId, conversationId });

  if (!conversationId) {
    log.warn('Missing conversationId parameter', { requestId });
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  try {
    let sharedState: SharedState | undefined = undefined;
    const storageKey = `conversations/${conversationId}` as StorageKey;

    // 1. Load state (prefer memory, fallback to storage)
    if (FlowExecutor.conversationStates.has(conversationId)) {
      sharedState = FlowExecutor.conversationStates.get(conversationId);
      log.debug(`Loaded state from memory`, { requestId, conversationId });
    } else {
      try {
        sharedState = await loadItemBackend<SharedState | undefined>(storageKey, undefined);
        if (sharedState) {
          log.debug(`Loaded state from storage`, { requestId, conversationId });
          // Add to memory map if loaded from storage, so the flag is checked
          FlowExecutor.conversationStates.set(conversationId, sharedState);
        }
      } catch (storageError) {
        if (storageError instanceof ConversationLogReadPressureError) throw storageError;
        log.warn(`Error loading state from storage for cancellation`, { requestId, conversationId, error: storageError });
        // If we can't load state, we can't cancel, but maybe return success anyway?
        // Let's return an error for clarity.
        return NextResponse.json({ error: 'Failed to load conversation state for cancellation' }, { status: 500 });
      }
    }

    // 2. Check if state exists
    if (!sharedState) {
      log.warn(`Conversation state not found for cancellation`, { requestId, conversationId });
      // If the conversation doesn't exist, cancellation is technically successful (it's not running)
      return NextResponse.json({ success: true, message: 'Conversation not found, assumed cancelled.' });
    }

    if (isPersonaOwnedConversationState(sharedState)) {
      const notLoopback = assertLocalRequest(request);
      if (notLoopback) return notLoopback;
    }
    if (sharedState.personaArchived) {
      return NextResponse.json(
        { error: 'An anonymized Persona archive cannot be cancelled or resumed.' },
        { status: 409 },
      );
    }
    if (isPersonaOwnedConversationState(sharedState) && !sharedState.personaAttribution) {
      return NextResponse.json({
        error: 'Persona conversation attribution is incomplete; refusing an unfenced cancellation.',
      }, { status: 409 });
    }

    if (sharedState.personaAttribution) {
      const { personaId, activityId, behaviorRevisionId } = sharedState.personaAttribution;
      if (!activityId || !behaviorRevisionId) {
        return NextResponse.json({
          error: 'Persona conversation attribution is incomplete; refusing an unfenced cancellation.',
        }, { status: 409 });
      }
      // These registries are process-local wake/abort aids only. Durable state
      // finalization and Activity cancellation remain dispatcher-owned.
      clearSteeringInbox(conversationId);
      cancelAllToolCalls(conversationId);
      clearPendingQuestions(conversationId);
      clearPendingElicitations(conversationId);
      if (listPendingToolCalls(conversationId).length > 0) {
        clearPendingApprovals(conversationId);
      }
      const dispatch = await cancelPersonaFlowDispatch({
        personaId,
        activityId,
        behaviorRevisionId,
        conversationId,
        reason: 'Execution was cancelled by the user.',
      }, { waitForCompletion: true });
      if (dispatch.state === 'error') {
        return NextResponse.json({
          error: dispatch.error?.message ?? 'Persona cancellation failed.',
          code: dispatch.error?.code ?? 'persona_dispatch_error',
          dispatch_id: dispatch.id,
        }, { status: 500 });
      }
      return NextResponse.json({
        success: true,
        message: 'Cancellation request processed.',
        dispatch_id: dispatch.id,
        dispatch_state: dispatch.state,
      }, { status: dispatch.state === 'cancelled' ? 200 : 202 });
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
      return NextResponse.json({
        success: true,
        message: 'The meeting has already stopped this participant. Completion is managed by the meeting.',
        owner_stopped: true,
      }, { status: 202 });
    }

    if (await stopConversationRun(conversationId, sharedState, requestId) === 'save_failed') {
      return NextResponse.json({ error: 'Failed to save cancellation state' }, { status: 500 });
    }

    // 5. Return success
    return NextResponse.json({ success: true, message: 'Cancellation request processed.' });

  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Error processing cancellation request', {
      requestId,
      conversationId,
      error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
    });
    return NextResponse.json({ error: 'Internal server error processing cancellation' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
