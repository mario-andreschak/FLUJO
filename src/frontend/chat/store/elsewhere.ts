import type { ConversationListItem, Matter } from '@/shared/types/chatPage';

/** The chats on linked machines that wait for the person, as rows of the list. More than that is not known of them here. */
export function rowsElsewhere(matters: Iterable<Matter>): Map<string, ConversationListItem> {
  const rows = new Map<string, ConversationListItem>();
  for (const matter of [...matters].sort((left, right) => left.askedAt - right.askedAt)) {
    const { chat: id, kind, title, text, machine, askedAt } = matter;
    if (!machine || rows.has(id)) continue;
    rows.set(id, {
      id, title, flowId: null, createdAt: askedAt, updatedAt: askedAt,
      waitingFor: kind === 'task' || kind === 'ticket' ? 'question' : kind, waitingSince: askedAt, waitingText: text,
      machine: machine.name, elsewhere: machine,
    });
  }
  return rows;
}
