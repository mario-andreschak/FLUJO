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
  private changes = 0;
  /** Another one once something may have happened that the holder does not know of. */
  private era = {};

  constructor(private readonly covers: (file: string) => boolean) {}

  /** The same answer means that nobody else changed this file in between; `undefined` that others may at any time. */
  eraOf(file: string): object | undefined {
    return this.covers(file) ? this.era : undefined;
  }

  /** Reads a file, `null` when there is none, and remembers it unless somebody changed one meanwhile. */
  async read(file: string, read: () => Promise<string | null>): Promise<string | null> {
    const known = this.texts.get(file);
    if (known !== undefined) return known;
    const before = this.changes;
    const text = await read();
    if (before === this.changes && this.covers(file)) this.texts.set(file, text);
    return text;
  }

  saved(file: string, text: string): void {
    if (this.covers(file)) this.texts.set(file, text);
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
    this.changes += 1;
    for (const known of [this.texts, this.folders]) {
      for (const file of known.keys()) if (file === changed || file.startsWith(changed + path.sep)) known.delete(file);
    }
  }

  forgetAll(): void {
    this.changes += 1;
    this.era = {};
    this.texts.clear();
    this.folders.clear();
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
}

/** What is saved in one go, see `saveTogether`. */
export interface Piece {
  /** In the order they get their names: a file that is saved twice is written once, at its last place. */
  files: Map<string, FileToSave>;
  parts: Map<string, PartOfPiece>;
}

interface Held {
  files?: LockedFiles;
  assertOwned?: () => Promise<void>;
  piece?: Piece;
  isOver: boolean;
}

const host = globalThis as typeof globalThis & { __flujoHeldFiles?: AsyncLocalStorage<Held>; __flujoLockedFiles?: Set<LockedFiles> };
const held = host.__flujoHeldFiles ??= new AsyncLocalStorage<Held>();
const lockedFiles = host.__flujoLockedFiles ??= new Set<LockedFiles>();

/** Something that goes on after the lock was given back holds nothing any more. */
const now = (): Held | undefined => {
  const store = held.getStore();
  return store?.isOver ? undefined : store;
};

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
  return runWith({ files, assertOwned, isOver: false }, task);
}

/** The lock was given back. */
export function endLockedFiles(files: LockedFiles): void {
  lockedFiles.delete(files);
  files.forgetAll();
}

export const lockedFilesHere = (): LockedFiles | undefined => now()?.files;
export const assertLockHere = async (): Promise<void> => now()?.assertOwned?.();
export const pieceHere = (): Piece | undefined => now()?.piece;

export function withPiece<T>(piece: Piece, task: () => Promise<T>): Promise<T> {
  return runWith({ ...now(), piece, isOver: false }, task);
}

/** Everything of this FLUJO that writes or removes such a file, or a folder of them, says so here. */
export function forgetLockedFile(changed: string): void {
  for (const files of lockedFiles) files.forget(changed);
}

/** Reads a file once for the holder of a lock, and sees what this piece of work has not saved yet. */
export async function readUnderLock(file: string, read: () => Promise<string | null>): Promise<string | null> {
  const store = now();
  const pending = store?.piece?.files.get(file);
  if (pending) return pending.text;
  return store?.files ? store.files.read(file, read) : read();
}
