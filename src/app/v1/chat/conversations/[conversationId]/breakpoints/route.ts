import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { StorageKey } from '@/shared/types/storage';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/v1/chat/conversations/[conversationId]/breakpoints/route');

/**
 * Replace the set of breakpoint node IDs for a conversation (used by the
 * visual debugger). Body: { breakpoints: string[] }.
 */
async function PUT_handler(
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
  const body: { breakpoints?: unknown } = jsonBody.value;

  const breakpoints = Array.isArray(body.breakpoints)
    ? body.breakpoints.filter((b): b is string => typeof b === 'string')
    : null;
  if (!breakpoints) {
    return NextResponse.json({ error: 'Body must include a breakpoints string array' }, { status: 400 });
  }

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

    sharedState.breakpoints = breakpoints;
    FlowExecutor.conversationStates.set(conversationId, sharedState);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, sharedState);

    log.info('Updated breakpoints', { conversationId, count: breakpoints.length });
    return NextResponse.json({ success: true, breakpoints });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Error updating breakpoints', { conversationId, error });
    return NextResponse.json({ error: 'Internal server error updating breakpoints' }, { status: 500 });
  }
}

export const PUT = withWorkspaceRoute(PUT_handler);
