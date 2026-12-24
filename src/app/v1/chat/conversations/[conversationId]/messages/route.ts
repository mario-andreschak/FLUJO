import { withWorkspaceRoute } from '@/app/api/_workspace';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import {
  ConversationMessageNotFoundError,
  loadConversationFileMetadata,
  pageConversationMessages,
  readConversationMessagePage,
  type ConversationMessagePageQuery,
} from '@/backend/execution/flow/conversationFiles';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import type { SharedState } from '@/backend/execution/flow/types';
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

  const liveState = FlowExecutor.conversationStates.get(conversationId);
  const state = liveState ?? await loadConversationFileMetadata<SharedState | undefined>(conversationId, undefined);
  if (!state) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
  if (isPersonaOwnedConversationState(state)) {
    const notLoopback = assertLocalRequest(request, { strictLoopback: true });
    if (notLoopback) return notLoopback;
  }

  try {
    const page = liveState
      ? pageConversationMessages(liveState.messages.filter(message => message.role !== 'system'), query)
      : await readConversationMessagePage(conversationId, query);
    const messages = request.nextUrl.searchParams.get('compactToolPayloads') === '1'
      ? await projectLazyToolPayloads(page.messages, conversationId)
      : page.messages;
    return NextResponse.json({
      ...page,
      messages,
      ...(liveState?.openMessage ? { openMessage: liveState.openMessage } : {}),
    });
  } catch (error) {
    if (error instanceof ConversationMessageNotFoundError) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 });
    }
    throw error;
  }
}

export const GET = withWorkspaceRoute(GET_handler);
