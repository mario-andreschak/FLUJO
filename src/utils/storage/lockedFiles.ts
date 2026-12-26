import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import type { FileMark } from './storedChanges';

/**
 * What the holder of a lock knows of the files that only its holders change. For as long as the lock file stays nobody
 * else changed them, so each is read once however many questions are asked (#2132).
 */
export class LockedFiles {
  private readonly texts = new Map<string, string | null>();
  private readonly folders = new Map<string, unknown>();
  private readonly conclusions = new Map<string, unknown>();
  private changes = 0;
  /** Another one once something may have happened that the holder does not know of. */
  era: object = {};

  constructor(readonly covers: (file: string) => boolean) {}

  /** Reads a file, `null` when there is none, and remembers it unless somebody changed one meanwhile. */
  async read(file: string, read: () => Promise<string | null>): Promise<string | null> {
    const known = this.texts.get(file);
    if (known !== undefined) return known;
    const before = this.changes;
    const text = await read();
    if (before === this.changes) this.texts.set(file, text);
    return text;
  }

  /** What the file holds, `null` when there is none, or `undefined` when it was not read. */
  known(file: string): string | null | undefined {
    return this.texts.get(file);
  }

  saved(file: string, text: string): void {
    this.texts.set(file, text);
  }

  /** What was worked out last for this question, when no file changed since. */
  concluded<Conclusion>(question: string): Conclusion | undefined {
    return this.conclusions.get(question) as Conclusion | undefined;
  }

  /** Works something out from these files alone and remembers it until one of them changes. */
  async conclude<Conclusion>(question: string, think: () => Promise<Conclusion>): Promise<Conclusion> {
    const before = this.changes;
    const conclusion = await think();
    if (before === this.changes) this.conclusions.set(question, conclusion);
    return conclusion;
  }

  /** The folder as it was found the first time. Whoever writes into it looks whether it still is that one. */
  folder<Folder>(folder: string): Folder | undefined {
    return this.folders.get(folder) as Folder | undefined;
  }

  rememberFolder(folder: string, opened: unknown): void {
    this.folders.set(folder, opened);
  }

  /** Forgets a file, or a folder with everything in it. */
  forget(changed: string): void {
    let concerns = this.covers(changed) || this.covers(path.join(changed, 'any'));
    for (const known of [this.texts, this.folders]) {
      for (const file of known.keys()) if (file === changed || file.startsWith(changed + path.sep)) concerns = known.delete(file);
    }
    if (!concerns) return;
    this.changes += 1;
    this.conclusions.clear();
  }

  forgetAll(): void {
    this.changes += 1;
    this.era = {};
    this.texts.clear();
    this.folders.clear();
    this.conclusions.clear();
  }
}

export interface FileToSave {
  file: string;
  text: string;
  /** The folder that must hold the folder of the file, and may be no link either. */
  within?: string;
  /** An older place of the same content, which goes once this one is saved. */
  replaces?: string;
  onSaved?: (mark: FileMark) => void;
}

/** What else belongs to a piece, saved around its files: it calls `publish` with what must be on the disk before them. */
export interface PartOfPiece {
  save(publish: (before: () => Promise<void>) => Promise<void>): Promise<void>;
  /** Nothing of the piece was saved, or nobody knows how much. */
  forget?(): void;
}

/** What is saved in one go, see `saveTogether`. */
export interface Piece {
  /** In the order they get their names: a file that is saved twice is written once, at its last place. */
  files: Map<string, FileToSave>;
  parts: Map<string, PartOfPiece>;
}

interface HeldLock { files: LockedFiles; assertOwned: () => Promise<void> }

interface Held {
  /** The innermost first. */
  locks: readonly HeldLock[];
  piece?: Piece;
  isOver: boolean;
}

const host = globalThis as typeof globalThis & { __flujoHeldFiles?: AsyncLocalStorage<Held>; __flujoLockedFiles?: Set<LockedFiles> };
const held = host.__flujoHeldFiles ??= new AsyncLocalStorage<Held>();
const lockedFiles = host.__flujoLockedFiles ??= new Set<LockedFiles>();

/** Something that goes on after a lock was given back holds nothing any more. */
const now = (): Held => {
  const store = held.getStore();
  return store && !store.isOver ? store : { locks: [], isOver: false };
};
const lockOf = (file: string): HeldLock | undefined => now().locks.find(({ files }) => files.covers(file));

async function runWith<T>(store: Held, task: () => Promise<T>): Promise<T> {
  try {
    return await held.run(store, task);
  } finally {
    store.isOver = true;
  }
}

/** Runs `task` for the holder of a lock. */
export function withLockedFiles<T>(files: LockedFiles, assertOwned: () => Promise<void>, task: () => Promise<T>): Promise<T> {
  lockedFiles.add(files);
  return runWith({ ...now(), locks: [{ files, assertOwned }, ...now().locks], isOver: false }, task);
}

/** The lock was given back. */
export function endLockedFiles(files: LockedFiles): void {
  lockedFiles.delete(files);
  files.forgetAll();
}

/** What the holder of the lock that covers this file knows, when that is who asks. */
export const lockedFilesOf = (file: string): LockedFiles | undefined => lockOf(file)?.files;

/** Where the holder of a lock remembers the folder of this file: whoever writes into one looks at it again, so any will do. */
export const folderMemoryOf = (file: string): LockedFiles | undefined => (lockOf(file) ?? now().locks[0])?.files;

/** The same answer means that nobody else changed this file in between; `undefined` that others may at any time. */
export const eraOf = (file: string): object | undefined => lockOf(file)?.files.era;

/** Asks again for the right to write these files, or else for the last one that was given. */
export async function assertLocksOf(files: readonly string[]): Promise<void> {
  const locks = new Set(files.flatMap(file => lockOf(file) ?? []));
  await Promise.all([...locks.size ? locks : now().locks.slice(0, 1)].map(({ assertOwned }) => assertOwned()));
}

export const pieceHere = (): Piece | undefined => now().piece;

/** Whether the piece of work that runs here changed this file and has not saved it yet. */
export const isUnsaved = (file: string): boolean => Boolean(pieceHere()?.files.has(file));

export function withPiece<T>(piece: Piece, task: () => Promise<T>): Promise<T> {
  return runWith({ ...now(), piece, isOver: false }, task);
}

/** Everything of this FLUJO that writes or removes such a file, or a folder of them, says so here. */
export function forgetLockedFile(changed: string): void {
  for (const files of lockedFiles) files.forget(changed);
}

/** Reads a file once for the holder of a lock, and sees what this piece of work has not saved yet. */
export async function readUnderLock(file: string, read: () => Promise<string | null>): Promise<string | null> {
  const pending = pieceHere()?.files.get(file);
  if (pending) return pending.text;
  const known = lockedFilesOf(file);
  return known ? known.read(file, read) : read();
}
