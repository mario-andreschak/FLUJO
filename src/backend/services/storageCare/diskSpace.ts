import { promises as fs } from 'node:fs';
import type { StorageUsage } from '@/shared/types/storageUsage';
import { getDataDir } from '@/utils/paths';

const GB = 1024 ** 3;

/** Short: less than a tenth of the disk is free, on a large disk less than 5 GB. */
const enough = (total: number) => Math.min(total / 10, 5 * GB);

export async function diskSpace(): Promise<StorageUsage['disk']> {
  const { bavail, blocks, bsize } = await fs.statfs(getDataDir());
  const free = bavail * bsize;
  const total = blocks * bsize;
  return { free, total, short: free < enough(total) };
}

/** How many bytes have to stay free on this disk. With fewer it is short. */
export async function diskSpaceToKeepFree(): Promise<number> {
  return enough((await diskSpace()).total);
}

/** How many bytes have to be freed until the disk is not short any more. */
export async function missingDiskSpace(): Promise<number> {
  const { free, total } = await diskSpace();
  return Math.max(0, enough(total) - free);
}
