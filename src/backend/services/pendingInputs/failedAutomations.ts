import groupBy from 'lodash/groupBy';
import maxBy from 'lodash/maxBy';
import { openChats, rootOf, rowMaker } from '@/backend/execution/flow/conversationList';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import {
  chatNewsAt, chatStateOf, chatTimeOf, isInChatList, isUnread, matterOfEnd,
  type ChatMarks, type ConversationListItem, type Matter, type MatterOptions,
} from '@/shared/types/chatPage';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { shortTurn } from '@/utils/shortTurn';
import { loadItem } from '@/utils/storage/backend';

const hasFailed = (row: ConversationListItem) => chatStateOf(row) === 'failed';

/** The chats of automations in the list, by their automation. */
async function runsByAutomation(personas: boolean): Promise<Record<string, ConversationListItem[]>> {
  const [chats, marks] = await Promise.all([openChats(personas), loadConversationMarks()]);
  const rowOf = rowMaker(chats, marks);
  const rows: ConversationListItem[] = [];
  for (const id of chats.ids()) {
    if (!chats.get(id)?.plannedExecutionId) continue;
    await shortTurn();
    if (rootOf(chats, id) !== id) continue;
    const row = rowOf(id);
    if (isInChatList(row, {})) rows.push(row);
  }
  return groupBy(rows, row => row.plannedExecutionId);
}

/**
 * The automations that could not finish, as open matters for a linked machine, which has no list of the chats here: the
 * newest failure of each, until somebody has seen it, and as long as the automation has not run since.
 */
export async function failedAutomations(personas: boolean): Promise<Matter[]> {
  const [runs, automations] = await Promise.all([runsByAutomation(personas), loadItem<PlannedExecution[]>(StorageKey.PLANNED_EXECUTIONS, [])]);
  const known = new Set(automations.map(({ id }) => id));
  return Object.entries(runs).flatMap(([automation, rows]): Matter[] => {
    const failed = maxBy(rows.filter(hasFailed), chatNewsAt);
    if (!failed || !(isUnread(failed) || (known.has(automation) && failed === maxBy(rows, chatTimeOf)))) return [];
    const { id, title, lastError: error, recovery, seenAt } = failed;
    return [{
      id: matterOfEnd(id), kind: 'decision', source: 'automation', chat: id, title, text: error?.message ?? '', askedAt: chatNewsAt(failed),
      options: { error, recovery } satisfies MatterOptions['decision'], actions: ['retry', 'put-away'], ...(seenAt === undefined ? {} : { seenAt }),
    }];
  });
}

/** A linked machine shows only the newest failure of an automation. Whoever has seen that has seen the older ones too. */
export async function withOlderFailures(updates: Array<{ id: string; marks: ChatMarks }>, personas: boolean): Promise<Array<{ id: string; marks: ChatMarks }>> {
  const runs = Object.values(await runsByAutomation(personas));
  return updates.flatMap(update => {
    const { id, marks: { seenAt } } = update;
    const older = seenAt ? runs.find(rows => rows.some(row => row.id === id))?.filter(row =>
      row.id !== id && hasFailed(row) && isUnread(row) && chatNewsAt(row) <= seenAt) : undefined;
    return [update, ...(older ?? []).map(row => ({ id: row.id, marks: { seenAt } }))];
  });
}
