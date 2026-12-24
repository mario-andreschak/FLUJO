import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { sanitizeStatisticsEvent, type StatisticsEvent, type StatisticsFilters } from '@/shared/types/statistics';
import { createLogger } from '@/utils/logger';
import { DayFolder, type DayRecords, type RunPart } from './dayRecords';
import {
  absentAs,
  dayFiles,
  dayName,
  dayNumber,
  inTurn,
  linesOf,
  listDays,
  packedFile,
  recordLines,
  recordsFile,
  replacePackedLines,
  replaceStatisticsFile,
  runsFile,
  totalsFile,
  utcToday,
  type DayFiles,
} from './files';
import { METRICS, tallyReader } from './numbers';
import { totalsOfDay, type RangeTotals, type TotalsHead, type TotalsRows } from './rangeTotals';

const log = createLogger('backend/services/statistics/days');
const pack = promisify(gzip);
const unpack = promisify(gunzip);

/**
 * Raise it when the meaning of the files changes. Days whose records are still
 * there are then added up again; a day without records keeps its runs file,
 * so {@link readRuns} must go on reading every earlier format.
 */
const FORMAT = 1;

/** The unpacked records a file was made from. */
interface MadeFrom { format: number; recordStamp?: string }

function eventOf(line: string): StatisticsEvent | undefined {
  if (!line.trim()) return undefined;
  try {
    return sanitizeStatisticsEvent(JSON.parse(line) as unknown);
  } catch {
    return undefined;
  }
}

/** The records of one day, each once. Damaged lines are left out. */
export async function* eventsOf(directory: string, day: string): AsyncGenerator<StatisticsEvent> {
  const folder = new DayFolder();
  let damaged = 0;
  for await (const lines of recordLines(directory, day)) {
    for (const line of lines) {
      const event = eventOf(line);
      if (event && folder.add(event)) yield event;
      else if (!event && line.trim()) damaged += 1;
    }
  }
  if (damaged > 0) log.warn('Ignored invalid statistics records', { day, count: damaged });
}

interface LiveDay { file: number; reached: number; folder: DayFolder; turn: Promise<unknown> }
/** Today, read on from where the last question stopped. */
const liveDays = new Map<string, LiveDay>();

async function readLiveDay(directory: string, day: string): Promise<DayRecords> {
  const key = recordsFile(directory, day);
  for (const other of liveDays.keys()) {
    if (path.basename(other) < `${utcToday()}.jsonl`) liveDays.delete(other);
  }
  const live = liveDays.get(key) ?? { file: 0, reached: 0, folder: new DayFolder(), turn: Promise.resolve() };
  liveDays.set(key, live);
  const turn = live.turn.catch(() => undefined).then(async () => {
    const stat = await fs.stat(key).catch(absentAs(undefined));
    if (stat?.ino !== live.file || stat.size < live.reached) {
      Object.assign(live, { file: stat?.ino ?? 0, reached: 0, folder: new DayFolder() });
    }
    if (!stat || stat.size === live.reached) return;
    for await (const { lines, reached } of linesOf(key, { from: live.reached, unfinished: false })) {
      for (const line of lines) {
        const event = eventOf(line);
        if (event) live.folder.add(event);
      }
      live.reached = reached;
    }
  });
  live.turn = turn;
  await turn;
  return withEarlierHeads(directory, day, live.folder.day);
}

/** Records from before a run was named on each of them learn it from the day before. */
async function withEarlierHeads(directory: string, day: string, records: DayRecords): Promise<DayRecords> {
  const unnamed = records.runs.filter(run => !run.started && !run.head.flow);
  if (unnamed.length === 0) return records;
  const before = dayName(dayNumber(day) - 1);
  const files = await dayFiles(directory, before);
  const earlier = new Map((await dayRecords(directory, files)).runs.map(run => [run.id, run.head]));
  for (const run of unnamed) run.head = { ...earlier.get(run.id), ...run.head };
  return records;
}

function isCurrent(made: MadeFrom, files: DayFiles): boolean {
  if (files.recordStamp) return made.format === FORMAT && made.recordStamp === files.recordStamp;
  return made.format === FORMAT || !files.packed;
}

/** The first line of a runs file; every run that started and finished on this day follows in a line of its own. */
interface RunsHead extends MadeFrom, Omit<DayRecords, 'runs'> { metrics: readonly string[]; open: RunPart[] }

const isWhole = (run: RunPart): boolean => run.started !== undefined && run.finished !== undefined;

/** A run can only match when each filter finds one of its values in it, so the other lines need no parsing. */
function mayMatch(filters: StatisticsFilters): (line: string) => boolean {
  const wanted = Object.values(filters).map((values: readonly string[]) => values.map(value => JSON.stringify(value)));
  return line => wanted.every(values => values.some(value => line.includes(value)));
}

/** The runs of a finished day; those that cannot match the filters may be left out. */
async function readRuns(
  directory: string, files: DayFiles, filters: StatisticsFilters = {},
): Promise<DayRecords | undefined> {
  const packed = await fs.readFile(runsFile(directory, files.day)).catch(absentAs(undefined));
  if (!packed) return undefined;
  try {
    const [first, ...lines] = (await unpack(packed)).toString('utf8').split('\n');
    const head = JSON.parse(first) as RunsHead;
    if (!isCurrent(head, files)) return undefined;
    const runs = [...head.open, ...lines.filter(mayMatch(filters)).map(line => JSON.parse(line) as RunPart)];
    const read = tallyReader(head.metrics);
    for (const run of runs) for (const cell of run.cells) Object.assign(cell, read(cell));
    for (const skip of head.skips) Object.assign(skip, read(skip));
    return { runs, skips: head.skips, names: head.names };
  } catch (error) {
    log.warn('A day of statistics is added up again', { day: files.day, error });
    return undefined;
  }
}

/** Adds a finished day up from its records, or its totals from its runs once the records are gone. */
async function buildDay(directory: string, day: string, options: { mustSave: boolean }): Promise<DayRecords> {
  const files = await dayFiles(directory, day);
  const known = await readRuns(directory, files);
  let records = known;
  if (!records) {
    if (!files.recordStamp && !files.packed) return { runs: [], skips: [], names: {} };
    const folder = new DayFolder();
    for await (const lines of recordLines(directory, day)) {
      for (const line of lines) {
        const event = eventOf(line);
        if (event) folder.add(event);
      }
    }
    records = await withEarlierHeads(directory, day, folder.day);
  }
  try {
    await saveDay(directory, files, records);
  } catch (error) {
    if (options.mustSave) throw error;
    log.warn('The totals of a day could not be saved and are added up again next time', { day, error });
  }
  return records;
}

async function saveDay(directory: string, { day, recordStamp }: DayFiles, records: DayRecords): Promise<void> {
  const made: MadeFrom = { format: FORMAT, recordStamp };
  const { runs, skips, names } = records;
  const runsHead: RunsHead = { ...made, metrics: METRICS, names, skips, open: runs.filter(run => !isWhole(run)) };
  await replaceStatisticsFile(
    runsFile(directory, day), await pack([runsHead, ...runs.filter(isWhole)].map(line => JSON.stringify(line)).join('\n')),
  );
  const { head, dimensions } = totalsOfDay(day, records);
  await replaceStatisticsFile(
    totalsFile(directory, day),
    [{ ...made, ...head }, ...dimensions.filter(({ rows }) => Object.keys(rows).length > 0)]
      .map(line => JSON.stringify(line)).join('\n'),
  );
}

/** The runs of one day, from memory while it lasts and from its file afterwards, at least those that match. */
export async function dayRecords(
  directory: string, files: DayFiles, filters?: StatisticsFilters,
): Promise<DayRecords> {
  if (files.day >= utcToday()) return readLiveDay(directory, files.day);
  return await readRuns(directory, files, filters)
    ?? inTurn(directory, files.day, () => buildDay(directory, files.day, { mustSave: false }));
}

/** Reads what a whole day adds to a range, without looking at its single runs when their totals are known. */
export async function readWholeDay(directory: string, files: DayFiles): Promise<(totals: RangeTotals) => void> {
  if (files.day >= utcToday()) {
    const records = await readLiveDay(directory, files.day);
    return totals => totals.addRuns(files.day, records);
  }
  const text = await fs.readFile(totalsFile(directory, files.day), 'utf8').catch(absentAs(''));
  const lines = text.split('\n');
  const head = parseLine<TotalsHead & MadeFrom>(lines[0]);
  if (head?.format === FORMAT && isCurrent(head, files)) {
    return (totals) => {
      totals.addHead(head);
      for (const line of lines.slice(1)) {
        // The name stands first, so rows nobody asked for are never read.
        const dimension = /^\{"dimension":"(\w+)"/.exec(line)?.[1] as TotalsRows['dimension'] | undefined;
        if (dimension && totals.wants(dimension)) totals.addDimension(head.metrics, JSON.parse(line) as TotalsRows);
      }
    };
  }
  const records = await inTurn(directory, files.day, () => buildDay(directory, files.day, { mustSave: false }));
  return totals => totals.addRuns(files.day, records);
}

function parseLine<T>(line: string): T | undefined {
  try {
    return JSON.parse(line) as T;
  } catch {
    return undefined;
  }
}

/** Packs the records of a finished day; late ones join those packed before. */
async function packDay(directory: string, day: string): Promise<void> {
  const files = await dayFiles(directory, day);
  if (!files.recordStamp) return;
  await buildDay(directory, day, { mustSave: true });
  await replacePackedLines(packedFile(directory, day), async function* () {
    for await (const lines of recordLines(directory, day)) yield lines.filter(line => parseLine(line) !== undefined);
  });
  if ((await dayFiles(directory, day)).recordStamp === files.recordStamp) await fs.rm(recordsFile(directory, day));
}

/**
 * Packed records stay as long as they take less room than the disk has left;
 * then the oldest go first. The numbers of those days stay.
 */
async function makeRoom(directory: string): Promise<void> {
  const days = (await listDays(directory)).filter(files => files.packed);
  if (days.length === 0) return;
  const sizes = await Promise.all(days.map(async ({ day }) => (await fs.stat(packedFile(directory, day))).size));
  const disk = await fs.statfs(directory);
  let free = disk.bavail * disk.bsize;
  let used = sizes.reduce((total, size) => total + size, 0);
  for (const [index, { day }] of days.entries()) {
    if (used <= free) return;
    await fs.rm(packedFile(directory, day), { force: true });
    used -= sizes[index];
    free += sizes[index];
  }
}

/** Part of the hourly clean-up: finished days are added up and packed. */
export async function packFinishedDays(directory: string): Promise<{ packed: number }> {
  const today = utcToday();
  const finished = (await listDays(directory)).filter(files => files.day < today && files.recordStamp);
  let packed = 0;
  for (const { day } of finished) {
    try {
      await inTurn(directory, day, () => packDay(directory, day));
      packed += 1;
    } catch (error) {
      log.warn('The records of a day are packed on the next hourly clean-up', { day, error });
    }
  }
  await makeRoom(directory);
  return { packed };
}

/** Takes a deleted agent with memory out of what is kept about one day. */
export async function forgetPersonaInTotals(directory: string, day: string, personaId: string): Promise<void> {
  const files = await dayFiles(directory, day);
  const records = await readRuns(directory, files);
  if (!records) {
    // Made from records that changed since; they are made again from the records without the persona.
    await Promise.all([runsFile, totalsFile].map(file => fs.rm(file(directory, day), { force: true })));
    return;
  }
  const itsRuns = records.runs.filter(run => run.head.persona?.personaId === personaId);
  if (itsRuns.length === 0) return;
  for (const run of itsRuns) delete run.head.persona;
  await saveDay(directory, files, records);
}
