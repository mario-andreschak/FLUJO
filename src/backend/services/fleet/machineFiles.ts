import fs from 'node:fs/promises';
import path from 'node:path';
import { writePrivateFileAtomic } from '@/backend/services/accounts/store';
import { getDataDir } from '@/utils/paths';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { FleetError } from './errors';
import { noteFleetWrite } from './store';

/**
 * Installation-wide fleet files of the cloud-machine part (`<data>/fleet/accounts.json`,
 * `<data>/fleet/machines-journal.json`). Each write keeps the last good copy as `<file>.bak` and replaces the file
 * atomically; writes to one file run one after another. A file that cannot be read is never treated as empty: the
 * `.bak` copy is used, and when that fails too the change is refused with the way to fix it.
 */

export function fleetDirectory(): string {
  return path.join(getDataDir(), 'fleet');
}

export function fleetFilePath(name: string): string {
  return path.join(fleetDirectory(), name);
}

const state = globalThis as typeof globalThis & { __flujoFleetFileChains?: Map<string, Promise<unknown>> };
const chains = (state.__flujoFleetFileChains ??= new Map());

function inChain<T>(file: string, task: () => Promise<T>): Promise<T> {
  const previous = chains.get(file) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  chains.set(file, run);
  void run.finally(() => { if (chains.get(file) === run) chains.delete(file); }).catch(() => undefined);
  return run;
}

async function readText(file: string): Promise<string | null> {
  try {
    return await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'fleet-file-read' });
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

function parseWith<T>(text: string, check: (value: unknown) => T | null): T | null {
  try {
    return check(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The file's value, `empty()` when it does not exist yet, the `.bak` copy when the file is damaged. */
export async function readFleetFile<T>(name: string, check: (value: unknown) => T | null, empty: () => T): Promise<T> {
  const file = fleetFilePath(name);
  const text = await readText(file);
  if (text === null) {
    const backup = await readText(`${file}.bak`);
    const fromBackup = backup === null ? null : parseWith(backup, check);
    return fromBackup ?? empty();
  }
  const value = parseWith(text, check);
  if (value) return value;
  const backup = await readText(`${file}.bak`);
  const fromBackup = backup === null ? null : parseWith(backup, check);
  if (fromBackup) return fromBackup;
  throw FleetError.of('INTERNAL', `The file ${name} about your machines is damaged and has no good copy.`, {
    detail: file,
    action: `Restore ${name} from a backup of the FLUJO data folder, or move it away to start over (the machines and accounts in it are then forgotten here).`,
  });
}

async function writeFleetFile(name: string, value: unknown): Promise<void> {
  const file = fleetFilePath(name);
  const current = await readText(file);
  if (current !== null && parseWith(current, (parsed) => parsed) !== null) {
    await writePrivateFileAtomic(`${file}.bak`, current);
  }
  await writePrivateFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
  noteFleetWrite();
}

/** Read, change and write one fleet file without another change in this process slipping in between. */
export function updateFleetFile<T, R>(
  name: string,
  check: (value: unknown) => T | null,
  empty: () => T,
  change: (value: T) => { value: T; result: R } | Promise<{ value: T; result: R }>,
): Promise<R> {
  return inChain(fleetFilePath(name), async () => {
    const current = await readFleetFile(name, check, empty);
    const { value, result } = await change(current);
    if (value !== current) await writeFleetFile(name, value);
    return result;
  });
}
