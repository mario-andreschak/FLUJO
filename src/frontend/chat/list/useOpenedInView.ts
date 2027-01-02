import { useEffect, useRef } from 'react';
import { isInChatList, isUnread } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';
import { rowOfChat, type ListLayout, type PlacedRow } from './listLayout';
import type { ShownChats } from './useShownChats';

/**
 * The chat that was opened comes into view, once. Looking at it can move it to its date later: then the list stays where
 * it is. One that is further down in its group than the list was read is read for.
 */
export function useOpenedInView({ openedChat, shown, layout, showRow }: {
  openedChat: string | undefined;
  shown: ShownChats;
  layout: ListLayout;
  showRow: (row: PlacedRow) => boolean;
}) {
  const { showMore } = useChatActions();
  const wasShown = useRef<string>(undefined);
  const { list, held, read, beside, groupOf, showsOf } = shown;
  /** The heading it stands under, when it is a chat of this list. */
  const section = useChatStore(({ rows }) => {
    const row = openedChat === undefined ? undefined : rows.get(openedChat);
    if (row && row.id === beside) return 'opened';
    return row && isInChatList(row, list.query) && (held || !isUnread(row)) ? groupOf(row).key : undefined;
  });
  const isRead = section === undefined || showsOf(section) === 'none' || (list.loaded && list.sections.get(section)?.isRead !== false);

  useEffect(() => {
    if (openedChat === undefined) wasShown.current = undefined;
    if (section === undefined || openedChat === undefined || wasShown.current === openedChat) return;
    const row = rowOfChat(layout, openedChat);
    if (row ? showRow(row) : isRead) wasShown.current = openedChat;
    else if (!row) void showMore(section);
  }, [openedChat, section, isRead, layout, read, showRow, showMore]);
}
