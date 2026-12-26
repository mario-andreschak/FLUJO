import without from 'lodash/without';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { ChatListQuery } from '@/shared/types/chatPage';
import { useChatActions } from '../store/react';
import type { GroupBy, GroupShows } from './listEntries';

export type ListFilter = Omit<ChatListQuery, 'q'>;

const everything: ListFilter = {};

/** What the list shows: all chats, or what the person looks for. It stays while the column is closed. */
export function useListView() {
  const { showList } = useChatActions();
  const [filter, setFilter] = useState(everything);
  const [text, setText] = useState<string>();
  const [by, setBy] = useWorkspaceUiPreference<GroupBy>('flujo-ui:chat-list:group', 'day');

  const [openGroups, setOpenGroups] = useWorkspaceUiPreference<string[]>('flujo-ui:chat-list:open-groups', []);
  const [closedGroups, setClosedGroups] = useWorkspaceUiPreference<string[]>('flujo-ui:chat-list:closed-groups', []);

  const words = text?.trim() ?? '';
  /** What needs the person and comes into view, once, because a link from somewhere else led to it. */
  const [sought, setSought] = useState<'needs-you' | 'failed'>();
  const showEverything = () => {
    setFilter(everything);
    setText(undefined);
  };
  const showsOf = useCallback(
    (key: string): GroupShows => closedGroups.includes(key) ? 'none' : openGroups.includes(key) ? 'all' : 'first',
    [openGroups, closedGroups],
  );
  const showOfGroup = (key: string, shows: GroupShows) => {
    const put = (isIn: boolean) => (now: string[]) => [...without(now, key), ...(isIn ? [key] : [])];
    setOpenGroups(put(shows === 'all'));
    setClosedGroups(put(shows === 'none'));
  };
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
    showsOf,
    showOfGroup,
    sought,
    showNeedsYou(from: 'needs-you' | 'failed') {
      showEverything();
      showOfGroup('needs-you', 'all');
      setSought(from);
    },
    onFound: () => setSought(undefined),
    isWhole: Object.keys(query).length === 0,
    showEverything,
  };
}

export type ListView = ReturnType<typeof useListView>;
