import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { isMessageId, stopWork } from '@/backend/execution/flow/chatMessages';
import { answerChatRequest } from '@/backend/execution/flow/chatRequestError';
import { areConversationIds, openChats } from '@/backend/execution/flow/conversationList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

/** Ends the work the person saw. Asked again, or late, it changes nothing. Messages that wait go on waiting. */
async function POST_handler(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const { conversationId } = await params;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { run, messages = [] } = json.value as { run?: unknown; messages?: unknown };
  if (!areConversationIds([conversationId]) || (run !== undefined && typeof run !== 'string')
    || !Array.isArray(messages)) {
    return NextResponse.json({ error: 'Say which work should end.' }, { status: 400 });
  }
  return answerChatRequest(async () => (await openChats(personas)).isHidden(conversationId)
    ? NextResponse.json(refusal('chat-gone', 'There is no such chat.'), { status: 404 })
    : NextResponse.json(await stopWork(conversationId, { run, messages: messages.filter(isMessageId) })));
}

export const POST = withWorkspaceRoute(POST_handler);
