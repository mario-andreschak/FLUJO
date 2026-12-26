import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, promises as fs, type WriteStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { getWorkspaceDataDir } from '@/utils/workspace';

const UPLOAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** An upload nobody used for this long was left behind by a page that is gone. */
const ABANDONED_AFTER_MS = 7 * 86_400_000;

export interface UploadedFile {
  path: string;
  size: number;
}

/** The disk has no room for a file; nothing of it stays there. */
export class DiskFullError extends Error {
  readonly code = 'ENOSPC';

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

export function uploadPath(id: string): string {
  if (!isUploadId(id)) throw new Error('Invalid upload id.');
  return path.join(uploadsDir(), id);
}

async function readyUploadsDir(): Promise<string> {
  const directory = uploadsDir();
  await fs.mkdir(directory, { recursive: true });
  return directory;
}

/** Where a file that FLUJO makes itself may lie as long as it is on its way. */
export async function newUploadPath(id: string): Promise<string> {
  await readyUploadsDir();
  return uploadPath(id);
}

async function freeBytes(directory: string): Promise<number> {
  const stats = await fs.statfs(directory);
  return stats.bavail * stats.bsize;
}

/** Removes uploads of pages that are gone; part of the hourly clean-up. */
export async function sweepAbandonedUploads(now = Date.now()): Promise<{ removed: number }> {
  const directory = uploadsDir();
  const names = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  let removed = 0;
  for (const name of names.filter(isUploadId)) {
    const file = path.join(directory, name);
    const stats = await fs.stat(file).catch(() => undefined);
    if (!stats || now - stats.mtimeMs <= ABANDONED_AFTER_MS) continue;
    await fs.rm(file, { force: true });
    removed++;
  }
  return { removed };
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
  const received = (await uploadedFile(id))?.size ?? 0;
  if (offset > received) throw new UploadGapError(received);
  const free = await freeBytes(directory);
  if (totalBytes - received > free) {
    await discardUpload(id);
    throw new DiskFullError(totalBytes - received, free);
  }

  const target = createWriteStream(file, { flags: received === 0 ? 'w' : 'r+', start: offset });
  try {
    await pipeline(body ? Readable.fromWeb(body as NodeReadableStream) : Readable.from([]), target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOSPC') throw error;
    await discardUpload(id);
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

/**
 * A text FLUJO makes itself, such as the text of a document, written next to
 * the uploads while it comes. It takes at most half of what the disk has free,
 * so a small file with endless text in it never fills the disk.
 */
export class TextUpload {
  private readonly id = randomUUID();
  private stream?: WriteStream;
  private failure?: NodeJS.ErrnoException;
  private bytes = 0;

  private constructor(private readonly free: number) {}

  static async create(): Promise<TextUpload> {
    return new TextUpload(await freeBytes(await readyUploadsDir()));
  }

  write(text: string): void {
    this.stream ??= createWriteStream(uploadPath(this.id)).on('error', error => { this.failure ??= error; });
    this.stream.write(text);
    this.bytes += Buffer.byteLength(text);
  }

  async settled(): Promise<void> {
    if (this.stream?.writableNeedDrain && !this.failure) await once(this.stream, 'drain').catch(() => undefined);
    if (this.failure && this.failure.code !== 'ENOSPC') throw this.failure;
    if (this.failure || this.bytes > this.free / 2) throw new DiskFullError(this.bytes, this.free);
  }

  /** The id of the finished text, or undefined when nothing was written. */
  async finish(): Promise<string | undefined> {
    await this.settled();
    if (!this.stream) return undefined;
    await finished(this.stream.end()).catch(() => undefined);
    await this.settled();
    return this.id;
  }

  async discard(): Promise<void> {
    if (!this.stream) return;
    this.stream.destroy();
    await finished(this.stream).catch(() => undefined);
    await discardUpload(this.id);
  }
}

export async function discardUpload(id: string): Promise<void> {
  await fs.rm(uploadPath(id), { force: true });
}
