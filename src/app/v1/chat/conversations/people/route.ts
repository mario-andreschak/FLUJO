import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ChatListQueryError, chatListQueryOf, deletedRowMaker, isConversationId, openChats } from '@/backend/execution/flow/conversationList';
import { idsOfList } from '@/backend/execution/flow/conversationSearch';
import { peopleOfChats } from '@/backend/execution/flow/peopleOfChats';
import type { ChatsOfOthers } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

/** How many of these chats other people began, and who: asked before many chats are deleted. */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { ids: asked, filter } = json.value as { ids?: unknown; filter?: unknown };
  try {
    const ids = Array.isArray(asked) ? asked.filter(isConversationId) : await idsOfList(chatListQueryOf(filter), personas, request.signal);
    const [live, { chats: deleted }, people] = await Promise.all([openChats(personas), deletedRowMaker(personas), peopleOfChats()]);
    const chats = ids.flatMap(id => live.get(id) ?? deleted.get(id) ?? []);
    const ofOthers = chats.filter(people.isOfOthers);
    const answer: ChatsOfOthers = {
      count: ofOthers.length,
      people: [...new Set(ofOthers.flatMap(({ startedBy }) => people.nameOf(startedBy) ?? []))].sort(),
      onlyForOwners: chats.filter(chat => !people.mayDeleteForGood(chat)).length,
    };
    return NextResponse.json(answer);
  } catch (error) {
    if (error instanceof ChatListQueryError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}

export const POST = withWorkspaceRoute(POST_handler);
