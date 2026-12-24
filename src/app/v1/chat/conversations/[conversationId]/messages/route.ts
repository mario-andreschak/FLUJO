import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ConversationMessageNotFoundError, type ConversationMessagePageQuery } from '@/backend/execution/flow/conversationFiles';
import { readConversationPage } from '@/backend/execution/flow/conversationPage';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { projectLazyToolPayloads } from '@/backend/execution/flow/lazyToolPayloads';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';

function pageQuery(request: NextRequest): ConversationMessagePageQuery | undefined {
  const rawLimit = request.nextUrl.searchParams.get('limit');
  const limit = rawLimit === null ? 200 : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!Number.isSafeInteger(limit) || limit <= 0) return undefined;
  const query: ConversationMessagePageQuery = { limit };
  for (const key of ['before', 'after', 'around'] as const) {
    const value = request.nextUrl.searchParams.get(key);
    if (value !== null) query[key] = value;
  }
  const anchors = [query.before, query.after, query.around].filter(value => value !== undefined);
  return anchors.length <= 1 && anchors.every(Boolean) ? query : undefined;
}

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) {
    return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
  }
  const query = pageQuery(request);
  if (!query) return NextResponse.json({ error: 'Invalid message page' }, { status: 400 });

  try {
    const chat = await readConversationPage(conversationId, query);
    if (!chat) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    const { state, live, messages, totalCount, startIndex, endIndex, hasMoreBefore, hasMoreAfter } = chat;
    if (isPersonaOwnedConversationState(state)) {
      const notLoopback = assertLocalRequest(request, { strictLoopback: true });
      if (notLoopback) return notLoopback;
    }
    return NextResponse.json({
      messages: request.nextUrl.searchParams.get('compactToolPayloads') === '1'
        ? await projectLazyToolPayloads(messages, conversationId)
        : messages,
      totalCount,
      startIndex,
      endIndex,
      hasMoreBefore,
      hasMoreAfter,
      ...(live && state.openMessage ? { openMessage: state.openMessage } : {}),
    });
  } catch (error) {
    if (error instanceof ConversationMessageNotFoundError) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 });
    }
    throw error;
  }
}

export const GET = withWorkspaceRoute(GET_handler);
