import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deleteMessage, isMessageId, messagePatchOf, patchMessage } from '@/backend/execution/flow/chatMessages';
import { answerChatRequest } from '@/backend/execution/flow/chatRequestError';
import { areConversationIds, openChats } from '@/backend/execution/flow/conversationList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

type Context = { params: Promise<{ conversationId: string; clientId: string }> };

async function noSuchMessage(request: NextRequest, conversationId: string, clientId: string): Promise<Response | undefined> {
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const isKnown = areConversationIds([conversationId]) && isMessageId(clientId)
    && !(await openChats(personas)).isHidden(conversationId);
  return isKnown ? undefined : NextResponse.json(refusal('message-gone', 'There is no such message.'), { status: 404 });
}

/** Changes the text of a waiting message or when it goes out, and sends a message that failed again. */
async function PATCH_handler(request: NextRequest, { params }: Context) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId, clientId } = await params;
  const unknown = await noSuchMessage(request, conversationId, clientId);
  if (unknown) return unknown;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  return answerChatRequest(async () =>
    NextResponse.json(await patchMessage(conversationId, clientId, messagePatchOf(json.value))));
}

/** Takes a waiting message back. */
async function DELETE_handler(request: NextRequest, { params }: Context) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId, clientId } = await params;
  const unknown = await noSuchMessage(request, conversationId, clientId);
  if (unknown) return unknown;
  return answerChatRequest(async () => NextResponse.json(await deleteMessage(conversationId, clientId)));
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
