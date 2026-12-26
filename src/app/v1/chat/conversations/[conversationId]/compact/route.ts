import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { previewManualCompaction } from '@/backend/execution/flow/compaction/manualRequest';
import { buildContextInfo } from '@/backend/execution/flow/conversationContextInfo';
import { isConversationExecutionLocked, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import type { SharedState } from '@/backend/execution/flow/types';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import type { ManualCompactionResponse } from '@/shared/types/contextCompaction';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { loadConversationFile, saveConversationFile } from '@/backend/execution/flow/conversationFiles';
import { refusal, type Refusal } from '@/shared/refusal';

const log = createLogger('app/v1/chat/conversations/[conversationId]/compact/route');

function whyNot(state: SharedState): Refusal & { reason: 'persona_owned' | 'read_only' | 'protected' } | null {
  if (state.personaArchived) return { ...refusal('agent-deleted-chat', 'This conversation is read-only.'), reason: 'read_only' };
  if (isAnsweredByPersona(state)) {
    return { ...refusal('agent-keeps-chat', 'A Persona manages the memory of its own conversations.'), reason: 'persona_owned' };
  }
  if (isExecutionProtectedState(state)) {
    return { ...refusal('protected', 'This conversation is managed by its owner.'), reason: 'protected' };
  }
  return null;
}

/**
 * "/compact" from the chat composer (#1225). FLUJO never rewrites the saved
 * chat: this records the person's request, which the next model call honours
 * by folding older messages into the conversation checkpoint (#1877). The
 * answer previews what the fold summarizes and what stays word for word.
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
  if (!conversationId || !/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) {
    return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
  }

  const requestedAt = Date.now();
  const respond = async (state: SharedState, running: boolean, apply: () => Promise<void>) => {
    const denied = whyNot(state);
    if (denied) return NextResponse.json(denied, { status: 409 });
    const notThisComputer = isPersonaOwnedConversationState(state) ? assertLocalRequest(request, { strictLoopback: true }) : null;
    if (notThisComputer) return notThisComputer;
    const contextInfo = await buildContextInfo(state).catch(() => undefined);
    const preview = previewManualCompaction(state.messages ?? [], state.contextCheckpoints, contextInfo?.contextWindow);
    await apply();
    log.info('Recorded a manual compaction request', { conversationId, running });
    return NextResponse.json({ status: 'requested', running, preview } satisfies ManualCompactionResponse);
  };

  // A run holds the conversation lease until it ends. Its next model call
  // reads the live state, which the run itself saves at its next boundary.
  const live = FlowExecutor.conversationStates.get(conversationId);
  if (live && isConversationExecutionLocked(conversationId)) {
    return respond(live, true, async () => {
      live.compactionRequest = { requestedAt };
    });
  }

  return withConversationExecutionLock(conversationId, async () => {
    const saved = await loadConversationFile<SharedState | undefined>(conversationId, undefined);
    if (!saved) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
    const cached = FlowExecutor.conversationStates.get(conversationId);
    return respond(cached ?? saved, false, async () => {
      await saveConversationFile(conversationId, { ...saved, compactionRequest: { requestedAt } });
      if (cached) cached.compactionRequest = { requestedAt };
    });
  });
}

export const POST = withWorkspaceRoute(POST_handler);
