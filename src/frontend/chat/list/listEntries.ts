import groupBy from 'lodash/groupBy';
import partition from 'lodash/partition';
import { chatGroupOf, chatTimeOf, sourceOf, type ConversationListItem } from '@/shared/types/chatPage';
import { startOfDay } from '../store/timeWords';

export type GroupBy = 'day' | 'folder' | 'agent' | 'source';

type GroupKind = 'needs-you' | 'working' | 'pinned' | 'said' | 'today' | 'yesterday' | 'week' | 'month' | Exclude<GroupBy, 'day'>;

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
}

type Rows = ReadonlyMap<string, ConversationListItem>;

const plainGroup = (kind: GroupKind): ListGroup => ({ key: kind, kind });
const standing = {
  'needs-you': plainGroup('needs-you'),
  working: plainGroup('working'),
  pinned: plainGroup('pinned'),
};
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

function namedGroups(kind: Exclude<GroupBy, 'day'>): (row: ConversationListItem) => ListGroup {
  const groups = new Map<string, ListGroup>();
  return row => {
    const [id, name] = {
      folder: [row.folder?.path, row.folder?.name],
      agent: [row.agentName, row.agentName],
      source: [sourceOf(row), sourceOf(row)],
    }[kind];
    const key = `${kind} ${id ?? ''}`;
    if (!groups.has(key)) groups.set(key, { key, kind, ...(name ? { name } : {}) });
    return groups.get(key)!;
  };
}

/** The chats in the order of the store, each with the group it stands in. Those that are found by what was said come last. */
export function entriesOf({ order, foundIn, rows, by, startOfToday, hasTwoLines }: {
  order: readonly string[];
  foundIn: readonly string[];
  rows: Rows;
  by: GroupBy;
  startOfToday: number;
  hasTwoLines: (row: ConversationListItem) => boolean;
}): ListEntry[] {
  const otherGroup = by === 'day' ? dayGroups(startOfToday) : namedGroups(by);
  const entries = order.map(id => {
    const row = rows.get(id)!;
    const group = chatGroupOf(row);
    return { id, group: group === 'others' ? otherGroup(row) : standing[group], twoLines: hasTwoLines(row) };
  });
  return [
    ...(by === 'day' ? entries : together(entries)),
    ...foundIn.map(id => ({ id, group: said, twoLines: hasTwoLines(rows.get(id)!) })),
  ];
}

/** Groups in the order of their newest chat; the chats that have no such name come last. */
function together(entries: ListEntry[]): ListEntry[] {
  const groups = Object.values(groupBy(entries, entry => entry.group.key));
  return partition(groups, ([{ group }]) => group.name !== undefined || group.kind in standing).flat(2);
}

/** Whether every chat stands where it stood, under the same heading and as high. */
export function isSameList(before: readonly ListEntry[], after: readonly ListEntry[]): boolean {
  return before === after || (before.length === after.length && before.every((entry, place) => {
    const other = after[place];
    return entry.id === other.id && entry.group.key === other.group.key && entry.twoLines === other.twoLines;
  }));
}

/**
 * The list while the pointer is over it: every chat keeps its place, its group and its height. Only chats that stand
 * behind all of these come behind them, so that scrolling goes on.
 */
export function heldEntries(shown: readonly ListEntry[], next: readonly ListEntry[]): readonly ListEntry[] {
  if (!shown.length) return next;
  const known = new Set(shown.map(entry => entry.id));
  const further = next.slice(next.findLastIndex(entry => known.has(entry.id)) + 1);
  return further.length ? [...shown, ...further] : shown;
}
