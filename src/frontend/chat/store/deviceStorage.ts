import { databaseOfThisPerson, endOf, resultOf } from '@/frontend/utils/deviceDatabase';
import { triedAgent } from '@/frontend/utils/insideOtherPage';
import { createLeftBehind } from '@/frontend/utils/leftBehind';
import { workspaceStorageKey } from '@/frontend/utils/workspaceSelection';
import type { ConversationListItem, SendMessage } from '@/shared/types/chatPage';
import {
  boxIn,
  isDraftRevisionIncluded,
  isEmptyDraft,
  NEW_CHAT,
  type ChatDraft,
  type ChatProblem,
  type DraftFile,
  type DraftSkill,
  type OwnMessage,
  type ReadingPlace,
} from './state';

/** A message the server has not taken yet. */
export interface UnsentMessage extends Omit<SendMessage, 'files' | 'skills'>, Pick<OwnMessage, 'into'> {
  chat: string;
  files?: readonly DraftFile[];
  skills?: readonly DraftSkill[];
  createdAt: number;
  /** Set when the server said no: then the person decides what happens with it. */
  refused?: ChatProblem;
  /** Set when that was because its chat was deleted, here or in another window. */
  chatDeletedAt?: number;
}

export interface SavedPlace extends ReadingPlace {
  chat: string;
}

/** What the person opened in the talk of a chat, such as the work of an answer. */
export interface SavedOpened {
  chat: string;
  parts: string[];
}

/** The beginning of the chat list as the last visit showed it. */
export interface SavedList {
  rows: ConversationListItem[];
  total: number;
}

/** What stood in the boxes of a page that went away before it was written here. */
export interface LeftDrafts {
  drafts: ChatDraft[];
  /** The page had not yet seen what stood in the boxes from before. */
  beforeReading: boolean;
}

/** What another window of this device changed. A draft without text and files is one that is gone. */
export type DeviceNews = { draft: ChatDraft } | { sent: string };
export type DraftRevision = Pick<ChatDraft, 'chat' | 'updatedAt' | 'revision'>;

/** What must survive a reload but is not on the server: drafts, messages on their way, reading places, what is open. */
export interface DeviceStorage {
  readAll(): Promise<{ drafts: ChatDraft[]; unsent: UnsentMessage[]; places: SavedPlace[]; opened: SavedOpened[] }>;
  /** Keeps the newest draft, whichever window wrote it. `files` are the bytes of files that are new in it. */
  putDraft(draft: ChatDraft, files: ReadonlyMap<string, Blob>): Promise<void>;
  /** At once, for a page that goes away. It replaces what this page left before. */
  leaveDrafts(left: LeftDrafts | undefined): void;
  /** Once, after `readAll`: what other pages left. */
  takeLeftDrafts(isForThisPage?: (left: LeftDrafts) => boolean): LeftDrafts[];
  readFile(fileId: string): Promise<Blob | undefined>;
  /** In one step, so that a reload finds the text either in the box or on its way. Only the draft that became the message is cleared. */
  putUnsent(message: UnsentMessage, draftOf?: DraftRevision, files?: ReadonlyMap<string, Blob>): Promise<ChatDraft | undefined>;
  dropUnsent(clientId: string): Promise<void>;
  /** Without a place the person reads at the end. */
  putPlace(chat: string, place: ReadingPlace | undefined): Promise<void>;
  putOpened(chat: string, parts: readonly string[], isOpen: boolean): Promise<void>;
  /** The person deleted these chats at that time. What was written for them later stays. */
  forgetChats(chatIds: readonly string[], deletedAt: number): Promise<void>;
  /** At once, so that the first picture of the page has it. Without this storage there is just no such copy. */
  readList(): SavedList | undefined;
  putList(list: SavedList | undefined): void;
  /** Tells what other windows change. Returns what ends it. */
  listen(onNews: (news: DeviceNews) => void): () => void;
}

const stores = {
  drafts: { keyPath: 'chat' },
  files: {},
  unsent: { keyPath: 'clientId' },
  places: { keyPath: 'chat' },
  opened: { keyPath: 'chat' },
} as const;
type StoreName = keyof typeof stores;

/** The bytes of a file stay as long as a draft or a message on its way has it. */
async function dropFiles(transaction: IDBTransaction, files: readonly DraftFile[] = []): Promise<void> {
  if (!files.length) return;
  const having = await Promise.all((['drafts', 'unsent'] as const).map(store =>
    resultOf<Array<ChatDraft | UnsentMessage>>(transaction.objectStore(store).getAll())));
  const needed = new Set(having.flat().flatMap(item => item.files?.map(file => file.id) ?? []));
  for (const { id } of files) if (!needed.has(id)) transaction.objectStore('files').delete(id);
}

async function dropDraft(transaction: IDBTransaction, chat: string, upTo: number): Promise<void> {
  const drafts = transaction.objectStore('drafts');
  const saved = await resultOf<ChatDraft | undefined>(drafts.get(chat));
  if (!saved || saved.updatedAt > upTo) return;
  drafts.delete(chat);
  await dropFiles(transaction, saved.files);
}

async function dropSentDraft(transaction: IDBTransaction, sent: DraftRevision): Promise<ChatDraft | undefined> {
  const drafts = transaction.objectStore('drafts');
  const saved = await resultOf<ChatDraft | undefined>(drafts.get(sent.chat));
  if (!saved || !isDraftRevisionIncluded(saved, sent)) return saved;
  drafts.put({ chat: sent.chat, text: '', files: [], updatedAt: sent.updatedAt, revision: sent.revision });
  await dropFiles(transaction, saved.files);
  return undefined;
}

export function createDeviceStorage(named: string | (() => Promise<string>) = () => databaseOfThisPerson('flujo-chat-page')): DeviceStorage {
  const shared = typeof named === 'string' ? named : workspaceStorageKey('flujo-chat-page');
  const listKey = `${shared}:list`;
  const leftBehind = createLeftBehind<LeftDrafts>(shared);
  let name = typeof named === 'string' ? named : undefined;
  let opening: Promise<IDBDatabase> | undefined;
  const listeners = new Set<BroadcastChannel>();
  const sentRevisions = new Map<string, DraftRevision>();

  const close = () => { opening = undefined; };

  const openNamed = async () => {
    name ??= typeof named === 'string' ? named : await named();
    const request = indexedDB.open(name, 2);
    return new Promise<IDBDatabase>((resolve, reject) => {
      request.onupgradeneeded = () => {
        for (const [store, options] of Object.entries(stores)) {
          if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, options);
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        database.onclose = close;
        database.onversionchange = () => {
          database.close();
          close();
        };
        resolve(database);
      };
    });
  };

  const open = () => {
    opening ??= openNamed();
    opening.catch(close);
    return opening;
  };

  const transact = async <Value>(
    names: StoreName[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => Promise<Value>,
  ): Promise<Value> => {
    const database = await open();
    let transaction: IDBTransaction;
    try {
      transaction = database.transaction(names, mode);
    } catch (error) {
      close();
      throw error;
    }
    const [value] = await Promise.all([work(transaction), endOf(transaction)]);
    return value;
  };

  const tell = (news: DeviceNews) => {
    for (const channel of listeners) channel.postMessage({ name, news });
  };

  return {
    readList() {
      try {
        return JSON.parse(window.localStorage.getItem(listKey) ?? 'null') as SavedList | null ?? undefined;
      } catch {
        return undefined;
      }
    },
    putList(list) {
      try {
        if (!list || (name !== undefined && name !== shared)) window.localStorage.removeItem(listKey);
        else if (name === shared) window.localStorage.setItem(listKey, JSON.stringify(list));
      } catch {
        return;
      }
    },
    readAll: () => transact(['drafts', 'unsent', 'places', 'opened'], 'readonly', async transaction => {
      const [drafts, unsent, places, opened] = await Promise.all([
        resultOf<ChatDraft[]>(transaction.objectStore('drafts').getAll()),
        resultOf<UnsentMessage[]>(transaction.objectStore('unsent').getAll()),
        resultOf<SavedPlace[]>(transaction.objectStore('places').getAll()),
        resultOf<SavedOpened[]>(transaction.objectStore('opened').getAll()),
      ]);
      return { drafts: drafts.filter(draft => !isEmptyDraft(draft)), unsent, places, opened };
    }),
    async putDraft(draft, files) {
      const written = await transact(['drafts', 'files', 'unsent'], 'readwrite', async transaction => {
        const drafts = transaction.objectStore('drafts');
        const bytes = transaction.objectStore('files');
        const saved = await resultOf<ChatDraft | undefined>(drafts.get(draft.chat));
        const sent = sentRevisions.get(draft.chat);
        if (sent && isDraftRevisionIncluded(draft, sent)) return false;
        if (saved && (saved.updatedAt > draft.updatedAt
          || (isEmptyDraft(saved) && isDraftRevisionIncluded(draft, saved)))) return false;
        const known = new Set(saved?.files.map(file => file.id));
        for (const file of draft.files) {
          const blob = files.get(file.id);
          if (!known.delete(file.id) && blob) bytes.put(blob, file.id);
        }
        drafts.put(draft);
        await dropFiles(transaction, saved?.files.filter(file => known.has(file.id)));
        return true;
      });
      if (written) tell({ draft });
    },
    leaveDrafts: left => leftBehind.keep(left, name),
    takeLeftDrafts: isForThisPage => name === undefined ? [] : leftBehind.take(name, isForThisPage),
    readFile: fileId => transact(['files'], 'readonly', transaction =>
      resultOf<Blob | undefined>(transaction.objectStore('files').get(fileId))),
    async putUnsent(message, draftOf, files) {
      const preserved = await transact(['drafts', 'files', 'unsent'], 'readwrite', async transaction => {
        transaction.objectStore('unsent').put(message);
        const bytes = transaction.objectStore('files');
        for (const { id } of message.files ?? []) {
          const blob = files?.get(id);
          if (blob && await resultOf(bytes.getKey(id)) === undefined) bytes.put(blob, id);
        }
        return draftOf === undefined ? undefined : dropSentDraft(transaction, draftOf);
      });
      if (draftOf !== undefined) sentRevisions.set(draftOf.chat, draftOf);
      if (draftOf !== undefined) tell({
        draft: preserved ?? { chat: draftOf.chat, text: '', files: [], updatedAt: draftOf.updatedAt, revision: draftOf.revision },
      });
      return preserved;
    },
    async dropUnsent(clientId) {
      await transact(['drafts', 'files', 'unsent'], 'readwrite', async transaction => {
        const unsent = transaction.objectStore('unsent');
        const message = await resultOf<UnsentMessage | undefined>(unsent.get(clientId));
        unsent.delete(clientId);
        await dropFiles(transaction, message?.files);
      });
      tell({ sent: clientId });
    },
    putPlace: (chat, place) => transact(['places'], 'readwrite', async transaction => {
      const places = transaction.objectStore('places');
      if (place) places.put({ chat, ...place });
      else places.delete(chat);
    }),
    putOpened: (chat, changed, isOpen) => transact(['opened'], 'readwrite', async transaction => {
      const opened = transaction.objectStore('opened');
      const saved = await resultOf<SavedOpened | undefined>(opened.get(chat));
      const parts = [...(saved?.parts ?? []).filter(part => !changed.includes(part)), ...(isOpen ? changed : [])];
      if (parts.length) opened.put({ chat, parts } satisfies SavedOpened);
      else opened.delete(chat);
    }),
    forgetChats: (chatIds, deletedAt) => transact(['drafts', 'files', 'unsent', 'places', 'opened'], 'readwrite', async transaction => {
      const gone = new Set(chatIds);
      const unsent = transaction.objectStore('unsent');
      for (const message of await resultOf<UnsentMessage[]>(unsent.getAll())) {
        if (!gone.has(message.chat) || message.createdAt >= deletedAt) continue;
        unsent.delete(message.clientId);
        await dropFiles(transaction, message.files);
      }
      for (const chat of gone) {
        transaction.objectStore('places').delete(chat);
        transaction.objectStore('opened').delete(chat);
        const inIt = IDBKeyRange.bound(`${chat}/`, `${chat}/\uffff`);
        const boxes = await resultOf(transaction.objectStore('drafts').getAllKeys(inIt));
        for (const box of [chat, ...boxes]) await dropDraft(transaction, String(box), deletedAt);
      }
    }),
    listen(onNews) {
      if (typeof BroadcastChannel === 'undefined') return () => undefined;
      const channel = new BroadcastChannel('flujo-chat-page');
      channel.onmessage = ({ data }: MessageEvent<{ name: string; news: DeviceNews }>) => {
        if (data.name === name) onNews(data.news);
      };
      listeners.add(channel);
      return () => {
        listeners.delete(channel);
        channel.close();
      };
    },
  };
}

/** The same device, but the box of the new chat is one of its own, kept there as `box`. */
function withNewChatIn(box: string, device: DeviceStorage): DeviceStorage {
  const keptAs = (chat: string) => chat === NEW_CHAT ? box : chat;
  const kept = (draft: ChatDraft): ChatDraft => ({ ...draft, chat: keptAs(draft.chat) });
  const shown = (draft: ChatDraft): ChatDraft[] =>
    draft.chat === NEW_CHAT ? [] : [draft.chat === box ? { ...draft, chat: NEW_CHAT } : draft];
  return {
    ...device,
    async readAll() {
      const { drafts, ...rest } = await device.readAll();
      return { ...rest, drafts: drafts.flatMap(shown) };
    },
    putDraft: (draft, files) => device.putDraft(kept(draft), files),
    leaveDrafts: left => device.leaveDrafts(left && { ...left, drafts: left.drafts.map(kept) }),
    takeLeftDrafts: () => device.takeLeftDrafts(({ drafts }) => drafts.every(({ chat }) => chat !== NEW_CHAT))
      .map(left => ({ ...left, drafts: left.drafts.flatMap(shown) })),
    async putUnsent(message, draftOf, files) {
      const preserved = await device.putUnsent(message, draftOf && { ...draftOf, chat: keptAs(draftOf.chat) }, files);
      return preserved && shown(preserved)[0];
    },
    listen: onNews => device.listen(news => {
      if ('draft' in news) for (const draft of shown(news.draft)) onNews({ draft });
      else onNews(news);
    }),
  };
}

/** Trying an agent beside its steps leaves what stands in the box on Start as it is. */
export function deviceOfThisPage(named?: string): DeviceStorage {
  const agent = triedAgent();
  const device = createDeviceStorage(named);
  return agent === undefined ? device : withNewChatIn(boxIn(NEW_CHAT, `try:${agent}`), device);
}
