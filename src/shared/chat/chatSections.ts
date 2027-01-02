/** How the chats stand together in the list. The server cuts its pages by these sections, and the page places changed rows in them. */
import { chatGroupOf, chatStateOf, chatTimeOf, sourceOf, type ChatGroup, type ChatListQuery, type ConversationListItem } from '@/shared/types/chatPage';

export const GROUPINGS = ['day', 'folder', 'agent', 'source', 'automation'] as const;
export type GroupBy = typeof GROUPINGS[number];

type GroupKind = ChatGroup | 'opened' | 'paused' | 'working-and-paused' | 'said' | 'today' | 'yesterday' | 'week' | 'month' | Exclude<GroupBy, 'day'>;

export interface ListGroup {
  /** Short, and the same for the server and the page. */
  key: string;
  kind: GroupKind;
  /** The folder, the agent, the automation or where the chats come from. Missing for chats that have none. */
  name?: string;
  /** A time in this month. */
  month?: number;
}

/** One heading of the list with the number of its chats, loaded or not. */
export interface ChatSection extends ListGroup {
  count: number;
  /** The time of its newest chat. */
  newest: number;
}

/** The days where the person is. A day is written like "2026-12-31". */
export interface Calendar {
  dayOf: (time: number) => string;
  startOf: (day: string) => number;
}

export interface Grouping {
  by: GroupBy;
  today: string;
  calendar: Calendar;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayAfter = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** The same group for everything that belongs to it, without asking the calendar for each chat. */
function dayGroups({ today, calendar: { dayOf, startOf } }: Grouping): (row: ConversationListItem) => ListGroup {
  const [fromToday, fromYesterday, fromWeek] = [0, -1, -6].map(days => startOf(dayAfter(today, days)));
  const days: ListGroup[] = [{ key: 'today', kind: 'today' }, { key: 'yesterday', kind: 'yesterday' }, { key: 'week', kind: 'week' }];
  const months: Array<{ from: number; to: number; group: ListGroup }> = [];
  const monthOf = (time: number) => {
    const key = dayOf(time).slice(0, 7);
    const from = startOf(`${key}-01`);
    const to = startOf(`${dayAfter(`${key}-01`, 31).slice(0, 7)}-01`);
    const month = { from, to, group: { key: `month ${key}`, kind: 'month', month: from + 14 * DAY_MS } as const };
    months.push(month);
    return month;
  };
  return row => {
    const time = chatTimeOf(row);
    if (time >= fromToday) return days[0];
    if (time >= fromYesterday) return days[1];
    if (time >= fromWeek) return days[2];
    return (months.find(({ from, to }) => time >= from && time < to) ?? monthOf(time)).group;
  };
}

/** A key that stays short however long the path of a folder is. */
function shortened(text: string): string {
  const mix = (seed: number) => {
    let hash = seed;
    for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
    return ((hash ^ (hash >>> 15)) >>> 0).toString(36);
  };
  return `${mix(0x811c9dc5)}${mix(0x6c62272e)}`;
}

function whoseOrSource(row: ConversationListItem): NonNullable<ChatListQuery['source']> {
  const source = sourceOf(row);
  return source === 'chat' && row.author ? row.author.isMe ? 'me' : 'others' : source;
}

function namedGroups(kind: Exclude<GroupBy, 'day'>): (row: ConversationListItem) => ListGroup {
  const keys = new Map<string, string>();
  return row => {
    const [id = '', name] = {
      folder: [row.folder?.path, row.folder?.name],
      agent: [row.agentName, row.agentName],
      source: [whoseOrSource(row), whoseOrSource(row)],
      automation: row.plannedExecutionId ? [row.plannedExecutionId, row.title] : [],
    }[kind];
    if (!keys.has(id)) keys.set(id, id ? `${kind} ${shortened(id)}` : kind);
    return { key: keys.get(id)!, kind, ...(name ? { name } : {}) };
  };
}

/**
 * The group a chat stands in. Where the runs of an automation stand together, its newest one stands among them, and above
 * only while it works. What an automation asked before it was switched off waits there quietly.
 */
export function chatGroupIn(by: GroupBy, row: ConversationListItem): ChatGroup {
  const group = chatGroupOf(row);
  if (by !== 'automation' || !row.plannedExecutionId || group === 'others' || group === 'working') return group;
  if (group === 'needs-you') return row.automation?.isQuiet ? 'others' : group;
  const state = chatStateOf(row);
  return state === 'working' || (state === 'paused' && row.waitingFor !== 'program') ? 'working' : 'others';
}

const onTop: Record<Exclude<ChatGroup, 'others'>, ListGroup> = {
  'needs-you': { key: 'needs-you', kind: 'needs-you' },
  working: { key: 'working', kind: 'working' },
  pinned: { key: 'pinned', kind: 'pinned' },
  automations: { key: 'automations', kind: 'automations' },
};
/** They stand in front of all others, however the list is grouped. All chats of these three come with the first answer. */
const WHOLE: ReadonlySet<string> = new Set([onTop['needs-you'].key, onTop.working.key, onTop.automations.key]);
export const comesWhole = ({ key }: Pick<ListGroup, 'key'>): boolean => WHOLE.has(key);

/** The heading each chat stands under. It remembers, so a chat that did not change is looked at once. */
export function createGroupOf(grouping: Grouping): (row: ConversationListItem) => ListGroup {
  const { by } = grouping;
  const otherGroup = by === 'day' ? dayGroups(grouping) : namedGroups(by);
  const known = new WeakMap<ConversationListItem, ListGroup>();
  return row => {
    const before = known.get(row);
    if (before) return before;
    const group = chatGroupIn(by, row);
    const own = group === 'others' ? otherGroup(row) : onTop[group];
    known.set(row, own);
    return own;
  };
}

type Placed = Pick<ListGroup, 'key' | 'kind' | 'name'> & { newest: number };
const rankOf = ({ key, kind, name }: Placed): number => {
  if (Object.hasOwn(onTop, key)) return Object.keys(onTop).indexOf(key);
  const isDay = ['today', 'yesterday', 'week', 'month'].includes(kind);
  if (kind === 'opened') return -1;
  return kind === 'said' ? 6 : name === undefined && !isDay ? 5 : 4;
};
/** What has the newest chat stands first; the chats that have no such name come last. */
export const compareSections = (left: Placed, right: Placed): number => rankOf(left) - rankOf(right) || right.newest - left.newest;

export interface ChatPlace {
  time: number;
  id: string;
}
export const placeOfChat = (row: ConversationListItem): ChatPlace => ({ time: chatTimeOf(row), id: row.id });
/** Within a section the newest chat stands first. */
export const isBehind = (row: ConversationListItem, { time, id }: ChatPlace): boolean => {
  const own = chatTimeOf(row);
  return own < time || (own === time && row.id > id);
};
const compareInSection = (left: ConversationListItem, right: ConversationListItem): number =>
  chatTimeOf(right) - chatTimeOf(left) || (left.id === right.id ? 0 : left.id < right.id ? -1 : 1);

export interface SectionsPage {
  /** So many chats in all. With none only the numbers are wanted. */
  limit: number;
  /** Goes on in this section, behind this chat of it when there is one, and then in the open ones below it. */
  section?: string;
  after?: ChatPlace;
  /** These sections, each with so many chats, whatever the limit is. */
  again?: ReadonlyMap<string, number>;
  /** Only their headings are seen. */
  closed?: ReadonlySet<string>;
}

/** How much of a section an answer has. */
export interface SectionRead {
  key: string;
  rows: number;
  /** The last of these chats. Everything in front of it is known, what stands behind it is still to come. Missing when nothing is. */
  end?: ChatPlace;
}

/** The headings of these chats with their numbers, and the rows of the sections that are asked for, one section behind the other. */
export function readSections(rows: readonly ConversationListItem[], grouping: Grouping, page: SectionsPage): {
  sections: ChatSection[]; read: SectionRead[]; rows: ConversationListItem[];
} {
  const groupOf = createGroupOf(grouping);
  const own = new Map<string, ConversationListItem[]>();
  for (const row of rows) {
    const group = groupOf(row);
    if (comesWhole(group)) continue;
    const section = own.get(group.key);
    if (section) section.push(row);
    else own.set(group.key, [row]);
  }
  for (const section of own.values()) section.sort(compareInSection);
  const sections = [...own.values()]
    .map(section => ({ ...groupOf(section[0]), count: section.length, newest: chatTimeOf(section[0]) }))
    .sort(compareSections);

  const read: SectionRead[] = [];
  const given: ConversationListItem[] = [];
  const give = (key: string, limit: number, after?: ChatPlace) => {
    const all = own.get(key)!;
    const rest = after ? all.filter(row => isBehind(row, after)) : all;
    const part = rest.slice(0, limit);
    given.push(...part);
    read.push({ key, rows: part.length, ...(part.length < rest.length ? { end: placeOfChat(part[part.length - 1]) } : {}) });
  };
  const first = page.section === undefined ? 0 : sections.findIndex(({ key }) => key === page.section);
  for (const { key } of first < 0 ? [] : sections.slice(first)) {
    const room = key !== page.section && page.closed?.has(key) ? 0 : page.limit - given.length;
    const count = page.again?.get(key) ?? room;
    if (count > 0) give(key, count, key === page.section ? page.after : undefined);
  }
  return { sections, read, rows: given };
}

export const SECTION_SETTINGS = ['by', 'zone', 'today', 'section', 'after', 'again', 'closed'] as const;

const fits = (value: unknown, shape: RegExp): value is string => typeof value === 'string' && shape.test(value);
const KEY = '[\\w -]+';
const KEYS = new RegExp(`^${KEY}(,${KEY})*$`);
const KEYS_WITH_NUMBERS = new RegExp(`^${KEY}:\\d+(,${KEY}:\\d+)*$`);

/** How an address asks for a list by its headings. Nothing when it does not. */
export function sectionsAskedFor(
  { by, zone, today, section, after, again, closed }: Partial<Record<typeof SECTION_SETTINGS[number], unknown>>,
  calendarIn: (zone: unknown) => Calendar,
  refuse: (setting: string) => never,
): Omit<SectionsPage, 'limit'> & { grouping?: Grouping } {
  if (by === undefined) return {};
  const calendar = calendarIn(zone);
  const [, time, id] = after === undefined ? [] : fits(after, /^-?\d+(\.\d+)? .+$/) ? /^(\S+) (.+)$/.exec(after)! : refuse('after');
  return {
    grouping: {
      by: GROUPINGS.find(known => known === by) ?? refuse('by'),
      today: today === undefined ? calendar.dayOf(Date.now()) : fits(today, /^\d{4}-\d\d-\d\d$/) && Number.isFinite(Date.parse(today)) ? today : refuse('today'),
      calendar,
    },
    ...(section === undefined ? {} : { section: fits(section, KEYS) ? section : refuse('section') }),
    ...(id === undefined ? {} : { after: { time: Number(time), id } }),
    ...(again === undefined ? {} : {
      again: new Map(fits(again, KEYS_WITH_NUMBERS) ? again.split(',').map(one => {
        const [key, count] = one.split(':');
        return [key, Number(count)] as const;
      }) : refuse('again')),
    }),
    ...(closed === undefined ? {} : { closed: new Set(fits(closed, KEYS) ? closed.split(',') : refuse('closed')) }),
  };
}
