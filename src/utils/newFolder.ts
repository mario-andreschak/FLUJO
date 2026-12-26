import { promises as fs } from 'node:fs';
import path from 'node:path';

const LONG_FORM = /^\\\\\?\\(UNC\\)?/;

/** A new folder whose name begins with `prefix`. Alone among the file calls, `mkdtemp` refuses paths over about 248 characters on Windows unless they are in the long form. */
export async function newFolder(prefix: string): Promise<string> {
  const created = await fs.mkdtemp(path.toNamespacedPath(prefix));
  return created.replace(LONG_FORM, (_, share?: string) => share ? '\\\\' : '');
}
