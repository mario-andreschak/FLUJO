import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { BroughtBack, FileChangeKind } from '@/shared/types/earlierFiles';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { bindToCurrentWorkspace, getWorkspaceDataDir, WORKSPACE_SUBTREES } from '@/utils/workspace';
import { EARLIER_FILES_WORKER_SOURCE } from './earlierFilesWorkerSource';
import { roomForEarlierFiles } from './room';

const log = createLogger('backend/services/earlierFiles/earlierFilesWorker');

/** Which calls of tools a question is about. */
export type Selection =
  /** A chat with its helpers, or one helper. */
  | { chat: string; since?: number; until?: number }
  /** Certain calls, and with `chat` only those of this chat. */
  | { calls: number[]; chat?: string }
  /** What linked machines changed in a folder, from this call on. */
  | { machine: true; folder: string; from: number }
  /** Calls that belong to no chat: programs outside FLUJO made them. */
  | { apart: true };

export interface CallFacts {
  chat?: string;
  conversation?: string;
  toolCall?: string;
  node?: string;
  app?: string;
  tool?: string;
  machine?: string;
  /** It can also change files FLUJO does not see. */
  isElsewhere?: boolean;
}

export interface NamedFile {
  file: string;
  /** It is about to be deleted or moved. */
  isGoing: boolean;
}

export interface KeptText {
  size: number;
  text?: string;
  isBinary?: true;
  isLarge?: true;
  isMissing?: true;
}

interface ListedFile {
  path: string;
  kind: FileChangeKind;
  from?: string;
  size: number;
  at: number;
  canComeBack: boolean;
  isChangedSince: boolean;
  isUnsure: boolean;
  isThere: boolean;
}

interface Step {
  call: number;
  at: number;
  kind: FileChangeKind;
  from?: string;
  /** The step of the agent that did it. */
  node?: string;
  isBack: boolean;
  was: KeptText;
  now: KeptText;
}

/** Without `data` it was there, but nobody knows how. */
export interface AdoptedFile {
  data?: Uint8Array;
  mode: number;
}

/** What the worker can be asked, and its answers. */
interface Questions {
  begin: { ask: { call: CallFacts; named: NamedFile[]; folders: string[]; wait: number }; answer: { id: number; notKept: string[] } };
  end: { ask: { call: number; goesOn?: boolean; isAlone?: boolean }; answer: { count: number; isNews: boolean } };
  leftAlone: { ask: { calls: number[] }; answer: void };
  prepare: { ask: { folders: string[] }; answer: void };
  list: { ask: { selection: Selection }; answer: { files: ListedFile[]; isElsewhere: boolean; goesOn: boolean } };
  steps: { ask: { selection: Selection; file: string }; answer: Step[] };
  texts: { ask: { selection: Selection; files: string[] }; answer: Array<{ path: string; was: KeptText; now: KeptText }> };
  bringBack: {
    ask: { selection: Selection; paths?: string[]; call: CallFacts; again?: number };
    answer: { call: number; results: Array<{ path: string; outcome: BroughtBack; beside?: string; calls: number[] }> };
  };
  /** Whether the work of another machine goes on in this folder. */
  isAtWork: { ask: { folder: string }; answer: boolean };
  cutOff: { ask: { conversation: string; toolCalls: string[] }; answer: string[] };
  adopt: { ask: { call: CallFacts; at: number; files: Array<{ path: string; was: AdoptedFile | null; now: AdoptedFile | null }> }; answer: number };
  wouldBeGone: { ask: { files: string[] }; answer: Array<{ path: string; why: 'large' | 'unreadable'; size?: number }> };
  status: { ask: Record<never, never>; answer: { count: number; size: number; most: number; oldest?: number; isFull: boolean } };
  clean: { ask: Record<never, never>; answer: void };
  forgetChat: { ask: { chat: string }; answer: void };
  forgetAll: { ask: Record<never, never>; answer: { size: number } };
}

type News =
  | { type: 'opened' }
  | { type: 'trouble'; text: string }
  | { type: 'answer'; number: number; answer?: unknown; error?: string };

class WorkerGone extends Error {}

/** The folder of this workspace the earlier states of files lie in. */
export const earlierFilesFolder = (): string => path.join(getWorkspaceDataDir(), 'snapshots');

/** FLUJO writes in these all the time, also when a chat works in the folder above them. */
function ownFolders(): string[] {
  const inWorkspace = WORKSPACE_SUBTREES.filter(name => name !== 'userdata' && name !== 'artifacts');
  return [getDataDir(), getWorkspaceDataDir()].flatMap(folder => ['workspaces', ...inWorkspace].map(name => path.join(folder, name)));
}

/** The worker thread that keeps the earlier states of files of one workspace. */
class EarlierFiles {
  private worker?: Worker;
  private starting?: Promise<Worker>;
  private isClosed = false;
  private lastNumber = 0;
  private readonly asked = new Map<number, { resolve(answer: unknown): void; reject(error: Error): void }>();
  private readonly folder = earlierFilesFolder();
  private readonly own = ownFolders();
  readonly tellRoom = bindToCurrentWorkspace(async () => {
    const room = await roomForEarlierFiles();
    this.worker?.postMessage({ type: 'room', ...room, own: this.own });
  });

  private start(): Promise<Worker> {
    if (this.isClosed) return Promise.reject(new Error('This workspace is being closed.'));
    return this.starting ??= this.launch();
  }

  private async launch(): Promise<Worker> {
    const worker = new Worker(EARLIER_FILES_WORKER_SOURCE, {
      eval: true,
      workerData: { folder: this.folder },
      // The one experimental thing in this thread is node:sqlite, and it says so at every start.
      execArgv: ['--disable-warning=ExperimentalWarning'],
    });
    this.worker = worker;
    worker.on('message', (news: News) => this.take(news));
    worker.on('error', error => log.warn('The keeper of earlier files stopped. It starts again with the next question.', error));
    worker.on('exit', () => {
      this.worker = this.starting = undefined;
      for (const question of this.asked.values()) question.reject(new WorkerGone('The keeper of earlier files stopped.'));
      this.asked.clear();
    });
    // A listener for its messages would keep FLUJO from ending, so this comes after them.
    worker.unref();
    await this.tellRoom();
    return worker;
  }

  async ask<Name extends keyof Questions>(type: Name, question: Questions[Name]['ask']): Promise<Questions[Name]['answer']> {
    try {
      return await this.askOnce(type, question);
    } catch (error) {
      if (!(error instanceof WorkerGone)) throw error;
      return this.askOnce(type, question);
    }
  }

  async close(): Promise<void> {
    this.isClosed = true;
    await this.worker?.terminate();
  }

  private async askOnce<Name extends keyof Questions>(type: Name, question: Questions[Name]['ask']): Promise<Questions[Name]['answer']> {
    const worker = await this.start();
    return new Promise((resolve, reject) => {
      const number = ++this.lastNumber;
      this.asked.set(number, { resolve: answer => resolve(answer as Questions[Name]['answer']), reject });
      worker.postMessage({ ...question, type, number });
    });
  }

  private take(news: News): void {
    if (news.type === 'opened') return;
    if (news.type === 'trouble') {
      log.warn('Keeping earlier files goes on, but something did not work.', news.text);
      return;
    }
    const question = this.asked.get(news.number);
    this.asked.delete(news.number);
    if (news.error === undefined) question?.resolve(news.answer);
    else question?.reject(new Error(news.error));
  }
}

const host = globalThis as typeof globalThis & { __flujoEarlierFiles?: Map<string, EarlierFiles> };

function keeper(): EarlierFiles {
  const keepers = host.__flujoEarlierFiles ??= new Map();
  const key = earlierFilesFolder();
  const found = keepers.get(key) ?? new EarlierFiles();
  keepers.set(key, found);
  return found;
}

export function askEarlierFiles<Name extends keyof Questions>(type: Name, question: Questions[Name]['ask']): Promise<Questions[Name]['answer']> {
  return keeper().ask(type, question);
}

const isAnythingKept = () => fs.readdir(earlierFilesFolder()).then(names => names.length > 0, () => false);

/** Somebody changed how much may be kept, or an hour has passed. */
export async function cleanEarlierFiles(): Promise<void> {
  if (!await isAnythingKept()) return;
  await keeper().tellRoom();
  await askEarlierFiles('clean', {});
}

export async function forgetFilesOfChat(chat: string): Promise<void> {
  if (await isAnythingKept()) await askEarlierFiles('forgetChat', { chat });
}

/** Lets go of the files, so that the folder of the workspace can be moved or deleted. Meanwhile nothing is kept there. */
export async function withoutEarlierFiles<T>(work: () => Promise<T>): Promise<T> {
  const key = earlierFilesFolder(), closing = keeper();
  await closing.close();
  try {
    return await work();
  } finally {
    if (host.__flujoEarlierFiles?.get(key) === closing) host.__flujoEarlierFiles.delete(key);
  }
}
