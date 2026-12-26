import groupBy from 'lodash/groupBy';
import maxBy from 'lodash/maxBy';
import { conversationNow, openChats, rootOf, rowMaker, type Chats } from '@/backend/execution/flow/conversationList';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import {
  chatNewsAt, chatStateOf, chatTimeOf, fitsQuery, isInChatList, isUnread, matterOfEnd,
  type ChatMarks, type ConversationListItem, type Matter, type MatterOptions,
} from '@/shared/types/chatPage';
import { shortTurn } from '@/utils/shortTurn';

const hasFailed = (row: ConversationListItem) => chatStateOf(row) === 'failed';

function mayHaveFailed(chats: Chats, id: string): boolean {
  const { status, recovery } = conversationNow(chats.get(id)!);
  return status === 'error' || recovery?.classification === 'permanent_failure' || recovery?.manualActionRequired === true;
}

/** The runs of the automations that have a failed one, by their automation. */
async function runsByAutomation(personas: boolean): Promise<Record<string, ConversationListItem[]>> {
  const [chats, marks] = await Promise.all([openChats(personas), loadConversationMarks()]);
  const rowOf = rowMaker(chats, marks);
  const runs: Array<{ id: string; automation: string }> = [];
  const failing = new Set<string>();
  for (const id of chats.ids()) {
    await shortTurn();
    const automation = chats.get(id)?.plannedExecutionId;
    if (!automation) continue;
    runs.push({ id, automation });
    if (!failing.has(automation) && mayHaveFailed(chats, id)) failing.add(automation);
  }
  const rows: ConversationListItem[] = [];
  for (const { id, automation } of runs) {
    if (!failing.has(automation)) continue;
    await shortTurn();
    if (!chats.get(id) || rootOf(chats, id) !== id) continue;
    const row = rowOf(id);
    if (fitsQuery(row, {})) rows.push(row);
  }
  return groupBy(rows, row => row.plannedExecutionId);
}

/**
 * The automations that could not finish, as open matters for a linked machine, which has no list of the chats here: the
 * newest failure of each, until somebody has seen it, and as long as the automation has not run since.
 */
export async function failedAutomations(personas: boolean): Promise<Matter[]> {
  const { getSchedulerService } = await import('@/backend/services/scheduler');
  const [runs, automations] = await Promise.all([runsByAutomation(personas), getSchedulerService().listConfigs()]);
  const known = new Set(automations.map(({ id }) => id));
  return Object.entries(runs).flatMap(([automation, rows]): Matter[] => {
    const failed = maxBy(rows.filter(hasFailed), chatNewsAt);
    if (!failed || !isInChatList(failed, {}) || !(isUnread(failed) || (known.has(automation) && failed === maxBy(rows, chatTimeOf)))) return [];
    const { id, title, lastError: error, recovery, seenAt } = failed;
    return [{
      id: matterOfEnd(id), kind: 'decision', source: 'automation', chat: id, title, text: error?.message ?? '', askedAt: chatNewsAt(failed),
      options: { error, recovery } satisfies MatterOptions['decision'], actions: ['retry', 'put-away'], ...(seenAt === undefined ? {} : { seenAt }),
    }];
  });
}

/** A linked machine shows only the newest failure of an automation. Whoever has seen that has seen the older ones too, and whoever takes that back takes it back for all of them. */
export async function withOlderFailures(updates: Array<{ id: string; marks: ChatMarks }>, personas: boolean): Promise<Array<{ id: string; marks: ChatMarks }>> {
  const runs = Object.values(await runsByAutomation(personas));
  return updates.flatMap(update => {
    const { id, marks: { seenAt } } = update;
    if (seenAt === undefined) return [update];
    const rows = runs.find(run => run.some(row => row.id === id)) ?? [];
    const seenBefore = rows.find(row => row.id === id)?.seenAt;
    const older = rows.filter(row => row.id !== id && hasFailed(row)
      && (seenAt ? isUnread(row) && chatNewsAt(row) <= seenAt : row.seenAt === seenBefore));
    return [update, ...older.map(row => ({ id: row.id, marks: { seenAt } }))];
  });
}
