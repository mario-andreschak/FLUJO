import { promises as fs } from 'node:fs';
import path from 'node:path';
import { patternOf, type TouchedFiles } from '@/backend/services/approvals/needsApproval';
import type { NamedFile } from './earlierFilesWorker';

const HISTORY = /^\.(git|hg|svn)$/;

/** The files a path means: a pattern such as `*.txt` means several, unless a file is really called so. */
export async function filesNamed({ file, isGoing, isDeep }: TouchedFiles['files'][number]): Promise<NamedFile[]> {
  const name = path.basename(file);
  if (isDeep) {
    const folder = path.dirname(file), fits = patternOf(name);
    if (name === '**') return [{ file: folder, isGoing }];
    const below = await fs.readdir(folder, { recursive: true }).catch(() => []);
    return below.filter(found => fits.test(path.basename(found))).map(found => ({ file: path.join(folder, found), isGoing }));
  }
  const isThere = await fs.lstat(file).then(() => true, () => false);
  if (isThere || !/[*?[]/.test(name)) return [{ file, isGoing }];
  const fits = patternOf(name);
  const names = await fs.readdir(path.dirname(file)).catch(() => []);
  return names.filter(found => fits.test(found) && (name.startsWith('.') || !HISTORY.test(found)))
    .map(found => ({ file: path.join(path.dirname(file), found), isGoing }));
}
