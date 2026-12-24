import { promises as fs } from 'node:fs';
import { openZipOutput } from '@/backend/utils/zip/zipFile';
import type { ZipMember } from '@/backend/utils/zip/zipFormat';
import { zipMemberChunks } from '@/backend/utils/zip/zipReader';
import { ZipWriter } from '@/backend/utils/zip/zipWriter';
import { isNotThere } from '@/utils/transientFileRetry';

export async function readText(file: string): Promise<string | undefined> {
  return fs.readFile(file, 'utf8').catch(error => { if (isNotThere(error)) return undefined; throw error; });
}

/** A line that a power cut broke off is not there. */
export async function readJournal<T>(file: string): Promise<T[]> {
  const entries: T[] = [];
  for (const text of (await readText(file) ?? '').split('\n').slice(0, -1)) {
    try { entries.push(JSON.parse(text) as T); } catch { break; }
  }
  return entries;
}

export const asLines = (entries: readonly unknown[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');

/** A ZIP file with a journal of the entries that are done. Opened again it goes on after the last of them. */
export async function openResumableZip(archive: string, journal: string) {
  const size = await fs.stat(archive).then(stats => stats.size, () => 0);
  const members = (await readJournal<ZipMember>(journal)).filter(({ end }) => end <= size);
  await fs.writeFile(journal, asLines(members), { mode: 0o600 });
  const output = await openZipOutput(archive, members.reduce((last, { end }) => Math.max(last, end), 0));
  const zip = new ZipWriter(output, members);
  return {
    zip,
    get size() { return output.position; },
    /** What is done by now stays done. */
    async keep() {
      await output.save();
      await fs.appendFile(journal, asLines(zip.takeFinished()));
    },
    /** Forgets an entry and everything after it, also after an interruption. */
    async dropFrom(name: string) {
      await zip.dropFrom(name);
      await output.save();
      zip.takeFinished();
      await fs.writeFile(journal, asLines(zip.names().map(kept => zip.member(kept))), { mode: 0o600 });
    },
    /** What an entry holds. */
    read(name: string) {
      const member = zip.member(name)!;
      return zipMemberChunks(output, { ...member, data: member.end - member.compressed });
    },
    save: () => output.save(),
    close: () => output.close(),
  };
}
