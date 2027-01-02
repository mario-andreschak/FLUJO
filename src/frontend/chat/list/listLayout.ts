import minBy from 'lodash/minBy';
import type { ChatHelper } from '@/shared/types/chatPage';
import type { ListGroup } from '@/shared/chat/chatSections';
import { chatsOf, type ListEntry } from './listEntries';

/** How high the parts are, in pixels. The rows of a long list are placed without asking the browser. */
export interface ListHeights {
  heading: number;
  oneLine: number;
  twoLines: number;
  /** Of a row for several chats. */
  threeLines: number;
}

export interface PlacedRow extends Pick<ListEntry, 'id' | 'twoLines' | 'runs' | 'all' | 'heading'> {
  top: number;
  height: number;
  /** The number of the row in the whole list, from 0. */
  place: number;
  group: number;
  /** Set for the chat of a helper, which stands under its chat. */
  helper?: { parent: string; depth: number };
  /** Set for one of the chats with the same trouble: the row that was opened to them. */
  runOf?: string;
}

export interface PlacedGroup {
  group: ListGroup;
  top: number;
  height: number;
  /** The rows of this group, with the opened helpers and without its heading. */
  first: number;
  end: number;
  /** The chats of this group, without helpers. */
  chats: number;
  /** The rows of this group, without those that were opened under another one. */
  own: number;
}

export interface ListLayout {
  rows: readonly PlacedRow[];
  groups: readonly PlacedGroup[];
  byId: ReadonlyMap<string, PlacedRow>;
  height: number;
}

/** The opened chats with their helpers, or without while they are read for the first time. */
export type OpenHelpers = ReadonlyMap<string, readonly ChatHelper[] | undefined>;

/** While the pointer is over the list, the helpers that stand there stay. What the person opens or closes shows at once. */
export function heldHelpers(shown: OpenHelpers, next: OpenHelpers): OpenHelpers {
  return new Map([...next].map(([id, helpers]) => [id, shown.get(id) ?? helpers]));
}

export function layoutOf(
  entries: readonly ListEntry[], openHelpers: OpenHelpers, openRuns: ReadonlySet<string>, heights: ListHeights, needsYouIsNamed = false,
): ListLayout {
  const rows: PlacedRow[] = [];
  const groups: PlacedGroup[] = [];
  let top = 0;

  const place = (row: Omit<PlacedRow, 'top' | 'height' | 'place' | 'group'>) => {
    const height = row.heading ? heights.heading : row.runs ? heights.threeLines : row.twoLines ? heights.twoLines : heights.oneLine;
    rows.push({ ...row, top, height, place: rows.length, group: groups.length - 1 });
    top += height;
  };
  const placeHelpers = (helpers: readonly ChatHelper[], parent: string, depth: number) => {
    for (const helper of helpers) {
      place({ id: helper.id, twoLines: false, helper: { parent, depth } });
      placeHelpers(helper.children, helper.id, depth + 1);
    }
  };

  for (const { group, ...entry } of entries) {
    if (groups.at(-1)?.group.key !== group.key) {
      groups.push({ group, top, height: 0, first: rows.length, end: rows.length, chats: 0, own: 0 });
      if (!entry.heading && (group.key !== 'needs-you' || !needsYouIsNamed)) top += heights.heading;
    }
    place(entry);
    if (entry.heading) groups.at(-1)!.first = rows.length;
    placeHelpers(openHelpers.get(entry.id) ?? [], entry.id, 1);
    if (openRuns.has(entry.id)) for (const id of entry.runs ?? []) place({ id, twoLines: false, runOf: entry.id });
    const current = groups.at(-1)!;
    current.chats = entry.all ?? current.chats + chatsOf(entry).length;
    current.own += Number(!entry.heading);
    current.end = rows.length;
    current.height = top - current.top;
  }
  return { rows, groups, byId: new Map(rows.map(row => [row.id, row])), height: top };
}

/** The row that shows this chat: its own one, or the one for several chats. */
export const rowOfChat = ({ byId, rows }: ListLayout, chatId: string): PlacedRow | undefined =>
  byId.get(chatId) ?? rows.find(({ runs }) => runs?.includes(chatId));

function firstWhere(rows: readonly PlacedRow[], isBehind: (row: PlacedRow) => boolean): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (isBehind(rows[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The rows that touch the part of the list from `from` to `to`, and always the one that has the focus. */
export function rowsBetween(layout: ListLayout, from: number, to: number, always?: string): PlacedRow[] {
  const { rows, byId } = layout;
  const first = firstWhere(rows, row => row.top + row.height > from);
  const end = firstWhere(rows, row => row.top >= to);
  const between = rows.slice(first, end);
  const kept = always === undefined ? undefined : byId.get(always);
  if (!kept || (kept.place >= first && kept.place < end)) return between;
  return kept.place < first ? [kept, ...between] : [...between, kept];
}

/**
 * How far to scroll so that what a person looks at stands still: as little as keeps one of these rows at its place. A
 * row with another one before it does not count, because it may have gone somewhere else itself.
 */
export function shiftOf(before: ListLayout, after: ListLayout, from: number, to: number): number {
  const moves = rowsBetween(before, from, to).flatMap(row => {
    const now = after.byId.get(row.id);
    const isBehindTheSame = now && before.rows[row.place - 1]?.id === after.rows[now.place - 1]?.id;
    return isBehindTheSame ? now.top - row.top : [];
  });
  return minBy(moves, Math.abs) ?? 0;
}
