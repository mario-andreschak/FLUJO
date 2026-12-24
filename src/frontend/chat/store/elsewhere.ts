import type { ChatWaitingFor, ConversationListItem, Matter, MatterOptions } from '@/shared/types/chatPage';

function waitingFor({ kind, options }: Matter): ChatWaitingFor {
  if (kind === 'task') return (options as MatterOptions['task'] | undefined)?.mode === 'approval' ? 'approval' : 'form';
  return kind === 'ticket' ? 'question' : kind;
}

/** The chats on linked machines that wait for the person, as rows of the list. More than that is not known of them here. */
export function rowsElsewhere(matters: Iterable<Matter>): Map<string, ConversationListItem> {
  const rows = new Map<string, ConversationListItem>();
  for (const matter of [...matters].sort((left, right) => left.askedAt - right.askedAt)) {
    const { chat: id, title, text, machine, askedAt } = matter;
    if (!machine || rows.has(id)) continue;
    rows.set(id, {
      id, title, flowId: null, createdAt: askedAt, updatedAt: askedAt,
      waitingFor: waitingFor(matter), waitingSince: askedAt, waitingText: text,
      machine: machine.name, elsewhere: machine,
    });
  }
  return rows;
}
