import groupBy from 'lodash/groupBy';
import isEqual from 'lodash/isEqual';
import sumBy from 'lodash/sumBy';
import { compareSections, type ListGroup } from '@/shared/chat/chatSections';
import { chatStateOf, chatTimeOf, troubleOf, type ConversationListItem } from '@/shared/types/chatPage';
import type { ChatList } from '../store/state';

export interface ListEntry {
  id: string;
  group: ListGroup;
  twoLines: boolean;
  /** One row for several chats with the same trouble, newest first. It opens to them. */
  runs?: readonly string[];
  /** The row that shows the rest of its group: so many chats there are in all. */
  all?: number;
  /** Chats with the same trouble are one row. */
  trouble?: string;
  /** The heading of its group, which opens and closes it, and whether all its chats are loaded. */
  heading?: 'whole' | 'goes on';
}

export const chatsOf = ({ id, runs, all, heading }: Pick<ListEntry, 'id' | 'runs' | 'all' | 'heading'>): readonly string[] =>
  all === undefined && !heading ? runs ?? [id] : [];

type Rows = ReadonlyMap<string, ConversationListItem>;

const working = 'working';
const paused: ListGroup = { key: working, kind: 'paused' };
const workingAndPaused: ListGroup = { key: working, kind: 'working-and-paused' };
const said: ListGroup = { key: 'said', kind: 'said' };
const opened: ListGroup = { key: 'opened', kind: 'opened' };

/**
 * Finds the place of one chat after the other. A chat that changes is another object, so of thousands of chats only the changed
 * ones are looked at again.
 */
export function createPlacing({ groupOf, hasTwoLines }: {
  groupOf: (row: ConversationListItem) => ListGroup;
  hasTwoLines: (row: ConversationListItem) => boolean;
}): (row: ConversationListItem) => ListEntry {
  const known = new WeakMap<ConversationListItem, ListEntry>();
  return row => {
    const before = known.get(row);
    if (before) return before;
    const entry = { id: row.id, group: groupOf(row), twoLines: hasTwoLines(row), trouble: troubleOf(row) };
    known.set(row, entry);
    return entry;
  };
}

/** The chats in the order of the store, each with the group it stands in. Those that are found by what was said come last. */
export function entriesOf({ beside, order, foundIn, rows, placeOf }: {
  /** The opened chat, when the filter hides it. */
  beside?: string;
  order: readonly string[];
  foundIn: readonly string[];
  rows: Rows;
  placeOf: ReturnType<typeof createPlacing>;
}): ListEntry[] {
  const chats = order.map(id => placeOf(rows.get(id)!));
  const states = new Set(chats.filter(({ group }) => group.key === working).map(({ id }) => chatStateOf(rows.get(id)!)));
  const atWork = states.size > 1 ? workingAndPaused : states.has('paused') ? paused : undefined;
  return [
    ...(beside === undefined ? [] : [{ ...placeOf(rows.get(beside)!), group: opened }]),
    ...byTrouble(chats.map(entry => atWork && entry.group.key === working ? { ...entry, group: atWork } : entry)),
    ...foundIn.map(id => ({ ...placeOf(rows.get(id)!), group: said })),
  ];
}

/** What failed again and again in the same way is one row, where the newest of it stands. */
function byTrouble(entries: ListEntry[]): ListEntry[] {
  const nameOf = ({ group, trouble }: ListEntry) => `runs ${group.key} ${trouble}`;
  const runs = groupBy(entries.filter(({ trouble }) => trouble !== undefined), nameOf);
  const others = new Set(Object.values(runs).flatMap(([, ...rest]) => rest));
  const several = new Map(Object.entries(runs).flatMap(([id, same]) => same.length > 1 ? [[same[0], { id, same }] as const] : []));
  return entries.filter(entry => !others.has(entry)).map(entry => {
    const run = several.get(entry);
    return run ? { ...entry, id: run.id, twoLines: true, runs: run.same.map(({ id }) => id) } : entry;
  });
}

const ROWS_AT_MOST: Readonly<Record<string, number>> = { 'needs-you': 5, [working]: 3, automations: 5 };

/** How much of a group the person wants to see: its first rows, all of them, or only its heading. */
export type GroupShows = 'first' | 'all' | 'none';

/** What needs the person, what works and the opened chat are never only a heading. */
export const canClose = ({ key }: Pick<ListGroup, 'key'>): boolean => !['needs-you', working, opened.key].includes(key);
/** The line that shows the rest needs as much room as one row, so it stands only for more than one. */
const isWorthALine = (hidden: number) => hidden > 1;

export const canFold = (group: ListGroup, rows: number): boolean => isWorthALine(rows - (ROWS_AT_MOST[group.key] ?? Infinity));

interface Shown {
  rows: Rows;
  sections: ChatList['sections'];
  shows: (group: string) => GroupShows;
  /** The opened chat is always there. */
  openedChat?: string;
  /** Neither a search nor a filter: then the groups on top show their first rows only. */
  isWhole: boolean;
}

function rowsOfGroup(group: ListGroup, own: ListEntry[], { shows, openedChat, isWhole }: Shown): ListEntry[] {
  const isOpened = (entry: ListEntry) => openedChat !== undefined && chatsOf(entry).includes(openedChat);
  if (canClose(group) && shows(group.key) === 'none') return own.filter(isOpened);
  if (!isWhole || !canFold(group, own.length) || shows(group.key) === 'all') return own;
  const [first, rest] = [own.slice(0, ROWS_AT_MOST[group.key]), own.slice(ROWS_AT_MOST[group.key])];
  const opened = rest.filter(isOpened);
  if (!isWorthALine(rest.length - opened.length)) return own;
  return [...first, ...opened, { id: `all ${group.key}`, group, twoLines: false, all: sumBy(own, entry => chatsOf(entry).length) }];
}

export const headingOf = (group: string): string => `heading ${group}`;

/**
 * The chats under their headings, also under those of which no chat is loaded. What has the newest chat stands first, and the
 * chats that have no such name come last.
 */
export function groupedEntries(entries: ListEntry[], shown: Shown): ListEntry[] {
  const own = groupBy(entries, entry => entry.group.key);
  const newestOf = ([entry]: ListEntry[]) => chatTimeOf(shown.rows.get(chatsOf(entry)[0])!);
  const groups = Object.values(own).map(rows => ({ group: rows[0].group, rows, newest: newestOf(rows) }));
  const unread = [...shown.sections.values()].filter(({ key, isRead }) => !isRead && !own[key]).map(section => ({ group: section, rows: [], newest: section.newest }));
  return [...groups, ...unread]
    .sort((left, right) => compareSections({ ...left.group, newest: left.newest }, { ...right.group, newest: right.newest }))
    .flatMap(({ group, rows }) => [
      ...(canClose(group) ? [{ id: headingOf(group.key), group, twoLines: false, heading: shown.sections.get(group.key)?.isRead === false ? 'goes on' as const : 'whole' as const }] : []),
      ...rowsOfGroup(group, rows, shown),
    ]);
}

/** How many chats stand under each heading. What is not loaded to its end was counted by the server. */
export function countsOf(entries: readonly ListEntry[], sections: ChatList['sections']): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { group, ...entry } of entries) counts.set(group.key, (counts.get(group.key) ?? 0) + chatsOf(entry).length);
  for (const { key, count, isRead } of sections.values()) if (!isRead) counts.set(key, Math.max(count, counts.get(key) ?? 0));
  return counts;
}

/** Whether every chat stands where it stood, under the same heading and as high. */
export function isSameList(before: readonly ListEntry[], after: readonly ListEntry[]): boolean {
  return before === after || (before.length === after.length && before.every((entry, place) => {
    const other = after[place];
    return entry === other || (entry.id === other.id && entry.group.key === other.group.key && entry.group.kind === other.group.kind
      && entry.heading === other.heading && entry.twoLines === other.twoLines && entry.all === other.all && isEqual(entry.runs, other.runs));
  }));
}

/**
 * The list while the pointer is over it: every chat keeps its place, its group and its height. New chats come behind all of
 * these, and the next ones of a group that was not loaded to its end behind those of it, so that scrolling goes on.
 */
export function heldEntries(shown: readonly ListEntry[], next: readonly ListEntry[]): readonly ListEntry[] {
  if (!shown.length) return next;
  if (isSameList(shown, next)) return shown;
  const known = new Set(shown.map(entry => entry.id));
  const chats = new Set(shown.flatMap(chatsOf));
  const newBehind = (entries: readonly ListEntry[]) => entries.slice(entries.findLastIndex(entry => known.has(entry.id)) + 1)
    .filter(entry => !known.has(entry.id) && !chatsOf(entry).some(id => chats.has(id)));
  const nextOf = groupBy(next, entry => entry.group.key);
  const further = new Map(shown.filter(({ heading }) => heading === 'goes on').map(({ group: { key } }) => [key, newBehind(nextOf[key] ?? [])]));
  const held = shown.flatMap((entry, place) => {
    const { key } = entry.group;
    return further.get(key)?.length && shown[place + 1]?.group.key !== key ? [entry, ...further.get(key)!] : entry;
  });
  const all = [...held, ...newBehind(next).filter(({ group }) => !further.has(group.key))];
  return all.length > shown.length ? all.map(entry => entry.heading ? nextOf[entry.group.key]?.find(({ id }) => id === entry.id) ?? entry : entry) : shown;
}
