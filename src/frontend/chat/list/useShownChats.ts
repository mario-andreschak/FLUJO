import { useMemo, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { chatGroupOf, isInChatList, type ConversationListItem } from '@/shared/types/chatPage';
import { chatsWhereSaid } from '../store';
import { useChatStore } from '../store/react';
import { entriesOf, heldEntries, isSameList } from './listEntries';
import type { ListView } from './listView';
import { hasTwoLines, startOfDay, type WorthSaying } from './rowFacts';
import { useHeld } from './useHeld';

const LOOK_AT_THE_CLOCK_MS = 60_000;

function useStartOfToday(): number {
  const [today, setToday] = useState(() => startOfDay(Date.now()));
  useInterval(() => setToday(startOfDay(Date.now())), LOOK_AT_THE_CLOCK_MS);
  return today;
}

/** The chats of the list with their groups, as they are shown. While `held` no chat changes its place. */
export function useShownChats(view: ListView, held: boolean) {
  const list = useChatStore(state => state.list);
  const rows = useChatStore(state => state.rows);
  const doing = useChatStore(state => state.doing);
  const said = useChatStore(state => state.said);
  const foundIn = useMemo(() => chatsWhereSaid({ said, rows, list }), [said, rows, list]);
  const startOfToday = useStartOfToday();
  const folder = useMemo(() => {
    const folders = new Set<string>();
    for (const id of list.order) {
      const path = rows.get(id)?.folder?.path;
      if (path !== undefined) folders.add(path);
      if (folders.size > 1) return true;
    }
    return false;
  }, [list.order, rows]);
  const archived = list.query.view === 'all';
  const worthSaying = useMemo<WorthSaying>(
    () => ({ folder: folder && view.by !== 'folder', archived }),
    [folder, archived, view.by],
  );

  const newest = useMemo(() => entriesOf({
    order: list.order,
    foundIn,
    rows,
    by: view.by,
    startOfToday,
    hasTwoLines: row => doing.has(row.id) || said?.places.get(row.id)?.text !== undefined || hasTwoLines(row, worthSaying),
  }), [list.order, foundIn, said, rows, doing, view.by, startOfToday, worthSaying]);
  const name = `${view.by} ${JSON.stringify(list.query)}`;
  const entries = useHeld(newest, { held, of: name, hold: heldEntries, isSame: isSameList });
  const ids = useMemo(() => entries.map(entry => entry.id), [entries]);
  const more = list.more || said?.more;
  const read = list.order.length + (said?.places.size ?? 0);
  return { list, more, read, name, isWhole: !Object.keys(list.query).length, held, entries, ids, startOfToday, worthSaying };
}

export type ShownChats = ReturnType<typeof useShownChats>;

/** How many chats wait for the person, whatever the list shows now. */
export function useChatsThatNeedYou(): number {
  const rows = useChatStore(state => state.rows);
  return useMemo(() => {
    const needs = (row: ConversationListItem) => chatGroupOf(row) === 'needs-you' && isInChatList(row, {});
    return [...rows.values()].filter(needs).length;
  }, [rows]);
}
