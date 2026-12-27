import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { setMessagesDisabled } from '@/backend/execution/flow/disabledMessages';
import { loadConversationMetadataReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

/** Turns the mark "Disabled" of messages on or off. A disabled message stays in the chat, and no AI gets it. */
async function PATCH_handler(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId } = await params;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const body = json.value as { messageIds?: unknown; disabled?: unknown } | null;
  if (!Array.isArray(body?.messageIds) || body.messageIds.length === 0
    || body.messageIds.some((id) => typeof id !== 'string' || !id) || typeof body.disabled !== 'boolean') {
    return NextResponse.json({ error: 'Send messageIds, a list of message ids, and disabled, true or false.' }, { status: 400 });
  }
  const chat = await loadConversationMetadataReadOnly(conversationId);
  if (!chat) return NextResponse.json(refusal('chat-gone', 'Conversation not found.'), { status: 404 });
  if (isAnsweredByPersona(chat)) {
    return NextResponse.json({
      code: 'agent_keeps_its_memory',
      ...refusal('agent-keeps-chat', 'An agent with memory looks after its own chats, so single messages cannot be disabled here.'),
    }, { status: 409 });
  }
  const notThisComputer = isPersonaOwnedConversationState(chat) ? assertLocalRequest(request, { strictLoopback: true }) : null;
  if (notThisComputer) return notThisComputer;
  const unknown = await setMessagesDisabled(conversationId, body.messageIds as string[], body.disabled);
  return unknown?.length === 0
    ? NextResponse.json({ success: true })
    : NextResponse.json(refusal('message-gone', 'This message is not in the saved chat. Open the chat again and try once more.'), { status: 404 });
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
