import { useEffect, useRef } from 'react';
import { isInChatList, isUnread } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';
import type { ListLayout, PlacedRow } from './listLayout';
import type { ShownChats } from './useShownChats';

/**
 * The chat that was opened comes into view, once. Looking at it can move it to its date, so it is shown where it stands
 * after that. One that is further down than the list was read is read for.
 */
export function useOpenedInView({ openedChat, shown, layout, showRow }: {
  openedChat: string | undefined;
  shown: ShownChats;
  layout: ListLayout;
  showRow: (row: PlacedRow) => boolean;
}) {
  const { showMore } = useChatActions();
  const wasShown = useRef<string>(undefined);
  const { list, held, more, read } = shown;
  const isListed = useChatStore(({ rows }) => {
    const row = openedChat === undefined ? undefined : rows.get(openedChat);
    return row !== undefined && isInChatList(row, list.query) && (held || !isUnread(row));
  });

  useEffect(() => {
    if (openedChat === undefined) wasShown.current = undefined;
    if (!isListed || openedChat === undefined || wasShown.current === openedChat) return;
    const row = layout.byId.get(openedChat) ?? layout.rows.find(({ runs }) => runs?.includes(openedChat));
    if (row ? showRow(row) : !more) wasShown.current = openedChat;
    else if (!row) void showMore();
  }, [openedChat, isListed, layout, more, read, showRow, showMore]);
}
