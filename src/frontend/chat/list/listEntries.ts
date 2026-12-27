import groupBy from 'lodash/groupBy';
import partition from 'lodash/partition';
import isEqual from 'lodash/isEqual';
import sumBy from 'lodash/sumBy';
import { chatGroupOf, chatStateOf, chatTimeOf, sourceOf, troubleOf, type ChatListQuery, type ConversationListItem } from '@/shared/types/chatPage';
import { startOfDay } from '../store/timeWords';

export type GroupBy = 'day' | 'folder' | 'agent' | 'source';

type GroupKind = 'needs-you' | 'working' | 'paused' | 'working-and-paused' | 'pinned' | 'automations' | 'said' | 'today' | 'yesterday' | 'week' | 'month' | Exclude<GroupBy, 'day'>;

export interface ListGroup {
  key: string;
  kind: GroupKind;
  /** The folder, the agent or where the chats come from. Missing for chats that have none. */
  name?: string;
  /** A time in this month. */
  month?: number;
}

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
}

export const chatsOf = ({ id, runs, all }: Pick<ListEntry, 'id' | 'runs' | 'all'>): readonly string[] =>
  all === undefined ? runs ?? [id] : [];

type Rows = ReadonlyMap<string, ConversationListItem>;

const plainGroup = (kind: GroupKind): ListGroup => ({ key: kind, kind });
const working: ListGroup = { key: 'working', kind: 'working' };
const paused: ListGroup = { key: 'working', kind: 'paused' };
const workingAndPaused: ListGroup = { key: 'working', kind: 'working-and-paused' };
const needsYou = plainGroup('needs-you');
const pinned = plainGroup('pinned');
const automations = plainGroup('automations');
/** The groups that stand first however the list is grouped. */
const standing: ReadonlySet<ListGroup> = new Set([needsYou, working, paused, workingAndPaused, pinned, automations]);
const groupsOnTop = { 'needs-you': needsYou, working, pinned, automations };
const said = plainGroup('said');
const today = plainGroup('today');
const yesterday = plainGroup('yesterday');
const week = plainGroup('week');

function dayGroups(startOfToday: number): (row: ConversationListItem) => ListGroup {
  const startOfYesterday = startOfDay(startOfToday, 1);
  const startOfWeek = startOfDay(startOfToday, 6);
  const months = new Map<string, ListGroup>();
  return row => {
    const time = chatTimeOf(row);
    if (time >= startOfToday) return today;
    if (time >= startOfYesterday) return yesterday;
    if (time >= startOfWeek) return week;
    const date = new Date(time);
    const key = `month ${date.getFullYear()}-${date.getMonth()}`;
    if (!months.has(key)) months.set(key, { key, kind: 'month', month: time });
    return months.get(key)!;
  };
}

function whoseOrSource(row: ConversationListItem): NonNullable<ChatListQuery['source']> {
  const source = sourceOf(row);
  return source === 'chat' && row.author ? row.author.isMe ? 'me' : 'others' : source;
}

function namedGroups(kind: Exclude<GroupBy, 'day'>): (row: ConversationListItem) => ListGroup {
  const groups = new Map<string, ListGroup>();
  return row => {
    const [id, name] = {
      folder: [row.folder?.path, row.folder?.name],
      agent: [row.agentName, row.agentName],
      source: [whoseOrSource(row), whoseOrSource(row)],
    }[kind];
    const key = `${kind} ${id ?? ''}`;
    if (!groups.has(key)) groups.set(key, { key, kind, ...(name ? { name } : {}) });
    return groups.get(key)!;
  };
}

/**
 * Finds the place of one chat after the other. A chat that changes is another object, so of thousands of chats only the changed
 * ones are looked at again.
 */
export function createPlacing({ by, startOfToday, hasTwoLines }: {
  by: GroupBy;
  startOfToday: number;
  hasTwoLines: (row: ConversationListItem) => boolean;
}): (row: ConversationListItem) => ListEntry {
  const otherGroup = by === 'day' ? dayGroups(startOfToday) : namedGroups(by);
  const known = new WeakMap<ConversationListItem, ListEntry>();
  return row => {
    const before = known.get(row);
    if (before) return before;
    const group = chatGroupOf(row);
    const entry = {
      id: row.id, group: group === 'others' ? otherGroup(row) : groupsOnTop[group], twoLines: hasTwoLines(row), trouble: troubleOf(row),
    };
    known.set(row, entry);
    return entry;
  };
}

/** The chats in the order of the store, each with the group it stands in. Those that are found by what was said come last. */
export function entriesOf({ order, foundIn, rows, by, placeOf }: {
  order: readonly string[];
  foundIn: readonly string[];
  rows: Rows;
  by: GroupBy;
  placeOf: ReturnType<typeof createPlacing>;
}): ListEntry[] {
  const chats = order.map(id => placeOf(rows.get(id)!));
  const states = new Set(chats.filter(({ group }) => group === working).map(({ id }) => chatStateOf(rows.get(id)!)));
  const atWork = states.size > 1 ? workingAndPaused : states.has('paused') ? paused : working;
  const entries = byTrouble(chats.map(entry => entry.group === working && atWork !== working ? { ...entry, group: atWork } : entry));
  return [
    ...(by === 'day' ? entries : together(entries)),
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

const ROWS_AT_MOST: Readonly<Record<string, number>> = { [needsYou.key]: 5, [working.key]: 3, [automations.key]: 5 };

/** How much of a group the person wants to see: its first rows, all of them, or only its heading. */
export type GroupShows = 'first' | 'all' | 'none';

export const GROUPS_THAT_FOLD = Object.keys(ROWS_AT_MOST);
/** The line that shows the rest needs as much room as one row, so it stands only for more than one. */
const isWorthALine = (hidden: number) => hidden > 1;

export const canFold = (group: ListGroup, rows: number): boolean => isWorthALine(rows - (ROWS_AT_MOST[group.key] ?? Infinity));

/** The groups on top with their first rows only, except those the person opened or closed. The opened chat is always there. */
export function foldedEntries(entries: ListEntry[], shows: (group: string) => GroupShows, openedChat?: string): ListEntry[] {
  return Object.values(groupBy(entries, entry => entry.group.key)).flatMap(rows => {
    const [{ group }] = rows;
    const isClosed = shows(group.key) === 'none';
    if (!isClosed && (!canFold(group, rows.length) || shows(group.key) === 'all')) return rows;
    const atMost = isClosed ? 0 : ROWS_AT_MOST[group.key];
    const [first, rest] = [rows.slice(0, atMost), rows.slice(atMost)];
    const opened = rest.filter(row => openedChat !== undefined && chatsOf(row).includes(openedChat));
    if (!isClosed && !isWorthALine(rest.length - opened.length)) return rows;
    return [...first, ...opened, { id: `all ${group.key}`, group, twoLines: false, all: sumBy(rows, row => chatsOf(row).length) }];
  });
}

/** Groups in the order of their newest chat; the chats that have no such name come last. */
function together(entries: ListEntry[]): ListEntry[] {
  const groups = Object.values(groupBy(entries, entry => entry.group.key));
  return partition(groups, ([{ group }]) => group.name !== undefined || standing.has(group)).flat(2);
}

/** Whether every chat stands where it stood, under the same heading and as high. */
export function isSameList(before: readonly ListEntry[], after: readonly ListEntry[]): boolean {
  return before === after || (before.length === after.length && before.every((entry, place) => {
    const other = after[place];
    return entry === other || (entry.id === other.id && entry.group.key === other.group.key && entry.group.kind === other.group.kind
      && entry.twoLines === other.twoLines && entry.all === other.all && isEqual(entry.runs, other.runs));
  }));
}

/**
 * The list while the pointer is over it: every chat keeps its place, its group and its height. Only chats that stand
 * behind all of these come behind them, so that scrolling goes on.
 */
export function heldEntries(shown: readonly ListEntry[], next: readonly ListEntry[]): readonly ListEntry[] {
  if (!shown.length) return next;
  if (isSameList(shown, next)) return shown;
  const known = new Set(shown.map(entry => entry.id));
  const chats = new Set(shown.flatMap(chatsOf));
  const further = next.slice(next.findLastIndex(entry => known.has(entry.id)) + 1).filter(entry => !chatsOf(entry).some(id => chats.has(id)));
  return further.length ? [...shown, ...further] : shown;
}
