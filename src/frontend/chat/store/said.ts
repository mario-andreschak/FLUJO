import { isInChatList, type ChatListQuery, type ConversationListItem } from '@/shared/types/chatPage';
import type { ChatPageApi } from '@/frontend/chat/api';
import type { Asking } from './asking';
import type { Core } from './core';
import { PAGE_SIZE } from './pageSize';
import type { ChatPageState, SaidInChats, SaidPlace } from './state';

/** The server is asked again so long after an answer that did not have all chats yet. */
const LOOK_AGAIN_MS = 1_000;

interface Options {
  api: Pick<ChatPageApi, 'searchChats'>;
  asking: Asking;
  core: Core;
  /** The row came with the search and not with the list. */
  onRow: (row: ConversationListItem) => void;
}

/** The chats to show behind the list: those that fit the filters and do not stand in the list by their title. */
export function chatsWhereSaid({ said, rows, list }: Pick<ChatPageState, 'said' | 'rows' | 'list'>): string[] {
  if (!said?.places.size || list.more) return [];
  const inList = new Set(list.order);
  const { q: _words, ...filter } = said.query;
  return [...said.places.keys()].filter(id => {
    const row = rows.get(id);
    return row && !inList.has(id) && isInChatList(row, filter);
  });
}

/**
 * The chats in which somebody said the words of a search. The list itself only knows titles, so the server looks for
 * the words in everything that was said, while the list already stands there.
 */
export function createSaid({ api, asking, core, onRow }: Options) {
  let query: ChatListQuery = {};
  let said: SaidInChats | undefined;
  let cursor: string | undefined;
  let reading: { stop: AbortController; done: Promise<void> } | undefined;
  let later: ReturnType<typeof setTimeout> | undefined;

  const show = (next: SaidInChats | undefined) => {
    said = next;
    core.setLocal({ said });
  };

  const stop = () => {
    clearTimeout(later);
    reading?.stop.abort();
    reading = undefined;
  };

  const read = (from?: string): Promise<void> => {
    stop();
    const mine = new AbortController();
    const { signal } = mine;
    const { q, ...filter } = query;
    if (!q) return Promise.resolve();
    const limit = from === undefined ? Math.max(PAGE_SIZE, said?.places.size ?? 0) : PAGE_SIZE;
    const onTrouble = (error?: unknown) => {
      if (error) show({ query, places: said?.places ?? new Map(), more: said?.more ?? false, isReading: false, isRefused: true, unread: [] });
    };
    const done = asking.ask(() => api.searchChats({ ...filter, q, limit, cursor: from }), { signal, onTrouble })
      .then(answer => ({ ...answer, isRefused: false }), () => ({ hits: [], nextCursor: undefined, indexed: 1, unread: [], isRefused: true }))
      .then(({ hits, nextCursor, indexed = 1, unread = [], isRefused }) => {
        if (signal.aborted) return;
        reading = undefined;
        for (const { chat } of hits) onRow(chat);
        const found = hits.map(({ chat, hit }): [string, SaidPlace] =>
          [chat.id, hit ? { chat: hit.chat, message: hit.messageId, text: hit.text } : { chat: chat.id, text: chat.agentName }]);
        cursor = nextCursor;
        show({
          query,
          places: new Map([...(from === undefined ? [] : said?.places ?? []), ...found]),
          more: nextCursor !== undefined,
          isReading: indexed < 1,
          isRefused,
          unread,
        });
        if (indexed < 1) later = setTimeout(() => void read(), LOOK_AGAIN_MS);
      });
    reading = { stop: mine, done };
    return done;
  };

  const readOn = () => reading?.done ?? (cursor === undefined ? Promise.resolve() : read(cursor));

  return {
    /** Another search. What the last one found goes away. */
    lookFor(next: ChatListQuery) {
      stop();
      query = next;
      cursor = undefined;
      if (said) show(undefined);
    },
    read,
    readOn,
    async readAll() {
      const of = query;
      while (query === of && (reading || cursor !== undefined)) await readOn();
    },
    has: (chatId: string) => said?.places.has(chatId) ?? false,
  };
}
