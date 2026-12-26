import groupBy from 'lodash/groupBy';
import { chatNewsAt, machineInId } from '@/shared/types/chatPage';
import type { ChatStore } from '.';

/** Nobody needs to see again why these chats could not finish: they go to their date and keep their red mark. */
export function putAway({ getState, markChats, offerUndo }: ChatStore, ids: readonly string[]): void {
  const { rows } = getState();
  const byClock = Object.values(groupBy(ids, id => machineInId(id)));
  for (const chats of byClock) void markChats(chats, { seenAt: Math.max(...chats.map(id => chatNewsAt(rows.get(id)!))) });
  offerUndo({
    says: ({ tp }) => tp('chat.list.wasPutAway', ids.length),
    undo: () => void markChats(ids, { seenAt: null }),
  });
}
