import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { shortTurn } from '@/utils/shortTurn';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { writeFileAtomic } from './backend';
import type { FileMark } from './storedChanges';

const log = createLogger('utils/storage/folderIndex');
const WRITE_EVERY_MS = 2_000;
const LONGEST_PAUSE_MS = 30_000;
const FILES_AT_ONCE = 8;
export const FILES_AT_ONCE_WHEN_SOMEBODY_WAITS = 64;

export interface ChangedFile { id: string; file?: FileMark }

interface FolderIndexOptions<Entry> {
  /** Where the index is saved. */
  indexFile: string;
  /** The folder it is about. Each item has its own file there. */
  folder: string;
  /** Another one as soon as the entries are made in another way. */
  version: string | number;
  /** Reads these files, the newest first, and sets each. One without `file` could not be looked at. */
  read(files: ReadonlyArray<ChangedFile>): Promise<void>;
  /** The file of this item is gone. */
  remove(id: string): void;
  /** Puts a saved entry in place itself. One that another version made comes without its file, so the file is read again. */
  take?(id: string, entry: Entry | undefined, file: FileMark | undefined): void;
}

// Next bundles this module more than once; all copies share what is not saved yet.
const host = globalThis as typeof globalThis & { __flujoUnsavedIndexes?: Set<FolderIndex<unknown>> };
const unsaved = host.__flujoUnsavedIndexes ??= new Set();

/** The files of a folder that hold an item each, by id. */
export async function idsIn(folder: string): Promise<string[]> {
  try {
    const files = await retryTransientFileOperation(() => fs.readdir(folder), { label: 'index-folder' });
    return files.flatMap((file) => /^[A-Za-z0-9_-]+\.json$/.test(file) ? [file.slice(0, -5)] : []);
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return [];
    throw error;
  }
}

export async function markOf(file: string): Promise<FileMark | undefined> {
  try {
    const { mtimeMs, size } = await retryTransientFileOperation(() => fs.stat(file), { label: 'index-stat' });
    return { mtimeMs, size };
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

const isSameFile = (left: FileMark | undefined, right: FileMark) => left?.mtimeMs === right.mtimeMs && left.size === right.size;

export async function inParallel<Item>(items: readonly Item[], task: (item: Item) => Promise<void>, atOnce = FILES_AT_ONCE): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  }));
}

/**
 * A small list of what the files of one folder hold, so nobody opens them all to show a few or to count them. It is
 * saved in a file of its own soon after each change. After a start it answers from that file, and `compare` finds the
 * files that changed meanwhile by their time and size.
 */
export class FolderIndex<Entry> {
  readonly entries = new Map<string, Entry>();
  /** The file each entry was made from, also of the items that have none. */
  readonly files = new Map<string, FileMark>();
  private loading?: Promise<boolean>;
  private comparing?: Promise<void>;
  private saving?: Promise<void>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private isChanged = false;
  private refusals = 0;
  /** Writes it now. What the storage refuses is thrown and not tried again. */
  readonly write: () => Promise<void>;

  constructor(private readonly options: FolderIndexOptions<Entry>) {
    this.write = bindToCurrentWorkspace(() => this.writeIndex());
  }

  /** Without an entry the item is left out, and with its `file` it is not read again to find that out. */
  set(id: string, entry: Entry | undefined, file: FileMark | undefined): void {
    this.put(id, entry, file);
    this.saveSoon();
  }

  /** The same for what is saved already. */
  put(id: string, entry: Entry | undefined, file: FileMark | undefined): void {
    if (entry === undefined) this.entries.delete(id);
    else this.entries.set(id, entry);
    if (file) this.files.set(id, file);
    else this.files.delete(id);
  }

  /** Whether there was a saved index. What was set before it is loaded is newer and stays. */
  load(): Promise<boolean> {
    return this.loading ??= this.readIndex();
  }

  /** Looks at every file and reads those the index does not know in this state. */
  compare(atOnce?: number): Promise<void> {
    return this.comparing ??= this.compareAll(atOnce).finally(() => { this.comparing = undefined; });
  }

  /** The whole file is written each time, so a long list waits longer. After a crash the files of that time are read again. */
  saveSoon(): void {
    this.isChanged = true;
    unsaved.add(this);
    if (this.saveTimer || this.saving) return;
    const pause = Math.min(LONGEST_PAUSE_MS, WRITE_EVERY_MS * 2 ** this.refusals);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.save();
    }, Math.max(pause, this.files.size));
    this.saveTimer.unref?.();
  }

  /** Resolves once everything that was set is saved, as far as the storage takes it. */
  async save(): Promise<void> {
    while (this.saving) await this.saving;
    if (!this.isChanged) return;
    this.isChanged = false;
    this.saving = this.write().then(() => {
      this.refusals = 0;
      if (!this.isChanged) unsaved.delete(this);
    }, (error) => {
      this.isChanged = true;
      this.refusals += 1;
      if (this.refusals === 1) log.warn('Could not save an index; it is tried again until it is saved.', { file: this.options.indexFile, error });
    });
    await this.saving;
    this.saving = undefined;
    if (this.isChanged) this.saveSoon();
  }

  private async writeIndex(): Promise<void> {
    // Without the folder there is nothing to remember, and a workspace that was removed must not come back.
    if (!await markOf(this.options.folder)) return;
    const lines = [`[${JSON.stringify({ version: this.options.version })}`];
    for (const id of new Set([...this.entries.keys(), ...this.files.keys()])) {
      await shortTurn();
      lines.push(`,${JSON.stringify([id, this.entries.get(id) ?? null, this.files.get(id) ?? null])}`);
    }
    await writeFileAtomic(this.options.indexFile, [...lines, ']'].join('\n'));
  }

  private async readIndex(): Promise<boolean> {
    try {
      const text = await retryTransientFileOperation(() => fs.readFile(this.options.indexFile, 'utf8'), { label: 'index-read' });
      const [head, ...lines] = text.split('\n');
      const isCurrent = (JSON.parse(head.slice(1)) as { version?: unknown }).version === this.options.version;
      const { take } = this.options;
      if (!isCurrent && !take) return false;
      for (const line of lines.slice(0, -1)) {
        await shortTurn();
        const [id, entry, file] = JSON.parse(line.slice(1)) as [string, Entry | null, FileMark | null];
        const known = isCurrent && file ? file : undefined;
        if (take) take(id, entry ?? undefined, known);
        else if (!this.entries.has(id) && !this.files.has(id)) this.put(id, entry ?? undefined, known);
      }
      return true;
    } catch (error) {
      if (fileErrorCode(error) !== 'ENOENT') log.warn('A saved index could not be read; it is made again.', { file: this.options.indexFile, error });
      return false;
    }
  }

  /** Leaves out what has no file any more, without opening any. Returns what is there. */
  async forgetGone(): Promise<string[]> {
    await this.load();
    const { folder } = this.options;
    const ids = await idsIn(folder);
    const there = new Set(ids);
    for (const id of new Set([...this.entries.keys(), ...this.files.keys()])) {
      if (there.has(id)) continue;
      const [entry, file] = [this.entries.get(id), this.files.get(id)];
      const isGone = !await markOf(path.join(folder, `${id}.json`));
      if (isGone && this.entries.get(id) === entry && this.files.get(id) === file) this.options.remove(id);
    }
    return ids;
  }

  private async compareAll(atOnce?: number): Promise<void> {
    const ids = await this.forgetGone();
    const { folder } = this.options;
    const others: ChangedFile[] = [];
    await inParallel(ids, async (id) => {
      try {
        const file = await markOf(path.join(folder, `${id}.json`));
        if (file && !isSameFile(this.files.get(id), file)) others.push({ id, file });
      } catch {
        others.push({ id });
      }
    }, atOnce);
    others.sort((left, right) => (right.file?.mtimeMs ?? 0) - (left.file?.mtimeMs ?? 0));
    if (others.length > 0) await this.options.read(others);
  }
}

/** Before FLUJO ends: saves what changed since the last time. */
export async function saveIndexesNow(): Promise<void> {
  await Promise.all([...unsaved].map((index) => index.save()));
}
