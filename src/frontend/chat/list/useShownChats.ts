import { useMemo, useState } from 'react';
import { waitsForPerson } from '@/shared/chat/chatNews';
import { fitsQuery, hasNoChatHere, isInChatList } from '@/shared/types/chatPage';
import { areChatsKnown, chatsWhereSaid } from '../store';
import { useChatStore } from '../store/react';
import { chatsOf, countsOf, createPlacing, entriesOf, groupedEntries, heldEntries, isSameList } from './listEntries';
import { isWholeList, type ListView } from './listView';
import { hasTwoLines, type WorthSaying } from './rowFacts';
import { useHeld } from './useHeld';

/** The chats of this machine: the others are changed where they are. */
const chatsHere = (chats: readonly string[]) => chats.filter(id => !hasNoChatHere(id));

/** The chats of the list with their groups, as they are shown. While `held` no chat changes its place. */
export function useShownChats(view: ListView, held: boolean, openedChat?: string) {
  const list = useChatStore(state => state.list);
  const rows = useChatStore(state => state.rows);
  const doing = useChatStore(state => state.doing);
  const said = useChatStore(state => state.said);
  const foundIn = useMemo(() => chatsWhereSaid({ said, rows, list }), [said, rows, list]);
  const { grouping, startOfToday, showsOf } = view;
  const { groupOf } = grouping;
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
    () => ({ folder: folder && view.by !== 'folder', archived, ...(view.showsWho ? { who: view.by } : {}) }),
    [folder, archived, view.by, view.showsWho],
  );

  const placeOf = useMemo(() => createPlacing({
    groupOf,
    hasTwoLines: row => doing.has(row.id) || said?.places.get(row.id)?.text !== undefined || hasTwoLines(row, worthSaying),
  }), [said, doing, groupOf, worthSaying]);
  /** In a closed group the opened chat is seen, also when no other one of it is loaded. */
  const order = useMemo(() => {
    const row = openedChat === undefined ? undefined : rows.get(openedChat);
    const isMissing = row && isInChatList(row, list.query) && !list.order.includes(row.id) && showsOf(groupOf(row).key) === 'none';
    return isMissing ? [...list.order, row.id] : list.order;
  }, [openedChat, rows, list.query, list.order, showsOf, groupOf]);
  const isWhole = isWholeList(list.query);
  /** A link leads to every chat, whatever the person filters by. */
  const beside = useMemo(() => {
    const row = openedChat === undefined ? undefined : rows.get(openedChat);
    const { q, view: part } = list.query;
    return row && !isWhole && q === undefined && part !== 'deleted' && fitsQuery(row, { view: 'all' }) && !isInChatList(row, list.query) ? row.id : undefined;
  }, [openedChat, rows, list.query, isWhole]);
  const all = useMemo(
    () => entriesOf({ beside, order, foundIn, rows, placeOf }),
    [beside, order, foundIn, rows, placeOf],
  );
  const { sections } = list;
  const newest = useMemo(
    () => groupedEntries(all, { rows, sections, shows: showsOf, openedChat, isWhole }),
    [all, rows, sections, isWhole, showsOf, openedChat],
  );
  const counts = useMemo(() => countsOf(all, sections), [all, sections]);
  const name = `${view.by} ${JSON.stringify(list.query)}`;
  const entries = useHeld(newest, { held, of: `${name} ${view.folds}`, hold: heldEntries, isSame: isSameList });
  const ids = useMemo(() => chatsHere(entries.flatMap(chatsOf)).filter(id => id !== beside), [entries, beside]);
  const known = useMemo(() => chatsHere([...list.order, ...foundIn]), [list.order, foundIn]);
  const more = list.more || said?.more;
  const read = list.order.length + (said?.places.size ?? 0);
  return { list, more, read, name, isWhole, held, entries, beside, counts, ids, known, showsOf, groupOf, startOfToday, worthSaying };
}

export type ShownChats = ReturnType<typeof useShownChats>;

/** Stays so while another list or a search is read. */
export function useWereChatsKnown(): boolean {
  const areKnown = useChatStore(areChatsKnown);
  const [wereKnown, setWereKnown] = useState(areKnown);
  if (areKnown && !wereKnown) setWereKnown(true);
  return wereKnown;
}

/** How many chats wait for the person, whatever the list shows now. None until the server has said it the first time. */
export function useChatsThatNeedYou(): number {
  const onTop = useChatStore(state => state.onTop);
  const wereKnown = useWereChatsKnown();
  return useMemo(() => wereKnown ? [...onTop.values()].filter(waitsForPerson).length : 0, [onTop, wereKnown]);
}
