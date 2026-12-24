import { promises as fs } from 'node:fs';
import type { StorageUsage } from '@/shared/types/storageUsage';
import { getDataDir } from '@/utils/paths';

const GB = 1024 ** 3;

/** Short: less than a tenth of the disk is free, on a large disk less than 5 GB. */
export async function diskSpace(): Promise<StorageUsage['disk']> {
  const { bavail, blocks, bsize } = await fs.statfs(getDataDir());
  const free = bavail * bsize;
  const total = blocks * bsize;
  return { free, total, short: free < Math.min(total / 10, 5 * GB) };
}
