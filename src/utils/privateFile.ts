import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { savingInto } from '@/utils/diskRoom';
import { replaceFileWithRetry } from '@/utils/transientFileRetry';

const UNFINISHED = /\.tmp\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DAY_MS = 24 * 60 * 60_000;

export interface WaitingFile {
  putInPlace(): Promise<void>;
  discard(): Promise<void>;
}

/** Writes a private file beside its place, so that a full disk is met before anything has changed. A step that fails leaves nothing behind. */
export async function preparePrivateFile(file: string, content: string | Uint8Array, label: string): Promise<WaitingFile> {
  const folder = path.dirname(file);
  const temporary = `${file}.tmp.${randomUUID()}`;
  const discard = () => fs.rm(temporary, { force: true }).catch(() => undefined);
  const step = (work: () => Promise<void>) => savingInto(folder, () => work().catch(async (error) => {
    await discard();
    throw error;
  }), () => Buffer.byteLength(content));
  await step(async () => {
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    await fs.writeFile(temporary, content, { flag: 'wx', mode: 0o600, flush: true });
  });
  return { discard, putInPlace: () => step(() => replaceFileWithRetry(temporary, file, { label })) };
}

/** Puts a complete file in place at once, readable only by the person FLUJO runs as. */
export async function writePrivateFile(file: string, content: string | Uint8Array, label: string): Promise<void> {
  await (await preparePrivateFile(file, content, label)).putInPlace();
}

/** Files that were never finished and that nobody can still be writing. */
export async function abandonedPrivateFiles(folder: string): Promise<string[]> {
  const files = (await fs.readdir(folder).catch(() => [])).filter(name => UNFINISHED.test(name)).map(name => path.join(folder, name));
  const ages = await Promise.all(files.map(file => fs.stat(file).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0)));
  return files.filter((_, index) => ages[index] > DAY_MS);
}
