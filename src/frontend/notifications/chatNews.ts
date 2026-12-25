import { chatNewsAt, chatStateOf, isUnread, type ChatState, type ConversationListItem } from '@/shared/types/chatPage';

export interface ChatNews {
  chat: string;
  title: string;
  state: Extract<ChatState, 'needs-you' | 'done' | 'failed'>;
  asks?: Pick<ConversationListItem, 'waitingFor' | 'waitingText' | 'waitingAbout'>;
}

const PERSONAL = new Set<ConversationListItem['source']>([undefined, null, 'chat', 'meeting']);

function newsOf(row: ConversationListItem): ChatNews | undefined {
  const state = chatStateOf(row);
  if (row.parentConversationId || row.isMemoryUpkeep || state === 'working' || state === 'paused') return undefined;
  if (row.waitingFor === 'note' && row.waitingSince === chatNewsAt(row)) return undefined;
  if (state === 'done' && !PERSONAL.has(row.source)) return undefined;
  return { chat: row.id, title: row.title, state, asks: state === 'needs-you' ? row : undefined };
}

/**
 * Tells once about each chat that starts to wait for the person or is finished. What was so at the first look is
 * old. Only times of the server are compared, so its clock may differ from the one of this computer.
 */
export function createChatNews(): (rows: Iterable<ConversationListItem>) => ChatNews[] {
  const told = new Map<string, number>();
  let start: number | undefined;
  return (rows) => {
    const all = [...rows];
    if (start === undefined) {
      start = Math.max(0, ...all.map(chatNewsAt));
      return [];
    }
    const from = start;
    return all.flatMap((row) => {
      const at = chatNewsAt(row);
      if (at <= (told.get(row.id) ?? from) || !isUnread(row)) return [];
      const news = newsOf(row);
      if (!news) return [];
      told.set(row.id, at);
      return [news];
    });
  };
}
