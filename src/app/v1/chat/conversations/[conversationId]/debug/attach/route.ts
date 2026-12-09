import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { StorageKey } from '@/shared/types/storage';

const log = createLogger('app/v1/chat/conversations/[conversationId]/debug/attach/route');

/**
 * Request a one-shot pause at the next debugger-safe runtime boundary.
 *
 * This is deliberately separate from the breakpoint collection. The previous
 * attach implementation replaced all authored breakpoints with `['*']` and the
 * executor only inspected that sentinel before nodes, so attaching during a
 * model/tool call could not land until a later handoff. A state flag can be
 * observed after the current model/tool finishes without destroying breakpoint
 * configuration.
 */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  if (!conversationId) {
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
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

    sharedState.debugPauseRequested = true;
    FlowExecutor.conversationStates.set(conversationId, sharedState);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, sharedState);

    log.info('Debugger attach requested', { conversationId });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Error requesting debugger attach', { conversationId, error });
    return NextResponse.json({ error: 'Internal server error attaching debugger' }, { status: 500 });
  }
}

/**
 * Detach: the debugger was closed. Drop a pending attach and every stop point
 * in one write, so a run that has not paused yet finishes on its own instead of
 * stopping in a debugger nobody has open. `paused` tells the closing panel that
 * the pause already landed, so it resumes the run (debug/continue).
 */
async function DELETE_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  if (!conversationId) {
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  try {
    const sharedState = await loadConversationState(conversationId);
    if (!sharedState) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    if (isPersonaOwnedConversationState(sharedState)) {
      return NextResponse.json(
        { error: 'Persona-owned conversation controls require the Persona dispatcher.' },
        { status: 409 },
      );
    }

    sharedState.debugPauseRequested = false;
    sharedState.breakpoints = [];
    FlowExecutor.conversationStates.set(conversationId, sharedState);
    await persistConversationState(`conversations/${conversationId}` as StorageKey, sharedState);

    const paused = sharedState.status === 'paused_debug';
    log.info('Debugger detached', { conversationId, paused });
    return NextResponse.json({ success: true, paused });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Error detaching debugger', { conversationId, error });
    return NextResponse.json({ error: 'Internal server error detaching debugger' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
