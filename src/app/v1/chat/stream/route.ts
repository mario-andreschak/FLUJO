import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { followChatList } from '@/backend/execution/flow/chatListWindow';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import { areConversationIds } from '@/backend/execution/flow/conversationList';
import {
  createExecutionStream, executionStreamAdmission, executionStreamCapacityResponse, EXECUTION_SSE_HEADERS,
} from '@/backend/execution/flow/engine/executionStream';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

/** The one stream of a window of the chat page. Its words are described in `src/shared/types/chatPage.ts`. */
async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const list = request.nextUrl.searchParams.get('list');
  const chat = request.nextUrl.searchParams.get('chat') ?? undefined;
  if ((list !== null && !/^\d{1,16}$/.test(list)) || (chat !== undefined && !areConversationIds([chat]))) {
    return NextResponse.json({ error: 'The stream does not know this list or chat.' }, { status: 400 });
  }
  const release = executionStreamAdmission.reserve();
  if (!release) return executionStreamCapacityResponse();
  const stream = createExecutionStream(request.signal, release,
    () => ({ nextSeq: touchConversationsInIndex([]) }),
    session => followChatList({ personas, chat, ...(list === null ? {} : { list: Number(list) }) }, session));
  return new Response(stream, { headers: EXECUTION_SSE_HEADERS });
}

export const GET = withWorkspaceRoute(GET_handler);
