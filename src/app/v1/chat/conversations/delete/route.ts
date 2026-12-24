import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import {
  areConversationIds,
  ChatListQueryError,
  chatListQueryOf,
  chatsInList,
  helpersBelow,
  openChats,
} from '@/backend/execution/flow/conversationList';
import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { emptyConversationTrash } from '@/backend/execution/flow/conversationTrash';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { positionsAfter } from '@/backend/execution/flow/positionsAfter';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

/** Deletes chats by their ids, or all chats of a list, and their helpers. The list of deleted chats is emptied for good. */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { ids, filter } = json.value as { ids?: unknown; filter?: unknown };

  let chosen: string[];
  if (areConversationIds(ids) && ids.length > 0 && filter === undefined) {
    chosen = ids;
  } else {
    try {
      if (ids !== undefined) throw new ChatListQueryError('Give either the ids of chats or a filter.');
      const query = chatListQueryOf(filter);
      if (!query.view) throw new ChatListQueryError('Say which list the filter is meant for.');
      const { chats, rows } = await chatsInList(query, personas);
      chosen = rows.map(row => row.id);
      if (query.view === 'deleted') {
        const gone = new Set([...chosen, ...helpersBelow(chats, chosen)]);
        await emptyConversationTrash(summary => gone.has(summary.id));
        return NextResponse.json({ deleted: [...gone], kept: [], at: await positionsAfter([...gone], personas) });
      }
    } catch (error) {
      if (error instanceof ChatListQueryError) return NextResponse.json({ error: error.message }, { status: 400 });
      throw error;
    }
  }

  const chats = await openChats(personas);
  const hidden = chosen.filter(id => chats.isHidden(id));
  const result = await deleteConversations(
    chosen.filter(id => !chats.isHidden(id)), personas ? 'with-owner-rules' : 'never', 'helpers-too');
  const busy = [...result.kept.values()].find(({ error }) => error instanceof ConversationLogReadPressureError);
  if (busy) throw busy.error;
  const kept = [
    ...hidden.map(id => ({ id, reason: 'This chat cannot be deleted from here.' })),
    ...[...result.kept].map(([id, { reason }]) => ({ id, reason })),
  ];
  if (result.deleted.size === 0 && kept.length > 0) {
    return NextResponse.json({ error: kept[0].reason, kept }, { status: 409 });
  }
  return NextResponse.json({ deleted: [...result.deleted], kept, at: await positionsAfter([...result.deleted], personas) });
}

export const POST = withWorkspaceRoute(POST_handler);
