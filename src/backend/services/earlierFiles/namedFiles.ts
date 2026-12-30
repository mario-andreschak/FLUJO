import { promises as fs } from 'node:fs';
import path from 'node:path';
import { leadsTo } from '@/backend/services/approvals/chatPlace';
import { patternOf, type TouchedFiles } from '@/backend/services/approvals/needsApproval';
import type { FileFate } from '@/shared/types/earlierFiles';
import type { NamedFile } from './earlierFilesWorker';

const HISTORY = /^\.(git|hg|svn)$/;
const lstat = (file: string) => fs.lstat(file).catch(() => undefined);

/** The files a path means: a pattern such as `*.txt` means several, unless a file is really called so. */
async function found({ file, isDeep }: TouchedFiles['files'][number]): Promise<string[]> {
  const name = path.basename(file), folder = path.dirname(file);
  if (isDeep) {
    if (name === '**') return [folder];
    const fits = patternOf(name);
    const below = await fs.readdir(folder, { recursive: true }).catch(() => []);
    return below.filter(one => fits.test(path.basename(one))).map(one => path.join(folder, one));
  }
  if (!/[*?[]/.test(name) || await lstat(file)) return [file];
  const fits = patternOf(name);
  const names = await fs.readdir(folder).catch(() => []);
  return names.filter(one => fits.test(one) && (name.startsWith('.') || !HISTORY.test(one))).map(one => path.join(folder, one));
}

const asWritten = async (file: string): Promise<string> =>
  path.join(await leadsTo(path.dirname(file)) ?? path.dirname(file), path.basename(file));

/** One file has one path: as the disk spells it, and behind every link above it. A link itself is a file of its own. */
async function asOnDisk(file: string): Promise<string> {
  return (await lstat(file))?.isSymbolicLink() ? asWritten(file) : await leadsTo(file) ?? file;
}

/** Kept in the way that is right for the most that can happen to it. */
const ORDER: readonly FileFate[] = ['changed', 'deleted', 'moved'];

/** The files a call names, each once. What is moved to a folder lies in it afterwards. */
export async function filesNamed(touched: TouchedFiles['files']): Promise<NamedFile[]> {
  const all = (await Promise.all(touched.map(async one => (await found(one)).map(file => ({ ...one, file }))))).flat();
  const movedEntries = all.filter(({ how }) => how === 'moved');
  const movedOnDisk = new Set(await Promise.all(movedEntries.map(({ file }) => asOnDisk(file))));
  const movedNames = [...new Set([...movedEntries.map(({ file }) => path.basename(file)), ...[...movedOnDisk].map(file => path.basename(file))])];
  const named = await Promise.all(all.map(async ({ file, how, isTarget }) => {
    const onDisk = await asOnDisk(file);
    if (!isTarget) return [{ file: onDisk, how }];
    const isInto = !movedOnDisk.has(onDisk) && Boolean((await lstat(file))?.isDirectory());
    if (isInto) {
      return (await Promise.all(movedNames.map(async (name) => {
        const target = path.join(onDisk, name);
        const existing = await asOnDisk(target);
        return [...(movedOnDisk.has(existing) ? [] : [existing]), ...(target === existing && movedOnDisk.has(existing) ? [] : [target])];
      }))).flat().map(one => ({ file: one, how }));
    }
    const written = await asWritten(file);
    return [
      ...(movedOnDisk.has(onDisk) ? [] : [onDisk]),
      ...(written === onDisk && movedOnDisk.has(onDisk) ? [] : [written]),
    ].map(one => ({ file: one, how }));
  }));
  const fates = new Map<string, FileFate>();
  for (const { file, how } of named.flat()) {
    const known = fates.get(file);
    if (!known || ORDER.indexOf(how) < ORDER.indexOf(known)) fates.set(file, how);
  }
  return Array.from(fates, ([file, how]) => ({ file, how }));
}
