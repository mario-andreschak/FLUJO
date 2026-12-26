import {
  STATISTICS_CACHE_OUTCOMES,
  STATISTICS_CONTENT_CATEGORIES,
  STATISTICS_DIMENSIONS,
  STATISTICS_RUN_SOURCES,
  STATISTICS_SORT_FIELDS,
  STATISTICS_STATUSES,
  STATISTICS_SUBFLOW_MODES,
  type StatisticsAggregateRequest,
  type StatisticsCacheOutcome,
  type StatisticsCohortSelector,
  type StatisticsComparisonRequest,
  type StatisticsContentCategory,
  type StatisticsDateRange,
  type StatisticsDetailKind,
  type StatisticsDetailRequest,
  type StatisticsDimension,
  type StatisticsFilters,
  type StatisticsRankingRequest,
  type StatisticsRankings,
  type StatisticsRunSource,
  type StatisticsSort,
  type StatisticsSortDirection,
  type StatisticsSortField,
  type StatisticsStatusFilter,
  type StatisticsSubflowMode,
} from '@/shared/types/statistics';
import { dayName, dayNumber, isDay } from './files';
import { isTimeZone } from '@/utils/shared/timeZone';
import { localDay } from './timeZones';

export const STATISTICS_DEFAULT_RANGE_DAYS = 7;
/** Rows of one page; a cursor leads to the next one. */
export const STATISTICS_RANKING_PAGE_ROWS = 100;
export const STATISTICS_DEFAULT_DETAIL_LIMIT = 50;
const LARGEST_PAGE = 200;

const RUN_SOURCES = new Set<StatisticsRunSource>(STATISTICS_RUN_SOURCES);
const STATUSES = new Set<StatisticsStatusFilter>(STATISTICS_STATUSES);
const CACHE_OUTCOMES = new Set<StatisticsCacheOutcome>(STATISTICS_CACHE_OUTCOMES);
const CONTENT_CATEGORIES = new Set<StatisticsContentCategory>(STATISTICS_CONTENT_CATEGORIES);
const SUBFLOW_MODES = new Set<StatisticsSubflowMode>(STATISTICS_SUBFLOW_MODES);
const DETAIL_KINDS = new Set<StatisticsDetailKind>(['runs', 'tools', 'subflows']);
const SORT_FIELDS = new Set<StatisticsSortField>(STATISTICS_SORT_FIELDS);

export class StatisticsRequestError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = 'StatisticsRequestError';
  }
}

const oneOf = <T extends string>(values: ReadonlySet<T>) => (value: string) => values.has(value as T);

/** Every filter, the name it has in a query, and its values. One for IDs takes any: nothing fits an ID that nothing has. */
const FILTERS: Record<keyof StatisticsFilters, { query: string; accepts?: (value: string) => boolean }> = {
  personaIds: { query: 'personaId' },
  activityIds: { query: 'activityId' },
  behaviorRevisionIds: { query: 'behaviorRevisionId' },
  flowIds: { query: 'flowId' },
  plannedExecutionIds: { query: 'plannedExecutionId' },
  sources: { query: 'source', accepts: oneOf(RUN_SOURCES) },
  statuses: { query: 'status', accepts: oneOf(STATUSES) },
  modelIds: { query: 'modelId' },
  providerIds: { query: 'providerId' },
  credentialIds: { query: 'credentialId' },
  nodeIds: { query: 'nodeId' },
  toolIds: { query: 'toolId' },
  subflowIds: { query: 'subflowId' },
  subflowModes: { query: 'subflowMode', accepts: oneOf(SUBFLOW_MODES) },
  revisionIds: { query: 'revisionId' },
  cacheOutcomes: { query: 'cacheOutcome', accepts: oneOf(CACHE_OUTCOMES) },
  contentCategories: { query: 'contentCategory', accepts: oneOf(CONTENT_CATEGORIES) },
  parentRunIds: { query: 'parentRunId' },
  conversationIds: { query: 'conversationId' },
  personIds: { query: 'personId' },
  appIds: { query: 'appId' },
  machineIds: { query: 'machineId' },
};
const FILTER_KEYS = Object.keys(FILTERS) as Array<keyof StatisticsFilters>;

const COMMON_KEYS = [
  // Validated and consumed by withWorkspaceRoute before this parser runs.
  'workspace', 'from', 'to', 'timeZone', 'view',
  ...FILTER_KEYS.map(key => FILTERS[key].query),
];
const PAGE_KEYS = ['cursor', 'limit'];
const SORT_KEYS = ['sort', 'direction'];

function assertAllowedKeys(searchParams: URLSearchParams, ...allowed: string[]): void {
  for (const key of searchParams.keys()) {
    if (!COMMON_KEYS.includes(key) && !allowed.includes(key)) {
      throw new StatisticsRequestError('unknown_parameter', 'Unknown statistics query parameter.');
    }
  }
}

function assertRange(range: StatisticsDateRange, fromField = 'from', toField = 'to'): StatisticsDateRange {
  for (const [field, value] of [[fromField, range.from], [toField, range.to]]) {
    if (!isDay(value)) {
      throw new StatisticsRequestError('invalid_date', `${field} must be a valid calendar date (YYYY-MM-DD).`);
    }
  }
  if (range.from > range.to) {
    throw new StatisticsRequestError('inverted_range', `${fromField} must not be after ${toField}.`);
  }
  return { from: range.from, to: range.to };
}

function parseValues(
  searchParams: URLSearchParams,
  key: string,
  accepts: (value: string) => boolean = () => true,
): string[] | undefined {
  const values = searchParams.getAll(key);
  if (values.length === 0) return undefined;
  if (!values.every(accepts)) throw new StatisticsRequestError('invalid_filter', `Invalid ${key} filter.`);
  return [...new Set(values)].sort();
}

function parseFilters(searchParams: URLSearchParams): StatisticsFilters {
  return Object.fromEntries(FILTER_KEYS.flatMap((key) => {
    const values = parseValues(searchParams, FILTERS[key].query, FILTERS[key].accepts);
    return values ? [[key, values]] : [];
  })) as StatisticsFilters;
}

/** The filters in one spelling, so equal questions share an answer. */
export function canonicalFilters(filters: StatisticsFilters = {}): StatisticsFilters {
  return Object.fromEntries(FILTER_KEYS.flatMap(key =>
    filters[key] ? [[key, [...new Set<string>(filters[key])].sort()]] : [])) as StatisticsFilters;
}

/** Checks a request that did not come from a query. */
export function assertRequest(request: StatisticsAggregateRequest): void {
  assertRange(request.range);
  if (request.timeZone !== undefined && !isTimeZone(request.timeZone)) throw unknownTimeZone();
  for (const [key, values] of Object.entries(request.filters ?? {}) as Array<[keyof StatisticsFilters, readonly string[]]>) {
    if (!FILTERS[key] || !Array.isArray(values) || values.length === 0 || !values.every(FILTERS[key].accepts ?? (value => typeof value === 'string'))) {
      throw new StatisticsRequestError('invalid_filter', 'Invalid statistics filter.');
    }
  }
}

const unknownDimension = () => new StatisticsRequestError('invalid_dimension', 'Unknown statistics dimension.');
const isFirstRanking = (value: string): value is keyof StatisticsRankings =>
  value !== 'chats' && STATISTICS_DIMENSIONS.includes(value as StatisticsDimension);

const unknownTimeZone = () => new StatisticsRequestError('invalid_time_zone', 'Unknown time zone.');

function parseTimeZone(searchParams: URLSearchParams): { timeZone?: string } {
  const timeZone = searchParams.get('timeZone');
  if (timeZone === null) return {};
  if (searchParams.getAll('timeZone').length > 1) throw unknownTimeZone();
  // A browser can know a newer zone than this server; the answer names the one it used.
  return { timeZone: isTimeZone(timeZone) ? timeZone : 'UTC' };
}

function parseRange(searchParams: URLSearchParams, now: Date): Pick<StatisticsAggregateRequest, 'range' | 'timeZone'> {
  if (searchParams.getAll('from').length > 1 || searchParams.getAll('to').length > 1) {
    throw new StatisticsRequestError('invalid_date', 'Date parameters may only be supplied once.');
  }
  const zone = parseTimeZone(searchParams);
  const to = searchParams.get('to') ?? localDay(now.getTime(), zone.timeZone);
  const from = searchParams.get('from')
    ?? (isDay(to) ? dayName(dayNumber(to) - (STATISTICS_DEFAULT_RANGE_DAYS - 1)) : to);
  return { range: assertRange({ from, to }), ...zone };
}

function parsePage(searchParams: URLSearchParams, usual: number): { cursor?: string; limit: number } {
  const cursor = searchParams.get('cursor');
  const limit = searchParams.get('limit');
  if (limit !== null && !/^\d+$/.test(limit)) {
    throw new StatisticsRequestError('invalid_limit', 'Invalid statistics page size.');
  }
  return {
    ...(cursor ? { cursor } : {}),
    limit: pageSize(limit === null ? undefined : Number(limit), usual),
  };
}

/** Pages keep a size that is quick to send; how many there are has no end. */
export const pageSize = (asked: number | undefined, usual: number): number =>
  Math.min(Math.max(1, asked ?? usual), LARGEST_PAGE);

/** A place in a sorted list: the sort value and the id of the last row that was shown. */
export function cursorAt(value: string | number, id: string): string {
  return Buffer.from(JSON.stringify([value, id])).toString('base64url');
}

export function readCursor<Value extends string | number>(cursor: string, kind: 'string' | 'number'): [Value, string] {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(parsed) && typeof parsed[0] === kind && typeof parsed[1] === 'string') {
      return [parsed[0] as Value, parsed[1]];
    }
  } catch { /* answered below */ }
  throw new StatisticsRequestError('invalid_cursor', 'Invalid statistics cursor.');
}

function parseSort(searchParams: URLSearchParams): StatisticsSort | undefined {
  const field = searchParams.get('sort');
  const direction = searchParams.get('direction');
  if (searchParams.getAll('sort').length > 1 || searchParams.getAll('direction').length > 1) {
    throw new StatisticsRequestError('invalid_sort', 'Sort parameters may only be supplied once.');
  }
  if (!field && !direction) return undefined;
  if (field && !SORT_FIELDS.has(field as StatisticsSortField)) {
    throw new StatisticsRequestError('invalid_sort', 'Unknown statistics sort field.');
  }
  if (direction && direction !== 'asc' && direction !== 'desc') {
    throw new StatisticsRequestError('invalid_sort', 'Sort direction must be asc or desc.');
  }
  return {
    field: (field as StatisticsSortField) ?? 'activity',
    direction: (direction as StatisticsSortDirection) ?? 'desc',
  };
}

function parseRankings(searchParams: URLSearchParams): Pick<StatisticsAggregateRequest, 'rankings'> {
  if (!searchParams.has('rankings')) return {};
  const rankings = searchParams.getAll('rankings').filter(Boolean);
  if (!rankings.every(isFirstRanking)) throw unknownDimension();
  return { rankings };
}

function parseAggregateRequest(searchParams: URLSearchParams, now: Date): StatisticsAggregateRequest {
  const sort = parseSort(searchParams);
  return { ...parseRange(searchParams, now), filters: parseFilters(searchParams), ...(sort ? { sort } : {}) };
}

/** Strictly parses the documented GET query into a canonical aggregate request. */
export function parseStatisticsRequest(searchParams: URLSearchParams, now = new Date()): StatisticsAggregateRequest {
  assertAllowedKeys(searchParams, ...SORT_KEYS, 'rankings');
  return { ...parseAggregateRequest(searchParams, now), ...parseRankings(searchParams) };
}

/** `workspaces=all` */
function parseWorkspaces(searchParams: URLSearchParams): { everyWorkspace?: true } {
  const wanted = searchParams.getAll('workspaces');
  if (wanted.length === 0) return {};
  if (wanted.length > 1 || wanted[0] !== 'all') throw new StatisticsRequestError('invalid_workspaces', 'workspaces can only be "all".');
  return { everyWorkspace: true };
}

function parseDimension(searchParams: URLSearchParams, key: 'dimension' | 'by'): StatisticsDimension {
  const dimension = searchParams.get(key) ?? 'models';
  if (!STATISTICS_DIMENSIONS.includes(dimension as StatisticsDimension)) {
    throw unknownDimension();
  }
  return dimension as StatisticsDimension;
}

export function parseStatisticsRankingRequest(searchParams: URLSearchParams, now = new Date()): StatisticsRankingRequest {
  assertAllowedKeys(searchParams, ...SORT_KEYS, ...PAGE_KEYS, 'dimension', 'search', 'workspaces');
  const search = searchParams.getAll('search').map(text => text.trim()).filter(Boolean);
  return {
    ...parseAggregateRequest(searchParams, now),
    ...(search.length > 0 ? { search } : {}),
    ...parseWorkspaces(searchParams),
    dimension: parseDimension(searchParams, 'dimension'),
    ...parsePage(searchParams, STATISTICS_RANKING_PAGE_ROWS),
  };
}

export function parseStatisticsUsageRequest(searchParams: URLSearchParams, now = new Date()): StatisticsRankingRequest {
  assertAllowedKeys(searchParams, ...SORT_KEYS, ...PAGE_KEYS, 'by', 'workspaces');
  return {
    ...parseAggregateRequest(searchParams, now),
    ...parseWorkspaces(searchParams),
    dimension: parseDimension(searchParams, 'by'),
    ...parsePage(searchParams, STATISTICS_RANKING_PAGE_ROWS),
  };
}

/** Strictly parses the metadata-only list query. */
export function parseStatisticsDetailRequest(searchParams: URLSearchParams, now = new Date()): StatisticsDetailRequest {
  assertAllowedKeys(searchParams, ...SORT_KEYS, ...PAGE_KEYS, 'kind');
  const kind = searchParams.get('kind') ?? 'runs';
  if (!DETAIL_KINDS.has(kind as StatisticsDetailKind)) {
    throw new StatisticsRequestError('invalid_kind', 'Unknown statistics detail kind.');
  }
  return {
    ...parseRange(searchParams, now),
    filters: parseFilters(searchParams),
    kind: kind as StatisticsDetailKind,
    ...parsePage(searchParams, STATISTICS_DEFAULT_DETAIL_LIMIT),
  };
}

/** Strictly parses a two-cohort revision comparison query. */
export function parseStatisticsComparisonRequest(searchParams: URLSearchParams, now = new Date()): StatisticsComparisonRequest {
  assertAllowedKeys(
    searchParams, ...SORT_KEYS, 'baselineRevisionId', 'candidateRevisionId',
    'baselineFrom', 'baselineTo', 'candidateFrom', 'candidateTo',
  );
  const cohort = (prefix: 'baseline' | 'candidate'): StatisticsCohortSelector => {
    const revisionIds = parseValues(searchParams, `${prefix}RevisionId`);
    const from = searchParams.get(`${prefix}From`);
    const to = searchParams.get(`${prefix}To`);
    if ((from && !to) || (!from && to)) {
      throw new StatisticsRequestError(
        'invalid_cohort',
        `${prefix} range requires both ${prefix}From and ${prefix}To.`,
      );
    }
    const cohortRange = from && to
      ? assertRange({ from, to }, `${prefix}From`, `${prefix}To`)
      : undefined;
    if (!revisionIds && !cohortRange) {
      throw new StatisticsRequestError(
        'invalid_cohort',
        `${prefix} cohort requires a revision id or a date range.`,
      );
    }
    return {
      ...(revisionIds ? { revisionIds } : {}),
      ...(cohortRange ? { range: cohortRange } : {}),
    };
  };
  return {
    ...parseRange(searchParams, now),
    filters: parseFilters(searchParams),
    baseline: cohort('baseline'),
    candidate: cohort('candidate'),
  };
}

export type StatisticsQuery =
  | { view: 'aggregate'; request: StatisticsAggregateRequest }
  | { view: 'usage'; request: StatisticsRankingRequest }
  | { view: 'ranking'; request: StatisticsRankingRequest }
  | { view: 'detail'; request: StatisticsDetailRequest }
  | { view: 'compare'; request: StatisticsComparisonRequest };

/** Dispatches the `view` parameter to the matching bounded request parser. */
export function parseStatisticsQuery(
  searchParams: URLSearchParams,
  now: Date = new Date(),
): StatisticsQuery {
  const view = searchParams.get('view') ?? 'aggregate';
  if (searchParams.getAll('view').length > 1) {
    throw new StatisticsRequestError('invalid_view', 'view may only be supplied once.');
  }
  switch (view) {
    case 'aggregate':
      return { view, request: parseStatisticsRequest(searchParams, now) };
    case 'usage':
      return { view, request: parseStatisticsUsageRequest(searchParams, now) };
    case 'ranking':
      return { view, request: parseStatisticsRankingRequest(searchParams, now) };
    case 'detail':
      return { view, request: parseStatisticsDetailRequest(searchParams, now) };
    case 'compare':
      return { view, request: parseStatisticsComparisonRequest(searchParams, now) };
    default:
      throw new StatisticsRequestError('invalid_view', 'Unsupported statistics view.');
  }
}
