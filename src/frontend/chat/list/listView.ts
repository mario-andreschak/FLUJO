import { useEffect, useMemo, useState } from 'react';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { ChatListQuery } from '@/shared/types/chatPage';
import { useChatActions } from '../store/react';
import type { GroupBy } from './listEntries';

export type ListFilter = Omit<ChatListQuery, 'q'>;

const everything: ListFilter = {};

/** What the list shows: all chats, or what the person looks for. It stays while the column is closed. */
export function useListView() {
  const { showList } = useChatActions();
  const [filter, setFilter] = useState(everything);
  const [text, setText] = useState<string>();
  const [by, setBy] = useWorkspaceUiPreference<GroupBy>('flujo-ui:chat-list:group', 'day');

  const words = text?.trim() ?? '';
  const query = useMemo<ChatListQuery>(() => {
    const chosen = Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== undefined));
    return words ? { view: 'all', ...chosen, q: words } : chosen;
  }, [filter, words]);
  useEffect(() => showList(query), [showList, query]);

  return {
    query,
    filter,
    setFilter,
    /** Missing while nobody searches. */
    text,
    setText,
    by,
    setBy,
    isWhole: Object.keys(query).length === 0,
    showEverything: () => {
      setFilter(everything);
      setText(undefined);
    },
  };
}

export type ListView = ReturnType<typeof useListView>;
