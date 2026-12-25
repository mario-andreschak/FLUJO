import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FileExistsResult } from './types';

/** Whether a file is in the repository, and what is in it when `readContent` asks for it. */
export async function checkFileExists(repoPath: string, filePath: string, readContent = false): Promise<FileExistsResult> {
  const file = path.join(repoPath, filePath);
  try {
    if (!(await fs.stat(file)).isFile()) return { exists: false };
    return { exists: true, content: readContent ? await fs.readFile(file, 'utf8') : undefined };
  } catch {
    return { exists: false };
  }
}

export async function readFile(repoPath: string, filePath: string): Promise<string | null> {
  return (await checkFileExists(repoPath, filePath, true)).content || null;
}
