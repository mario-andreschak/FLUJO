import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ChatListQueryError, chatListQueryOfUrl, readChatList } from '@/backend/execution/flow/conversationList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusalOf } from '@/shared/refusal';

async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  try {
    const { query, ...page } = chatListQueryOfUrl(request.nextUrl.searchParams);
    return NextResponse.json(await readChatList(query, page, personas));
  } catch (error) {
    if (error instanceof ChatListQueryError) return NextResponse.json(refusalOf(error), { status: 400 });
    throw error;
  }
}

export const GET = withWorkspaceRoute(GET_handler);
