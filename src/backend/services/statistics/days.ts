import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { missingDiskSpace } from '@/backend/services/storageCare/diskSpace';
import {
  sanitizeStatisticsEvent,
  STATISTICS_DIMENSIONS,
  type StatisticsEvent,
  type StatisticsFilters,
} from '@/shared/types/statistics';
import { createLogger } from '@/utils/logger';
import { columnsOf, type ColumnsHead, type DayColumns } from './columns';
import { DayFolder, isWhole, type DayRecords, type RunPart } from './dayRecords';
import {
  absentAs,
  columnsFile,
  dayFiles,
  dayName,
  dayNumber,
  inTurn,
  lateLines,
  linesOf,
  listDays,
  monthFile,
  monthOf,
  packedFile,
  recordLines,
  recordsFile,
  replacePackedLines,
  replaceStatisticsFile,
  runsFile,
  START_BYTES,
  todayFile,
  totalsFile,
  utcToday,
  writeFramed,
  type DayFiles,
} from './files';
import { METRICS, tallyReader } from './numbers';
import { inBackground } from './pace';
import { RangeTotals, type TotalsHead } from './rangeTotals';
import { isFiltered } from './selection';

const log = createLogger('backend/services/statistics/days');
const pack = promisify(gzip);
const unpack = promisify(gunzip);

/**
 * Raise it when the meaning of the files changes. Days whose records are still
 * there are then added up again; a day without records keeps its runs file,
 * so {@link readKept} must go on reading every earlier format. A new entry in
 * `RUN_FILTERS`, `CALL_FILTERS` or `Cell` needs it too: columns made before
 * know nothing of it.
 */
export const FORMAT = 2;

interface MadeFrom {
  format: number;
  /** The unpacked records a file was made from. */
  recordStamp?: string;
  /**
   * There once the packed records of the day made room on the disk: the runs
   * file is then all that is left of them. It takes in records that come later
   * and names them here, so none counts twice.
   */
  added?: string[];
}
interface KeptDay { made: MadeFrom; records: DayRecords }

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

/** Today as far as it was added up; `file` tells whether the records up to `reached` are still the same ones. */
interface ReadSoFar { file: number; reached: number; folder: DayFolder }
interface LiveDay extends ReadSoFar { turn: Promise<unknown>; saved: number }
/** Today, read on from where the last question stopped. */
const liveDays = new Map<string, LiveDay>();
const nothingRead = (file = 0): ReadSoFar => ({ file, reached: 0, folder: new DayFolder() });

interface SavedToday extends DayRecords, Pick<ReadSoFar, 'file' | 'reached'> { format: number; metrics: readonly string[]; day: string; counted: string[] }

/** Where the last FLUJO stopped with today, so that a start does not begin at midnight. */
async function readToday(directory: string, day: string): Promise<ReadSoFar> {
  const packed = await fs.readFile(todayFile(directory)).catch(() => undefined);
  try {
    const { format, metrics, day: of, file, reached, counted, ...records } = JSON.parse((await unpack(packed!)).toString('utf8')) as SavedToday;
    if (format !== FORMAT || of !== day) return nothingRead();
    readTallies(metrics, records);
    return { file, reached, folder: new DayFolder(records, counted) };
  } catch {
    return nothingRead();
  }
}

async function saveToday(directory: string, day: string, live: ReadSoFar): Promise<void> {
  if (!await isRoomy()) return;
  const { file, reached, folder } = live;
  const today: SavedToday = { format: FORMAT, metrics: METRICS, day, file, reached, counted: folder.counted, ...folder.day };
  await replaceStatisticsFile(todayFile(directory), await pack(JSON.stringify(today)));
  // The records were written anew meanwhile, as when an agent with memory was deleted: it must not come back from here.
  if ((await fs.stat(recordsFile(directory, day)).catch(absentAs(undefined)))?.ino !== file) await fs.rm(todayFile(directory), { force: true });
}

async function readLiveDay(directory: string, day: string): Promise<DayRecords> {
  const key = recordsFile(directory, day);
  for (const other of liveDays.keys()) {
    if (path.basename(other) < `${utcToday()}.jsonl`) liveDays.delete(other);
  }
  let live = liveDays.get(key);
  if (!live) {
    const started: LiveDay = { ...nothingRead(), saved: 0, turn: Promise.resolve() };
    started.turn = readToday(directory, day).then(today => Object.assign(started, today, { saved: today.reached }));
    liveDays.set(key, live = started);
  }
  const { turn: before } = live;
  const turn = before.catch(() => undefined).then(async () => {
    const stat = await fs.stat(key).catch(absentAs(undefined));
    if (stat?.ino !== live.file || stat.size < live.reached) Object.assign(live, nothingRead(stat?.ino), { saved: 0 });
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
  const records = await withEarlierParts(directory, day, live.folder.day);
  // Each time a tenth is new, so that saving never costs more than adding up again.
  if (live.reached > live.saved * 1.1) {
    live.saved = live.reached;
    void inTurn(directory, day, () => saveToday(directory, day, live)).catch(error => log.warn('Today is added up again after a start', { error }));
  }
  return records;
}

/**
 * Looks up the runs that did not start on this day where they did: a helper
 * left in the background can end long after its run was counted. Records from
 * before each of them named its run learn it from the day before.
 */
async function withEarlierParts(directory: string, day: string, records: DayRecords): Promise<DayRecords> {
  const late = records.runs.filter(run => !run.started && run.before === undefined);
  const byDay = Map.groupBy(late, run => run.head.startedOn ?? dayName(dayNumber(day) - 1));
  for (const [earlierDay, runs] of byDay) {
    const wanted = { runs: new Set(runs.map(run => run.id)) };
    const found = earlierDay < day
      ? (await dayRecords(directory, await dayFiles(directory, earlierDay), wanted)).runs
      : [];
    const parts = new Map(found.map(run => [run.id, run]));
    for (const run of runs) {
      const part = parts.get(run.id);
      run.head = { ...part?.head, ...run.head };
      run.before = part && isWhole(part) ? part : null;
    }
  }
  return records;
}

/** Today is still being written, unless the clock went back to a day that was finished already. */
const isLive = ({ day, runsStamp }: DayFiles): boolean => day >= utcToday() && !runsStamp;

function isCurrent(made: MadeFrom, files: DayFiles): boolean {
  if (files.recordStamp) return made.format === FORMAT && made.recordStamp === files.recordStamp;
  return made.format === FORMAT || !files.packed;
}

/** The first line of a runs file; every run that started and finished on this day follows in a line of its own. */
interface RunsHead extends MadeFrom, Omit<DayRecords, 'runs'> { metrics: readonly string[]; open: RunPart[] }

const withEarlier = (runs: readonly RunPart[]): RunPart[] => runs.flatMap(run => (run.before ? [run, run.before] : [run]));

/** Puts the numbers a file listed as `metrics` where they stand now. */
export function readTallies(metrics: readonly string[], { runs, skips }: Pick<DayRecords, 'runs' | 'skips'>): void {
  const read = tallyReader(metrics);
  for (const run of withEarlier(runs)) for (const cell of run.cells) Object.assign(cell, read(cell));
  for (const skip of skips) Object.assign(skip, read(skip));
}

/** The runs a question is about: those that can match its filters, and those it names. */
interface Wanted { filters?: StatisticsFilters; runs?: { has: (runId: string) => boolean } }

const idOf = (line: string): string => JSON.parse(/^\{"id":("(?:[^"\\]|\\.)*")/.exec(line)?.[1] ?? '""') as string;

/** A run can only match when each filter finds one of its values in it, so the other lines need no parsing. */
function mayMatch({ filters, runs }: Wanted): (line: string) => boolean {
  const wanted = filters
    && Object.values(filters).map((values: readonly string[]) => values.map(value => JSON.stringify(value)));
  return line => Boolean(wanted?.every(values => values.some(value => line.includes(value))) || runs?.has(idOf(line)));
}

/** What the runs file of a day holds, when it is up to date or nothing else is left; unwanted runs may be missing. */
async function readKept(directory: string, files: DayFiles, wanted?: Wanted): Promise<KeptDay | undefined> {
  const packed = await fs.readFile(runsFile(directory, files.day)).catch(absentAs(undefined));
  if (!packed) return undefined;
  try {
    const [first, ...lines] = (await unpack(packed)).toString('utf8').split('\n');
    const head = JSON.parse(first) as RunsHead;
    const { format, recordStamp, added } = head;
    if (!isCurrent(head, files) && !added) return undefined;
    const some = wanted ? lines.filter(mayMatch(wanted)) : lines;
    const runs = [...head.open, ...some.map(line => JSON.parse(line) as RunPart)];
    const records = { runs, skips: head.skips, names: head.names };
    readTallies(head.metrics, records);
    return { made: { format, recordStamp, added }, records };
  } catch (error) {
    log.warn('A day of statistics is added up again', { day: files.day, error });
    return undefined;
  }
}

/** Whether nothing is left of a finished day but its totals: its records made room, and the file of its runs is damaged. */
export const isLost = async (directory: string, files: DayFiles): Promise<boolean> =>
  !files.recordStamp && !files.packed && !await readKept(directory, files);

/**
 * Adds a finished day up from its records, or its totals from its runs once
 * the records are gone. `makesRoom` says that they are about to go.
 */
async function buildDay(
  directory: string, day: string, options: { mustSave: boolean; makesRoom?: boolean },
): Promise<KeptDay> {
  const files = await dayFiles(directory, day);
  const kept = await readKept(directory, files);
  const { recordStamp } = files;
  let records = kept?.records ?? { runs: [], skips: [], names: {} };
  let added = kept?.made.added ?? (options.makesRoom ? [] : undefined);
  if (!kept || !isCurrent(kept.made, files)) {
    if (!recordStamp && !files.packed) return { made: { format: FORMAT }, records };
    const folder = new DayFolder(records, added);
    for await (const lines of kept ? lateLines(directory, day) : recordLines(directory, day)) {
      for (const line of lines) {
        const event = eventOf(line);
        if (event) folder.add(event);
      }
    }
    if (added && recordStamp) added = folder.counted;
    records = await withEarlierParts(directory, day, folder.day);
  }
  const made = { format: FORMAT, recordStamp, added };
  try {
    await saveDay(directory, day, made, records);
  } catch (error) {
    if (options.mustSave) throw error;
    log.warn('The totals of a day could not be saved and are added up again next time', { day, error });
  }
  return { made, records };
}

async function saveDay(
  directory: string, day: string, { recordStamp, added }: MadeFrom, records: DayRecords,
): Promise<void> {
  const made: MadeFrom = { format: FORMAT, recordStamp };
  const columns = columnsOf(records);
  const totals = new RangeTotals(STATISTICS_DIMENSIONS, String);
  totals.addColumns(day, columns);
  await replaceStatisticsFile(totalsFile(directory, day), totals.lines(made).join('\n'));
  await saveColumns(directory, day, made, columns);
  // Last, because everything can be made again from it: whoever stops in between finds here what is left to do.
  const { runs, skips, names } = records;
  const runsHead: RunsHead = { ...made, added, metrics: METRICS, names, skips, open: runs.filter(run => !isWhole(run)) };
  await replaceStatisticsFile(
    runsFile(directory, day), await pack([runsHead, ...runs.filter(isWhole)].map(line => JSON.stringify(line)).join('\n')),
  );
}

interface ColumnsStart extends MadeFrom { headAt: number }

/** What can be made again at any time never takes the last room on the disk, nor any on a disk that does not say how full it is. */
export const isRoomy = (): Promise<boolean> => missingDiskSpace().then(missing => missing <= 0, () => false);

/**
 * Not packed: unpacking would take longer than everything else a question does
 * with the file. A failure never keeps the numbers of the day from being saved.
 */
async function saveColumns(directory: string, day: string, made: MadeFrom, { head, body }: DayColumns): Promise<void> {
  const file = columnsFile(directory, day);
  try {
    if (await isRoomy()) {
      await writeFramed(file, made, [body], head);
      return;
    }
  } catch (error) {
    log.warn('The columns of a day of statistics are made on the next hourly clean-up', { day, error });
  }
  await fs.rm(file, { force: true });
}

const isUsable = (made: MadeFrom | undefined, files: DayFiles): made is MadeFrom =>
  made?.format === FORMAT && isCurrent(made, files);

/** The columns of a finished day, or undefined until the hourly clean-up has made them. */
export async function readColumns(directory: string, files: DayFiles): Promise<DayColumns | undefined> {
  const file = columnsFile(directory, files.day);
  const content = await fs.readFile(file).catch(absentAs(undefined));
  if (!content) return undefined;
  try {
    const start = JSON.parse(content.toString('utf8', 0, START_BYTES)) as ColumnsStart;
    if (!isUsable(start, files)) return undefined;
    const head = JSON.parse(content.toString('utf8', start.headAt)) as ColumnsHead;
    readTallies(head.metrics, { runs: head.open, skips: head.skips });
    return { head, body: content.subarray(START_BYTES, start.headAt) };
  } catch (error) {
    log.warn('The columns of a day of statistics are made again', { day: files.day, error });
    await fs.rm(file, { force: true }).catch(() => undefined);
    return undefined;
  }
}

/** Whether the columns of a day, and the totals saved before them, are up to date. */
async function isBuilt(directory: string, files: DayFiles): Promise<boolean> {
  const file = await fs.open(columnsFile(directory, files.day)).catch(absentAs(undefined));
  if (!file) return false;
  try {
    const { buffer } = await file.read(Buffer.alloc(START_BYTES), 0, START_BYTES, 0);
    return isUsable(parseLine<ColumnsStart>(buffer.toString('utf8')), files);
  } finally {
    await file.close();
  }
}

/** The runs of one day, from memory while it lasts and from its file afterwards, at least the wanted ones. */
export async function dayRecords(directory: string, files: DayFiles, wanted?: Wanted): Promise<DayRecords> {
  if (isLive(files)) return readLiveDay(directory, files.day);
  const kept = await readKept(directory, files, wanted);
  return kept && isCurrent(kept.made, files) ? kept.records : addUp(directory, files.day);
}

const addUp = (directory: string, day: string): Promise<DayRecords> =>
  inTurn(directory, day, async () => (await buildDay(directory, day, { mustSave: false })).records);

/** Some days that were read; `isReady` unless they are still waiting for files that would have answered faster. */
export interface ReadDays { add: (totals: RangeTotals) => void; isReady: boolean }

/** Reads what a whole day adds to a range, without looking at its single runs when they are added up already. */
export async function readWholeDay(directory: string, files: DayFiles, filters: StatisticsFilters): Promise<ReadDays> {
  const { day } = files;
  if (!isLive(files) && !isFiltered(filters)) {
    const text = await fs.readFile(totalsFile(directory, day), 'utf8').catch(absentAs(''));
    const [first, ...rows] = text.split('\n');
    const head = parseLine<TotalsHead & MadeFrom>(first);
    const records = isUsable(head, files) ? undefined : await addUp(directory, day);
    return { isReady: true, add: totals => (records ? totals.addRuns(day, records) : totals.addLines(head!, rows)) };
  }
  const columns = isLive(files) ? undefined : await readColumns(directory, files);
  if (columns) return { isReady: true, add: totals => totals.addColumns(day, columns) };
  const records = await dayRecords(directory, files, { filters });
  // A day without a file of its runs is added up by this very question.
  const isReady = isLive(files) || !files.runsStamp || (records.runs.length === 0 && await isLost(directory, files));
  return { isReady, add: totals => totals.addRuns(day, records) };
}

function parseLine<T>(line: string): T | undefined {
  try {
    return JSON.parse(line) as T;
  } catch {
    return undefined;
  }
}

/**
 * Packs the records of a finished day; late ones join those packed before.
 * Where those made room the late ones go too, once they are counted: a list of
 * single calls has all of a day or none.
 */
async function packDay(directory: string, day: string): Promise<void> {
  const files = await dayFiles(directory, day);
  if (!files.recordStamp) return;
  const { made } = await buildDay(directory, day, { mustSave: true });
  if (!made.added) {
    await replacePackedLines(packedFile(directory, day), async function* () {
      for await (const lines of recordLines(directory, day)) yield lines.filter(line => parseLine(line) !== undefined);
    });
  }
  if ((await dayFiles(directory, day)).recordStamp === files.recordStamp) await fs.rm(recordsFile(directory, day));
}

/** Deletes the packed records of a day after its numbers were read back from the file that stays. */
async function dropRecords(directory: string, day: string): Promise<void> {
  await buildDay(directory, day, { mustSave: true, makesRoom: true });
  if (!(await readKept(directory, await dayFiles(directory, day)))?.made.added) {
    throw new Error('The numbers of the day could not be read back.');
  }
  await fs.rm(packedFile(directory, day));
}

/**
 * While the disk is nearly full the oldest columns and then the oldest months
 * go, which can be made again, and at last the oldest packed records; the
 * numbers of those days stay. Nothing goes when all of them together would not
 * be enough.
 */
async function makeRoom(directory: string): Promise<void> {
  let missing = await missingDiskSpace();
  if (missing <= 0) return;
  const days = await listDays(directory);
  const going = [
    ...days.map(({ day }) => ({ day, file: columnsFile(directory, day), remove: fs.rm })),
    ...[...new Set(days.map(({ day }) => monthOf(day)))].map(month => ({ day: month, file: monthFile(directory, month), remove: fs.rm })),
    ...days.filter(files => files.packed && !files.recordStamp)
      .map(({ day }) => ({ day, file: packedFile(directory, day), remove: () => dropRecords(directory, day) })),
  ];
  const sizes = await Promise.all(going.map(async ({ file }) => (await fs.stat(file).catch(absentAs(undefined)))?.size ?? 0));
  if (sizes.reduce((total, size) => total + size, 0) < missing) return;
  for (const [index, { day, file, remove }] of going.entries()) {
    if (missing <= 0) return;
    if (sizes[index] === 0) continue;
    try {
      await inTurn(directory, day, () => remove(file));
      missing -= sizes[index];
    } catch (error) {
      log.warn('A file of statistics that should make room stays', { day, error });
    }
  }
}

/** Part of the hourly clean-up: finished days are added up and packed, one after another. `areNew` when there were any. */
export async function packFinishedDays(directory: string): Promise<{ packed: number; areNew: boolean }> {
  const today = utcToday();
  const rest = inBackground();
  let packed = 0;
  let addedUp = 0;
  for (const files of await listDays(directory)) {
    const { day, recordStamp } = files;
    if (day >= today) continue;
    try {
      if (recordStamp) {
        await inTurn(directory, day, () => packDay(directory, day));
        packed += 1;
      } else if (!await isBuilt(directory, files) && await isRoomy()) {
        await inTurn(directory, day, () => buildDay(directory, day, { mustSave: true }));
        addedUp += 1;
      }
    } catch (error) {
      log.warn('A day of statistics is finished on the next hourly clean-up', { day, error });
    }
    await rest();
  }
  await makeRoom(directory).catch(error => log.warn('Statistics make room on the next hourly clean-up', { error }));
  // Also when nobody looks at the numbers, so that the first look after a start has little left to add up.
  await dayRecords(directory, await dayFiles(directory, utcToday())).catch(error => log.warn('Today is added up when somebody asks', { error }));
  return { packed, areNew: packed + addedUp > 0 };
}

/** Takes a deleted agent with memory out of what is kept about one day. */
export async function forgetPersonaInTotals(directory: string, day: string, personaId: string): Promise<void> {
  const files = await dayFiles(directory, day);
  const kept = await readKept(directory, files);
  // Last, so a month that is written meanwhile either finds the day changed or is deleted here.
  const forgetMonth = () => fs.rm(monthFile(directory, monthOf(day)), { force: true });
  await fs.rm(todayFile(directory), { force: true });
  if (!kept) {
    // Made from records that changed since; they are made again from the records without the persona.
    await Promise.all([runsFile, columnsFile, totalsFile].map(file => fs.rm(file(directory, day), { force: true })));
    await forgetMonth();
    return;
  }
  const itsRuns = withEarlier(kept.records.runs)
    .filter(run => run.head.persona?.personaId === personaId);
  if (itsRuns.length === 0) return;
  for (const run of itsRuns) delete run.head.persona;
  await saveDay(directory, day, kept.made, kept.records);
  await forgetMonth();
}
