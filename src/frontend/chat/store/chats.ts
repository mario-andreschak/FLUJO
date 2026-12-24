import type { ChatPageApi } from '@/frontend/chat/api';
import type { ChatSnapshot, MessagePage } from '@/shared/types/chatPage';
import { detailOf, isGone, isRefusal, type Asking } from './asking';
import { chatOfWord, contentOf, makesAnotherChat, seqOfWord, withWord, type ChatWord } from './chatWords';
import type { Core } from './core';
import type { ChatListCopy } from './list';
import type { MattersCopy } from './matters';
import type { SavedPlace, UnsentMessage } from './deviceStorage';
import { findMessage, joinBeside, joinPages, keepOnly, leaveEndOpen, PAGE_SIZE } from './messagePages';
import { createNumberedCopy, type NumberedCopy } from './numberedCopy';
import type { ReadingPlace } from './state';

/** Chats that stay in memory, so that going back is instant: ten, and more where the browser says it has the room. */
function chatsInMemory(): number {
  const gigabytes = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? 0;
  return Math.max(10, gigabytes * 5);
}

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  list: ChatListCopy;
  matters: MattersCopy;
  onMoved: () => void;
  /** The stream has to follow another chat. */
  onFollow: () => void;
  /** A message that would make this chat and that the server has not taken yet. */
  firstMessage: (chatId: string) => UnsentMessage | undefined;
  /** Reading places and unsent messages from before a reload are known, or this device does not say. */
  deviceIsRead: () => Promise<void>;
}

/** Hears every word of a chat once the page has it. Called without one when the chat has to be read again. */
export type ChatListener = (word?: ChatWord) => void;

/**
 * The opened chat, those shown beside it and the ones opened before. The words of the server are about the opened one.
 * Of another chat it says only that something happened in it, and whoever shows that chat reads it again.
 */
export function createChats({ api, asking, core, list, matters, onMoved, onFollow, firstMessage, deviceIsRead }: Options) {
  const { server } = core;
  const copies = new Map<string, NumberedCopy<ChatWord>>();
  const places = new Map<string, ReadingPlace>();
  const pageRequests = new Map<string, Promise<void>>();
  const listeners = new Map<string, Set<ChatListener>>();
  const forget = (chatId: string) => {
    copies.delete(chatId);
    server.setContent(chatId, undefined);
  };
  const forgetOldest = () => {
    for (const id of [...copies.keys()].slice(0, -chatsInMemory())) {
      if (id !== core.openedChat() && !listeners.has(id)) forget(id);
    }
  };
  const tell = (chatId: string, word?: ChatWord) => {
    for (const hear of [...listeners.get(chatId) ?? []]) hear(word);
  };
  const tellOthers = (chatIds: Iterable<string>) => {
    for (const id of chatIds) if (id !== core.openedChat()) tell(id);
  };

  const isNotThere = (chatId: string, error: unknown) => {
    if (firstMessage(chatId)) return;
    const row = server.row(chatId);
    if (row) server.setRow(chatId, { ...row, deletedAt: row.deletedAt ?? Date.now() });
    core.setProblem('chat', chatId, { key: 'chat.page.chatDeleted', detail: detailOf(error) });
  };

  const copyOf = (chatId: string): NumberedCopy<ChatWord> => {
    const known = copies.get(chatId);
    if (known) return known;
    const copy = createNumberedCopy<ChatWord, ChatSnapshot>({
      asking,
      request: () => api.openChat(chatId, { around: places.get(chatId)?.messageId, limit: PAGE_SIZE }),
      install(snapshot) {
        if (copies.get(chatId) === copy) {
          server.setContent(chatId, contentOf(snapshot, server.content(chatId)));
          list.offerRow(snapshot.row, snapshot.at.list);
          matters.offer(chatId, snapshot.matters, snapshot.at.matters);
          core.setProblem('chat', chatId, undefined);
          if (chatId === core.openedChat()) tell(chatId);
        }
        return snapshot.at.chat;
      },
      apply(word) {
        server.setContent(chatId, withWord(server.content(chatId)!, word));
        tell(chatId, word);
      },
      onMoved,
      onFailed: error => isNotThere(chatId, error),
      onTrouble: error => core.setProblem('chat', chatId, error
        ? { key: 'chat.page.chatNotLoadedYet', detail: detailOf(error) }
        : undefined),
      isFinal: isGone,
    });
    copies.set(chatId, copy);
    return copy;
  };

  const follow = async (chatId: string) => {
    await deviceIsRead();
    const first = firstMessage(chatId);
    if (core.openedChat() !== chatId || (first && !first.refused)) return;
    const copy = copyOf(chatId);
    if (copy.position() === undefined) await copy.load();
    if (core.openedChat() === chatId) onFollow();
  };

  const readPage = (chatId: string, query: { before?: string; after?: string; around?: string }) => {
    const name = JSON.stringify([chatId, query]);
    const underWay = pageRequests.get(name);
    if (underWay) return underWay;
    const read = async () => {
      for (let copy = copies.get(chatId); copy; copy = copies.get(chatId)) {
        const before = copy.reads();
        const answer = await asking.until(() => api.messages(chatId, { ...query, limit: PAGE_SIZE }), {
          isFinal: isRefusal,
          onTrouble: error => core.setProblem('messages', chatId, error
            ? { key: 'chat.page.messagesNotLoadedYet', detail: detailOf(error) }
            : undefined),
        });
        await copy.settled();
        if (copies.get(chatId) !== copy || copy.reads() !== before) continue;
        const content = server.content(chatId);
        if (!content) return;
        const joined = join(content.pages, query, answer);
        const newerCame = query.before === undefined && answer.seq < (content.unplacedSeq ?? 0);
        server.setContent(chatId, { ...content, pages: newerCame ? leaveEndOpen(joined) : joined });
        core.setProblem('messages', chatId, undefined);
        return;
      }
    };
    const request = read().catch(error => {
      core.setProblem('messages', chatId, { key: 'chat.page.messagesNotLoaded', detail: detailOf(error) });
    }).finally(() => pageRequests.delete(name));
    pageRequests.set(name, request);
    return request;
  };

  const listen = (chatId: string, hear: ChatListener): (() => void) => {
    listeners.set(chatId, new Set(listeners.get(chatId)).add(hear));
    return () => {
      const others = new Set(listeners.get(chatId));
      others.delete(hear);
      if (others.size) listeners.set(chatId, others);
      else listeners.delete(chatId);
      forgetOldest();
    };
  };

  return {
    copy: (chatId: string) => copies.get(chatId),
    open(chatId: string | undefined) {
      core.setLocal({ openedChat: chatId });
      if (chatId === undefined) {
        core.publish();
        onFollow();
        return;
      }
      const known = copies.get(chatId);
      if (known) {
        copies.delete(chatId);
        copies.set(chatId, known);
      }
      void follow(chatId);
      forgetOldest();
      core.publish();
    },
    listen,
    /** Keeps the chat of a helper right while it is shown beside the opened one, until the returned function is called. */
    showBeside(chatId: string): () => void {
      void copyOf(chatId).load();
      return listen(chatId, () => {
        if (chatId !== core.openedChat()) void copyOf(chatId).refresh();
      });
    },
    /** Something happened in these chats. */
    changed: tellOthers,
    /** The server has this chat now. */
    isThere(chatId: string) {
      const copy = copies.get(chatId);
      if (copy?.position() !== undefined) return;
      copy?.reset();
      void follow(chatId);
    },
    /** The server has this chat again. */
    isBack(chatId: string) {
      core.setProblem('chat', chatId, undefined);
      copies.get(chatId)?.reset();
      void follow(chatId);
    },
    take(word: ChatWord) {
      const copy = copies.get(chatOfWord(word));
      copy?.take(word.data.from, seqOfWord(word), word);
      if (makesAnotherChat(word)) copy?.reset();
    },
    /** The server started anew: chats in the background are read when they are opened again. */
    resetAll() {
      for (const [chatId, copy] of [...copies]) {
        if (chatId === core.openedChat() || listeners.has(chatId)) copy.reset();
        else forget(chatId);
      }
    },
    listReadAgain(known: ReadonlySet<string>) {
      for (const [chatId, copy] of [...copies]) {
        if (known.has(chatId)) continue;
        if (chatId === core.openedChat()) void copy.settled().then(() => list.isRowOld(chatId) ? copy.load() : undefined);
        else if (!listeners.has(chatId)) forget(chatId);
      }
      tellOthers(listeners.keys());
    },
    readBefore: (chatId: string, messageId: string) => readPage(chatId, { before: messageId }),
    readAfter: (chatId: string, messageId: string) => readPage(chatId, { after: messageId }),
    readNewest: (chatId: string) => readPage(chatId, {}),
    async readAround(chatId: string, messageId: string) {
      const content = server.content(chatId);
      if (content && !findMessage(content.pages, messageId)) await readPage(chatId, { around: messageId });
    },
    keepPages(chatId: string, pages: readonly MessagePage[]) {
      const content = server.content(chatId);
      if (!content) return;
      const kept = keepOnly(content.pages, pages);
      if (kept !== content.pages) server.setContent(chatId, { ...content, pages: kept });
    },
    readingPlace: (chatId: string) => places.get(chatId),
    /** Without a place the person reads at the end. */
    setReadingPlace(chatId: string, place: ReadingPlace | undefined) {
      if (place) places.set(chatId, place);
      else places.delete(chatId);
    },
    takePlaces(saved: readonly SavedPlace[]) {
      for (const { chat, messageId, offset } of saved) {
        if (!places.has(chat)) places.set(chat, { messageId, offset });
      }
    },
  };
}

function join(pages: readonly MessagePage[], query: { before?: string; after?: string }, answer: MessagePage) {
  if (query.before !== undefined) return joinBeside(pages, query.before, 'before', answer);
  if (query.after !== undefined) return joinBeside(pages, query.after, 'after', answer);
  return joinPages(pages, answer);
}

export type Chats = ReturnType<typeof createChats>;
