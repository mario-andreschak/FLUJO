import type { ChatPageApi } from '@/frontend/chat/api';
import type { ChatListAnswer, ChatListQuery, ChatPageWord, ConversationListItem } from '@/shared/types/chatPage';
import { detailOf, type Asking } from './asking';
import type { Core, LoadedList } from './core';
import { createNumberedCopy } from './numberedCopy';

const PAGE_SIZE = 60;

type ListWord = Extract<ChatPageWord, { type: 'list' }>['data'];

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  openedChat: () => string | undefined;
  onMoved: () => void;
  /** The list was read again and has these chats. What the page knew about others may be old. */
  onReadAgain: (known: ReadonlySet<string>) => void;
  /** Something happened in these chats. */
  onChanged: (chatIds: readonly string[]) => void;
}

function rowsOf(answer: ChatListAnswer): ConversationListItem[] {
  return [...answer.groups.needsYou, ...answer.groups.working, ...answer.rows];
}

const everything: ChatListQuery = {};

function keyOf(query: ChatListQuery): string {
  return JSON.stringify(Object.entries(query).filter(([, value]) => value !== undefined && value !== '').sort());
}

/**
 * The chat list, whole or with a search or filter. All lists share the same rows, so a list that was read once stays
 * right by the server's words and is there at once when it is shown again.
 */
export function createChatList({ api, asking, core, openedChat, onMoved, onReadAgain, onChanged }: Options) {
  const { server } = core;
  const lists = new Map<string, LoadedList>();
  const pages = new Map<string, Promise<void>>();
  let query = everything;
  let removed = new Set<string>();
  let readAt = 0;
  const oldRows = new Set<string>();

  const show = () => server.setList(lists.get(keyOf(query)) ?? { query, total: 0, loaded: false });

  const asManyAsShown = () => Math.max(PAGE_SIZE, core.state.getState().list.order.length);

  const trouble = (error?: unknown) => core.setProblem(
    'list',
    undefined,
    error ? { key: 'chat.page.listNotLoaded', detail: detailOf(error) } : undefined,
  );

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
        keep(of, answer);
        show();
        return;
      }
    })().catch(() => trouble()).finally(() => pages.delete(key));
    pages.set(key, page);
    return page;
  };

  const copy = createNumberedCopy<ListWord, ChatListAnswer>({
    asking,
    request: () => api.list({ limit: asManyAsShown() }),
    install(answer) {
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
      onChanged(word.rows.map(row => row.id));
    },
    onMoved,
    onFailed: trouble,
    onTrouble: trouble,
    isFinal: () => false,
  });

  return {
    copy,
    /** Shows the chats that fit. What the page knows shows at once, the rest when the server has answered. */
    showList(next: ChatListQuery) {
      query = next;
      show();
      if (!lists.get(keyOf(next))?.loaded && copy.position() !== undefined) void readPage();
    },
    async showMore() {
      if (lists.get(keyOf(query))?.cursor !== undefined) await readPage();
    },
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
