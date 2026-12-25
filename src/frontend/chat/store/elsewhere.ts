import { askedBy } from '@/frontend/utils/waitingWords';
import { chatNameOf, type ConversationListItem, type Matter } from '@/shared/types/chatPage';

/**
 * The chats on linked machines that wait for the person, as rows of the list. More than that is not known of them here.
 * One where all is answered stays while its machine is away and does not have the answers yet.
 */
export function rowsElsewhere(matters: Iterable<Matter>): Map<string, ConversationListItem> {
  const rows = new Map<string, ConversationListItem>();
  const openFirst = [...matters].sort((left, right) =>
    Number(left.answeredAt !== undefined) - Number(right.answeredAt !== undefined) || left.askedAt - right.askedAt);
  for (const matter of openFirst) {
    const { chat: id, machine, askedAt, answeredAt } = matter;
    if (!machine || rows.has(id) || (answeredAt !== undefined && machine.knownAt === undefined)) continue;
    const row = { id, title: chatNameOf(matter), flowId: null, createdAt: askedAt, machine: machine.name };
    rows.set(id, answeredAt !== undefined ? { ...row, updatedAt: answeredAt, elsewhere: { ...machine, isAnswered: true } } : {
      ...row, updatedAt: askedAt, elsewhere: machine, waitingSince: askedAt, ...askedBy(matter),
    });
  }
  return rows;
}
