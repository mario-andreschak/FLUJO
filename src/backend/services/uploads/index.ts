import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/uploads');

const UPLOAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** An upload nobody used for this long was left behind by a page that is gone. */
const ABANDONED_AFTER_MS = 7 * 86_400_000;

export interface UploadedFile {
  path: string;
  size: number;
}

/** The disk has no room for a file; nothing of it was written. */
export class DiskFullError extends Error {
  constructor(readonly neededBytes: number, readonly freeBytes: number) {
    super('There is not enough free space on the disk for this file.');
  }
}

/** The sender is ahead of what arrived here and goes on from `received`. */
export class UploadGapError extends Error {
  constructor(readonly received: number) {
    super(`The upload goes on at byte ${received}.`);
  }
}

const uploadsDir = () => path.join(getWorkspaceDataDir(), 'uploads');

export const isUploadId = (id: unknown): id is string => typeof id === 'string' && UPLOAD_ID.test(id);

function uploadPath(id: string): string {
  if (!isUploadId(id)) throw new Error('Invalid upload id.');
  return path.join(uploadsDir(), id);
}

async function readyUploadsDir(): Promise<string> {
  const directory = uploadsDir();
  await fs.mkdir(directory, { recursive: true });
  return directory;
}

async function freeBytes(directory: string): Promise<number> {
  const stats = await fs.statfs(directory);
  return stats.bavail * stats.bsize;
}

async function removeAbandoned(directory: string): Promise<void> {
  for (const name of await fs.readdir(directory)) {
    if (!isUploadId(name)) continue;
    const file = path.join(directory, name);
    const stats = await fs.stat(file).catch(() => undefined);
    if (stats && Date.now() - stats.mtimeMs > ABANDONED_AFTER_MS) await fs.rm(file, { force: true });
  }
}

/**
 * Writes one part of a file at its place. A file may come in as many parts as
 * it needs, so its size is limited by the disk alone; a part that is sent again
 * lands on itself. Returns how many bytes are there now.
 */
export async function receiveUpload(
  id: string,
  body: ReadableStream<Uint8Array> | null,
  { offset = 0, totalBytes = 0 }: { offset?: number; totalBytes?: number } = {},
): Promise<number> {
  const file = uploadPath(id);
  const directory = await readyUploadsDir();
  if (offset === 0) await removeAbandoned(directory).catch(error => log.warn('Could not remove abandoned uploads', error));
  const received = (await uploadedFile(id))?.size ?? 0;
  if (offset > received) throw new UploadGapError(received);
  const free = await freeBytes(directory);
  if (totalBytes - received > free) throw new DiskFullError(totalBytes - received, free);

  const target = createWriteStream(file, { flags: received === 0 ? 'w' : 'r+', start: offset });
  try {
    await pipeline(body ? Readable.fromWeb(body as NodeReadableStream) : Readable.from([]), target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOSPC') throw error;
    await fs.truncate(file, offset);
    throw new DiskFullError(Math.max(totalBytes - offset, target.bytesWritten), await freeBytes(directory));
  }
  return Math.max(received, offset + target.bytesWritten);
}

export async function uploadedFile(id: string): Promise<UploadedFile | undefined> {
  const file = uploadPath(id);
  try {
    return { path: file, size: (await fs.stat(file)).size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Puts a text FLUJO made itself, such as the text of a document, next to the uploads. */
export async function storeAsUpload(text: string): Promise<string> {
  const id = randomUUID();
  const free = await freeBytes(await readyUploadsDir());
  const bytes = Buffer.byteLength(text);
  if (bytes > free) throw new DiskFullError(bytes, free);
  await fs.writeFile(uploadPath(id), text);
  return id;
}

export async function discardUpload(id: string): Promise<void> {
  await fs.rm(uploadPath(id), { force: true });
}
