import { Worker } from 'node:worker_threads';
import type { ChatHit } from '@/shared/types/chatPage';
import { diskSpaceToKeepFree } from '@/backend/services/storageCare/diskSpace';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { conversationSearchFiles } from './conversationFiles';
import { openConversationIndex, watchConversationIndex } from './conversationIndex';
import { foldersOfDeletedChats } from './conversationTrash';
import { CONVERSATION_SEARCH_WORKER_SOURCE } from './conversationSearchWorkerSource';

const log = createLogger('backend/execution/flow/conversationSearchWorker');

const COLLECT_CHANGES_MS = 1000;
const START_AGAIN_MS = 60_000;

/** Where the hits so far ended: the chat, and in the index its message. */
export interface SearchPlace {
  chat: string;
  key?: number;
}

export interface ChatsQuestion {
  words: string[];
  /** The ids of each chat and its helpers. The newest chat first. */
  chats: string[][];
  after?: SearchPlace;
  limit: number;
  /** Answers only when all of these chats were read. */
  isWhole?: boolean;
}

export interface ChatsAnswer {
  hits: Array<ChatHit & { chat: string }>;
  next?: SearchPlace;
  indexed?: number;
  /** Chats of which not everything could be read. */
  unread?: string[];
}

type Question = ({ type: 'findChats' } & ChatsQuestion) | { type: 'findPlaces'; chat: string; words: string[] };
type News =
  | { type: 'opened' }
  | { type: 'trouble'; text: string }
  | { type: 'answer'; number: number; answer?: unknown; error?: string };

class WorkerGone extends Error {}

/** The worker thread that searches the chats of one workspace, and what it has to be told. */
class ConversationSearch {
  private worker?: Worker;
  private isClosed = false;
  private lastNumber = 0;
  private readonly asked = new Map<number, { resolve(answer: unknown): void; reject(error: Error): void }>();
  private readonly changed = new Set<string>();
  private telling?: ReturnType<typeof setTimeout>;
  private told: Promise<void> = Promise.resolve();
  private startingAgain?: ReturnType<typeof setTimeout>;
  private readonly stopWatching = watchConversationIndex(id => {
    this.changed.add(id);
    this.telling ??= setTimeout(() => void this.tellChanges(), COLLECT_CHANGES_MS).unref();
  });
  private readonly files = conversationSearchFiles();
  /** Of these chats, the folder of each that is deleted. */
  private readonly placesOf = bindToCurrentWorkspace(async (ids: readonly string[]) => {
    const deleted = await foldersOfDeletedChats();
    return { ids, inTrash: ids.flatMap(id => deleted.has(id) ? [[id, deleted.get(id)]] : []) };
  });
  private readonly tellAllChats = bindToCurrentWorkspace(async () => {
    if (this.isClosed) return;
    const [index, deleted, keepFree] = await Promise.all([openConversationIndex(), foldersOfDeletedChats(), diskSpaceToKeepFree().catch(() => 0)]);
    const chats = [...index.ids()].flatMap(id => index.get(id) ?? []);
    const timeOf = (chat: typeof chats[number]) => chat.lastUserMessageAt ?? chat.updatedAt;
    chats.sort((left, right) => timeOf(right) - timeOf(left));
    this.worker?.postMessage({ type: 'chats', ids: [...chats.map(chat => chat.id), ...deleted.keys()], inTrash: [...deleted], keepFree });
  });

  private start(): Worker {
    if (this.isClosed) throw new Error('This workspace is being closed.');
    if (this.worker) return this.worker;
    clearTimeout(this.startingAgain);
    const worker = new Worker(CONVERSATION_SEARCH_WORKER_SOURCE, {
      eval: true,
      workerData: this.files,
      // The one experimental thing in this thread is node:sqlite, and it says so at every start.
      execArgv: ['--disable-warning=ExperimentalWarning'],
    });
    worker.unref();
    worker.on('message', (news: News) => this.take(news));
    worker.on('error', error => log.warn('The search of the chats stopped. It starts again with the next search.', error));
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = undefined;
      for (const question of this.asked.values()) question.reject(new WorkerGone('The search of the chats stopped.'));
      this.asked.clear();
      if (!this.isClosed) this.startAgainLater();
    });
    return this.worker = worker;
  }

  startInBackground(): void {
    if (this.isClosed) return;
    try {
      this.start();
    } catch (error) {
      log.warn('The search of the chats could not start. It is tried again.', error);
      this.startAgainLater();
    }
  }

  async ask<Answer>(question: Question, signal?: AbortSignal): Promise<Answer> {
    try {
      return await this.askOnce<Answer>(question, signal);
    } catch (error) {
      if (!(error instanceof WorkerGone)) throw error;
      return this.askOnce<Answer>(question, signal);
    }
  }

  async close(): Promise<void> {
    this.isClosed = true;
    this.stopWatching();
    clearTimeout(this.telling);
    clearTimeout(this.startingAgain);
    await this.worker?.terminate();
  }

  private startAgainLater(): void {
    this.startingAgain = setTimeout(() => this.startInBackground(), START_AGAIN_MS).unref();
  }

  private askOnce<Answer>(question: Question, signal?: AbortSignal): Promise<Answer> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const worker = this.start();
      const number = ++this.lastNumber;
      const cancel = () => {
        this.asked.delete(number);
        worker.postMessage({ type: 'cancel', number });
        reject(signal?.reason);
      };
      const done = () => signal?.removeEventListener('abort', cancel);
      this.asked.set(number, {
        resolve: answer => { done(); resolve(answer as Answer); },
        reject: error => { done(); reject(error); },
      });
      signal?.addEventListener('abort', cancel, { once: true });
      void this.tellChanges().then(async () => {
        const places = await this.placesOf(question.type === 'findChats' ? question.chats.flat() : [question.chat]);
        if (this.asked.has(number)) worker.postMessage({ ...question, ...places, number });
      });
    });
  }

  /** A worker that starts later looks at all chats anyway. */
  private tellChanges(): Promise<void> {
    clearTimeout(this.telling);
    this.telling = undefined;
    const ids = [...this.changed];
    this.changed.clear();
    if (ids.length) this.told = this.told.then(async () => this.worker?.postMessage({ type: 'changed', ...await this.placesOf(ids) }));
    return this.told;
  }

  private take(news: News): void {
    if (news.type === 'opened') {
      this.tellAllChats().catch(error => {
        log.warn('The search could not learn which chats there are. It asks again.', error);
        setTimeout(() => this.take(news), START_AGAIN_MS).unref();
      });
    } else if (news.type === 'trouble') {
      log.warn('The search of the chats goes on, but something did not work.', news.text);
    } else {
      const question = this.asked.get(news.number);
      this.asked.delete(news.number);
      if (news.error === undefined) question?.resolve(news.answer);
      else question?.reject(new Error(news.error));
    }
  }
}

const host = globalThis as typeof globalThis & { __flujoConversationSearches?: Map<string, ConversationSearch> };

function currentSearch(): ConversationSearch {
  const searches = host.__flujoConversationSearches ??= new Map();
  const key = getWorkspaceDataDir();
  const search = searches.get(key) ?? new ConversationSearch();
  searches.set(key, search);
  return search;
}

/** Brings the copy that is searched up to date and keeps it so, without anybody waiting for it. */
export function startConversationSearch(): void {
  currentSearch().startInBackground();
}

/** The newest place with these words in each chat, the newest first. */
export function askForChats(question: ChatsQuestion, signal?: AbortSignal): Promise<ChatsAnswer> {
  return currentSearch().ask({ type: 'findChats', ...question }, signal);
}

/** Every place in one chat, as the finished JSON of a `ChatFindAnswer`: there can be tens of thousands. */
export function askForPlaces(chat: string, words: string[], signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  return currentSearch().ask({ type: 'findPlaces', chat, words }, signal);
}

/** Lets go of the file, so that the folder of the workspace can be deleted. Nobody can search there until the function it returns is called. */
export async function pauseConversationSearch(): Promise<() => void> {
  const key = getWorkspaceDataDir(), search = currentSearch();
  await search.close();
  return () => { if (host.__flujoConversationSearches?.get(key) === search) host.__flujoConversationSearches.delete(key); };
}

export async function closeConversationSearch(): Promise<void> {
  (await pauseConversationSearch())();
}
