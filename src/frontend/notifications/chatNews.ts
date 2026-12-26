import { newsOf, type ChatNews } from '@/shared/chat/chatNews';
import { chatNewsAt, type ConversationListItem } from '@/shared/types/chatPage';

/**
 * Tells once about each chat that starts to wait for the person or is finished. What was so at the first look is
 * old. Only times of the server are compared, so its clock may differ from the one of this computer.
 */
export function createChatNews(): (rows: Iterable<ConversationListItem>) => ChatNews[] {
  const told = new Map<string, number>();
  /** What was told and nobody has looked at yet. */
  let open = new Set<string>();
  let start: number | undefined;
  return (rows) => {
    const all = [...rows];
    if (start === undefined) {
      start = Math.max(0, ...all.map(chatNewsAt));
      return [];
    }
    const from = start;
    const now = all.flatMap((row) => newsOf(row) ?? []);
    const fresh = now.filter(({ key, at }) => at > (told.get(key) ?? from));
    const untold = fresh.filter(({ key, once }) => !once || !open.has(key));
    fresh.forEach(({ key, at }) => told.set(key, at));
    open = new Set(now.flatMap(({ key }) => told.has(key) ? [key] : []));
    return untold;
  };
}
