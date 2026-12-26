import type { MemoryItem } from '@/shared/types/enduringAgent';

const CHAT = 'flujo://conversation/';

/** The chats a note comes from, the latest first. */
export function chatsOfNote({ sourceRefs }: Pick<MemoryItem, 'sourceRefs'>): string[] {
  const latestFirst = sourceRefs.toSorted((left, right) => (right.observedAt ?? 0) - (left.observedAt ?? 0));
  return [...new Set(latestFirst.flatMap(({ uri }) => (uri?.startsWith(CHAT) ? [uri.slice(CHAT.length)] : [])))];
}
