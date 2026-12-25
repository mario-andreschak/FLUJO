import { newsOf, type ChatNews } from '@/shared/chat/chatNews';
import { chatNewsAt, type ConversationListItem } from '@/shared/types/chatPage';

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
      if (chatNewsAt(row) <= (told.get(row.id) ?? from)) return [];
      const news = newsOf(row);
      if (!news) return [];
      told.set(row.id, news.at);
      return [news];
    });
  };
}
