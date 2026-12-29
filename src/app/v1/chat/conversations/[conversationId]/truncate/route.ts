import { withWorkspaceRoute } from '@/app/api/_workspace';
import { rememberTakenOut } from '@/backend/execution/flow/chatOutbox';
import { appendAsOne } from '@/backend/execution/flow/conversationLog';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { removeFromChat } from '@/backend/execution/flow/removeFromChat';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { holdTeamsOfChat } from '@/backend/services/ultrateam';
import type { StorageKey } from '@/shared/types/storage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { NextRequest, NextResponse } from 'next/server';
import { refusal } from '@/shared/refusal';

/**
 * Takes a message and everything after it out of the chat. A run that is still going ends first.
 *
 * @deprecated `GET /v1/chat/conversations/{conversationId}/revert` shows what goes, `POST` with the mode `chat-only` takes it out, and that can be undone.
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
  const { messageId } = await readJsonBodyOr(request, {}) as { messageId?: unknown };
  if (typeof messageId !== 'string' || !messageId) {
    return NextResponse.json({ error: 'messageId is required' }, { status: 400 });
  }

  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    if (!state) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
    if (isAnsweredByPersona(state)) {
      return NextResponse.json(
        refusal('agent-keeps-chat', 'Persona-owned conversation controls require the Persona dispatcher.'),
        { status: 409 },
      );
    }
    const notThisComputer = isPersonaOwnedConversationState(state) ? assertLocalRequest(request, { strictLoopback: true }) : null;
    if (notThisComputer) return notThisComputer;
    const messages = shownMessages(state);
    const index = messages.findIndex(message => message.id === messageId);
    if (index < 0) return NextResponse.json(refusal('message-gone', 'Message not found in conversation'), { status: 404 });

    await holdTeamsOfChat(conversationId, messages[index].timestamp);
    await rememberTakenOut(conversationId, messages.slice(index));
    await appendAsOne(state, removeFromChat(state, messages.slice(0, index), messages.slice(index)));
    state.updatedAt = Date.now();
    await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    return NextResponse.json({ messageCount: state.messages.length });
  });
}

export const POST = withWorkspaceRoute(POST_handler);
