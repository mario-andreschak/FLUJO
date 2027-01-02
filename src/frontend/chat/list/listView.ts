import difference from 'lodash/difference';
import isEmpty from 'lodash/isEmpty';
import isUndefined from 'lodash/isUndefined';
import omitBy from 'lodash/omitBy';
import union from 'lodash/union';
import without from 'lodash/without';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useUiPreference, useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { GroupBy } from '@/shared/chat/chatSections';
import type { ChatListQuery } from '@/shared/types/chatPage';
import { CLOSED_GROUPS, GROUPED_BY } from '../store/firstList';
import { listGrouping } from '../store/listGrouping';
import { useChatActions } from '../store/react';
import { startOfDay, useStartOfToday } from '../store/timeWords';
import type { GroupShows } from './listEntries';

export const PERIODS = [1, 7, 30] as const;

export interface ListFilter extends Omit<ChatListQuery, 'q' | 'runs'> {
  /** So many days, today included: tomorrow they begin a day later. */
  days?: typeof PERIODS[number];
}

const everything: ListFilter = {};

/** Neither a search nor a filter. How the runs of automations stand in it is no filter. */
export const isWholeList = ({ runs: _runs, ...query }: ChatListQuery): boolean => Object.keys(query).length === 0;

const queryOf = ({ days, ...filter }: ListFilter, startOfToday: number): ChatListQuery =>
  ({ ...filter, ...(days ? { from: startOfDay(startOfToday, days - 1) } : {}) });

/** What the list shows: all chats, or what the person looks for. It stays while the column is closed. */
export function useListView() {
  const { showList, closeSections } = useChatActions();
  const [kept, setKept] = useWorkspaceUiPreference('flujo-ui:chat-list:filter', everything);
  /** What a link leads to, and the deleted chats: somebody has a look at them, and the next visit begins without them. */
  const [visited, setVisited] = useState<ListFilter>();
  const filter = visited ?? kept;
  const [text, setText] = useState<string>();
  const [by, setBy] = useWorkspaceUiPreference<GroupBy>(GROUPED_BY, 'day');
  const [showsWho, setShowsWho] = useUiPreference('flujo-ui:chat-list:who', false);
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
  const setFilter = (next: ListFilter) => {
    const chosen = omitBy(next, isUndefined);
    setVisited(chosen.view === 'deleted' ? chosen : undefined);
    if (chosen.view !== 'deleted') setKept(chosen);
  };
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
    const chosen: ChatListQuery = { ...queryOf(filter, startOfToday), ...(by === 'automation' ? { runs: 'all' } : {}) };
    return words ? { view: 'all', ...chosen, q: words } : chosen;
  }, [filter, startOfToday, by, words]);
  useEffect(() => closeSections(closed), [closeSections, closed]);
  useEffect(() => showList(query, grouping), [showList, query, grouping]);

  return {
    query,
    filter,
    setFilter,
    isFiltered: !isEmpty(filter),
    /** Shows other chats until the person takes that away or comes back another time. */
    visit: setVisited,
    /** Missing while nobody searches. */
    text,
    setText(next: string | undefined) {
      if (!next?.trim()) setClosedInSearch([]);
      setText(next);
    },
    by,
    setBy,
    showsWho,
    setShowsWho,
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
