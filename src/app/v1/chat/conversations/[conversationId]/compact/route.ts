import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { previewManualCompaction } from '@/backend/execution/flow/compaction/manualRequest';
import { buildContextInfo } from '@/backend/execution/flow/conversationContextInfo';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationFileMetadata, type ConversationMetadata } from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { changeAtRest, saveDuringRun } from '@/backend/execution/flow/conversationChange';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import type { SharedState } from '@/backend/execution/flow/types';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import type { ManualCompactionResponse } from '@/shared/types/contextCompaction';
import type { StorageKey } from '@/shared/types/storage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { refusal, type Refusal } from '@/shared/refusal';

const log = createLogger('app/v1/chat/conversations/[conversationId]/compact/route');

type NotHere = Refusal & { reason: 'persona_owned' | 'read_only' | 'protected' };

function whyNot(state: SharedState | ConversationMetadata<SharedState>): NotHere | null {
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

  const notFound = () => NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  const live = getConversationStates().get(conversationId);
  const chat = live ?? await loadConversationFileMetadata<SharedState>(conversationId);
  if (!chat) return notFound();
  const denied = whyNot(chat);
  if (denied) return NextResponse.json(denied, { status: 409 });
  const notThisComputer = isPersonaOwnedConversationState(chat) ? assertLocalRequest(request, { strictLoopback: true }) : null;
  if (notThisComputer) return notThisComputer;

  const compactionRequest = { requestedAt: Date.now() };
  const respond = async (state: SharedState, running: boolean) => {
    log.info('Recorded a manual compaction request', { conversationId, running });
    const contextInfo = await buildContextInfo(state).catch(() => undefined);
    const preview = await previewManualCompaction(state.messages ?? [], state.contextCheckpoints, contextInfo?.contextWindow);
    return NextResponse.json({ status: 'requested', running, preview } satisfies ManualCompactionResponse);
  };

  // A run holds the conversation lease until it ends, and its next model call
  // reads the live state. When it makes none any more, the next answer finds
  // the request in the saved chat.
  const atWork = await saveDuringRun(conversationId, { compactionRequest },
    state => persistConversationState(`conversations/${conversationId}` as StorageKey, state));
  if (atWork) return respond(atWork, true);

  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!state) return notFound();
    await changeAtRest(conversationId, state, () => { state.compactionRequest = compactionRequest; });
    return respond(state, false);
  });
}

export const POST = withWorkspaceRoute(POST_handler);
