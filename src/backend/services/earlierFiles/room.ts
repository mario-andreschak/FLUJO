import { diskSpace, diskSpaceToKeepFree } from '@/backend/services/storageCare/diskSpace';
import type { SavedFileLimits } from '@/shared/types/earlierFiles';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { clearItem, loadItem } from '@/utils/storage/backend';

const log = createLogger('backend/services/earlierFiles/room');

const GB = 1024 ** 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const SHARE_OF_THE_DISK = 1 / 20;

/** Limits somebody set before FLUJO decided this by itself. They count until they are given back. */
export async function savedFileLimits(): Promise<SavedFileLimits | null> {
  try {
    const saved = await loadItem<{ enabled?: unknown; automaticCleanup?: unknown; maxBytes?: unknown; maxAgeMs?: unknown } | undefined>(StorageKey.SNAPSHOT_RETENTION_POLICY, undefined);
    if (typeof saved?.maxBytes !== 'number' || typeof saved.maxAgeMs !== 'number') return null;
    return {
      isTidied: saved.enabled === true && saved.automaticCleanup === true,
      most: saved.maxBytes,
      ...(saved.maxAgeMs < Number.MAX_SAFE_INTEGER ? { days: saved.maxAgeMs / DAY_MS } : {}),
    };
  } catch (error) {
    log.warn('The limits for earlier files could not be read. FLUJO decides them.', error);
    return null;
  }
}

export const forgetSavedFileLimits = (): Promise<void> => clearItem(StorageKey.SNAPSHOT_RETENTION_POLICY);

export interface RoomForFiles {
  most: number;
  /** Of that, what files may take that are only kept in case something changes them. */
  inCase: number;
  /** What was needed last before this time goes. */
  oldest?: number;
  /** So much of the disk stays free for everything else. */
  keepFree: number;
}

/** How much of the disk earlier states of files may take: a twentieth of it, and at least 5 GB. Half of that is for copies made in case. */
export async function roomForEarlierFiles(): Promise<RoomForFiles> {
  const [saved, total, keepFree] = await Promise.all([
    savedFileLimits(), diskSpace().then(disk => disk.total, () => 0), diskSpaceToKeepFree().catch(() => 0),
  ]);
  const most = Math.max(5 * GB, Math.floor(total * SHARE_OF_THE_DISK));
  if (!saved) return { most, inCase: most / 2, keepFree };
  if (!saved.isTidied) return { most: Math.max(saved.most, total), inCase: most / 2, keepFree };
  return { most: saved.most, inCase: saved.most / 2, keepFree, ...(saved.days === undefined ? {} : { oldest: Date.now() - saved.days * DAY_MS }) };
}
