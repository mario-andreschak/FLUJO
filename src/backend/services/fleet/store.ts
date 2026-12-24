import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDataDir } from '@/utils/paths';
import { createLogger } from '@/utils/logger';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { FleetError, fleetProblem } from './errors';

const log = createLogger('backend/services/fleet/store');

/**
 * Installation-wide fleet files in `<data>/fleet/` (never inside a workspace, so backups, snapshots and team copies
 * never carry fleet authority). Every write replaces the file atomically and then refreshes `<name>.bak`; a damaged
 * main file is read from the `.bak` copy and repaired by the next write. Writes to one file run one after another.
 */

export function fleetDir(): string {
  return path.join(getDataDir(), 'fleet');
}

export function fleetFile(name: string): string {
  return path.join(fleetDir(), name);
}

interface StoreGlobals {
  chains: Map<string, Promise<unknown>>;
  cache: Map<string, { signature: string; value: unknown }>;
  installs: Map<string, Map<string, unknown>>;
  writes: number;
}

const globals = globalThis as typeof globalThis & { __flujoFleetStore?: StoreGlobals };
const shared = (): StoreGlobals => (globals.__flujoFleetStore ??= { chains: new Map(), cache: new Map(), installs: new Map(), writes: 0 });

/** How many Fleet files this process has written so far; the same number means that nothing changed since. */
export const fleetWrites = (): number => shared().writes;

export function noteFleetWrite(): void {
  shared().writes += 1;
}

/**
 * In-memory fleet state of the install whose data folder is in use (open lines, last routes, activity). A FLUJO
 * process serves one install; keeping the state per data folder also keeps several installs in one process apart.
 */
export function installState<T>(name: string, create: () => T): T {
  const installs = shared().installs;
  const dir = fleetDir();
  let states = installs.get(dir);
  if (!states) {
    states = new Map();
    installs.set(dir, states);
  }
  if (!states.has(name)) states.set(name, create());
  return states.get(name) as T;
}

/** Runs `task` after every earlier task for the same file in this process. */
export function inFleetQueue<T>(name: string, task: () => Promise<T>): Promise<T> {
  const key = fleetFile(name);
  const chains = shared().chains;
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  chains.set(key, run);
  void run.catch(() => undefined).finally(() => {
    if (chains.get(key) === run) chains.delete(key);
  });
  return run;
}

/** Resolves once every fleet save queued so far has finished, for example before an install's folder is removed. */
export async function fleetSavesSettled(): Promise<void> {
  const chains = shared().chains;
  while (chains.size > 0) await Promise.allSettled([...chains.values()]);
}

export async function writePrivateFile(file: string, text: string, label: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp.${randomUUID()}`;
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await replaceFileWithRetry(temporary, file, { label });
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function readText(file: string): Promise<string | null> {
  try {
    return await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'fleet-read' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export class DamagedFleetFileError extends FleetError {
  constructor(name: string, file: string) {
    super(fleetProblem('INTERNAL', `The fleet file ${name} is damaged.`, {
      detail: `${file} and ${file}.bak cannot be read as fleet data.`,
      action: `Restore ${name} from a backup, or move it away to start that part of Fleet fresh.`,
    }));
    this.name = 'DamagedFleetFileError';
  }
}

function parseWith<T>(text: string, parse: (value: unknown) => T | null): T | null {
  try {
    return parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * The parsed file, `null` when neither it nor its `.bak` copy exists. A damaged file falls back to `.bak`; when both
 * are damaged the error says which file and what to do, so nothing is silently replaced by an empty one.
 */
export async function readFleetFile<T>(name: string, parse: (value: unknown) => T | null): Promise<T | null> {
  const file = fleetFile(name);
  const main = await readText(file);
  const fromMain = main === null ? null : parseWith(main, parse);
  if (fromMain !== null) return fromMain;
  const backup = await readText(`${file}.bak`);
  const fromBackup = backup === null ? null : parseWith(backup, parse);
  if (fromBackup !== null) {
    if (main !== null) log.warn(`${name} is damaged; using ${name}.bak until the next change repairs it.`);
    return fromBackup;
  }
  if (main === null && backup === null) return null;
  throw new DamagedFleetFileError(name, file);
}

export async function writeFleetFile(name: string, value: unknown): Promise<void> {
  const file = fleetFile(name);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  await writePrivateFile(file, text, `fleet-${name}`);
  shared().cache.delete(file);
  noteFleetWrite();
  await writePrivateFile(`${file}.bak`, text, `fleet-${name}-bak`);
}

/** Keeps a file nobody can read beside the one that takes its place. */
export async function setFleetFileAside(name: string): Promise<void> {
  const file = fleetFile(name);
  for (const damaged of [file, `${file}.bak`]) {
    await fs.rename(damaged, `${damaged}.damaged`).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function signatureOf(file: string): Promise<string | null> {
  try {
    const stat = await fs.stat(file);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** `readFleetFile`, reused until the file changes on disk (one `stat` per call). */
export async function readFleetFileCached<T>(name: string, parse: (value: unknown) => T | null): Promise<T | null> {
  const file = fleetFile(name);
  const signature = await signatureOf(file);
  const cache = shared().cache;
  const cached = signature === null ? undefined : cache.get(file);
  if (cached && cached.signature === signature) return cached.value as T;
  const value = await readFleetFile(name, parse);
  const after = await signatureOf(file);
  if (after !== null && after === signature) cache.set(file, { signature: after, value });
  return value;
}
