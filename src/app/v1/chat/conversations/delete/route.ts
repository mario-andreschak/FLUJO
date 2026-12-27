import partition from 'lodash/partition';
import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import {
  type Chats,
  ChatListQueryError,
  chatListQueryOf,
  deletedRowMaker,
  helpersBelow,
  isConversationId,
  openChats,
  withVersions,
} from '@/backend/execution/flow/conversationList';
import { idsOfList } from '@/backend/execution/flow/conversationSearch';
import { changeConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { peopleOfChats } from '@/backend/execution/flow/peopleOfChats';
import { emptyConversationTrash } from '@/backend/execution/flow/conversationTrash';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { positionsAfter } from '@/backend/execution/flow/positionsAfter';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';
import type { DeleteAnswer } from '@/shared/types/chatPage';

type KeptChat = DeleteAnswer['kept'][number];

const nothingDeleted = (kept: KeptChat[]) =>
  NextResponse.json({ error: kept[0].reason, code: kept[0].code, kept }, { status: 409 });

/** Deletes chats that are in the trash already, with their helpers. Those of other people stay, unless an owner of the workspace asks. */
async function deleteForGood(chats: Chats, asked: readonly string[]) {
  const { mayDeleteForGood } = await peopleOfChats();
  const [ids, ofOthers] = partition(withVersions(chats, asked), id => mayDeleteForGood(chats.get(id)!));
  const kept = ofOthers.map((id): KeptChat => ({ id, reason: 'Only an owner of this workspace can delete chats of other people for good.', code: 'chats-of-others' }));
  if (!ids.length && kept.length) return nothingDeleted(kept);
  const gone = new Set([...ids, ...helpersBelow(chats, ids)]);
  await emptyConversationTrash(summary => gone.has(summary.id));
  return NextResponse.json({ deleted: [...gone], kept, at: await positionsAfter([...gone]) });
}

/** The automations whose row these chats are. */
const rowsOfAutomations = (chats: Chats, ids: readonly string[]): string[] => ids.flatMap(id => {
  const automation = chats.get(id)?.plannedExecutionId;
  return automation && chats.runsOf(automation)?.newest === id ? [automation] : [];
});

/** Who deletes the answer of an automation does not want the one before it in its place. */
async function putAwayEarlierRuns(chats: Chats, automations: readonly string[]): Promise<void> {
  const archivedAt = Date.now();
  const updates = automations.flatMap(automation => {
    const id = chats.runsOf(automation)?.newest;
    return id && !chats.get(id)?.hasPerson ? [{ id, marks: { archivedAt } }] : [];
  });
  if (updates.length) await changeConversationMarks(updates);
}

/**
 * Deletes chats by their ids, or all chats of a list, and their helpers. An id that is no chat is left out. The list of
 * deleted chats is emptied for good, and `forGood` does the same with single chats of it.
 */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { ids, filter, forGood } = json.value as { ids?: unknown; filter?: unknown; forGood?: unknown };

  let chosen: string[];
  let unknown: unknown[] = [];
  if (Array.isArray(ids) && ids.some(isConversationId) && filter === undefined) {
    if (forGood === true) {
      const { chats } = await deletedRowMaker(personas);
      return deleteForGood(chats, ids.filter(isConversationId).filter(id => chats.get(id)));
    }
    [chosen, unknown] = partition(ids, isConversationId);
  } else {
    try {
      if (ids !== undefined) throw new ChatListQueryError('Give either the ids of chats or a filter.');
      const query = chatListQueryOf(filter);
      if (!query.view) throw new ChatListQueryError('Say which list the filter is meant for.');
      chosen = await idsOfList(query, personas, request.signal);
      if (query.view === 'deleted') return await deleteForGood((await deletedRowMaker(personas)).chats, chosen);
    } catch (error) {
      if (error instanceof ChatListQueryError) return NextResponse.json(refusalOf(error), { status: 400 });
      throw error;
    }
  }

  const chats = await openChats(personas);
  const hidden = chosen.filter(id => chats.isHidden(id));
  const automations = rowsOfAutomations(chats, chosen);
  const visible = withVersions(chats, chosen.filter(id => !chats.isHidden(id)));
  const result = await deleteConversations(visible, personas ? 'with-owner-rules' : 'never', 'helpers-too');
  await putAwayEarlierRuns(chats, automations);
  const kept: KeptChat[] = [
    ...unknown.map(id => ({ id: String(id), reason: 'This is not a chat.' })),
    ...hidden.map(id => ({ id, reason: 'This chat cannot be deleted from here.' })),
    ...[...result.kept].map(([id, { reason, code }]) => ({ id, reason, code })),
  ];
  if (result.deleted.size === 0 && kept.length > 0) return nothingDeleted(kept);
  return NextResponse.json({ deleted: [...result.deleted], kept, at: await positionsAfter([...result.deleted]) });
}

export const POST = withWorkspaceRoute(POST_handler);
