import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { hiddenChatResponse } from '@/app/v1/chat/_hiddenChat';
import { matterViewer } from '@/app/api/needs-you/_viewer';
import { followChatPage } from '@/backend/execution/flow/chatPageWindow';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import { areConversationIds, openChats } from '@/backend/execution/flow/conversationList';
import {
  createExecutionStream, executionStreamAdmission, executionStreamCapacityResponse, EXECUTION_SSE_HEADERS,
} from '@/backend/execution/flow/engine/executionStream';
import { followChanges, followOnlyChanges } from '@/backend/services/changes/changeFeed';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

/**
 * The one stream of a window. Its words are described in `src/shared/types/chatPage.ts`. With `changes=too` it also
 * says which other parts of the workspace changed (`src/shared/types/changes.ts`), and with `changes=only` just that,
 * also while the keys are locked: that is how a window hears that they are open.
 */
async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { searchParams } = request.nextUrl;
  const changes = searchParams.get('changes');
  const locked = changes === 'only' ? null : await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const viewer = await matterViewer(request);
  const numbers = Object.fromEntries(['list', 'matters', 'from'].flatMap(name => {
    const value = searchParams.get(name);
    return value === null ? [] : [[name, /^(?:-1|\d{1,16})$/.test(value) ? Number(value) : NaN]];
  }));
  const chat = searchParams.get('chat') ?? undefined;
  if (Object.values(numbers).some(Number.isNaN) || (chat !== undefined && !areConversationIds([chat]))) {
    return NextResponse.json({ error: 'The stream does not know this list or chat.' }, { status: 400 });
  }
  if (changes !== null && changes !== 'only' && changes !== 'too') {
    return NextResponse.json({ error: 'The stream says changes only, or changes too.' }, { status: 400 });
  }
  if (chat !== undefined && (await openChats(viewer.personas)).isHidden(chat)) {
    return hiddenChatResponse(request);
  }
  const release = executionStreamAdmission.reserve();
  if (!release) return executionStreamCapacityResponse();
  const stream = createExecutionStream(request.signal, release,
    () => ({ nextSeq: touchConversationsInIndex([]) }),
    async session => {
      if (changes === 'only') return followOnlyChanges(session);
      await followChatPage({ viewer, chat, ...numbers }, session);
      if (changes === 'too') followChanges(session);
    });
  return new Response(stream, { headers: EXECUTION_SSE_HEADERS });
}

export const GET = withWorkspaceRoute(GET_handler);
