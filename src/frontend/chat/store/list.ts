import type { ChatPageApi } from '@/frontend/chat/api';
import {
  compareChats,
  isInChatList,
  type ChatListAnswer,
  type ChatListQuery,
  type ChatPageWord,
  type ConversationListItem,
} from '@/shared/types/chatPage';
import { detailOf, statusOf, type Asking } from './asking';
import type { Core, LoadedList } from './core';
import type { DeviceStorage } from './deviceStorage';
import { createNumberedCopy } from './numberedCopy';

const PAGE_SIZE = 60;

type ListWord = Extract<ChatPageWord, { type: 'list' }>['data'];

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  device: Pick<DeviceStorage, 'readList' | 'putList'>;
  openedChat: () => string | undefined;
  onMoved: () => void;
  /** The list was read again and has these chats. What the page knew about others may be old. */
  onReadAgain: (known: ReadonlySet<string>) => void;
}

function rowsOf(answer: ChatListAnswer): ConversationListItem[] {
  return [...answer.groups.needsYou, ...answer.groups.working, ...answer.rows];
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
export function createChatList({ api, asking, core, device, openedChat, onMoved, onReadAgain }: Options) {
  const { server } = core;
  const lists = new Map<string, LoadedList>();
  const pages = new Map<string, Promise<void>>();
  let query = everything;
  let removed = new Set<string>();
  let readAt = 0;
  const oldRows = new Set<string>();
  let timesRead = 0;

  const show = () => server.setList(lists.get(keyOf(query)) ?? { query, total: 0, loaded: false });

  const asManyAsShown = () => Math.max(PAGE_SIZE, core.state.getState().list.order.length);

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

  const keep = (of: ChatListQuery, answer: ChatListAnswer) => {
    lists.set(keyOf(of), {
      query: lists.get(keyOf(of))?.query ?? of,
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
        const before = timesRead;
        const answer = await asking.until(
          () => api.list({ ...of, limit, cursor: lists.get(key)?.cursor }),
          { isFinal: () => keyOf(query) !== key, onTrouble: trouble },
        );
        if (before !== timesRead) {
          if (keyOf(query) === key) continue;
          return;
        }
        const isNewer = answer.version >= (copy.position() ?? 0);
        for (const row of rowsOf(answer)) {
          if (!removed.has(row.id) && (isNewer || !server.row(row.id))) server.setRow(row.id, row);
        }
        keep(of, answer);
        show();
        return;
      }
    })().catch(() => trouble()).finally(() => pages.delete(key));
    pages.set(key, page);
    return page;
  };

  const readOn = async (isEnough: () => boolean) => {
    const key = keyOf(query);
    while (keyOf(query) === key && lists.get(key)?.cursor !== undefined && !isEnough()) {
      await readPage(asManyAsShown());
      core.publish();
    }
  };

  const copy = createNumberedCopy<ListWord, ChatListAnswer>({
    asking,
    request: () => api.list({ limit: asManyAsShown() }),
    install(answer) {
      timesRead += 1;
      removed = new Set();
      lists.clear();
      const rows = rowsOf(answer);
      const known = new Set(rows.map(row => row.id));
      readAt = answer.version;
      oldRows.clear();
      for (const id of server.rowIds()) {
        if (known.has(id)) continue;
        if (id === openedChat()) oldRows.add(id);
        else server.setRow(id, undefined);
      }
      for (const row of rows) server.setRow(row.id, row);
      keep(everything, answer);
      show();
      if (keyOf(query) !== keyOf(everything)) void readPage(asManyAsShown());
      onReadAgain(known);
      return answer.version;
    },
    apply(word) {
      for (const row of word.rows) {
        removed.delete(row.id);
        oldRows.delete(row.id);
        server.setRow(row.id, row);
      }
      for (const id of word.removed) {
        removed.add(id);
        const row = server.row(id);
        server.setRow(id, row && id === openedChat() ? { ...row, deletedAt: row.deletedAt ?? Date.now() } : undefined);
      }
      const whole = lists.get(keyOf(everything));
      if (whole) lists.set(keyOf(everything), { ...whole, total: word.total });
      show();
    },
    onMoved,
    onFailed: trouble,
    onTrouble: trouble,
    isFinal: () => false,
  });

  showLastVisit();

  return {
    copy,
    keepForNextVisit() {
      const whole = lists.get(keyOf(everything));
      if (!whole?.loaded) return;
      const rows = [...core.state.getState().rows.values()].filter(row => isInChatList(row, everything));
      device.putList({ rows: rows.sort(compareChats).slice(0, PAGE_SIZE), total: whole.total });
    },
    /** Shows the chats that fit. What the page knows shows at once, the rest when the server has answered. */
    showList(next: ChatListQuery) {
      query = next;
      show();
      if (!lists.get(keyOf(next))?.loaded && copy.position() !== undefined) void readPage();
    },
    showMore() {
      const before = core.state.getState().list.order.length;
      return readOn(() => core.state.getState().list.order.length > before);
    },
    /** Shows the whole list, however long it is. */
    showAll: () => readOn(() => false),
    /** A row that came with something else than the list. */
    offerRow(row: ConversationListItem, version: number) {
      if (server.row(row.id) && !oldRows.has(row.id) && version < (copy.position() ?? 0)) return;
      server.setRow(row.id, row);
      if (version < readAt) oldRows.add(row.id);
      else oldRows.delete(row.id);
    },
    /** The row is from before the list was read, and the list did not have this chat. */
    isRowOld: (chatId: string) => oldRows.has(chatId),
  };
}

export type ChatListCopy = ReturnType<typeof createChatList>;
