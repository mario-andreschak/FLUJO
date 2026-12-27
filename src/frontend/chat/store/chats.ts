import type { ChatPageApi } from '@/frontend/chat/api';
import type { ChatSnapshot, MessagePage, SeenMessage } from '@/shared/types/chatPage';
import { RequestError } from '@/frontend/utils/request';
import { detailOf, isGone, isRefusal, statusOf, type Asking } from './asking';
import { chatOfWord, contentOf, makesAnotherChat, seqOfWord, withWord, type ChatWord } from './chatWords';
import type { Core } from './core';
import type { ChatListCopy } from './list';
import type { MattersCopy } from './matters';
import type { SavedPlace, UnsentMessage } from './deviceStorage';
import { findMessage, joinBeside, joinPages, leaveEndOpen, letGo } from './messagePages';
import { PAGE_SIZE } from './pageSize';
import { createNumberedCopy, type NumberedCopy } from './numberedCopy';
import type { ReadingPlace } from './state';

const BYTES_IN_GIGABYTE = 1024 ** 3;
const BYTES_PER_CORE = 256 * 1024 ** 2;

function memoryOfMachine(): number {
  const device = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory;
  if (device && Number.isFinite(device)) return device * BYTES_IN_GIGABYTE;
  const heap = (globalThis.performance as Performance & { memory?: { jsHeapSizeLimit?: number } } | undefined)?.memory?.jsHeapSizeLimit;
  if (heap && Number.isFinite(heap)) return heap;
  return Math.max(1, globalThis.navigator?.hardwareConcurrency ?? 1) * BYTES_PER_CORE;
}

const snapshotBudget = () => memoryOfMachine() / 32;

function chatsInMemory(): number {
  const gigabytes = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? 0;
  return Math.max(10, gigabytes * 5);
}

function bytesOf(value: unknown, seen = new Set<object>()): number {
  if (typeof value === 'string') return value.length * 2;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return 8;
  if (!value || typeof value !== 'object' || seen.has(value)) return 0;
  seen.add(value);
  if (Array.isArray(value)) return 24 + value.reduce((sum, item) => sum + bytesOf(item, seen), 0);
  return 32 + Object.entries(value).reduce((sum, [key, item]) => sum + key.length * 2 + bytesOf(item, seen), 0);
}

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  list: ChatListCopy;
  matters: MattersCopy;
  onMoved: () => void;
  /** The stream has to follow another chat. Says whether it follows this one already. */
  onFollow: () => boolean;
  /** A message that would make this chat and that the server has not taken yet. */
  firstMessage: (chatId: string) => UnsentMessage | undefined;
  isMessageOnItsWay: (chatId: string) => boolean;
  /** Reading places and unsent messages from before a reload are known, or this device does not say. */
  deviceIsRead: () => Promise<void>;
}

/** Hears every word of a chat once the page has it. Called without one when the chat has to be read again. */
export type ChatListener = (word?: ChatWord) => void;

/**
 * The opened chat, those shown beside it and the ones opened before. The words of the server are about the opened one.
 * Of another chat it says only that something happened in it, and whoever shows that chat reads it again.
 */
export function createChats({ api, asking, core, list, matters, onMoved, onFollow, firstMessage, isMessageOnItsWay, deviceIsRead }: Options) {
  const { server } = core;
  const copies = new Map<string, NumberedCopy<ChatWord>>();
  const snapshots = new Map<string, true>();
  const snapshotSizes = new WeakMap<object, number>();
  const retainedSizes = new Map<string, number>();
  let retainedBytes = 0;
  const places = new Map<string, ReadingPlace>();
  const lastSeen = new Map<string, SeenMessage>();
  /** The person came to the opened chat together with their message: this is no later visit. */
  let cameWithMessage = false;
  const pageRequests = new Map<string, Promise<void>>();
  const listeners = new Map<string, Set<ChatListener>>();
  const forgetCopy = (chatId: string) => copies.delete(chatId);
  const forget = (chatId: string) => {
    snapshots.delete(chatId);
    retainedBytes -= retainedSizes.get(chatId) ?? 0;
    retainedSizes.delete(chatId);
    forgetCopy(chatId);
    server.setContent(chatId, undefined);
  };
  const sizeOf = (content: object) => {
    const known = snapshotSizes.get(content);
    if (known !== undefined) return known;
    const size = bytesOf(content);
    snapshotSizes.set(content, size);
    return size;
  };
  const rememberSnapshot = (chatId: string) => {
    const content = server.content(chatId);
    if (!content) return;
    const size = sizeOf(content);
    retainedBytes += size - (retainedSizes.get(chatId) ?? 0);
    retainedSizes.set(chatId, size);
    snapshots.delete(chatId);
    snapshots.set(chatId, true);
  };
  const forgetOldest = () => {
    for (const id of [...copies.keys()].slice(0, -chatsInMemory())) {
      if (id !== core.openedChat() && !listeners.has(id)) forgetCopy(id);
    }
    for (const [id] of snapshots) {
      if (retainedBytes <= snapshotBudget()) break;
      const content = server.content(id);
      if (!content || id === core.openedChat() || listeners.has(id) || content.outbox.length || content.run || content.stopping) continue;
      forget(id);
    }
  };
  const tell = (chatId: string, word?: ChatWord) => {
    const hearing = [...listeners.get(chatId) ?? []];
    if (hearing.length && !word) core.publish();
    for (const hear of hearing) hear(word);
  };
  const tellOthers = (chatIds: Iterable<string>) => {
    for (const id of chatIds) if (id !== core.openedChat()) tell(id);
  };

  const isNotThere = (chatId: string, error: unknown) => {
    if (firstMessage(chatId)) return;
    const row = server.row(chatId);
    if (row) server.setRow(chatId, { ...row, deletedAt: row.deletedAt ?? Date.now() });
    const { workspace } = (error instanceof RequestError ? error.answer : {}) as { workspace?: string };
    const elsewhere = workspace ? 'chat.page.chatInOtherWorkspace' : 'chat.page.chatNotHere';
    core.setProblem('chat', chatId, { key: statusOf(error) === 410 ? 'chat.page.chatDeleted' : elsewhere, detail: detailOf(error), workspace });
  };

  /** What the server says, unless this window knows of something newer. */
  const seenIn = (chatId: string, said = server.content(chatId)?.seen): SeenMessage | undefined => {
    const here = lastSeen.get(chatId);
    return here && here.at >= (said?.at ?? 0) ? here : said;
  };

  /** The page with the place the person left, else the one where something new begins, else the newest one. */
  const readChat = async (chatId: string): Promise<ChatSnapshot> => {
    const place = places.get(chatId)?.messageId;
    const content = server.content(chatId);
    const isOnScreen = content?.setup !== undefined && !content.catchingUp;
    const snapshot = await api.openChat(chatId, { around: place, limit: PAGE_SIZE });
    const seen = seenIn(chatId, snapshot.seen);
    return place === undefined && !isOnScreen && seen && beginsAfter(snapshot, seen)
      ? api.openChat(chatId, { around: seen.messageId, limit: PAGE_SIZE })
      : snapshot;
  };

  const isInList = (chatId: string) => {
    const row = server.row(chatId);
    return row !== undefined && row.deletedAt === undefined;
  };

  let looksAgain: NumberedCopy<ChatWord> | undefined;
  /** The server had said no to this chat, and now it stands in the list. */
  const lookAgainFor = (chatId: string) => {
    const copy = copies.get(chatId);
    if (!copy || looksAgain === copy) return;
    looksAgain = copy;
    void copy.settled().then(() => {
      looksAgain = undefined;
      if (isInList(chatId)) isThere(chatId);
    });
  };

  const copyOf = (chatId: string): NumberedCopy<ChatWord> => {
    const known = copies.get(chatId);
    if (known) return known;
    let wasInListWhenAsked = false;
    const copy = createNumberedCopy<ChatWord, ChatSnapshot>({
      asking,
      request() {
        wasInListWhenAsked = isInList(chatId);
        return readChat(chatId);
      },
      install(snapshot) {
        if (copies.get(chatId) === copy) {
          server.setContent(chatId, contentOf(snapshot, server.content(chatId)));
          rememberSnapshot(chatId);
          forgetOldest();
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
      onFailed(error) {
        if (!wasInListWhenAsked && isInList(chatId)) lookAgainFor(chatId);
        else isNotThere(chatId, error);
      },
      onTrouble: error => core.setProblem('chat', chatId, error
        ? { key: 'chat.page.chatNotLoadedYet', detail: detailOf(error) }
        : undefined),
      isFinal: isGone,
    });
    copies.set(chatId, copy);
    return copy;
  };

  const caughtUp = (chatId: string, number: number) => {
    const content = server.content(chatId);
    if (content?.catchingUp && (copies.get(chatId)?.position() ?? -1) >= number) {
      server.setContent(chatId, { ...content, catchingUp: undefined });
    }
  };

  const follow = async (chatId: string) => {
    await deviceIsRead();
    const first = firstMessage(chatId);
    if (core.openedChat() !== chatId || (first && !first.refused)) return;
    const copy = copyOf(chatId);
    if (copy.position() === undefined) await copy.load();
    if (core.openedChat() === chatId && onFollow()) caughtUp(chatId, 0);
  };

  const readPage = (chatId: string, query: { before?: string; after?: string; around?: string; from?: number }) => {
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
        rememberSnapshot(chatId);
        forgetOldest();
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

  /** The server has this chat now. */
  const isThere = (chatId: string) => {
    const copy = copies.get(chatId);
    if (copy?.position() !== undefined) return;
    copy?.reset();
    void follow(chatId);
  };

  return {
    copy: (chatId: string) => copies.get(chatId),
    open(chatId: string | undefined) {
      if (chatId !== core.openedChat()) cameWithMessage = chatId !== undefined && isMessageOnItsWay(chatId);
      const content = chatId !== undefined && chatId !== core.openedChat() && server.content(chatId);
      if (content && content.setup) server.setContent(chatId, { ...content, catchingUp: true });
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
      if (server.content(chatId)) rememberSnapshot(chatId);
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
    changed(chatIds: readonly string[]) {
      const opened = core.openedChat();
      if (opened !== undefined && chatIds.includes(opened)) lookAgainFor(opened);
      tellOthers(chatIds);
    },
    isThere,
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
        if (chatId === core.openedChat()) {
          if (known.has(chatId)) lookAgainFor(chatId);
          else void copy.settled().then(() => list.isRowOld(chatId) ? copy.load() : undefined);
        } else if (!known.has(chatId) && !listeners.has(chatId)) forget(chatId);
      }
      tellOthers(listeners.keys());
    },
    readBefore: (chatId: string, messageId: string) => readPage(chatId, { before: messageId }),
    readAfter: (chatId: string, messageId: string) => readPage(chatId, { after: messageId }),
    readFirst: (chatId: string) => readPage(chatId, { from: 0 }),
    readNewest: (chatId: string) => readPage(chatId, {}),
    async readAround(chatId: string, messageId: string) {
      const content = server.content(chatId);
      if (content && !findMessage(content.pages, messageId)) await readPage(chatId, { around: messageId });
    },
    letGo(chatId: string, messageIds: ReadonlySet<string>) {
      const content = server.content(chatId);
      if (!content) return;
      const pages = letGo(content.pages, messageIds);
      if (pages !== content.pages) server.setContent(chatId, { ...content, pages });
    },
    /** Everything up to this number of the chat was said. */
    caughtUp,
    /** The newest message of this chat that the person saw when they were here before. */
    lastSeen: (chatId: string) => cameWithMessage && chatId === core.openedChat() ? undefined : seenIn(chatId),
    setLastSeen(chatId: string, messageId: string) {
      const { open, pages = [], outbox = [] } = core.state.getState().chats.get(chatId) ?? {};
      const at = [open, findMessage(pages, messageId)].find(message => message?.id === messageId)?.timestamp
        ?? outbox.find(({ clientId }) => clientId === messageId)?.acceptedAt;
      if (at !== undefined && at >= (lastSeen.get(chatId)?.at ?? 0)) lastSeen.set(chatId, { messageId, at });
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

/** Whether something the person has not seen is missing in front of this page. */
function beginsAfter({ messages, before, begin }: MessagePage, seen: SeenMessage): boolean {
  return before !== undefined && (begin?.at ?? messages[0].timestamp) > seen.at
    && !messages.some(({ id }) => id === seen.messageId);
}

function join(pages: readonly MessagePage[], query: { before?: string; after?: string }, answer: MessagePage) {
  if (query.before !== undefined) return joinBeside(pages, query.before, 'before', answer);
  if (query.after !== undefined) return joinBeside(pages, query.after, 'after', answer);
  return joinPages(pages, answer);
}

export type Chats = ReturnType<typeof createChats>;
