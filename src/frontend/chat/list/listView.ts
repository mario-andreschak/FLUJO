import union from 'lodash/union';
import without from 'lodash/without';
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

  const [openGroups, setOpenGroups] = useWorkspaceUiPreference<string[]>('flujo-ui:chat-list:open-groups', []);

  const words = text?.trim() ?? '';
  /** What needs the person and comes into view, once, because a link from somewhere else led to it. */
  const [sought, setSought] = useState<'needs-you' | 'failed'>();
  const showEverything = () => {
    setFilter(everything);
    setText(undefined);
  };
  const openGroup = (key: string, isOpen: boolean) => setOpenGroups(now => isOpen ? union(now, [key]) : without(now, key));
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
    /** The groups on top that show all their chats. */
    openGroups,
    openGroup,
    sought,
    showNeedsYou(from: 'needs-you' | 'failed') {
      showEverything();
      openGroup('needs-you', true);
      setSought(from);
    },
    onFound: () => setSought(undefined),
    isWhole: Object.keys(query).length === 0,
    showEverything,
  };
}

export type ListView = ReturnType<typeof useListView>;
