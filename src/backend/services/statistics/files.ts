import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { createLogger } from '@/utils/logger';
import { replaceFileWithRetry } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';

/**
 * db/statistics holds one file of records per UTC day while it is written, a
 * packed one afterwards, and three small files made from it:
 * runs/<day>.json.gz (every run, added up), columns/<day> (the same, laid
 * out for filters) and totals/<day>.jsonl. A finished month adds
 * months/<month>: its totals, without a filter and for each one often used.
 * today.json.gz is today as far as it was added up.
 */
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.(jsonl|jsonl\.gz|json\.gz)$/;
const DAY_MS = 86_400_000;
const log = createLogger('backend/services/statistics/files');

let directoryOverride: string | undefined;
export const statisticsDir = (): string =>
  directoryOverride ?? path.join(getWorkspaceDataDir(), 'db', 'statistics');

// Recording, packing and the API live in different server bundles, and changes to one day must still wait for each other.
const CHAINS: unique symbol = Symbol.for('flujo.statistics.chains') as typeof CHAINS;
const shared = globalThis as typeof globalThis & { [CHAINS]?: Map<string, Promise<unknown>> };
const chains = shared[CHAINS] ??= new Map();

export function overrideStatisticsDir(directory: string | undefined): string {
  const previous = statisticsDir();
  directoryOverride = directory;
  chains.clear();
  return previous;
}

export const recordsFile = (directory: string, day: string) => path.join(directory, `${day}.jsonl`);
export const packedFile = (directory: string, day: string) => path.join(directory, `${day}.jsonl.gz`);
export const runsFile = (directory: string, day: string) => path.join(directory, 'runs', `${day}.json.gz`);
export const columnsFile = (directory: string, day: string) => path.join(directory, 'columns', day);
export const totalsFile = (directory: string, day: string) => path.join(directory, 'totals', `${day}.jsonl`);
export const todayFile = (directory: string) => path.join(directory, 'today.json.gz');
export const monthFile = (directory: string, month: string) => path.join(directory, 'months', month);

export const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00.000Z`) / DAY_MS;
export const dayName = (number: number): string => new Date(number * DAY_MS).toISOString().slice(0, 10);
export const isDay = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(dayNumber(value)) && dayName(dayNumber(value)) === value;
export const monthOf = (day: string): string => day.slice(0, 7);
export const utcToday = (): string => new Date().toISOString().slice(0, 10);

/** Runs tasks for one day of one folder one after another. */
export function inTurn<T>(directory: string, day: string, task: () => Promise<T>): Promise<T> {
  const key = `${path.resolve(directory)}\0${day}`;
  const next = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
  chains.set(key, next);
  void next.catch(() => undefined).finally(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
  return next;
}

export async function allTurnsTaken(): Promise<void> {
  // A record can be queued while earlier ones are awaited, so look again until nothing is left.
  while (chains.size > 0) await Promise.allSettled([...chains.values()]);
}

export function absentAs<T>(value: T): (error: NodeJS.ErrnoException) => T {
  return (error) => {
    if (error.code === 'ENOENT') return value;
    throw error;
  };
}

export interface DayFiles {
  day: string;
  /** Changes with every record; a finished day has none once it is packed, until a late record comes. */
  recordStamp?: string;
  packed?: true;
  /** Changes when the day is added up again. */
  runsStamp?: string;
}

async function stampOf(file: string): Promise<string | undefined> {
  const stat = await fs.stat(file).catch(absentAs(undefined));
  return stat && `${stat.size}:${stat.mtimeMs}`;
}

export async function dayFiles(directory: string, day: string): Promise<DayFiles> {
  const [recordStamp, packed, runsStamp] = await Promise.all([
    stampOf(recordsFile(directory, day)),
    stampOf(packedFile(directory, day)),
    stampOf(runsFile(directory, day)),
  ]);
  return {
    day,
    ...(recordStamp ? { recordStamp } : {}),
    ...(packed ? { packed: true } : {}),
    ...(runsStamp ? { runsStamp } : {}),
  };
}

/** Changes when the totals of a month are added up. */
export async function monthStamps(directory: string): Promise<string[]> {
  const months = await fs.readdir(path.join(directory, 'months')).catch(absentAs<string[]>([]));
  return Promise.all(months.map(async month => `${month} ${await stampOf(monthFile(directory, month))}`));
}

/** Every day there is something about, oldest first. */
export async function listDays(directory: string): Promise<DayFiles[]> {
  const names = async (folder: string) => (await fs.readdir(folder).catch(absentAs<string[]>([])))
    .map(name => DAY_FILE.exec(name)).filter((match): match is RegExpExecArray => match !== null && isDay(match[1]));
  const [records, runs] = await Promise.all([names(directory), names(path.join(directory, 'runs'))]);
  const days = new Map<string, DayFiles>();
  await Promise.all(runs.map(async ([, day]) => {
    days.set(day, { day, runsStamp: await stampOf(runsFile(directory, day)) });
  }));
  await Promise.all(records.map(async ([, day, kind]) => {
    const files = days.get(day) ?? { day };
    days.set(day, files);
    if (kind === 'jsonl.gz') files.packed = true;
    else files.recordStamp = await stampOf(recordsFile(directory, day));
  }));
  return [...days.values()].sort((left, right) => left.day.localeCompare(right.day));
}

/**
 * The lines of a file a piece at a time, with the place reached after them. A
 * last line without its line break is given only when `unfinished` asks for it.
 * A damaged packed file is read as far as it goes.
 */
export async function* linesOf(
  file: string, { from = 0, packed = false, unfinished = true } = {},
): AsyncGenerator<{ lines: string[]; reached: number }> {
  let reached = from;
  let rest = Buffer.alloc(0);
  const source = createReadStream(file, { start: from });
  let content: Readable = source;
  if (packed) {
    const unpacked = createGunzip();
    source.on('error', error => unpacked.destroy(error));
    content = source.pipe(unpacked);
  }
  try {
    for await (const chunk of content as AsyncIterable<Buffer>) {
      const end = chunk.lastIndexOf(10);
      if (end < 0) {
        rest = Buffer.concat([rest, chunk]);
        continue;
      }
      const whole = Buffer.concat([rest, chunk.subarray(0, end)]);
      rest = Buffer.from(chunk.subarray(end + 1));
      reached += whole.length + 1;
      yield { lines: whole.toString('utf8').split('\n'), reached };
    }
  } catch (error) {
    if (!(error as NodeJS.ErrnoException).code?.startsWith('Z_')) return absentAs(undefined)(error as NodeJS.ErrnoException);
    log.warn('The rest of a damaged file of statistics is left out', { file: path.basename(file), error });
  } finally {
    source.destroy();
  }
  if (unfinished && rest.length > 0) yield { lines: [rest.toString('utf8')], reached: reached + rest.length };
}

/** The records of a day that are not packed yet. */
export async function* lateLines(directory: string, day: string): AsyncGenerator<string[]> {
  for await (const { lines } of linesOf(recordsFile(directory, day))) yield lines;
}

/** The lines of a day's records, packed ones first. */
export async function* recordLines(directory: string, day: string): AsyncGenerator<string[]> {
  for await (const { lines } of linesOf(packedFile(directory, day), { packed: true })) yield lines;
  yield* lateLines(directory, day);
}

/** Writes a whole file at once: readers see the old one or the new one. The writers of a day take turns. */
export async function replaceStatisticsFile(
  file: string, write: string | Buffer | ((temporary: string) => Promise<{ keep: boolean }>),
): Promise<void> {
  const temporary = `${file}.tmp`;
  try {
    // Not the folders above it: a workspace that was just deleted must not come back.
    await fs.mkdir(path.dirname(file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (typeof write !== 'function') await fs.writeFile(temporary, write, { mode: 0o600, flush: true });
    else if (!(await write(temporary)).keep) return;
    await replaceFileWithRetry(temporary, file, { label: 'statistics-replace' });
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** A multiple of eight, so every list in a body stands where any type of number can be read. */
export const START_BYTES = 512;

/** Writes what a file was made from in a first line of a fixed length, then its body, and last a head that knows its way around the body. */
export function writeFramed(file: string, made: object, body: readonly Buffer[], head: object): Promise<void> {
  const headAt = START_BYTES + body.reduce((total, { length }) => total + length, 0);
  return replaceStatisticsFile(file, Buffer.concat([
    Buffer.from(`${JSON.stringify({ ...made, headAt }).padEnd(START_BYTES - 1)}\n`), ...body, Buffer.from(JSON.stringify(head)),
  ]));
}

/** Packs lines into a file, which stays as it was when `keep` answers no at the end. */
export function replacePackedLines(
  file: string, pieces: () => AsyncGenerator<string[]>, keep = () => true,
): Promise<void> {
  return replaceStatisticsFile(file, async (temporary) => {
    const text = async function* () {
      for await (const lines of pieces()) if (lines.length > 0) yield `${lines.join('\n')}\n`;
    };
    await pipeline(Readable.from(text()), createGzip(), createWriteStream(temporary, { mode: 0o600, flush: true }));
    return { keep: keep() };
  });
}
