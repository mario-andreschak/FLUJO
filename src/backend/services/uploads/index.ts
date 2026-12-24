import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { getWorkspaceDataDir } from '@/utils/workspace';

const UPLOAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** An upload nobody used for this long was left behind by a page that is gone. */
const ABANDONED_AFTER_MS = 7 * 86_400_000;

export interface UploadedFile {
  path: string;
  size: number;
}

const uploadsDir = () => path.join(getWorkspaceDataDir(), 'uploads');

export const isUploadId = (id: unknown): id is string => typeof id === 'string' && UPLOAD_ID.test(id);

export function uploadPath(id: string): string {
  if (!isUploadId(id)) throw new Error('Invalid upload id.');
  return path.join(uploadsDir(), id);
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

/** Writes a file as it comes in, so its size is limited by the disk alone. A file that is sent again lands on itself. */
export async function receiveUpload(id: string, body: ReadableStream<Uint8Array> | null): Promise<number> {
  const file = uploadPath(id);
  await fs.mkdir(uploadsDir(), { recursive: true });
  const target = createWriteStream(file);
  try {
    await pipeline(body ? Readable.fromWeb(body as NodeReadableStream) : Readable.from([]), target);
  } catch (error) {
    await discardUpload(id);
    throw error;
  }
  return target.bytesWritten;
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

export async function discardUpload(id: string): Promise<void> {
  await fs.rm(uploadPath(id), { force: true });
}
