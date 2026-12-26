import {
  STATISTICS_CONTENT_CATEGORIES,
  STATISTICS_ERROR_CLASSES,
  STATISTICS_PHASES,
  type StatisticsDurationMetrics,
  type StatisticsDurationTotals,
  type StatisticsNumbers,
  type StatisticsSortField,
  type StatisticsSummary,
} from '@/shared/types/statistics';
import { FLUJO_NOTICE_KINDS } from '@/shared/types/flujoNotice';

const COUNTERS = [
  'runs', 'successes', 'errors', 'capped', 'cancelled', 'paused', 'runsIncomplete', 'schedulerSkips',
  'providerAttempts', 'providerErrors', 'nodeVisits', 'nodeErrors', 'toolCalls', 'toolFailures',
  'subflowCalls', 'subflowFailures', 'subflowIncomplete',
  'inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'cacheWriteTokens', 'unreportedCalls',
  'costUsd', 'pricedCalls',
  'cache.requests', 'cache.hits', 'cache.misses', 'cache.writes', 'cache.unknown',
] as const;
const MEASURES = [
  'runDuration', 'providerDuration', 'stepDuration', 'toolDuration', 'subflowDuration', 'subflowWaitDuration',
  'requestBytes', 'responseBytes',
  ...STATISTICS_PHASES.map(phase => `phase.${phase}` as const),
] as const;
/** The one number that is the highest seen instead of a sum. */
const PEAK = 'peakContextUtilization';

type Counter = typeof COUNTERS[number];
type Measure = typeof MEASURES[number];
type Metric = Counter | Measure | `${Measure}.count` | typeof PEAK
  | `error.${typeof STATISTICS_ERROR_CLASSES[number]}`
  | `content.${typeof STATISTICS_CONTENT_CATEGORIES[number]}`
  | `steering.${typeof FLUJO_NOTICE_KINDS[number]}`;

/** Files name their numbers in this order, so this list may grow and change its order at any time. */
export const METRICS: readonly Metric[] = [
  ...COUNTERS,
  ...MEASURES.flatMap(measure => [measure, `${measure}.count`] as const),
  PEAK,
  ...STATISTICS_ERROR_CLASSES.map(name => `error.${name}` as const),
  ...STATISTICS_CONTENT_CATEGORIES.map(name => `content.${name}` as const),
  ...FLUJO_NOTICE_KINDS.map(name => `steering.${name}` as const),
];
const INDEX = new Map(METRICS.map((metric, index) => [metric, index]));
const PEAK_INDEX = INDEX.get(PEAK)!;
const at = (metric: Metric): number => INDEX.get(metric)!;
export const isPeak = (index: number | undefined): boolean => index === PEAK_INDEX;
/** Where the metrics a file listed as `written` stand now; undefined for one that is gone since. */
export const metricPlaces = (written: readonly string[]): Array<number | undefined> =>
  written.map(metric => INDEX.get(metric as Metric));

/** Numbers as files keep them: only what is not zero, as metric, value, metric, value … */
export interface Tally {
  n: number[];
  /** How single values are spread, for percentiles: metric, rounded value, how often … */
  s?: number[];
}

/** Numbers while they are added up. */
export interface Totals {
  n: Float64Array;
  spread: Map<number, Map<number, number>>;
}

export const emptyTally = (): Tally => ({ n: [] });
export const emptyTotals = (): Totals => ({ n: new Float64Array(METRICS.length), spread: new Map() });

export function count(tally: Tally, metric: Metric, by = 1): void {
  if (by === 0) return;
  const index = at(metric);
  for (let position = 0; position < tally.n.length; position += 2) {
    if (tally.n[position] !== index) continue;
    tally.n[position + 1] = index === PEAK_INDEX
      ? Math.max(tally.n[position + 1], by)
      : tally.n[position + 1] + by;
    return;
  }
  tally.n.push(index, by);
}

/**
 * Steps of at most two percent (1.00, 1.02 … 2.00, 2.05 … 5.0, 5.1 … 10), so a percentile is off by one percent at
 * most and days can be added up without keeping every single value.
 */
function rounded(value: number): number {
  if (value < 100) return Math.round(value);
  const decade = 10 ** Math.floor(Math.log10(value));
  const lead = value / decade;
  const steps = lead < 2 ? 50 : lead < 5 ? 20 : 10;
  return Math.round(Math.round(lead * steps) * decade / steps);
}

export function measure(tally: Tally, name: Measure, value: number): void {
  count(tally, name, value);
  count(tally, `${name}.count`);
  (tally.s ??= []).push(at(name), rounded(value), 1);
}

export function addMetric({ n }: Totals, index: number, value: number): void {
  n[index] = index === PEAK_INDEX ? Math.max(n[index], value) : n[index] + value;
}

export function addTally(totals: Totals, tally: Tally): void {
  for (let position = 0; position < tally.n.length; position += 2) {
    addMetric(totals, tally.n[position], tally.n[position + 1]);
  }
}

export function sumOf(parts: readonly Totals[]): Totals {
  const sum = emptyTotals();
  for (const part of parts) addTally(sum, tallyOf(part));
  return sum;
}

/** For each metric that occurs its numbers in all of the tallies, one after another. */
export function numberLists(tallies: readonly Tally[]): Array<[metric: number, values: number[]]> {
  const lists = new Map<number, number[]>();
  for (const [index, { n }] of tallies.entries()) {
    for (let position = 0; position < n.length; position += 2) {
      let values = lists.get(n[position]);
      if (!values) lists.set(n[position], values = new Array<number>(tallies.length).fill(0));
      values[index] = n[position + 1];
    }
  }
  return [...lists];
}

/** Puts metrics with the same lists together; the one that is no sum stays by itself. */
export function sharedLists<Lists>(entries: ReadonlyArray<[metric: number, lists: Lists]>): Array<Lists & { metrics: number[] }> {
  return [...Map.groupBy(entries, ([metric, lists]) => JSON.stringify([isPeak(metric), lists])).values()]
    .map(same => ({ ...same[0][1], metrics: same.map(([metric]) => metric) }));
}

/** Many tallies as a file keeps them. Lists are smaller than tallies one by one and are read several times as fast. */
export type TallyTable = Array<{ metrics: number[]; values: number[] }>;

export const tableOf = (tallies: readonly Tally[]): TallyTable =>
  sharedLists(numberLists(tallies).map(([metric, values]) => [metric, { values }]));

/** Adds each tally of a table to the totals in the same place; `written` are the metrics its file listed. */
export function addTable(totals: ReadonlyArray<Totals | undefined>, table: TallyTable, written: readonly string[]): void {
  const places = metricPlaces(written);
  for (const { metrics, values } of table) {
    for (const metric of metrics) {
      const place = places[metric];
      if (place === undefined) continue;
      for (let index = 0; index < values.length; index += 1) {
        const some = values[index] === 0 ? undefined : totals[index];
        if (some) addMetric(some, place, values[index]);
      }
    }
  }
}

export function addSpread(totals: Totals, tally: Tally): void {
  const spread = tally.s ?? [];
  for (let position = 0; position < spread.length; position += 3) {
    let values = totals.spread.get(spread[position]);
    if (!values) totals.spread.set(spread[position], values = new Map());
    values.set(spread[position + 1], (values.get(spread[position + 1]) ?? 0) + spread[position + 2]);
  }
}

export function tallyOf(totals: Totals): Tally {
  const n: number[] = [];
  totals.n.forEach((value, index) => { if (value !== 0) n.push(index, value); });
  const s: number[] = [];
  for (const [index, values] of totals.spread) {
    for (const [value, times] of values) s.push(index, value, times);
  }
  return s.length > 0 ? { n, s } : { n };
}

/** Reads a tally whose file listed its metrics as `written`; a metric that is gone since is left out. */
export function tallyReader(written: readonly string[]): (tally: Tally) => Tally {
  if (written.length === METRICS.length && written.every((metric, index) => metric === METRICS[index])) {
    return tally => tally;
  }
  const places = metricPlaces(written);
  const translate = (values: number[], width: number) => {
    const result: number[] = [];
    for (let position = 0; position < values.length; position += width) {
      const place = places[values[position]];
      if (place !== undefined) result.push(place, ...values.slice(position + 1, position + width));
    }
    return result;
  };
  return tally => ({ n: translate(tally.n, 2), ...(tally.s ? { s: translate(tally.s, 3) } : {}) });
}

export function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Nearest-rank percentile: rank = ceil(p * sample count), with a minimum rank of one. */
export function percentileOf(spread: ReadonlyMap<number, number> | undefined, percentile: number): number {
  const values = [...spread ?? []].sort(([left], [right]) => left - right);
  let rank = Math.max(1, Math.ceil(percentile * values.reduce((total, [, times]) => total + times, 0)));
  for (const [value, times] of values) {
    rank -= times;
    if (rank <= 0) return value;
  }
  return 0;
}

function durationTotals({ n }: Totals, name: Measure): StatisticsDurationTotals {
  const totalMs = n[at(name)];
  const samples = n[at(`${name}.count`)];
  return { count: samples, totalMs, averageMs: samples === 0 ? 0 : round(totalMs / samples) };
}

function sizeTotals({ n }: Totals, name: Measure) {
  const totalBytes = n[at(name)];
  const samples = n[at(`${name}.count`)];
  return { count: samples, totalBytes, averageBytes: samples === 0 ? 0 : round(totalBytes / samples) };
}

function named<Name extends string>(
  { n }: Totals, group: 'error' | 'content' | 'steering', names: readonly Name[],
): Partial<Record<Name, number>> {
  const result: Partial<Record<Name, number>> = {};
  for (const name of names) {
    const value = n[INDEX.get(`${group}.${name}` as Metric)!];
    if (value > 0) result[name] = value;
  }
  return result;
}

export function numbersOf(totals: Totals): StatisticsNumbers {
  const value = (metric: Metric) => totals.n[at(metric)];
  const phases: StatisticsNumbers['phases'] = {};
  for (const phase of STATISTICS_PHASES) {
    const timing = durationTotals(totals, `phase.${phase}`);
    if (timing.count > 0) phases[phase] = timing;
  }
  const steering = named(totals, 'steering', FLUJO_NOTICE_KINDS);
  return {
    runs: value('runs'),
    successes: value('successes'),
    errors: value('errors'),
    capped: value('capped'),
    cancelled: value('cancelled'),
    paused: value('paused'),
    runsIncomplete: value('runsIncomplete'),
    schedulerSkips: value('schedulerSkips'),
    providerAttempts: value('providerAttempts'),
    providerErrors: value('providerErrors'),
    nodeVisits: value('nodeVisits'),
    nodeErrors: value('nodeErrors'),
    toolCalls: value('toolCalls'),
    toolFailures: value('toolFailures'),
    subflowCalls: value('subflowCalls'),
    subflowFailures: value('subflowFailures'),
    subflowIncomplete: value('subflowIncomplete'),
    usage: {
      inputTokens: value('inputTokens'),
      outputTokens: value('outputTokens'),
      totalTokens: value('totalTokens'),
      cachedInputTokens: value('cachedInputTokens'),
      cacheWriteTokens: value('cacheWriteTokens'),
      ...(value('unreportedCalls') > 0 ? { unreportedCalls: value('unreportedCalls') } : {}),
    },
    ...(value('pricedCalls') > 0
      ? { cost: { usd: round(value('costUsd'), 6), calls: value('pricedCalls') } }
      : {}),
    peakContextUtilization: round(value(PEAK), 6),
    runDuration: durationTotals(totals, 'runDuration'),
    providerDuration: durationTotals(totals, 'providerDuration'),
    stepDuration: durationTotals(totals, 'stepDuration'),
    toolDuration: durationTotals(totals, 'toolDuration'),
    subflowDuration: durationTotals(totals, 'subflowDuration'),
    subflowWaitDuration: durationTotals(totals, 'subflowWaitDuration'),
    cache: {
      requests: value('cache.requests'),
      hits: value('cache.hits'),
      misses: value('cache.misses'),
      writes: value('cache.writes'),
      unknown: value('cache.unknown'),
      hitRate: value('cache.requests') === 0 ? 0 : round(value('cache.hits') / value('cache.requests'), 6),
    },
    toolPayload: {
      request: sizeTotals(totals, 'requestBytes'),
      response: sizeTotals(totals, 'responseBytes'),
    },
    errorClasses: named(totals, 'error', STATISTICS_ERROR_CLASSES),
    contentCategories: named(totals, 'content', STATISTICS_CONTENT_CATEGORIES),
    phases,
    ...(Object.keys(steering).length > 0 ? { steering } : {}),
  };
}

const SORTED_BY: Record<Exclude<StatisticsSortField, 'id' | 'failureRate' | 'cacheHitRate'>, readonly Metric[]> = {
  activity: ['runs', 'schedulerSkips', 'providerAttempts', 'nodeVisits', 'toolCalls', 'subflowCalls'],
  runs: ['runs'],
  errors: ['errors'],
  providerAttempts: ['providerAttempts'],
  providerErrors: ['providerErrors'],
  nodeVisits: ['nodeVisits'],
  toolCalls: ['toolCalls'],
  toolFailures: ['toolFailures'],
  subflowCalls: ['subflowCalls'],
  tokens: ['totalTokens'],
  cost: ['costUsd'],
  duration: ['runDuration', 'providerDuration', 'toolDuration'],
  requestBytes: ['requestBytes'],
  responseBytes: ['responseBytes'],
};

export function sortValue({ n }: Totals, field: StatisticsSortField): number {
  const share = (part: Metric, whole: Metric) => (n[at(whole)] === 0 ? 0 : n[at(part)] / n[at(whole)]);
  if (field === 'id') return 0;
  if (field === 'failureRate') return share('errors', 'runs');
  if (field === 'cacheHitRate') return share('cache.hits', 'cache.requests');
  return SORTED_BY[field].reduce((total, metric) => total + n[at(metric)], 0);
}

/** The numbers with their percentiles, which only the total of a whole range has. */
export function summaryOf(totals: Totals): StatisticsSummary {
  const numbers = numbersOf(totals);
  const percentile = (name: Measure, share: number) => percentileOf(totals.spread.get(at(name)), share);
  const duration = (name: Measure, timing: StatisticsDurationTotals): StatisticsDurationMetrics => ({
    ...timing, p50Ms: percentile(name, 0.5), p95Ms: percentile(name, 0.95),
  });
  const phases: StatisticsSummary['phases'] = {};
  for (const phase of STATISTICS_PHASES) {
    const timing = numbers.phases[phase];
    if (timing) phases[phase] = duration(`phase.${phase}`, timing);
  }
  return {
    ...numbers,
    runDuration: duration('runDuration', numbers.runDuration),
    providerDuration: duration('providerDuration', numbers.providerDuration),
    stepDuration: duration('stepDuration', numbers.stepDuration),
    toolDuration: duration('toolDuration', numbers.toolDuration),
    subflowDuration: duration('subflowDuration', numbers.subflowDuration),
    subflowWaitDuration: duration('subflowWaitDuration', numbers.subflowWaitDuration),
    toolPayload: {
      request: {
        ...numbers.toolPayload.request,
        p50Bytes: percentile('requestBytes', 0.5),
        p95Bytes: percentile('requestBytes', 0.95),
      },
      response: {
        ...numbers.toolPayload.response,
        p50Bytes: percentile('responseBytes', 0.5),
        p95Bytes: percentile('responseBytes', 0.95),
      },
    },
    phases,
  };
}
