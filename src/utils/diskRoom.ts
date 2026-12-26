import { promises as fs } from 'node:fs';
import path from 'node:path';
import { diskErrorCode, isDiskFull } from '@/utils/transientFileRetry';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';

const LOOK_AGAIN_MS = 5_000;

interface Missing { folder: string; bytes: number; look?: ReturnType<typeof setInterval> }
const host = globalThis as typeof globalThis & { __flujoMissingRoom?: Missing };

/** FLUJO could not save something for lack of room, and there is still no room for it. */
export const isRoomMissing = (): boolean => host.__flujoMissingRoom !== undefined;

/** What still fits on the disk of a folder, which may not be there yet. */
async function roomIn(folder: string): Promise<number> {
  try {
    const { bavail, bsize, files, ffree } = await fs.statfs(folder);
    return files > 0 && ffree === 0 ? 0 : bavail * bsize;
  } catch (error) {
    const parent = path.dirname(folder);
    if (parent === folder) throw error;
    return roomIn(parent);
  }
}

function setMissing(missing: Missing | undefined): void {
  const isNews = isRoomMissing() !== (missing !== undefined);
  clearInterval(host.__flujoMissingRoom?.look);
  host.__flujoMissingRoom = missing;
  if (isNews) tellChangeEverywhere('fleet');
}

async function lookForRoom(missing: Missing): Promise<void> {
  const room = await roomIn(missing.folder).catch(() => 0);
  if (host.__flujoMissingRoom === missing && room >= missing.bytes) setMissing(undefined);
}

/** Saves something. When the disk has no room for it, FLUJO says so until as much fits again. */
export async function savingInto<T>(folder: string, save: () => Promise<T>, size: () => number = () => 0): Promise<T> {
  try {
    const saved = await save();
    if (host.__flujoMissingRoom && !host.__flujoMissingRoom.look) setMissing(undefined);
    return saved;
  } catch (error) {
    if (isDiskFull(error)) {
      const missing: Missing = { folder, bytes: Math.max(size(), await roomIn(folder).catch(() => 0) + 1) };
      // The room of a person's quota is not known: the next save that works shows that there is some.
      if (diskErrorCode(error) === 'ENOSPC') missing.look = setInterval(() => { void lookForRoom(missing); }, LOOK_AGAIN_MS).unref();
      setMissing(missing);
    }
    throw error;
  }
}
