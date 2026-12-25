import { chatNewsAt } from '@/shared/types/chatPage';
import type { ChatStore } from './store';

/** Nobody needs to see again why these chats could not finish: they go to their date and keep their red mark. */
export function putAway({ getState, markChats, offerUndo }: ChatStore, ids: readonly string[]): void {
  const { rows } = getState();
  void markChats(ids, { seenAt: Math.max(...ids.map(id => chatNewsAt(rows.get(id)!))) });
  offerUndo({
    says: ({ tp }) => tp('chat.list.wasPutAway', ids.length),
    undo: () => void markChats(ids, { seenAt: null }),
  });
}
