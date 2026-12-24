import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDataDir } from '@/utils/paths';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { FleetError } from './errors';
import { noteFleetWrite } from './store';

/**
 * Small installation-wide fleet files (`<data>/fleet/<name>.json`) for the copy, login and relay parts.
 * Written atomically with a `.bak` copy; a broken main file falls back to the copy, so one bad write never
 * loses the state.
 */

export function fleetDataDir(): string {
  return path.join(getDataDir(), 'fleet');
}

function fileOf(name: string): string {
  return path.join(fleetDataDir(), `${name}.json`);
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    const text = await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'fleet-state-read' });
    return JSON.parse(text) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    if (error instanceof SyntaxError) return undefined;
    throw FleetError.of('INTERNAL', 'FLUJO could not read its own settings file.', { detail: (error as Error).message });
  }
}

export async function readFleetState<T>(name: string, fallback: T): Promise<T> {
  return (await readJson<T>(fileOf(name))) ?? (await readJson<T>(`${fileOf(name)}.bak`)) ?? fallback;
}

export async function writeFleetState(name: string, value: unknown): Promise<void> {
  const file = fileOf(name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const text = JSON.stringify(value, null, 2);
  const temporary = `${file}.tmp.${randomUUID()}`;
  await fs.writeFile(temporary, text, { encoding: 'utf8', mode: 0o600 });
  try {
    await copyChangingFile(file, `${file}.bak`).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await replaceFileWithRetry(temporary, file, { label: 'fleet-state-write' });
    noteFleetWrite();
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw FleetError.of('INTERNAL', 'FLUJO could not save its own settings file.', { detail: (error as Error).message });
  }
}

/** Runs changes to one state file one after another inside this process, so two writers never lose an update. */
const queues = new Map<string, Promise<unknown>>();

export function updateFleetState<T, R>(name: string, fallback: T, change: (state: T) => Promise<{ state: T; result: R }> | { state: T; result: R }): Promise<R> {
  const previous = queues.get(name) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => {
    const { state, result } = await change(await readFleetState(name, fallback));
    await writeFleetState(name, state);
    return result;
  });
  queues.set(name, next);
  void next.finally(() => { if (queues.get(name) === next) queues.delete(name); }).catch(() => undefined);
  return next;
}
