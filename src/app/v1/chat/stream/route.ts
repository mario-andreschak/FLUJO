import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { followChatList } from '@/backend/execution/flow/chatListWindow';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import { areConversationIds } from '@/backend/execution/flow/conversationList';
import {
  createExecutionStream, executionStreamAdmission, executionStreamCapacityResponse, EXECUTION_SSE_HEADERS,
} from '@/backend/execution/flow/engine/executionStream';
import { followChanges, followOnlyChanges } from '@/backend/services/changes/changeFeed';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

/**
 * The one stream of a window. Its words are described in `src/shared/types/chatPage.ts`. With `changes=too` it also
 * says which other parts of the workspace changed (`src/shared/types/changes.ts`), and with `changes=only` just that.
 */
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
  const changes = request.nextUrl.searchParams.get('changes');
  if (changes !== null && changes !== 'only' && changes !== 'too') {
    return NextResponse.json({ error: 'The stream says changes only, or changes too.' }, { status: 400 });
  }
  const release = executionStreamAdmission.reserve();
  if (!release) return executionStreamCapacityResponse();
  const stream = createExecutionStream(request.signal, release,
    () => ({ nextSeq: touchConversationsInIndex([]) }),
    async session => {
      if (changes === 'only') return followOnlyChanges(session);
      await followChatList({ personas, chat, ...(list === null ? {} : { list: Number(list) }) }, session);
      if (changes === 'too') followChanges(session);
    });
  return new Response(stream, { headers: EXECUTION_SSE_HEADERS });
}

export const GET = withWorkspaceRoute(GET_handler);
