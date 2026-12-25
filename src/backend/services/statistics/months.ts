import { promises as fs } from 'node:fs';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { STATISTICS_DIMENSIONS, type StatisticsDimension, type StatisticsFilters } from '@/shared/types/statistics';
import { createLogger } from '@/utils/logger';
import type { Names, RunPart } from './dayRecords';
import { FORMAT, isLost, isRoomy, readColumns, readTallies, readWholeDay } from './days';
import { listDays, monthFile, monthOf, START_BYTES, utcToday, writeFramed, type DayFiles } from './files';
import { METRICS } from './numbers';
import { inBackground } from './pace';
import { RangeTotals, type TotalsHead } from './rangeTotals';
import { filtersInUse, isFiltered } from './selection';

const log = createLogger('backend/services/statistics/months');
const pack = promisify(gzip);
const unpack = promisify(gunzip);

/**
 * The totals of a finished month are saved for each value of these filters,
 * with the rows that show the values. Their values are few and match many
 * calls. A chat has its calls on so few days that columns answer at once, and
 * the tools and steps together would take more room than everything else.
 */
const SAVED_FILTERS = {
  modelIds: 'models',
  flowIds: 'flows',
  appIds: 'apps',
  personIds: 'people',
  machineIds: 'machines',
} satisfies Partial<Record<keyof StatisticsFilters, StatisticsDimension>>;
/** Chats have the longest rows by far, and only a list of all chats asks for them. */
const SAVED_ROWS = STATISTICS_DIMENSIONS.filter(dimension => dimension !== 'chats');

/** Where a packed part stands in the body. */
type Place = [at: number, length: number];
interface MonthHead {
  /** The days it was made from, each with the stamp of its runs. */
  days: Array<[day: string, runsStamp: string | undefined]>;
  /** What every selection needs beside its own totals. */
  common: Place;
  totals: Record<string, Place>;
}
interface Common {
  metrics: readonly string[];
  names: Names;
  /** Runs that also have a part on another day. A filter can only be applied to all parts together. */
  open: Array<{ day: string; runs: RunPart[] }>;
}

function selectionOf(filters: StatisticsFilters): string | undefined {
  const [first, ...others] = filtersInUse(filters);
  if (!first) return '';
  const [key, values] = first;
  return key in SAVED_FILTERS && values.length === 1 && others.length === 0 ? JSON.stringify(first) : undefined;
}

/** Whether a question can be answered from the totals of a month. */
export const isSaved = (filters: StatisticsFilters, totals: RangeTotals): boolean =>
  selectionOf(filters) !== undefined && !totals.wants('chats');

const madeFrom = (days: readonly DayFiles[]): MonthHead['days'] => days.map(({ day, runsStamp }) => [day, runsStamp]);
const isMadeFrom = (head: MonthHead, days: readonly DayFiles[]): boolean =>
  days.every(({ recordStamp }) => !recordStamp) && JSON.stringify(head.days) === JSON.stringify(madeFrom(days));

/** Does something with the file of a month when it is there and was made from exactly these days. */
async function withMonth<Result>(
  directory: string, days: readonly DayFiles[], task: (head: MonthHead, read: (place: Place) => Promise<string>) => Promise<Result>,
): Promise<Result | undefined> {
  const month = monthOf(days[0].day);
  // The days answer too while it cannot be opened, as when another program holds it for a moment.
  const file = await fs.open(monthFile(directory, month)).catch(() => undefined);
  if (!file) return undefined;
  const bytes = async ([at, length]: Place): Promise<Buffer> => (await file.read(Buffer.alloc(length), 0, length, at)).buffer;
  try {
    const { format, headAt } = JSON.parse((await bytes([0, START_BYTES])).toString('utf8')) as { format: number; headAt: number };
    if (format !== FORMAT) return undefined;
    const head = JSON.parse((await bytes([headAt, (await file.stat()).size - headAt])).toString('utf8')) as MonthHead;
    if (!isMadeFrom(head, days)) return undefined;
    return await task(head, async ([at, length]) => (await unpack(await bytes([START_BYTES + at, length]))).toString('utf8'));
  } catch (error) {
    log.warn('The totals of a month are made again', { month, error });
    await fs.rm(monthFile(directory, month), { force: true }).catch(() => undefined);
    return undefined;
  } finally {
    await file.close();
  }
}

/** Reads what the days of a whole month add to a range, when they are added up together for these filters. */
export async function readMonth(
  directory: string, days: readonly DayFiles[], filters: StatisticsFilters,
): Promise<((totals: RangeTotals) => void) | undefined> {
  return withMonth(directory, days, async ({ common, totals: places }, read) => {
    const place = places[selectionOf(filters)!];
    const [first, ...rows] = place ? (await read(place)).split('\n') : [];
    const head = first ? JSON.parse(first) as TotalsHead : undefined;
    const rest = isFiltered(filters) ? JSON.parse(await read(common)) as Common : undefined;
    for (const { runs } of rest?.open ?? []) readTallies(rest!.metrics, { runs, skips: [] });
    return (totals) => {
      if (head) totals.addLines(head, rows);
      if (!rest) return;
      totals.addNames(rest.names);
      for (const { day, runs } of rest.open) totals.addRuns(day, { runs, skips: [], names: {} });
    };
  });
}

/** Part of the hourly clean-up: the totals of finished months are made from the columns of their days. True when there are new ones. */
export async function addUpFinishedMonths(directory: string): Promise<boolean> {
  let areNew = false;
  const finished = (await listDays(directory)).filter(({ day }) => monthOf(day) < monthOf(utcToday()));
  for (const [month, days] of Map.groupBy(finished, ({ day }) => monthOf(day))) {
    try {
      if (await withMonth(directory, days, async () => true)) continue;
      // Also when there is no room for a new one: an outdated one can name an agent with memory that was deleted.
      await fs.rm(monthFile(directory, month), { force: true });
      if (await isRoomy() && await addUpMonth(directory, month, days)) areNew = true;
    } catch (error) {
      log.warn('The totals of a month are made on the next hourly clean-up', { month, error });
    }
  }
  return areNew;
}

async function addUpMonth(directory: string, month: string, days: readonly DayFiles[]): Promise<boolean> {
  const open: Common['open'] = [];
  const addEach: Array<(totals: RangeTotals, filters: StatisticsFilters) => void> = [];
  for (const files of days) {
    const { day } = files;
    const columns = await readColumns(directory, files);
    if (columns) {
      const { head, body } = columns;
      open.push({ day, runs: head.open });
      addEach.push((totals, filters) =>
        totals.addColumns(day, { head: isFiltered(filters) ? { ...head, open: [] } : head, body }));
    } else if (await isLost(directory, files)) {
      const { add } = await readWholeDay(directory, files, {});
      addEach.push((totals, filters) => { if (!isFiltered(filters)) add(totals); });
    } else {
      // Waits for the clean-up that makes them again.
      return false;
    }
  }
  const rest = inBackground();
  const body: Buffer[] = [];
  let size = 0;
  const save = async (text: string): Promise<Place> => {
    const part = await pack(text);
    body.push(part);
    size += part.length;
    return [size - part.length, part.length];
  };
  const totalsOf = async (filters: StatisticsFilters): Promise<RangeTotals> => {
    const totals = new RangeTotals(SAVED_ROWS, String, filters);
    for (const add of addEach) {
      add(totals, filters);
      await rest();
    }
    return totals;
  };

  const all = await totalsOf({});
  const totals: MonthHead['totals'] = { [selectionOf({})!]: await save(all.lines().join('\n')) };
  for (const [key, dimension] of Object.entries(SAVED_FILTERS)) {
    for (const { id } of all.rows(dimension)) {
      const filters = { [key]: [id] };
      totals[selectionOf(filters)!] = await save((await totalsOf(filters)).lines().join('\n'));
    }
  }
  const common: Common = { metrics: METRICS, names: all.knownNames, open };
  const head: MonthHead = { days: madeFrom(days), common: await save(JSON.stringify(common)), totals };
  await writeFramed(monthFile(directory, month), { format: FORMAT }, body, head);
  // A day can have changed until now, also because an agent with memory was deleted and must be gone from here too.
  if (isMadeFrom(head, (await listDays(directory)).filter(({ day }) => monthOf(day) === month))) return true;
  await fs.rm(monthFile(directory, month), { force: true });
  return false;
}
