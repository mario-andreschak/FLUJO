import isEqual from 'lodash/isEqual';
import type { ChatPageApi, ListPageQuery } from '@/frontend/chat/api';
import type { TranslationKey } from '@/frontend/i18n/messages';
import {
  addNewsMark,
  chatTimeOf,
  compareChats,
  hasNoChatHere,
  isInChatList,
  newsMarkOf,
  type ChatListAnswer,
  type ChatHelper,
  type ChatListQuery,
  type ChatNewsCount,
  type ChatPageWord,
  type ConversationListItem,
} from '@/shared/types/chatPage';
import { detailOf, isRefusal, statusOf, type Asking } from './asking';
import { ownTimeZone } from '@/utils/shared/timeZone';
import { stands, type Core, type LoadedList } from './core';
import type { DeviceStorage } from './deviceStorage';
import { NAMED_AT_MOST } from './firstList';
import { listGrouping, type ListGrouping } from './listGrouping';
import { createNumberedCopy } from './numberedCopy';
import { PAGE_SIZE } from './pageSize';
import { createSaid } from './said';
import { startOfToday } from './timeWords';

/** The server is asked for a search when the person stops typing for a moment. */
const TYPING_PAUSE_MS = 150;
/** Several changes that come together cost one reading of the numbers. */
const COUNT_PAUSE_MS = 300;

type ListWord = Extract<ChatPageWord, { type: 'list' }>['data'];

/** A list as somebody looks at it. */
interface ListOf {
  query: ChatListQuery;
  grouping: ListGrouping;
}

interface AnswerFor {
  of: ListOf;
  answer: ChatListAnswer;
  /** The section it goes on in. */
  section?: string;
}

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  device: Pick<DeviceStorage, 'readList' | 'putList'>;
  openedChat: () => string | undefined;
  onMoved: () => void;
  /** The list was read again and has these chats. What the page knew about others may be old. */
  onReadAgain: (known: ReadonlySet<string>) => void;
  /** Something happened in these chats. */
  onChanged: (chatIds: readonly string[]) => void;
}

function rowsOf(answer: ChatListAnswer): ConversationListItem[] {
  return [...answer.groups.needsYou, ...answer.groups.working, ...answer.groups.automations, ...answer.rows];
}

/** Of a section that is read to its end the chats are counted here. */
const hasNumbersOfServer = (list: LoadedList | undefined): boolean => list !== undefined && list.loaded
  && (list.outOf !== undefined || [...list.sections.keys()].some(key => !list.read.has(key) || list.read.get(key)!.end));

const everything: ChatListQuery = {};
/** The person has to sign in or unlock FLUJO first. */
const mayNotLook = new Set([401, 403, 423]);

function keyOf({ query, grouping: { by, today } }: ListOf): string {
  return JSON.stringify([by, today, ...Object.entries(query).filter(([, value]) => value !== undefined && value !== '').sort()]);
}

const asked = ({ query, grouping: { by, today } }: ListOf): ListPageQuery => ({ ...query, by, today, zone: ownTimeZone() });

function readOf(before: LoadedList | undefined, { answer, section: goesOnIn }: AnswerFor): LoadedList['read'] {
  const read = new Map(before?.read);
  for (const { key } of answer.sections ?? []) if (before?.loaded && !before.sections.has(key) && !read.has(key)) read.set(key, { rows: 0 });
  let first = 0;
  for (const { key, rows, isUnfinished } of answer.read ?? []) {
    const known = read.get(key);
    const end = isUnfinished && answer.rows[first + rows - 1];
    const now = { rows: rows + (key === goesOnIn ? known?.rows ?? 0 : 0), ...(end ? { end } : {}) };
    if (!known || key === goesOnIn || (known.end && now.rows > known.rows)) read.set(key, now);
    first += rows;
  }
  return read;
}

/**
 * The chat list, whole or with a search or filter. All lists share the same rows, so a list that was read once stays
 * right by the server's words and is there at once when it is shown again.
 */
export function createChatList({ api, asking, core, device, openedChat, onMoved, onReadAgain, onChanged }: Options) {
  const { server } = core;
  const lists = new Map<string, LoadedList>();
  const pages = new Map<string, Promise<void>>();
  let shown: ListOf = { query: everything, grouping: listGrouping('day', startOfToday()) };
  let closed: readonly string[] = [];
  let whole: number | undefined;
  let removed = new Set<string>();
  let readAt = 0;
  let isReading: true | undefined;
  let typing: ReturnType<typeof setTimeout> | undefined;
  let counting: ReturnType<typeof setTimeout> | undefined;
  /** The lists whose numbers may be another now. */
  const oldNumbers = new Set<string>();
  const oldRows = new Set<string>();
  const newsCopies = new Set<ReturnType<typeof createNumberedCopy<ListWord, ChatListAnswer>>>();

  const show = () => {
    const { query, grouping } = shown;
    const known = lists.get(keyOf(shown)) ?? { sections: new Map(), read: new Map(), total: 0, loaded: false };
    server.setList({ ...known, query, grouping, whole, closed, isReading });
  };

  const wholeList = (): ListOf => ({ query: everything, grouping: shown.grouping });

  /** The beginning of a list: as many chats as the first picture needs, and none of a section that is closed. */
  const beginning = (): ListPageQuery => ({ limit: PAGE_SIZE, ...(closed.length ? { closed: closed.slice(-NAMED_AT_MOST).join(',') } : {}) });

  const readAgain = async (of: ListOf): Promise<AnswerFor[]> => {
    const read = [...lists.get(keyOf(of))?.read ?? []].filter(([, { rows }]) => rows).slice(0, NAMED_AT_MOST);
    const again = read.map(([key, { rows }]) => `${key}:${Math.max(PAGE_SIZE, rows)}`).join(',');
    return [{ of, answer: await api.list({ ...asked(of), ...beginning(), ...(again ? { again } : {}) }) }];
  };

  /** The whole list, and the shown one when that is another. A no to the shown one does not hold up the whole one. */
  const readListsAgain = async () => {
    const other = keyOf(shown) === keyOf(wholeList()) ? [] : readAgain(shown).catch((error: unknown) => {
      if (isRefusal(error)) return [];
      throw error;
    });
    return (await Promise.all([readAgain(wholeList()), other])).flat();
  };

  /** What the last visit showed first stands there until the server has answered. */
  const showLastVisit = () => {
    const last = device.readList();
    if (!last) return;
    for (const row of last.rows) server.setRow(row.id, row);
    const { by = 'day', today = shown.grouping.today, sections = [] } = last.grouped ?? {};
    const grouping = { ...shown.grouping, by, today };
    lists.set(keyOf({ query: everything, grouping }), {
      query: everything, grouping: shown.grouping, sections: new Map(sections.map(section => [section.key, section])), read: new Map(), total: last.total, loaded: false,
    });
    show();
    core.publish();
  };

  const forgetLastVisit = () => {
    device.putList(undefined);
    if (copy.position() !== undefined) return;
    for (const id of server.rowIds()) server.setRow(id, undefined);
    lists.clear();
    show();
  };

  const trouble = (error?: unknown) => {
    if (mayNotLook.has(statusOf(error) ?? 0)) forgetLastVisit();
    core.setProblem(
      'list',
      undefined,
      error ? { key: 'chat.page.listNotLoaded', detail: detailOf(error) } : undefined,
    );
  };

  const keep = (given: AnswerFor) => {
    const { of, answer } = given;
    const before = lists.get(keyOf(of));
    if (isEqual(of.query, everything)) whole = answer.total;
    lists.set(keyOf(of), {
      query: before?.query ?? of.query,
      grouping: of.grouping,
      sections: new Map(answer.sections?.map(section => [section.key, section])),
      read: readOf(before, given),
      total: answer.total,
      ...(answer.outOf === undefined ? {} : { outOf: answer.outOf }),
      loaded: true,
    });
  };

  /** The numbers of the headings, which the words of the server do not say: a chat may have left a part of the list that is not loaded. */
  const countAgain = () => {
    const areOld = () => oldNumbers.has(keyOf(shown)) && hasNumbersOfServer(lists.get(keyOf(shown)));
    if (counting !== undefined || !areOld()) return;
    counting = setTimeout(() => {
      counting = undefined;
      if (!areOld()) return;
      const of = shown;
      const key = keyOf(of);
      oldNumbers.delete(key);
      const before = copy.reads();
      asking.until(() => api.list({ ...asked(of), limit: 0 }), { isFinal: error => isRefusal(error) || keyOf(shown) !== key }).then(answer => {
        if (before !== copy.reads()) return;
        if (answer.version < (copy.position() ?? 0)) oldNumbers.add(key);
        else {
          keep({ of, answer });
          show();
        }
        countAgain();
      }, () => undefined);
    }, COUNT_PAUSE_MS);
  };

  const readPage = (section?: string, limit = PAGE_SIZE): Promise<void> => {
    const of = shown;
    const key = keyOf(of);
    const underWay = pages.get(key);
    if (underWay) return underWay;
    const page = (async () => {
      for (;;) {
        const before = copy.reads();
        const end = section === undefined ? undefined : lists.get(key)?.read.get(section)?.end;
        const answer = await asking.until(
          () => api.list({ ...asked(of), ...beginning(), limit, section, after: end && `${chatTimeOf(end)} ${end.id}` }),
          { isFinal: () => keyOf(shown) !== key, onTrouble: trouble },
        );
        if (before !== copy.reads()) {
          if (keyOf(shown) === key) continue;
          return;
        }
        const isNewer = answer.version >= (copy.position() ?? 0);
        for (const row of rowsOf(answer)) {
          if (!removed.has(row.id) && (isNewer || !server.row(row.id))) server.setRow(row.id, row);
        }
        keep({ of, answer, section });
        show();
        return;
      }
    })().catch(() => trouble()).finally(() => pages.delete(key));
    pages.set(key, page);
    return page;
  };

  /** The rows of helpers come only from here. The server itself tells the row of the opened chat. */
  const keepHelpers = (helpers: readonly ChatHelper[]) => {
    for (const { children, ...row } of helpers) {
      if (row.id !== openedChat() || !server.row(row.id)) server.setRow(row.id, row);
      keepHelpers(children);
    }
  };

  /** The helpers of a chat. Their rows are in the state then. */
  const readHelpers = async (chatId: string): Promise<ChatHelper[]> => {
    const helpers = await api.helpers(chatId);
    keepHelpers(helpers);
    onMoved();
    core.publish();
    return helpers;
  };

  /** The first open section in their order that is not read to its end. */
  const unreadSection = () =>
    [...core.state.getState().list.sections.values()].find(({ key, isRead }) => !isRead && !closed.includes(key))?.key;

  const readOn = async (section: string, isEnough: () => boolean) => {
    const key = keyOf(shown);
    const isRead = () => core.state.getState().list.sections.get(section)?.isRead !== false;
    while (keyOf(shown) === key && !isRead() && !isEnough()) {
      await readPage(section, Math.max(PAGE_SIZE, lists.get(key)?.read.get(section)?.rows ?? 0));
      core.publish();
    }
  };

  const readShown = () => {
    if (copy.position() === undefined) return;
    if (lists.get(keyOf(shown))?.loaded) countAgain();
    else void readPage();
    void said.read();
  };

  /** A row that came with something else than the list. */
  const offerRow = (row: ConversationListItem, version: number) => {
    if (server.row(row.id) && !oldRows.has(row.id) && version < (copy.position() ?? 0)) return;
    server.setRow(row.id, row);
    if (version < readAt) oldRows.add(row.id);
    else oldRows.delete(row.id);
  };

  const said = createSaid({ api, asking, core, onRow: row => offerRow(row, 0) });

  const copy = createNumberedCopy<ListWord, AnswerFor[]>({
    asking,
    request: readListsAgain,
    install(answers) {
      const oldestFirst = [...answers].sort((left, right) => left.answer.version - right.answer.version);
      const rows = new Map(oldestFirst.flatMap(({ answer }) => [...answer.archivedThatWait ?? [], ...rowsOf(answer)]).map(row => [row.id, row]));
      removed = new Set();
      lists.clear();
      oldNumbers.clear();
      readAt = oldestFirst[0].answer.version;
      isReading = oldestFirst.at(-1)!.answer.isReading;
      oldRows.clear();
      for (const id of server.rowIds()) {
        if (rows.has(id)) continue;
        if (id === openedChat() || said.has(id)) oldRows.add(id);
        else if (!server.row(id)?.parentConversationId) server.setRow(id, undefined);
      }
      for (const [id, row] of rows) server.setRow(id, row);
      answers.forEach(keep);
      show();
      clearTimeout(typing);
      if (!lists.has(keyOf(shown))) void readPage();
      void said.read();
      onReadAgain(new Set([...rows.values()].flatMap(row => [row.id, ...(row.versions?.map(version => version.chat) ?? [])])));
      return readAt;
    },
    apply(word) {
      const { query, grouping } = shown;
      const placeOf = (row: ConversationListItem) => isInChatList(row, query) ? grouping.groupOf(row).key : undefined;
      const isNumbered = (row: ConversationListItem) => {
        const before = oldRows.has(row.id) ? undefined : server.row(row.id);
        return row.parentConversationId ? true : before !== undefined && placeOf(before) === placeOf(row);
      };
      const areNumbersOld = word.removed.length > 0 || !word.rows.every(isNumbered);
      for (const key of lists.keys()) if (areNumbersOld || key !== keyOf(shown)) oldNumbers.add(key);
      for (const row of word.rows) {
        removed.delete(row.id);
        oldRows.delete(row.id);
        server.setRow(row.id, row);
      }
      for (const id of word.removed) {
        removed.add(id);
        const row = id === openedChat() ? server.row(id) : undefined;
        server.setRow(id, row && { ...row, deletedAt: row.deletedAt ?? Date.now() });
        if (row) core.setProblem('chat', id, { key: 'chat.page.chatNotHere' });
      }
      whole = word.total;
      for (const [key, list] of lists) if (isEqual(list.query, everything)) lists.set(key, { ...list, total: word.total });
      isReading = word.isReading;
      show();
      if (areNumbersOld) countAgain();
      onChanged(word.rows.map(row => row.id));
    },
    onMoved,
    onFailed: trouble,
    onTrouble: trouble,
    isFinal: () => false,
  });

  showLastVisit();

  return {
    copy,
    take(word: ListWord) {
      copy.take(word.from, word.version, word);
      for (const newsCopy of newsCopies) newsCopy.take(word.from, word.version, word);
    },
    goesOnFrom(version: number) {
      copy.goesOnFrom(version);
      for (const newsCopy of newsCopies) newsCopy.goesOnFrom(version);
    },
    reset() {
      copy.reset();
      for (const newsCopy of newsCopies) newsCopy.reset();
    },
    followNews(newsFrom: number, newsTo: number, onNews: (news: ChatNewsCount) => void): () => void {
      const window: ChatListQuery = { newsFrom, newsTo };
      let stopped = false;
      let ready = false;
      let marks = new Map<string, number>();
      let count: ChatNewsCount = { finished: 0, waiting: 0, failed: 0, unread: 0 };
      let lastShown: ChatNewsCount | undefined;
      let hadExtra = false;

      const markFor = (row: ConversationListItem | undefined): number =>
        row && !hasNoChatHere(row.id) && isInChatList(row, window) ? newsMarkOf(row) : 0;

      const putMark = (id: string, next: number): boolean => {
        const before = marks.get(id) ?? 0;
        if (before === next) return false;
        if (before) addNewsMark(count, before, -1);
        if (next) {
          addNewsMark(count, next, 1);
          marks.set(id, next);
        } else marks.delete(id);
        return true;
      };

      const tell = () => {
        if (stopped || !ready) return;
        const shown = { ...count };
        if (core.hasExtraNews()) {
          const { rows } = core.state.getState();
          for (const id of core.extraNewsIds()) {
            const row = rows.get(id);
            if (hasNoChatHere(id)) {
              if (row && isInChatList(row, window)) addNewsMark(shown, newsMarkOf(row), 1);
            } else {
              if (!row && !core.server.row(id)) continue;
              const before = marks.get(id) ?? 0;
              const next = markFor(row);
              if (before !== next) {
                if (before) addNewsMark(shown, before, -1);
                if (next) addNewsMark(shown, next, 1);
              }
            }
          }
        }
        if (lastShown
          && lastShown.finished === shown.finished
          && lastShown.waiting === shown.waiting
          && lastShown.failed === shown.failed
          && lastShown.unread === shown.unread) return;
        lastShown = shown;
        onNews(shown);
      };

      const newsCopy = createNumberedCopy<ListWord, ChatListAnswer>({
        asking,
        request: () => api.list({ newsFrom, newsTo, limit: 1 }),
        install(answer) {
          count = answer.news ? { ...answer.news } : { finished: 0, waiting: 0, failed: 0, unread: 0 };
          marks = new Map(Object.entries(answer.newsOf ?? {}));
          ready = true;
          hadExtra = core.hasExtraNews();
          tell();
          return answer.version;
        },
        apply(word) {
          let moved = false;
          for (const row of word.rows) if (putMark(row.id, markFor(row))) moved = true;
          for (const id of word.removed) if (putMark(id, 0)) moved = true;
          if (moved) tell();
        },
        onMoved: () => undefined,
        onFailed: () => undefined,
        isFinal: error => stopped || isRefusal(error),
      });
      newsCopies.add(newsCopy);
      const stopState = core.state.subscribe(() => {
        const hasExtra = core.hasExtraNews();
        if (!hadExtra && !hasExtra) return;
        hadExtra = hasExtra;
        tell();
      });
      void newsCopy.load();
      return () => {
        stopped = true;
        newsCopies.delete(newsCopy);
        stopState();
      };
    },
    keepForNextVisit() {
      const list = lists.get(keyOf(wholeList()));
      if (!list?.loaded) return;
      const rows = [...core.state.getState().rows.values()].filter(row => !hasNoChatHere(row.id) && stands(row, list));
      const { by, today } = list.grouping;
      device.putList({
        rows: rows.sort((left, right) => compareChats(left, right)).slice(0, PAGE_SIZE), total: list.total, grouped: { by, today, sections: [...list.sections.values()] },
      });
    },
    /** Shows the chats that fit. What the page knows shows at once, the rest when the server has answered. */
    showList(next: ChatListQuery, grouping = shown.grouping) {
      if (next !== shown.query) said.lookFor(next);
      shown = { query: next, grouping };
      show();
      clearTimeout(typing);
      if (next.q) typing = setTimeout(readShown, TYPING_PAUSE_MS);
      else readShown();
    },
    /** These sections are closed: nobody waits for their chats. */
    closeSections(keys: readonly string[]) {
      closed = keys;
      show();
    },
    /** Reads on in a section, or else in the first one that is not read to its end, and behind all of them what a search found. */
    showMore(section = unreadSection()) {
      const { list } = core.state.getState();
      if (section === undefined) return said.readOn();
      return readOn(section, () => core.state.getState().list.order.length > list.order.length);
    },
    /** Every section of the shown list, as soon as the server has named them. None when another list is shown by then. */
    everySection(): Promise<readonly string[]> {
      const of = shown;
      return new Promise(resolve => {
        const look = () => {
          const list = lists.get(keyOf(of));
          if (shown === of && !list?.loaded) return;
          stop();
          resolve(shown === of && list ? [...list.sections.keys()] : []);
        };
        const stop = core.state.subscribe(look);
        look();
      });
    },
    /** Every chat of the shown list, also those that are not loaded yet. Nothing when the server said no or another list is shown. */
    async everyChat(): Promise<readonly string[]> {
      const { query } = shown;
      const ids = await asking.until(() => api.chatIds(query), { isFinal: isRefusal, onTrouble: trouble }).catch(() => []);
      return query === shown.query ? ids : [];
    },
    readHelpers,
    /** Asks for the helpers of a chat until they come. Nothing when the server said no. */
    async helpersOf(chatId: string): Promise<ChatHelper[] | undefined> {
      const say = (key?: TranslationKey, error?: unknown) =>
        core.setProblem('helpers', chatId, key ? { key, detail: detailOf(error) } : undefined);
      try {
        const helpers = await asking.until(() => readHelpers(chatId), {
          isFinal: isRefusal,
          onTrouble: error => say(error ? 'chat.page.listNotLoaded' : undefined, error),
        });
        say();
        return helpers;
      } catch (error) {
        say('chat.page.helpersNotLoaded', error);
        return undefined;
      }
    },
    offerRow,
    /** The row is from before the list was read, and the list did not have this chat. */
    isRowOld: (chatId: string) => oldRows.has(chatId),
  };
}

export type ChatListCopy = ReturnType<typeof createChatList>;
