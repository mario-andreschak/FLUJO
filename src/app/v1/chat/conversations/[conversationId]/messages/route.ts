import { withWorkspaceRoute } from '@/app/api/_workspace';
import { hiddenChatResponse } from '@/app/v1/chat/_hiddenChat';
import { participantsDenied } from '@/app/v1/meetings/_access';
import { sendMessage, sentMessageOf } from '@/backend/execution/flow/chatMessages';
import { answerChatRequest } from '@/backend/execution/flow/chatRequestError';
import { messagePageOf, readTalkPage } from '@/backend/execution/flow/chatSnapshot';
import type { ConversationMessagePageQuery } from '@/backend/execution/flow/conversationFiles';
import { areConversationIds, openChats } from '@/backend/execution/flow/conversationList';
import { currentSequence, warmConversationSequence } from '@/backend/execution/flow/conversationLog';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { projectLazyToolPayloads } from '@/backend/execution/flow/lazyToolPayloads';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { refusal } from '@/shared/refusal';

function pageQuery(request: NextRequest): ConversationMessagePageQuery | undefined {
  const rawLimit = request.nextUrl.searchParams.get('limit');
  const limit = rawLimit === null ? 200 : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!Number.isSafeInteger(limit) || limit <= 0) return undefined;
  const query: ConversationMessagePageQuery = { limit };
  for (const key of ['before', 'after', 'around'] as const) {
    const value = request.nextUrl.searchParams.get(key);
    if (value !== null) query[key] = value;
  }
  const from = request.nextUrl.searchParams.get('from');
  if (from !== null) {
    if (!/^\d+$/.test(from)) return undefined;
    query.from = Number(from);
  }
  const anchors = [query.before, query.after, query.around].filter(value => value !== undefined);
  return anchors.length <= 1 && anchors.every(Boolean) ? query : undefined;
}

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) {
    return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
  }
  const query = pageQuery(request);
  if (!query) return NextResponse.json({ error: 'Invalid message page' }, { status: 400 });

  await warmConversationSequence(conversationId);
  const seq = currentSequence(conversationId);
  const chat = await readTalkPage(conversationId, query);
  if (!chat) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  const { state, live, messages, totalCount, startIndex, endIndex, hasMoreBefore, hasMoreAfter } = chat;
  if (isPersonaOwnedConversationState(state)) {
    const notLoopback = assertLocalRequest(request, { strictLoopback: true });
    if (notLoopback) return notLoopback;
  }
  return NextResponse.json({
    ...messagePageOf(chat),
    ...(request.nextUrl.searchParams.get('compactToolPayloads') === '1'
      ? { messages: await projectLazyToolPayloads(messages, conversationId) } : {}),
    seq,
    totalCount,
    startIndex,
    endIndex,
    hasMoreBefore,
    hasMoreAfter,
    ...(live && state.openMessage ? { openMessage: state.openMessage } : {}),
  });
}

/**
 * Sends a message. It is safe when this answers, and it goes to the agent when its turn has come. The page makes the
 * id of the message, so the same request can be made again until it is answered.
 */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const { conversationId } = await params;
  if (!areConversationIds([conversationId])) return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  return answerChatRequest(async () => {
    const message = sentMessageOf(json.value);
    if ((await openChats(personas)).isHidden(conversationId) || (message.setup?.answerer.kind === 'memory' && !personas)) {
      return hiddenChatResponse(request);
    }
    const denied = message.setup?.meeting && await participantsDenied(request, message.setup.meeting.participants);
    if (denied) return denied;
    return NextResponse.json(
      await sendMessage(conversationId, message, currentAccountPrincipal()?.userId), { status: 202 });
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
