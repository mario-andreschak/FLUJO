import { useMemo } from 'react';
import { chatGroupOf, hasNoChatHere, isInChatList, type ConversationListItem } from '@/shared/types/chatPage';
import { chatsWhereSaid } from '../store';
import { useChatStore } from '../store/react';
import { useStartOfToday } from '../store/timeWords';
import { chatsOf, entriesOf, foldedEntries, heldEntries, isSameList, type ListEntry } from './listEntries';
import type { ListView } from './listView';
import { hasTwoLines, type WorthSaying } from './rowFacts';
import { useHeld } from './useHeld';

/** The chats of this machine: the others are changed where they are. */
const chatsHere = (entries: readonly ListEntry[]) => entries.flatMap(chatsOf).filter(id => !hasNoChatHere(id));

/** The chats of the list with their groups, as they are shown. While `held` no chat changes its place. */
export function useShownChats(view: ListView, held: boolean, openedChat?: string) {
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

  const all = useMemo(() => entriesOf({
    order: list.order,
    foundIn,
    rows,
    by: view.by,
    startOfToday,
    hasTwoLines: row => doing.has(row.id) || said?.places.get(row.id)?.text !== undefined || hasTwoLines(row, worthSaying),
  }), [list.order, foundIn, said, rows, doing, view.by, startOfToday, worthSaying]);
  const isWhole = !Object.keys(list.query).length;
  const { openGroups } = view;
  const newest = useMemo(
    () => isWhole ? foldedEntries(all, openGroups, openedChat) : all,
    [all, isWhole, openGroups, openedChat],
  );
  const name = `${view.by} ${JSON.stringify(list.query)}`;
  const entries = useHeld(newest, { held, of: `${name} ${openGroups}`, hold: heldEntries, isSame: isSameList });
  const ids = useMemo(() => chatsHere(entries), [entries]);
  const known = useMemo(() => chatsHere(all), [all]);
  const more = list.more || said?.more;
  const read = list.order.length + (said?.places.size ?? 0);
  return { list, more, read, name, isWhole, held, entries, ids, known, openGroups, startOfToday, worthSaying };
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
