import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runWithConcurrency } from '@/backend/services/mcp/utils/boundedConcurrency';
import { copyChangingFile } from './copyChangingFile';
import { onePerProcessor } from './waitingLine';

/** Windows lets only administrators make a link to a folder, but anybody a junction. */
async function copyLink(source: string, destination: string): Promise<void> {
  const isFolder = process.platform === 'win32' && await fs.stat(source).then(stats => stats.isDirectory(), () => false);
  await fs.symlink(await fs.readlink(source), destination, isFolder ? 'junction' : undefined);
}

async function copyFile(source: string, destination: string): Promise<void> {
  await copyChangingFile(source, destination);
  const { mode, atime, mtime } = await fs.stat(source);
  await fs.chmod(destination, mode);
  await fs.utimes(destination, atime, mtime);
}

/** Copies a folder with everything in it. Links lead where they led before. */
export async function copyFolder(source: string, destination: string, signal?: AbortSignal): Promise<void> {
  await fs.mkdir(destination, { recursive: true });
  const entries = await fs.readdir(source, { recursive: true, withFileTypes: true });
  const placeOf = (entry: typeof entries[number]) => path.join(destination, path.relative(source, entry.parentPath), entry.name);
  for (const folder of entries.filter(entry => entry.isDirectory())) await fs.mkdir(placeOf(folder), { recursive: true });
  const failures: unknown[] = [];
  await runWithConcurrency(entries.filter(entry => entry.isFile() || entry.isSymbolicLink()), onePerProcessor(), async entry => {
    if (failures.length) return;
    try {
      signal?.throwIfAborted();
      await (entry.isFile() ? copyFile : copyLink)(path.join(entry.parentPath, entry.name), placeOf(entry));
    } catch (error) {
      failures.push(error);
    }
  });
  if (failures.length) throw failures[0];
}
