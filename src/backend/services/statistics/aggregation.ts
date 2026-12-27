import { setImmediate } from 'node:timers/promises';
import {
  STATISTICS_DIMENSIONS,
  type StatisticsAggregateRequest,
  type StatisticsAggregateResponse,
  type StatisticsCohortSelector,
  type StatisticsComparisonCohort,
  type StatisticsComparisonDelta,
  type StatisticsComparisonMetric,
  type StatisticsComparisonRequest,
  type StatisticsComparisonResponse,
  type StatisticsComparisonWarning,
  type StatisticsDailyBucket,
  type StatisticsDimension,
  type StatisticsFilters,
  type StatisticsRankingRequest,
  type StatisticsRankingResponse,
  type StatisticsRankings,
  type StatisticsSort,
  type StatisticsSummary,
} from '@/shared/types/statistics';
import { clipRun, SLOT_MS, type DayRecords } from './dayRecords';
import { dayRecords, isRoomy, readWholeDay, type ReadDays } from './days';
import { dayName, dayNumber, listDays, monthOf, monthStamps, statisticsDir, utcToday, type DayFiles } from './files';
import { isSaved, readMonth } from './months';
import { describedRows, foundRows, rowsOfAgents, withPartsOfAgents } from './names';
import { emptyTotals, numbersOf, round, sortValue, summaryOf } from './numbers';
import { RangeTotals, type TotalsRow } from './rangeTotals';
import {
  assertRequest,
  canonicalFilters,
  cursorAt,
  pageSize,
  readCursor,
  STATISTICS_RANKING_PAGE_ROWS,
  StatisticsRequestError,
} from './requests';
import { localDay, localDays, type LocalDays } from './timeZones';
import { listWorkspaces, runWithWorkspace } from '@/utils/workspace';

const DAY_MS = 86_400_000;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX_ENTRIES = 32;
const DAYS_AT_ONCE = 8;
/** Before FLUJO; a range that starts earlier shows its days from here on, or from the first record. */
const BEFORE_FLUJO = '2025-01-01';

/** Below this sample size a comparison cohort is flagged as unreliable. */
export const STATISTICS_MIN_COMPARISON_SAMPLES = 10;

/** Finished days added up for a question asked again a moment later; today is added to it live. */
const finishedTotals = new Map<string, { createdAt: number; totals: RangeTotals; isPreparing: boolean }>();

export function _clearStatisticsAggregateCacheForTests(): void {
  finishedTotals.clear();
}

/** One UTC day of a range, and the moments of it that belong to the range. */
export interface RangeDay {
  files: DayFiles;
  from: number;
  to: number;
  whole: boolean;
}

export interface Range {
  directory: string;
  local: LocalDays;
  days: RangeDay[];
  /** Every day there is something about, also outside the range. */
  known: DayFiles[];
  /** The first day there is anything about. */
  firstDay: string | null;
}

export async function openRange(
  { range, timeZone }: Pick<StatisticsAggregateRequest, 'range' | 'timeZone'>,
): Promise<Range> {
  const directory = statisticsDir();
  const all = await listDays(directory);
  const last = [localDay(Date.now(), timeZone), all.at(-1)?.day ?? ''].sort().at(-1)!;
  const first = [BEFORE_FLUJO, dayName(dayNumber(all[0]?.day ?? BEFORE_FLUJO) - 1)].sort()[0];
  const local = localDays({
    from: range.from > first ? range.from : first,
    to: range.to < last ? range.to : last,
  }, timeZone);
  const days = all.flatMap((files) => {
    const start = dayNumber(files.day) * DAY_MS;
    const from = Math.max(start, local.from);
    const to = Math.min(start + DAY_MS, local.to);
    return from < to ? [{ files, from, to, whole: to - from === DAY_MS }] : [];
  });
  return { directory, local, days, known: all, firstDay: all[0]?.day ?? null };
}

async function readDay(directory: string, day: RangeDay, filters: StatisticsFilters): Promise<ReadDays> {
  if (day.whole) return readWholeDay(directory, day.files, filters);
  const records = cutToRange(await dayRecords(directory, day.files, { filters }), day);
  return { isReady: true, add: totals => totals.addRuns(day.files.day, records) };
}

/** Finished months that belong to a range as a whole come added up; other days are read a few at a time. */
async function* readDays(
  { directory, known }: Range, days: readonly RangeDay[], filters: StatisticsFilters, totals: RangeTotals,
): AsyncGenerator<ReadDays> {
  const thisMonth = monthOf(utcToday());
  // Its totals are made by the next hourly clean-up, and so few days need none.
  const lastMonth = monthOf(dayName(dayNumber(`${thisMonth}-01`) - 1));
  const daysKnown = Map.groupBy(known, ({ day }) => monthOf(day));
  for (const [month, some] of Map.groupBy(days, ({ files }) => monthOf(files.day))) {
    const isWhole = month < thisMonth && some.length === daysKnown.get(month)!.length && some.every(({ whole }) => whole);
    if (isWhole && isSaved(filters, totals)) {
      const add = await readMonth(directory, some.map(({ files }) => files), filters);
      yield { add: add ?? (() => undefined), isReady: add !== undefined || month === lastMonth };
      if (add) continue;
    }
    for (let first = 0; first < some.length; first += DAYS_AT_ONCE) {
      yield* await Promise.all(some.slice(first, first + DAYS_AT_ONCE).map(day => readDay(directory, day, filters)));
    }
  }
}

/** Adds days up in their order; other work gets its turn after each. False while some of them still wait for the clean-up. */
async function addDays(range: Range, days: readonly RangeDay[], filters: StatisticsFilters, totals: RangeTotals): Promise<boolean> {
  let areReady = true;
  for await (const { add, isReady } of readDays(range, days, filters, totals)) {
    add(totals);
    areReady &&= isReady;
    await setImmediate();
  }
  return areReady;
}

/** What a day holds inside the range; the first and last day of a time zone are only parts of UTC days. */
export function cutToRange(records: DayRecords, { from, to, whole }: RangeDay): DayRecords {
  return whole ? records : {
    ...records,
    runs: records.runs.flatMap(run => clipRun(run, from, to) ?? []),
    skips: records.skips.filter(({ slot }) => slot * SLOT_MS >= from && slot * SLOT_MS < to),
  };
}

/**
 * Adds up a range. Only today is read again when the same range is asked for
 * once more. `isPreparing` says that the clean-up is still adding up some of
 * the days: the numbers are right, but they took longer than they will.
 */
export async function totalsOf(
  request: Pick<StatisticsAggregateRequest, 'range' | 'timeZone' | 'filters'>,
  wanted: readonly StatisticsDimension[],
): Promise<Range & { totals: RangeTotals; isPreparing: boolean }> {
  const opened = await openRange(request);
  const { directory, local, days } = opened;
  const filters = await withPartsOfAgents(canonicalFilters(request.filters));
  const today = utcToday();
  const finished = days.filter(({ files }) => files.day < today);
  const sums = () => new RangeTotals(wanted, local.dayOf, filters);

  const now = Date.now();
  for (const [key, { createdAt }] of finishedTotals) if (now - createdAt > CACHE_TTL_MS) finishedTotals.delete(key);
  const key = JSON.stringify([directory, local.from, local.to, request.timeZone, filters, wanted, finished.map(({ files }) => [
    files.day, files.recordStamp, files.runsStamp,
  ]), await monthStamps(directory)]);
  let known = finishedTotals.get(key);
  if (!known) {
    const finishedSums = sums();
    const isPreparing = !await addDays(opened, finished, filters, finishedSums) && await isRoomy();
    known = { createdAt: now, totals: finishedSums, isPreparing };
    while (finishedTotals.size >= CACHE_MAX_ENTRIES) finishedTotals.delete(finishedTotals.keys().next().value!);
    finishedTotals.set(key, known);
  }
  const totals = sums();
  totals.addTotals(known.totals);
  await addDays(opened, days.slice(finished.length), filters, totals);
  return { ...opened, totals: await totals.settle(), isPreparing: known.isPreparing };
}

/** The same of all workspaces together, one after the other. */
export async function totalsOfRequest(
  request: StatisticsRankingRequest, wanted: readonly StatisticsDimension[],
): Promise<{ totals: RangeTotals; isPreparing: boolean; firstDay: string | null }> {
  if (!request.everyWorkspace) return totalsOf(request, wanted);
  const together = { totals: new RangeTotals(wanted, () => undefined), isPreparing: false, firstDay: null as string | null };
  for (const { name } of await listWorkspaces()) {
    const { totals, isPreparing, firstDay } = await runWithWorkspace(name, () => totalsOf(request, wanted));
    together.totals.addTotals(totals);
    together.isPreparing ||= isPreparing;
    together.firstDay = [together.firstDay, firstDay].filter(day => day !== null).sort()[0] ?? null;
  }
  return together;
}

/** One entry per day of the range, also for days on which nothing happened. */
export function dailyOf({ local, totals }: Range & { totals: RangeTotals }): StatisticsDailyBucket[] {
  return local.days.map(date => ({ date, summary: numbersOf(totals.buckets.get(date) ?? emptyTotals()) }));
}

/** The requested metric first, then the id, so the order is always the same. */
function byPlace(sort: StatisticsSort | undefined) {
  const { field, direction } = sort ?? { field: 'activity', direction: 'desc' };
  const sign = direction === 'asc' ? 1 : -1;
  return (left: { value: number; id: string }, right: { value: number; id: string }): number =>
    sign * (left.value - right.value)
    || (field === 'id' ? sign : 1) * (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/** One page of rows, going on after the row the cursor names even when numbers changed since. */
export function rankingPage(
  rows: readonly TotalsRow[],
  dimension: StatisticsDimension,
  { sort, cursor, limit }: Pick<StatisticsRankingRequest, 'sort' | 'cursor' | 'limit'>,
): StatisticsRankingResponse {
  const compare = byPlace(sort);
  const after = cursor === undefined ? undefined : readCursor<number>(cursor, 'number');
  const places = rows
    .map(row => ({ ...row, value: sortValue(row.totals, sort?.field ?? 'activity') }))
    .filter(place => !after || compare(place, { value: after[0], id: after[1] }) > 0)
    .sort(compare);
  const page = places.slice(0, pageSize(limit, STATISTICS_RANKING_PAGE_ROWS));
  const last = page.at(-1);
  return {
    dimension,
    rows: page.map(({ totals, value: _value, ...row }) => ({ ...row, ...numbersOf(totals) })),
    ...(last && page.length < places.length ? { nextCursor: cursorAt(last.value, last.id) } : {}),
  };
}

export async function statisticsRanking(request: StatisticsRankingRequest): Promise<StatisticsRankingResponse> {
  assertRequest(request);
  const { totals } = await totalsOfRequest(request, [request.dimension]);
  const all = await rowsOfAgents(request.dimension, totals.rows(request.dimension), request.everyWorkspace);
  const rows = await foundRows(request.dimension, all, request.search ?? [], request.everyWorkspace);
  const page = rankingPage(rows, request.dimension, request);
  return { ...page, rows: await describedRows(request.dimension, page.rows, request.everyWorkspace) };
}

export const FIRST_ROWS = STATISTICS_DIMENSIONS.filter(
  (dimension): dimension is keyof StatisticsRankings => dimension !== 'chats',
);

/**
 * Adds up a range of days for everything there are rows for. A run belongs to
 * the selection when it made at least one matching call, and only its
 * matching calls count.
 *
 * A helper CALL is counted with the run that called; the helper reports its
 * own run, so a call never adds to the number of runs.
 */
export async function aggregateStatistics(request: StatisticsAggregateRequest): Promise<StatisticsAggregateResponse> {
  assertRequest(request);
  const wanted = request.rankings ?? FIRST_ROWS;
  const range = await totalsOf(request, wanted);
  const pages = await Promise.all(FIRST_ROWS.map(async (dimension) => {
    const { rows, nextCursor } = rankingPage(await rowsOfAgents(dimension, range.totals.rows(dimension)), dimension, request);
    return [dimension, { rows: await describedRows(dimension, rows), nextCursor }] as const;
  }));
  const cursors = pages.flatMap(([dimension, { nextCursor }]) => (nextCursor ? [[dimension, nextCursor]] : []));
  return {
    range: { ...request.range },
    ...(request.timeZone ? { timeZone: request.timeZone } : {}),
    filters: canonicalFilters(request.filters),
    ...(request.sort ? { sort: { ...request.sort } } : {}),
    firstDay: range.firstDay,
    ...(range.isPreparing ? { isPreparing: true } : {}),
    summary: summaryOf(range.totals.total),
    daily: dailyOf(range),
    rankings: Object.fromEntries(pages.map(([dimension, { rows }]) => [dimension, rows])) as StatisticsRankings,
    ...(cursors.length > 0 ? { rankingCursors: Object.fromEntries(cursors) } : {}),
  };
}

function failureRate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : round(numerator / denominator, 6);
}

function comparisonMetrics(summary: StatisticsSummary): Record<StatisticsComparisonMetric, number> {
  return {
    runs: summary.runs,
    failureRate: failureRate(summary.errors, summary.runs),
    runDurationP95Ms: summary.runDuration.p95Ms,
    totalTokens: summary.usage.totalTokens,
    toolCalls: summary.toolCalls,
    toolFailureRate: failureRate(summary.toolFailures, summary.toolCalls),
    providerErrorRate: failureRate(summary.providerErrors, summary.providerAttempts),
    cacheHitRate: summary.cache.hitRate,
    subflowFailureRate: failureRate(summary.subflowFailures, summary.subflowCalls),
  };
}

/**
 * Compares exactly two revisions or two cohorts under the SAME
 * dimension filters. The result is observational only: cohorts can differ in
 * traffic, provider, retry, and source mix, so sample sizes are always
 * returned alongside the deltas.
 */
export async function compareStatistics(
  input: StatisticsComparisonRequest,
): Promise<StatisticsComparisonResponse> {
  assertRequest(input);
  const filters = canonicalFilters(input.filters);

  const cohortOf = async (
    label: 'baseline' | 'candidate',
    selector: StatisticsCohortSelector,
  ): Promise<StatisticsComparisonCohort> => {
    if (!selector.revisionIds?.length && !selector.range) {
      throw new StatisticsRequestError(
        'invalid_cohort',
        `${label} cohort requires a revision id or a date range.`,
      );
    }
    const range = { ...selector.range ?? input.range };
    const cohortFilters: StatisticsFilters = {
      ...filters,
      ...(selector.revisionIds?.length ? { revisionIds: [...new Set(selector.revisionIds)].sort() } : {}),
    };
    const request = { range, filters: cohortFilters, ...(input.timeZone ? { timeZone: input.timeZone } : {}) };
    assertRequest(request);
    const summary = summaryOf((await totalsOf(request, [])).totals.total);
    return {
      label,
      range,
      revisionIds: cohortFilters.revisionIds ?? [],
      samples: summary.runs,
      summary,
    };
  };

  const baseline = await cohortOf('baseline', input.baseline);
  const candidate = await cohortOf('candidate', input.candidate);
  const baselineMetrics = comparisonMetrics(baseline.summary);
  const candidateMetrics = comparisonMetrics(candidate.summary);

  const deltas: StatisticsComparisonDelta[] = (
    Object.keys(baselineMetrics) as StatisticsComparisonMetric[]
  ).map((metric) => {
    const left = baselineMetrics[metric];
    const right = candidateMetrics[metric];
    return {
      metric,
      baseline: left,
      candidate: right,
      absoluteDelta: round(right - left, 6),
      // Percentage deltas are undefined against a zero baseline.
      percentDelta: left === 0 ? null : round((right - left) / left, 6),
    };
  });

  const warnings: StatisticsComparisonWarning[] = ['observational_comparison'];
  if (baseline.samples < STATISTICS_MIN_COMPARISON_SAMPLES) {
    warnings.push('insufficient_baseline_samples');
  }
  if (candidate.samples < STATISTICS_MIN_COMPARISON_SAMPLES) {
    warnings.push('insufficient_candidate_samples');
  }
  if (baseline.range.from !== candidate.range.from || baseline.range.to !== candidate.range.to) {
    warnings.push('different_ranges');
  }

  return { filters, baseline, candidate, deltas, warnings };
}
