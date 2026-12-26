import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { createLogger } from '@/utils/logger';
import { isNotThere, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';

const log = createLogger('utils/storage/packedPages');
const pack = promisify(gzip);
const unpack = promisify(gunzip);

/**
 * Older entries of a history, moved out of the file that every change rewrites.
 * A folder of gzip files, one JSON array each; the highest number is the newest.
 * Entries are never thrown away here.
 *
 * Writers call this inside the lock or write chain of the history they pack,
 * and pack entries before they take them out of their own file. A crash between
 * the two leaves entries in both places: the reader shows them once, and the
 * next packing finishes the move.
 */
const PAGE_FILE = /^(\d{8})\.json\.gz$/;

/** Missing or damaged gives undefined. */
export async function readPackedJson(file: string): Promise<unknown> {
  let packed: Buffer;
  try {
    packed = await retryTransientFileOperation(() => fs.readFile(file), { label: 'packed-json-read' });
  } catch (error) {
    if (isNotThere(error)) return undefined;
    throw error;
  }
  try {
    return JSON.parse((await unpack(packed)).toString('utf8'));
  } catch (error) {
    log.warn(`Packed file ${file} is damaged and left out`, error);
    return undefined;
  }
}

export async function writePackedJson(file: string, value: unknown): Promise<void> {
  const packed = await pack(JSON.stringify(value));
  const temporary = `${file}.tmp.${randomUUID()}`;
  await withWorkspaceMutation(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.writeFile(temporary, packed, { flag: 'wx', flush: true });
      await replaceFileWithRetry(temporary, file, { label: 'packed-json' });
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  });
}

const pageFile = (directory: string, page: number) => path.join(directory, `${String(page).padStart(8, '0')}.json.gz`);

/** Page numbers, newest first. */
export async function listPackedPages(directory: string): Promise<number[]> {
  try {
    return (await fs.readdir(directory))
      .flatMap((name) => PAGE_FILE.exec(name)?.[1] ?? [])
      .map(Number)
      .sort((left, right) => right - left);
  } catch (error) {
    if (isNotThere(error)) return [];
    throw error;
  }
}

export async function readPackedPage<T>(directory: string, page: number): Promise<T[]> {
  const entries = await readPackedJson(pageFile(directory, page));
  return Array.isArray(entries) ? entries as T[] : [];
}

export async function writePackedPage(directory: string, page: number, items: readonly unknown[]): Promise<void> {
  await writePackedJson(pageFile(directory, page), items);
}

/** Text of one page before it is packed. One longer entry makes a page of its own. */
export const PAGE_CHARS = 4 * 1024 * 1024;

/** How many of the newest entries fit both sizes; the newest one always does. */
export function recentCount(entries: readonly unknown[], limit: number, limitChars = PAGE_CHARS): number {
  let count = 0;
  let chars = 0;
  for (let index = entries.length - 1; index >= 0 && count < limit; index--) {
    chars += JSON.stringify(entries[index]).length + 1;
    if (count > 0 && chars > limitChars) break;
    count += 1;
  }
  return count;
}

/** The entries in their order, cut into pages that fit both sizes. */
export function inPages<T>(entries: readonly T[], limit = Infinity): T[][] {
  const pages: T[][] = [];
  let room = 0;
  for (const entry of entries) {
    const chars = JSON.stringify(entry).length + 1;
    if (!pages.length || pages.at(-1)!.length >= limit || chars > room) {
      pages.push([]);
      room = PAGE_CHARS;
    }
    pages.at(-1)!.push(entry);
    room -= chars;
  }
  return pages;
}

/** Fills up the newest page first. An entry packed before is replaced. */
export async function packEntries<T>(directory: string, entries: readonly T[], idOf: (entry: T) => string, limit?: number): Promise<void> {
  const packed = new Set(entries.map(idOf));
  const pages = await listPackedPages(directory);
  let next = (pages[0] ?? 0) + 1;
  let stayed: T[] = [];
  for (const [index, page] of pages.entries()) {
    const stored = await readPackedPage<T>(directory, page);
    if (!stored.length || (index > 0 && !stored.some((entry) => packed.has(idOf(entry))))) break;
    stayed = [...stored.filter((entry) => !packed.has(idOf(entry))), ...stayed];
    next = page;
  }
  for (const page of inPages([...stayed, ...entries], limit)) await writePackedPage(directory, next++, page);
}

/** Puts the pages of one history before those of another. Cut short, it goes on where it stopped. */
export async function movePackedPages(from: string, to: string): Promise<void> {
  const older = await listPackedPages(from);
  if (older.length === 0) return;
  await withWorkspaceMutation(async () => {
    await fs.mkdir(to, { recursive: true });
    for (const page of await listPackedPages(to)) await replaceFileWithRetry(pageFile(to, page), pageFile(to, page + older[0]), { label: 'packed-page' });
    for (const page of older) await replaceFileWithRetry(pageFile(from, page), pageFile(to, page), { label: 'packed-page' });
    await fs.rm(from, { recursive: true, force: true });
  });
}

export interface HistoryPage<T> {
  /** Oldest first. */
  entries: T[];
  /** Pass it as `before` for the entries before these; null at the very first. */
  older: number | null;
}

/** The entries that are not packed yet, or with `before` the packed page an earlier answer named as `older`. */
export async function historyPage<T>(
  directory: string,
  recent: T[],
  idOf: (entry: T) => string,
  before?: number,
): Promise<HistoryPage<T>> {
  const pages = await listPackedPages(directory);
  if (before === undefined) return { entries: recent, older: pages[0] ?? null };
  const unpacked = new Set(recent.map(idOf));
  return {
    entries: (await readPackedPage<T>(directory, before)).filter((entry) => !unpacked.has(idOf(entry))),
    older: pages.find((page) => page < before) ?? null,
  };
}

/** The `before` of a request: undefined for the newest entries, null when it is not one FLUJO gave out. */
export function parseHistoryCursor(value: string | null): number | undefined | null {
  if (value === null) return undefined;
  return /^\d{1,8}$/.test(value) ? Number(value) : null;
}

export async function deletePackedPages(directory: string): Promise<void> {
  if (!(await listPackedPages(directory)).length) return;
  await withWorkspaceMutation(() => fs.rm(directory, { recursive: true, force: true }));
}
