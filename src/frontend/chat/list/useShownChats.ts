import { useMemo, useState } from 'react';
import { waitsForPerson } from '@/shared/chat/chatNews';
import { hasNoChatHere } from '@/shared/types/chatPage';
import { areChatsKnown, chatsWhereSaid } from '../store';
import { useChatStore } from '../store/react';
import { useStartOfToday } from '../store/timeWords';
import { chatsOf, createPlacing, entriesOf, foldedEntries, GROUPS_THAT_FOLD, heldEntries, isSameList } from './listEntries';
import type { ListView } from './listView';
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

  const placeOf = useMemo(() => createPlacing({
    by: view.by,
    startOfToday,
    hasTwoLines: row => doing.has(row.id) || said?.places.get(row.id)?.text !== undefined || hasTwoLines(row, worthSaying),
  }), [said, doing, view.by, startOfToday, worthSaying]);
  const all = useMemo(
    () => entriesOf({ order: list.order, foundIn, rows, by: view.by, placeOf }),
    [list.order, foundIn, rows, view.by, placeOf],
  );
  const isWhole = !Object.keys(list.query).length;
  const { showsOf } = view;
  const newest = useMemo(
    () => isWhole ? foldedEntries(all, showsOf, openedChat) : all,
    [all, isWhole, showsOf, openedChat],
  );
  const name = `${view.by} ${JSON.stringify(list.query)}`;
  const entries = useHeld(newest, { held, of: `${name} ${GROUPS_THAT_FOLD.map(showsOf)}`, hold: heldEntries, isSame: isSameList });
  const ids = useMemo(() => chatsHere(entries.flatMap(chatsOf)), [entries]);
  const known = useMemo(() => chatsHere([...list.order, ...foundIn]), [list.order, foundIn]);
  const more = list.more || said?.more;
  const read = list.order.length + (said?.places.size ?? 0);
  return { list, more, read, name, isWhole, held, entries, ids, known, showsOf, startOfToday, worthSaying };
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
