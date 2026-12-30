import type { ChatPageApi } from '@/frontend/chat/api';
import type { TranslationKey } from '@/frontend/i18n/messages';
import {
  addNewsMark,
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
import type { Core, LoadedList } from './core';
import type { DeviceStorage } from './deviceStorage';
import { createNumberedCopy } from './numberedCopy';
import { PAGE_SIZE } from './pageSize';
import { createSaid } from './said';

/** The server is asked for a search when the person stops typing for a moment. */
const TYPING_PAUSE_MS = 150;

type ListWord = Extract<ChatPageWord, { type: 'list' }>['data'];

interface AnswerFor {
  of: ChatListQuery;
  answer: ChatListAnswer;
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

const everything: ChatListQuery = {};
/** The person has to sign in or unlock FLUJO first. */
const mayNotLook = new Set([401, 403, 423]);

function keyOf(query: ChatListQuery): string {
  return JSON.stringify(Object.entries(query).filter(([, value]) => value !== undefined && value !== '').sort());
}

/**
 * The chat list, whole or with a search or filter. All lists share the same rows, so a list that was read once stays
 * right by the server's words and is there at once when it is shown again.
 */
export function createChatList({ api, asking, core, device, openedChat, onMoved, onReadAgain, onChanged }: Options) {
  const { server } = core;
  const lists = new Map<string, LoadedList>();
  const pages = new Map<string, Promise<void>>();
  let query = everything;
  let removed = new Set<string>();
  let readAt = 0;
  let isReading: true | undefined;
  let typing: ReturnType<typeof setTimeout> | undefined;
  const oldRows = new Set<string>();
  const newsCopies = new Set<ReturnType<typeof createNumberedCopy<ListWord, ChatListAnswer>>>();

  const show = () => server.setList({ ...lists.get(keyOf(query)) ?? { query, total: 0, loaded: false }, isReading });

  const asManyAsRead = (of: ChatListQuery) => Math.max(PAGE_SIZE, lists.get(keyOf(of))?.read ?? 0);

  const readAgain = async (of: ChatListQuery): Promise<AnswerFor[]> =>
    [{ of, answer: await api.list({ ...of, limit: asManyAsRead(of) }) }];

  /** The whole list, and the shown one when that is another. A no to the shown one does not hold up the whole one. */
  const readListsAgain = async () => {
    const shown = keyOf(query) === keyOf(everything) ? [] : readAgain(query).catch((error: unknown) => {
      if (isRefusal(error)) return [];
      throw error;
    });
    return (await Promise.all([readAgain(everything), shown])).flat();
  };

  /** What the last visit showed first stands there until the server has answered. */
  const showLastVisit = () => {
    const last = device.readList();
    if (!last) return;
    for (const row of last.rows) server.setRow(row.id, row);
    lists.set(keyOf(everything), { query: everything, total: last.total, loaded: false });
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

  const keep = ({ of, answer }: AnswerFor) => {
    const before = lists.get(keyOf(of));
    lists.set(keyOf(of), {
      query: before?.query ?? of,
      read: (before?.read ?? 0) + rowsOf(answer).length,
      total: answer.total,
      loaded: true,
      ...(answer.nextCursor === undefined ? {} : { cursor: answer.nextCursor, end: rowsOf(answer).at(-1) }),
    });
  };

  const readPage = (limit = PAGE_SIZE): Promise<void> => {
    const of = query;
    const key = keyOf(of);
    const underWay = pages.get(key);
    if (underWay) return underWay;
    const page = (async () => {
      for (;;) {
        const before = copy.reads();
        const answer = await asking.until(
          () => api.list({ ...of, limit, cursor: lists.get(key)?.cursor }),
          { isFinal: () => keyOf(query) !== key, onTrouble: trouble },
        );
        if (before !== copy.reads()) {
          if (keyOf(query) === key) continue;
          return;
        }
        const isNewer = answer.version >= (copy.position() ?? 0);
        for (const row of rowsOf(answer)) {
          if (!removed.has(row.id) && (isNewer || !server.row(row.id))) server.setRow(row.id, row);
        }
        keep({ of, answer });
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

  const readOn = async (isEnough: () => boolean) => {
    const key = keyOf(query);
    const isRead = () => lists.get(key)?.loaded && lists.get(key)?.cursor === undefined;
    while (keyOf(query) === key && !isRead() && !isEnough()) {
      await readPage(asManyAsRead(query));
      core.publish();
    }
  };

  const readShown = () => {
    if (copy.position() === undefined) return;
    if (!lists.get(keyOf(query))?.loaded) void readPage();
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
      if (!lists.has(keyOf(query))) void readPage();
      void said.read();
      onReadAgain(new Set([...rows.values()].flatMap(row => [row.id, ...(row.versions?.map(version => version.chat) ?? [])])));
      return readAt;
    },
    apply(word) {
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
      const whole = lists.get(keyOf(everything));
      if (whole) lists.set(keyOf(everything), { ...whole, total: word.total });
      isReading = word.isReading;
      show();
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
      queueMicrotask(() => {
        if (!stopped) void newsCopy.load();
      });
      return () => {
        stopped = true;
        newsCopies.delete(newsCopy);
        stopState();
      };
    },
    keepForNextVisit() {
      const whole = lists.get(keyOf(everything));
      if (!whole?.loaded) return;
      const rows = [...core.state.getState().rows.values()].filter(row => !hasNoChatHere(row.id) && isInChatList(row, everything));
      device.putList({ rows: rows.sort(compareChats).slice(0, PAGE_SIZE), total: whole.total });
    },
    /** Shows the chats that fit. What the page knows shows at once, the rest when the server has answered. */
    showList(next: ChatListQuery) {
      query = next;
      said.lookFor(next);
      show();
      clearTimeout(typing);
      if (next.q) typing = setTimeout(readShown, TYPING_PAUSE_MS);
      else readShown();
    },
    showMore() {
      const { list } = core.state.getState();
      if (!list.more) return said.readOn();
      return readOn(() => core.state.getState().list.order.length > list.order.length);
    },
    /** Shows the whole list, however long it is. */
    async showAll() {
      await readOn(() => false);
      await said.readAll();
      core.publish();
    },
    /** Every chat of the shown list, also those that are not loaded yet. Nothing when the server said no or another list is shown. */
    async everyChat(): Promise<readonly string[]> {
      const of = query;
      const ids = await asking.until(() => api.chatIds(of), { isFinal: isRefusal, onTrouble: trouble }).catch(() => []);
      return query === of ? ids : [];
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
