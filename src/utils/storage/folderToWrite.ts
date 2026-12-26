import { promises as fs, type BigIntStats } from 'node:fs';

/** Looks at a folder that is about to be written into, and makes it when there is none. */
export async function lookAtFolderToWrite(folder: string): Promise<BigIntStats> {
  const look = () => fs.lstat(folder, { bigint: true });
  try { return await look(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await fs.mkdir(folder, { recursive: true });
  return look();
}
