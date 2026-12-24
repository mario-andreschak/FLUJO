import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';

export interface StoredFile {
  /** Path below the workspace folder, with `/`. */
  name: string;
  file: string;
  size: number;
  mtimeMs: number;
}

/** Every file below `root`, one folder at a time. Links are not followed; what disappears on the way is left out. */
export async function* storedFiles(root: string, skip: (name: string) => boolean = () => false): AsyncGenerator<StoredFile> {
  const open = [''];
  while (open.length) {
    const folder = open.pop()!;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(path.join(root, folder), { withFileTypes: true });
    } catch {
      continue;
    }
    const files: string[] = [];
    for (const entry of entries) {
      const name = folder ? `${folder}/${entry.name}` : entry.name;
      if (skip(name)) continue;
      if (entry.isDirectory()) open.push(name);
      else if (entry.isFile()) files.push(name);
    }
    const stored = await Promise.all(files.map(async (name) => {
      const file = path.join(root, name);
      const stats = await fs.stat(file).catch(() => null);
      return stats && { name, file, size: stats.size, mtimeMs: stats.mtimeMs };
    }));
    for (const file of stored) if (file) yield file;
  }
}
