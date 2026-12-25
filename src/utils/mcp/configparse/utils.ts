import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FileExistsResult } from './types';

/** Whether a file is in the repository, and what is in it when `readContent` asks for it. */
export async function checkFileExists(repoPath: string, filePath: string, readContent = false): Promise<FileExistsResult> {
  try {
    const file = await fs.open(path.join(repoPath, filePath), 'r');
    try {
      if (!(await file.stat()).isFile()) return { exists: false };
      return { exists: true, content: readContent ? await file.readFile('utf8') : undefined };
    } finally { await file.close(); }
  } catch {
    return { exists: false };
  }
}

export async function readFile(repoPath: string, filePath: string): Promise<string | null> {
  return (await checkFileExists(repoPath, filePath, true)).content || null;
}
