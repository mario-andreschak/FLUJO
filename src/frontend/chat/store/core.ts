import isEqual from 'lodash/isEqual';
import { createStore } from 'zustand/vanilla';
import {
  chatGroupOf,
  compareChats,
  isInChatList,
  type ChatListQuery,
  type ConversationListItem,
  type Matter,
} from '@/shared/types/chatPage';
import { chatGroupIn, comesWhole, isBehind, placeOfChat, type ChatSection } from '@/shared/chat/chatSections';
import { rowsElsewhere } from '@/shared/chat/rowsElsewhere';
import { listGrouping, type ListGrouping } from './listGrouping';
import { findMessage } from './messagePages';
import {
  problemId,
  type ChatContent,
  type ChatDoing,
  type ChatPageState,
  type ChatProblem,
  type ProblemAbout,
} from './state';
import { startOfToday } from './timeWords';

/** How much of a section the server has given so far. */
interface ReadSection {
  rows: number;
  /** The last of these chats. Everything in front of it is known, what stands behind it is still to come. Missing when nothing is. */
  end?: ConversationListItem;
}

/** How much of a list the server has given so far. */
export interface LoadedList {
  query: ChatListQuery;
  grouping: ListGrouping;
  sections: ReadonlyMap<string, ChatSection>;
  read: ReadonlyMap<string, ReadSection>;
  total: number;
  outOf?: number;
  whole?: number;
  loaded: boolean;
  /** Of these sections nobody sees the chats. */
  closed?: readonly string[];
  isReading?: true;
}

/**
 * One change this person made, until the server's copy has it. It is never written into the copy: what the page shows
 * is the copy with these changes on top, in the order they were made.
 */
export interface OwnChange {
  chats: ReadonlySet<string>;
  row?: (row: ConversationListItem | undefined) => ConversationListItem | undefined;
  content?: (content: ChatContent | undefined) => ChatContent | undefined;
  matter?: (matter: Matter) => Matter | undefined;
  doing?: ChatDoing;
}

const emptyState: ChatPageState = {
  rows: new Map(),
  onTop: new Map(),
  list: { query: {}, order: [], needsYou: 0, working: 0, by: 'day', sections: new Map(), total: 0, more: false, loaded: false },
  chats: new Map(),
  doing: new Map(),
  matters: new Map(),
  mattersLoaded: false,
  drafts: new Map(),
  folders: new Map(),
  uploads: new Map(),
  unfolded: new Map(),
  problems: new Map(),
  undos: new Map(),
  work: new Map(),
  connected: false,
  keepsWatch: false,
};

type Rows = ReadonlyMap<string, ConversationListItem>;

/** Whether a chat stands in the part of the list that is known. Every chat of a section the server did not count came with its words. */
export function stands(row: ConversationListItem | undefined, { query, grouping, sections, read, loaded }: LoadedList): boolean {
  if (!row || !isInChatList(row, query)) return false;
  if (!loaded) return true;
  const group = grouping.groupOf(row);
  if (comesWhole(group)) return true;
  const own = read.get(group.key);
  return own ? !own.end || !isBehind(row, placeOfChat(own.end)) : !sections.has(group.key);
}

const compareIn = ({ grouping: { by } }: LoadedList) => {
  const groupOf = (row: ConversationListItem) => chatGroupIn(by, row);
  return (left: ConversationListItem, right: ConversationListItem) => compareChats(left, right, groupOf);
};

function placeIn(order: readonly string[], row: ConversationListItem, rows: Rows, compare: ReturnType<typeof compareIn>): number {
  let low = 0;
  let high = order.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compare(row, rows.get(order[middle])!) < 0) high = middle;
    else low = middle + 1;
  }
  return low;
}

function orderAgain(before: readonly string[], changed: ReadonlySet<string>, rows: Rows, list: LoadedList) {
  const order = before.filter(id => !changed.has(id));
  const compare = compareIn(list);
  for (const id of changed) {
    const row = rows.get(id);
    if (row && stands(row, list)) order.splice(placeIn(order, row, rows, compare), 0, id);
  }
  return isEqual(order, before) ? before : order;
}

function orderAll(before: readonly string[], rows: Rows, list: LoadedList) {
  const order = [...rows.values()].filter(row => stands(row, list)).sort(compareIn(list)).map(row => row.id);
  return isEqual(order, before) ? before : order;
}

/** A message stands in the pages or among the person's own messages, never in both. */
function withoutPlacedMessages(content: ChatContent): ChatContent {
  const outbox = content.outbox.filter(message => !findMessage(content.pages, message.clientId));
  return outbox.length === content.outbox.length ? content : { ...content, outbox };
}

/**
 * Once for each picture, and right behind it: what a change costs and what the picture costs are never one long piece of work.
 * A page nobody sees gets no pictures. Returns what takes the request back.
 */
function afterFrame(callback: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => { timer = setTimeout(callback); };
  if (globalThis.document?.visibilityState !== 'visible') {
    wait();
    return () => clearTimeout(timer);
  }
  const frame = requestAnimationFrame(wait);
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/** Holds the server's copies and the person's own changes, and publishes what the two give together. */
export function createCore() {
  const state = createStore<ChatPageState>(() => emptyState);
  const rows = new Map<string, ConversationListItem>();
  const contents = new Map<string, ChatContent>();
  let matters: ReadonlyMap<string, Matter> = new Map();
  let elsewhere: Rows = new Map();
  let list: LoadedList = { query: {}, grouping: listGrouping('day', startOfToday()), sections: new Map(), read: new Map(), total: 0, loaded: false };
  const ownChanges = new Set<OwnChange>();

  let changedRows = new Set<string>();
  let changedContents = new Set<string>();
  let mattersChanged = false;
  let doingChanged = false;
  let listChanged = false;
  let rangeChanged = false;
  let local: Partial<ChatPageState> = {};
  let cancelFrame: (() => void) | undefined;

  const changesOf = (chatId: string) => [...ownChanges].filter(change => change.chats.has(chatId));

  const shownRows = (before: Rows): Rows => {
    if (!changedRows.size) return before;
    const shown = new Map(before);
    let same = true;
    for (const id of changedRows) {
      const row = changesOf(id).reduce((value, change) => change.row ? change.row(value) : value, rows.get(id) ?? elsewhere.get(id));
      if (isEqual(row, before.get(id))) continue;
      same = false;
      if (row) shown.set(id, row);
      else shown.delete(id);
    }
    return same ? before : shown;
  };

  const shownOnTop = (before: ChatPageState, now: Rows): Rows => {
    if (now === before.rows) return before.onTop;
    const shown = new Map(before.onTop);
    for (const id of changedRows) {
      const row = now.get(id);
      if (row && chatGroupOf(row) !== 'others') shown.set(id, row);
      else shown.delete(id);
    }
    return shown;
  };

  const shownList = (before: ChatPageState, now: Rows) => {
    if (!listChanged && now === before.rows) return before.list;
    const order = rangeChanged
      ? orderAll(before.list.order, now, list)
      : orderAgain(before.list.order, changedRows, now, list);
    const groups = { 'needs-you': 0, working: 0 };
    for (const id of order) {
      const group = chatGroupIn(list.grouping.by, now.get(id)!);
      if (group !== 'needs-you' && group !== 'working') break;
      groups[group] += 1;
    }
    const sections = new Map([...list.sections].map(([key, section]) => {
      const read = list.read.get(key);
      return [key, { ...section, isRead: read !== undefined && !read.end }];
    }));
    const unread = list.loaded ? [...sections.values()].filter(({ isRead }) => !isRead) : [];
    const shown = {
      query: list.query,
      order,
      needsYou: groups['needs-you'],
      working: groups.working,
      by: list.grouping.by,
      sections,
      total: list.loaded && !unread.length ? order.length : list.total,
      ...(list.outOf === undefined ? {} : { outOf: list.outOf }),
      ...(list.whole === undefined ? {} : { whole: list.whole }),
      more: unread.some(({ key }) => !list.closed?.includes(key)),
      loaded: list.loaded,
      ...(list.isReading ? { isReading: list.isReading } : {}),
    };
    return isEqual(shown, before.list) ? before.list : shown;
  };

  const shownChats = (before: ChatPageState['chats']) => {
    if (!changedContents.size) return before;
    const shown = new Map(before);
    for (const id of changedContents) {
      const content = changesOf(id)
        .reduce((value, change) => change.content ? change.content(value) : value, contents.get(id));
      if (content) shown.set(id, withoutPlacedMessages(content));
      else shown.delete(id);
    }
    return shown;
  };

  const shownMatters = (before: ChatPageState['matters']) => {
    if (!mattersChanged) return before;
    const changing = [...ownChanges].flatMap(change => change.matter ?? []);
    if (!changing.length) return matters;
    return new Map([...matters].flatMap(([id, matter]) => {
      const shown = changing.reduce<Matter | undefined>((value, change) => value && change(value), matter);
      return shown ? [[id, shown] as const] : [];
    }));
  };

  const shownDoing = (before: ChatPageState['doing']) => !doingChanged ? before : new Map(
    [...ownChanges].flatMap(({ chats, doing }) => doing ? [...chats].map(id => [id, doing] as const) : []),
  );

  /** The rows of chats on other machines come from what waits there. */
  const lookElsewhere = (shown: ChatPageState['matters']) => {
    const before = elsewhere;
    elsewhere = rowsElsewhere(shown.values());
    for (const id of [...before.keys(), ...elsewhere.keys()]) changedRows.add(id);
  };

  /** Shows everything that changed since the last time, all at once. */
  const publish = () => {
    cancelFrame?.();
    cancelFrame = undefined;
    const before = state.getState();
    const open = shownMatters(before.matters);
    if (open !== before.matters) lookElsewhere(open);
    const now = shownRows(before.rows);
    const next: ChatPageState = {
      ...before,
      ...local,
      rows: now,
      onTop: shownOnTop(before, now),
      list: shownList(before, now),
      chats: shownChats(before.chats),
      doing: shownDoing(before.doing),
      matters: open,
    };
    changedRows = new Set();
    changedContents = new Set();
    mattersChanged = false;
    doingChanged = false;
    listChanged = false;
    rangeChanged = false;
    local = {};
    if (Object.entries(next).some(([key, value]) => before[key as keyof ChatPageState] !== value)) {
      state.setState(next, true);
    }
  };

  /** What the server says is shown with the next frame: many words, one repaint. */
  const publishSoon = () => {
    cancelFrame ??= afterFrame(publish);
  };

  const touch = (change: OwnChange) => {
    for (const id of change.chats) {
      if (change.row) changedRows.add(id);
      if (change.content) changedContents.add(id);
    }
    mattersChanged ||= change.matter !== undefined;
    doingChanged ||= change.doing !== undefined;
    publishSoon();
  };

  const setLocal = (patch: Partial<ChatPageState>) => {
    local = { ...local, ...patch };
    publishSoon();
  };

  return {
    state,
    publish,
    setLocal,
    openedChat: () => 'openedChat' in local ? local.openedChat : state.getState().openedChat,
    /** What the server said last, without the person's own changes. */
    server: {
      row: (id: string) => rows.get(id),
      rowIds: () => [...rows.keys()],
      content: (id: string) => contents.get(id),
      contentIds: () => [...contents.keys()],
      list: () => list,
      setRow(id: string, row: ConversationListItem | undefined) {
        if (row) rows.set(id, row);
        else rows.delete(id);
        changedRows.add(id);
        publishSoon();
      },
      setContent(id: string, content: ChatContent | undefined) {
        if (content) contents.set(id, content);
        else contents.delete(id);
        changedContents.add(id);
        publishSoon();
      },
      matters: () => matters,
      setMatters(next: ReadonlyMap<string, Matter>) {
        matters = next;
        mattersChanged = true;
        publishSoon();
      },
      setList(next: LoadedList) {
        rangeChanged ||= (['query', 'grouping', 'sections', 'read', 'loaded'] as const).some(key => next[key] !== list[key]);
        listChanged = true;
        list = next;
        publishSoon();
      },
    },
    addChange(change: OwnChange) {
      ownChanges.add(change);
      touch(change);
    },
    /** A change that is there now shows something else. */
    touchChange: touch,
    dropChange(change: OwnChange) {
      ownChanges.delete(change);
      touch(change);
    },
    hasExtraNews(): boolean {
      if (elsewhere.size > 0) return true;
      for (const change of ownChanges) if (change.row) return true;
      return false;
    },
    extraNewsIds(): Set<string> {
      const ids = new Set<string>(elsewhere.keys());
      for (const change of ownChanges) if (change.row) for (const id of change.chats) ids.add(id);
      return ids;
    },
    setProblem(about: ProblemAbout, id: string | undefined, problem: ChatProblem | undefined) {
      const key = problemId(about, id);
      const before = local.problems ?? state.getState().problems;
      if (isEqual(before.get(key), problem)) return;
      const problems = new Map(before);
      if (problem) problems.set(key, problem);
      else problems.delete(key);
      setLocal({ problems });
    },
  };
}

export type Core = ReturnType<typeof createCore>;
