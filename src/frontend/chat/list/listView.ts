import difference from 'lodash/difference';
import union from 'lodash/union';
import without from 'lodash/without';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { GroupBy } from '@/shared/chat/chatSections';
import type { ChatListQuery } from '@/shared/types/chatPage';
import { CLOSED_GROUPS, GROUPED_BY } from '../store/firstList';
import { listGrouping } from '../store/listGrouping';
import { useChatActions } from '../store/react';
import { useStartOfToday } from '../store/timeWords';
import type { GroupShows } from './listEntries';

export type ListFilter = Omit<ChatListQuery, 'q' | 'runs'>;

const everything: ListFilter = {};

/** Neither a search nor a filter. How the runs of automations stand in it is no filter. */
export const isWholeList = ({ runs: _runs, ...query }: ChatListQuery): boolean => Object.keys(query).length === 0;

/** What the list shows: all chats, or what the person looks for. It stays while the column is closed. */
export function useListView() {
  const { showList, closeSections } = useChatActions();
  const [filter, setFilter] = useState(everything);
  const [text, setText] = useState<string>();
  const [by, setBy] = useWorkspaceUiPreference<GroupBy>(GROUPED_BY, 'day');
  const startOfToday = useStartOfToday();
  const grouping = useMemo(() => listGrouping(by, startOfToday), [by, startOfToday]);

  const [openGroups, setOpenGroups] = useWorkspaceUiPreference<string[]>('flujo-ui:chat-list:open-groups', []);
  const [closedGroups, setClosedGroups] = useWorkspaceUiPreference<string[]>(CLOSED_GROUPS, []);
  /** What a search found is seen, until the person closes it there. */
  const [closedInSearch, setClosedInSearch] = useState<string[]>([]);

  const words = text?.trim() ?? '';
  const isSearching = words !== '';
  const closed = isSearching ? closedInSearch : closedGroups;
  /** What needs the person and comes into view, once, because a link from somewhere else led to it. */
  const [sought, setSought] = useState<'needs-you' | 'failed'>();
  const showEverything = () => {
    setFilter(everything);
    setText(undefined);
  };
  const showsOf = useCallback(
    (key: string): GroupShows => closed.includes(key) ? 'none' : openGroups.includes(key) ? 'all' : 'first',
    [openGroups, closed],
  );
  const setClosed = isSearching ? setClosedInSearch : setClosedGroups;
  const showOfGroup = (key: string, shows: GroupShows) => {
    const put = (isIn: boolean) => (now: string[]) => [...without(now, key), ...(isIn ? [key] : [])];
    setOpenGroups(put(shows === 'all'));
    setClosed(put(shows === 'none'));
  };
  const query = useMemo<ChatListQuery>(() => {
    const chosen = Object.fromEntries(Object.entries({ ...filter, runs: by === 'automation' ? 'all' : undefined }).filter(([, value]) => value !== undefined));
    return words ? { view: 'all', ...chosen, q: words } : chosen;
  }, [filter, by, words]);
  useEffect(() => closeSections(closed), [closeSections, closed]);
  useEffect(() => showList(query, grouping), [showList, query, grouping]);

  return {
    query,
    filter,
    setFilter,
    /** Missing while nobody searches. */
    text,
    setText(next: string | undefined) {
      if (!next?.trim()) setClosedInSearch([]);
      setText(next);
    },
    by,
    setBy,
    grouping,
    startOfToday,
    showsOf,
    showOfGroup,
    closeGroups: (keys: readonly string[]) => setClosed(now => union(now, keys)),
    openGroups: (keys: readonly string[]) => setClosed(now => difference(now, keys)),
    /** Another one whenever a group was opened or closed. */
    folds: `${openGroups} ${closed}`,
    sought,
    showNeedsYou(from: 'needs-you' | 'failed') {
      showEverything();
      showOfGroup('needs-you', 'all');
      setSought(from);
    },
    onFound: () => setSought(undefined),
    isWhole: isWholeList(query),
    showEverything,
  };
}

export type ListView = ReturnType<typeof useListView>;
