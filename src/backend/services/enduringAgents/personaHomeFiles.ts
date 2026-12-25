import { promises as fs } from 'node:fs';
import path from 'node:path';
import { openArchiveFile } from '@/backend/execution/flow/modelTurnStore';
import type { LeftOutReason } from '@/shared/types/backup';
import { isNotThere } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';

/** A file in the home of an agent. Its name starts with the id of the agent. */
export interface HomeFile { name: string; size: number }

const placeOf = (name: string) => path.join(getWorkspaceDataDir(), 'userdata', 'personas', ...name.split('/'));

/** What an agent keeps in its home at this moment. Links and folders that cannot be read are told to `skip`. */
export async function* homeFiles(personaId: string, skip: (name: string, reason: LeftOutReason) => void): AsyncGenerator<HomeFile> {
  const pending = [personaId];
  while (pending.length) {
    const name = pending.pop()!;
    try {
      const stats = await fs.lstat(placeOf(name));
      if (stats.isFile()) yield { name, size: stats.size };
      else if (stats.isDirectory()) pending.push(...(await fs.readdir(placeOf(name))).sort().reverse().map(entry => `${name}/${entry}`));
      else skip(name, 'link');
    } catch (error) {
      if (!isNotThere(error)) skip(name, 'unreadable');
    }
  }
}

/** The file up to the size it has now, or nothing when it is gone. */
export async function openHomeFile({ name }: HomeFile): Promise<{ size: number; chunks: AsyncIterable<Buffer> } | undefined> {
  const handle = await openArchiveFile(placeOf(name));
  if (!handle) return undefined;
  const { size } = await handle.stat();
  const read = async function* () {
    try {
      if (size > 0) yield* handle.createReadStream({ end: size - 1, autoClose: false }) as AsyncIterable<Buffer>;
    } finally { await handle.close(); }
  };
  return { size, chunks: read() };
}
