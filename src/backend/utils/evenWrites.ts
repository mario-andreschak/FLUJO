import type { FileHandle } from 'node:fs/promises';
import { savesBegun, savesUnderWay } from '@/utils/savesUnderWay';

const SMALLEST_PORTION = 2 * 1024 ** 2;
/** How long the disk may be busy with one portion while others save, and while nobody else needs it. */
const BUSY_MS = { shared: 5, alone: 100 };

/**
 * Puts a long write onto the disk in even portions. Without them the system collects some hundred megabytes and writes
 * them in one go, and a chat that saves a message meanwhile waits behind all of it.
 */
export function evenWrites(file: FileHandle) {
  let unsaved = 0;
  let portion = SMALLEST_PORTION;
  let begun = savesBegun();
  let isShared = false;
  let onItsWay: Promise<void> = Promise.resolve();
  const put = async (bytes: number) => {
    const started = performance.now();
    await file.datasync();
    const tookMs = performance.now() - started;
    isShared = savesBegun() !== begun;
    begun = savesBegun();
    portion = Math.max(SMALLEST_PORTION, Math.min(2 * bytes, bytes * (isShared ? BUSY_MS.shared : BUSY_MS.alone) / tookMs));
  };
  return {
    /** So many bytes were written. Resolves when more may come: at once while nobody else saves, so that the next portion is prepared meanwhile. */
    async wrote(bytes: number): Promise<void> {
      unsaved += bytes;
      if (unsaved < portion) return;
      await onItsWay;
      onItsWay = put(unsaved);
      onItsWay.catch(() => undefined);
      unsaved = 0;
      if (!isShared) return;
      await onItsWay;
      await savesUnderWay();
    },
    async save(): Promise<void> {
      await onItsWay;
      await file.datasync();
      unsaved = 0;
    },
  };
}

export async function writeEvenly(file: FileHandle, chunks: AsyncIterable<Buffer>): Promise<void> {
  const { wrote } = evenWrites(file);
  for await (const chunk of chunks) {
    await file.writeFile(chunk);
    await wrote(chunk.length);
  }
}
