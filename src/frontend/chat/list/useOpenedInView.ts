import { useEffect, useRef } from 'react';
import { isInChatList, isUnread } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';
import { rowOfChat, type ListLayout, type PlacedRow } from './listLayout';
import type { ShownChats } from './useShownChats';

/**
 * The chat that was opened comes into view, once. Looking at it can move it to its date: then the list goes along when it
 * moves, which is when the pointer has left the list. One that is further down than the list was read is read for.
 */
export function useOpenedInView({ openedChat, shown, layout, showRow, sawBefore }: {
  openedChat: string | undefined;
  shown: ShownChats;
  layout: ListLayout;
  showRow: (row: PlacedRow) => boolean;
  sawBefore: (chatId: string) => boolean;
}) {
  const { showMore } = useChatActions();
  const wasShown = useRef<{ chat: string; held: boolean }>(undefined);
  const { list, held, more, read } = shown;
  const isListed = useChatStore(({ rows }) => {
    const row = openedChat === undefined ? undefined : rows.get(openedChat);
    return row !== undefined && isInChatList(row, list.query) && (held || !isUnread(row));
  });

  useEffect(() => {
    if (openedChat === undefined) wasShown.current = undefined;
    if (!isListed || openedChat === undefined) return;
    const before = wasShown.current?.chat === openedChat ? wasShown.current : undefined;
    if (before && (held || !before.held)) return;
    const row = rowOfChat(layout, openedChat);
    const isDone = before && !sawBefore(openedChat) ? true : row ? showRow(row) : !more;
    if (isDone) wasShown.current = { chat: openedChat, held };
    else if (!row) void showMore();
  }, [openedChat, isListed, held, layout, more, read, showRow, sawBefore, showMore]);
}
