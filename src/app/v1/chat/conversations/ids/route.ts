import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ChatListQueryError, chatListQueryOfUrl } from '@/backend/execution/flow/conversationList';
import { idsOfList } from '@/backend/execution/flow/conversationSearch';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** All chats the page shows for a query, also those it has not loaded yet: for "Choose all" and "Delete all". */
async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  try {
    const { query } = chatListQueryOfUrl(request.nextUrl.searchParams);
    return NextResponse.json({ ids: await idsOfList(query, personas, request.signal) });
  } catch (error) {
    if (error instanceof ChatListQueryError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}

export const GET = withWorkspaceRoute(GET_handler);
