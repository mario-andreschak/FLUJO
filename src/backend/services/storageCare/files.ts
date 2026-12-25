import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readAhead } from '@/utils/readAhead';
import { isNotThere, retryTransientFileOperation } from '@/utils/transientFileRetry';

export interface StoredFile {
  /** Path below the workspace folder, with `/`. */
  name: string;
  file: string;
  size: number;
  mtimeMs: number;
}

interface StoredFilesOptions {
  skip?: (name: string) => boolean;
  /** Goes on without what cannot be read. Never for a search that decides what is deleted. */
  leaveOutUnreadable?: true;
}

/** Every file below `root`, one folder at a time. Links are not followed; what disappears on the way is left out. */
export async function* storedFiles(root: string, { skip = () => false, leaveOutUnreadable }: StoredFilesOptions = {}): AsyncGenerator<StoredFile> {
  const look = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await retryTransientFileOperation(read, { label: 'storage-care-look' });
    } catch (error) {
      if (leaveOutUnreadable || isNotThere(error)) return null;
      throw error;
    }
  };
  const open = [''];
  while (open.length) {
    const folder = open.pop()!;
    const files: string[] = [];
    for (const entry of await look(() => fs.readdir(path.join(root, folder), { withFileTypes: true })) ?? []) {
      const name = folder ? `${folder}/${entry.name}` : entry.name;
      if (skip(name)) continue;
      if (entry.isDirectory()) open.push(name);
      else if (entry.isFile()) files.push(name);
    }
    const stored = readAhead(files, async (name) => {
      const file = path.join(root, name);
      const stats = await look(() => fs.stat(file));
      return stats && { name, file, size: stats.size, mtimeMs: stats.mtimeMs };
    });
    for await (const file of stored) if (file) yield file;
  }
}
