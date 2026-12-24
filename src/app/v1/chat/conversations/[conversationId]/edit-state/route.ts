import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { appendRawForState, warmConversationSequence } from '@/backend/execution/flow/conversationLog';
import { checkpointsAfterEdit } from '@/backend/execution/flow/context/checkpoint';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { StorageKey } from '@/shared/types/storage';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/v1/chat/conversations/[conversationId]/edit-state/route');

interface EditStateBody {
  /** Edit the textual content of a message identified by id. */
  messageId?: string;
  content?: string;
  /** Override the node the next step will run (e.g. redirect a handoff). */
  currentNodeId?: string;
}

/**
 * Apply on-the-fly edits to a paused (paused_debug) conversation: tweak a
 * message's content or change which node runs next, then continue/step. Only
 * permitted while the conversation is paused for debugging.
 */
async function PATCH_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  if (!conversationId) {
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: EditStateBody = jsonBody.value;

  try {
    const sharedState = await loadConversationState(conversationId);

    if (!sharedState) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    if (isPersonaOwnedConversationState(sharedState)) {
      const personaNotLocal = assertLocalRequest(request);
      if (personaNotLocal) return personaNotLocal;
      return NextResponse.json(
        { error: 'Persona-owned conversation controls require the Persona dispatcher.' },
        { status: 409 },
      );
    }

    // Guard: edits are only safe while paused for debugging.
    if (sharedState.status !== 'paused_debug') {
      return NextResponse.json(
        { error: `State can only be edited while paused for debugging (current status: ${sharedState.status}).` },
        { status: 409 }
      );
    }

    let applied = false;

    if (typeof body.messageId === 'string' && typeof body.content === 'string') {
      const messageIndex = sharedState.messages.findIndex((message) => message.id === body.messageId);
      if (messageIndex < 0) {
        return NextResponse.json({ error: `Message ${body.messageId} not found` }, { status: 404 });
      }
      const message = { ...sharedState.messages[messageIndex], content: body.content };
      sharedState.messages[messageIndex] = message;
      sharedState.contextCheckpoints = checkpointsAfterEdit(sharedState.contextCheckpoints, sharedState.messages, message.id);
      applied = true;
      await warmConversationSequence(conversationId);
      // Record the edit in the append-only conversation log: the projection
      // upserts by message id, so the edited copy replaces the original in place.
      await appendRawForState(sharedState, [{ type: 'message', message }]);
      log.info('Edited message content', { conversationId, messageId: body.messageId });
    }

    if (typeof body.currentNodeId === 'string') {
      sharedState.currentNodeId = body.currentNodeId;
      applied = true;
      log.info('Overrode currentNodeId', { conversationId, currentNodeId: body.currentNodeId });
    }

    if (!applied) {
      return NextResponse.json({ error: 'No supported edit fields provided' }, { status: 400 });
    }

    sharedState.updatedAt = Date.now();
    FlowExecutor.conversationStates.set(conversationId, sharedState);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, sharedState);

    return NextResponse.json({ success: true, debugState: sharedState });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Error editing conversation state', { conversationId, error });
    return NextResponse.json({ error: 'Internal server error editing state' }, { status: 500 });
  }
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
