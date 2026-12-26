import { RequestError } from '@/frontend/utils/request';
import {
  STATISTICS_CACHE_OUTCOMES,
  STATISTICS_CONTENT_CATEGORIES,
  STATISTICS_RUN_SOURCES,
  STATISTICS_SORT_FIELDS,
  STATISTICS_STATUSES,
  STATISTICS_SUBFLOW_MODES,
  StatisticsAggregateResponse,
  StatisticsCacheOutcome,
  StatisticsComparisonResponse,
  StatisticsContentCategory,
  StatisticsDetailKind,
  StatisticsDetailResponse,
  StatisticsDimension,
  StatisticsFilters,
  StatisticsRankingResponse,
  StatisticsRankings,
  StatisticsRunSource,
  StatisticsSort,
  StatisticsStatusFilter,
  StatisticsSubflowMode,
  StatisticsUsageResponse,
} from '@/shared/types/statistics';

export interface StatisticsDashboardFilters extends StatisticsFilters {
  range: {
    from: string;
    to: string;
  };
  sort?: StatisticsSort;
}

export type StatisticsArrayFilterKey = Exclude<
  keyof StatisticsDashboardFilters,
  'range' | 'sort'
>;

const QUERY_KEYS: Array<{
  field: StatisticsArrayFilterKey;
  query: string;
}> = [
  { field: 'personaIds', query: 'personaId' },
  { field: 'activityIds', query: 'activityId' },
  { field: 'behaviorRevisionIds', query: 'behaviorRevisionId' },
  { field: 'flowIds', query: 'flowId' },
  { field: 'plannedExecutionIds', query: 'plannedExecutionId' },
  { field: 'sources', query: 'source' },
  { field: 'statuses', query: 'status' },
  { field: 'modelIds', query: 'modelId' },
  { field: 'providerIds', query: 'providerId' },
  { field: 'credentialIds', query: 'credentialId' },
  { field: 'nodeIds', query: 'nodeId' },
  { field: 'toolIds', query: 'toolId' },
  { field: 'subflowIds', query: 'subflowId' },
  { field: 'subflowModes', query: 'subflowMode' },
  { field: 'revisionIds', query: 'revisionId' },
  { field: 'cacheOutcomes', query: 'cacheOutcome' },
  { field: 'contentCategories', query: 'contentCategory' },
  { field: 'parentRunIds', query: 'parentRunId' },
  { field: 'conversationIds', query: 'conversationId' },
  { field: 'personIds', query: 'personId' },
  { field: 'appIds', query: 'appId' },
  { field: 'machineIds', query: 'machineId' },
];

/** The days of this page are the days of the person looking at it. */
export const ownTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

export const todayIn = (timeZone: string, now = new Date()): string => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(now);

export function dayAfter(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

const KNOWN_ANSWERS: Partial<Record<StatisticsArrayFilterKey, readonly string[]>> = {
  sources: STATISTICS_RUN_SOURCES,
  statuses: STATISTICS_STATUSES,
  subflowModes: STATISTICS_SUBFLOW_MODES,
  cacheOutcomes: STATISTICS_CACHE_OUTCOMES,
  contentCategories: STATISTICS_CONTENT_CATEGORIES,
};

/** The filters an address names, with the names the API uses. What nothing is called does not count. */
export function readStatisticsFilters(address: URLSearchParams): Omit<StatisticsDashboardFilters, 'range'> {
  const named = QUERY_KEYS.flatMap(({ field, query }) => {
    const values = [...new Set(address.getAll(query))].filter(value => value && (KNOWN_ANSWERS[field]?.includes(value) ?? true));
    return values.length > 0 ? [[field, values]] : [];
  });
  const sort = STATISTICS_SORT_FIELDS.find(field => field === address.get('sort'));
  const direction = address.get('direction') === 'asc' ? 'asc' : 'desc';
  return { ...Object.fromEntries(named), ...(sort ? { sort: { field: sort, direction } } : {}) };
}

export const addressNameOf = (field: StatisticsArrayFilterKey): string =>
  QUERY_KEYS.find((entry) => entry.field === field)!.query;

function baseQuery(filters: StatisticsDashboardFilters): URLSearchParams {
  const query = new URLSearchParams();
  query.set('from', filters.range.from);
  query.set('to', filters.range.to);
  query.set('timeZone', ownTimeZone());

  for (const { field, query: queryKey } of QUERY_KEYS) {
    const values = filters[field] as readonly (
      string
      | StatisticsRunSource
      | StatisticsStatusFilter
      | StatisticsSubflowMode
      | StatisticsCacheOutcome
      | StatisticsContentCategory
    )[] | undefined;
    values?.forEach((value) => query.append(queryKey, value));
  }
  return query;
}

function sortedQuery(filters: StatisticsDashboardFilters): URLSearchParams {
  const query = baseQuery(filters);
  if (filters.sort) {
    query.set('sort', filters.sort.field);
    query.set('direction', filters.sort.direction);
  }
  return query;
}

/** Serializes the shared contract's repeated, singular query-string keys. */
export function buildStatisticsUrl(filters: StatisticsDashboardFilters, rankings: ReadonlyArray<keyof StatisticsRankings>): string {
  const query = sortedQuery(filters);
  // One without a name says that none is needed.
  (rankings.length > 0 ? rankings : ['']).forEach(name => query.append('rankings', name));
  return `/api/statistics?${query.toString()}`;
}

/** Everything the page Usage shows. */
export function buildUsageUrl(range: StatisticsDashboardFilters['range'], by: StatisticsDimension, sort: StatisticsSort, everyWorkspace?: boolean): string {
  const query = sortedQuery({ range, sort });
  query.set('view', 'usage');
  query.set('by', by);
  if (everyWorkspace) query.set('workspaces', 'all');
  return `/api/statistics?${query.toString()}`;
}

/** The rows of one ranking, those after a cursor or those a search finds. */
export function buildStatisticsRankingUrl(
  filters: StatisticsDashboardFilters,
  options: { dimension: StatisticsDimension; cursor?: string; search?: readonly string[]; everyWorkspace?: boolean },
): string {
  const query = sortedQuery(filters);
  query.set('view', 'ranking');
  query.set('dimension', options.dimension);
  if (options.everyWorkspace) query.set('workspaces', 'all');
  if (options.cursor) query.set('cursor', options.cursor);
  options.search?.forEach(text => query.append('search', text));
  return `/api/statistics?${query.toString()}`;
}

/** One metadata-only detail page for one dimension. */
export function buildStatisticsDetailUrl(
  filters: StatisticsDashboardFilters,
  options: { kind: StatisticsDetailKind; cursor?: string; limit?: number },
): string {
  const query = baseQuery(filters);
  query.set('view', 'detail');
  query.set('kind', options.kind);
  if (options.cursor) query.set('cursor', options.cursor);
  if (options.limit) query.set('limit', String(options.limit));
  return `/api/statistics?${query.toString()}`;
}

/** Two-revision (or two-cohort) comparison under the same dimension filters. */
export function buildStatisticsComparisonUrl(
  filters: StatisticsDashboardFilters,
  options: {
    baselineRevisionIds?: readonly string[];
    candidateRevisionIds?: readonly string[];
    baselineRange?: { from: string; to: string };
    candidateRange?: { from: string; to: string };
  },
): string {
  const query = baseQuery(filters);
  query.set('view', 'compare');
  options.baselineRevisionIds?.forEach((value) => query.append('baselineRevisionId', value));
  options.candidateRevisionIds?.forEach((value) => query.append('candidateRevisionId', value));
  if (options.baselineRange) {
    query.set('baselineFrom', options.baselineRange.from);
    query.set('baselineTo', options.baselineRange.to);
  }
  if (options.candidateRange) {
    query.set('candidateFrom', options.candidateRange.from);
    query.set('candidateTo', options.candidateRange.to);
  }
  return `/api/statistics?${query.toString()}`;
}

function isStatisticsAggregateResponse(
  value: unknown,
): value is StatisticsAggregateResponse {
  if (!value || typeof value !== 'object') return false;
  const response = value as Record<string, unknown>;
  const range = response.range as Record<string, unknown> | undefined;
  const summary = response.summary as Record<string, unknown> | undefined;
  const rankings = response.rankings as Record<string, unknown> | undefined;

  return (
    !!range
    && typeof range.from === 'string'
    && typeof range.to === 'string'
    && !!summary
    && typeof summary.runs === 'number'
    && Array.isArray(response.daily)
    && !!rankings
    && Array.isArray(rankings.flows)
    && Array.isArray(rankings.plannedExecutions)
    && Array.isArray(rankings.models)
    && Array.isArray(rankings.providers)
    && Array.isArray(rankings.credentials)
    && Array.isArray(rankings.nodes)
    && Array.isArray(rankings.tools)
  );
}

function isUsageResponse(value: unknown): value is StatisticsUsageResponse {
  const answer = value as Partial<StatisticsUsageResponse> | null;
  return !!answer && typeof answer === 'object' && !!answer.total
    && Array.isArray(answer.daily) && Array.isArray(answer.costs) && Array.isArray(answer.rows);
}

function isStatisticsRankingResponse(value: unknown): value is StatisticsRankingResponse {
  return !!value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).rows);
}

function isStatisticsDetailResponse(value: unknown): value is StatisticsDetailResponse {
  if (!value || typeof value !== 'object') return false;
  const response = value as Record<string, unknown>;
  return (
    typeof response.kind === 'string'
    && Array.isArray(response.rows)
    && typeof response.limit === 'number'
    && typeof response.total === 'number'
  );
}

function isStatisticsComparisonResponse(
  value: unknown,
): value is StatisticsComparisonResponse {
  if (!value || typeof value !== 'object') return false;
  const response = value as Record<string, unknown>;
  const baseline = response.baseline as Record<string, unknown> | undefined;
  const candidate = response.candidate as Record<string, unknown> | undefined;
  return (
    !!baseline
    && !!candidate
    && typeof baseline.samples === 'number'
    && typeof candidate.samples === 'number'
    && Array.isArray(response.deltas)
    && Array.isArray(response.warnings)
  );
}

async function request<T>(
  url: string,
  validate: (value: unknown) => value is T,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, { method: 'GET', cache: 'no-store', signal });
  const body: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const errorBody = body as { message?: unknown; code?: string } | undefined;
    throw new RequestError(
      typeof errorBody?.message === 'string'
        ? errorBody.message
        : `Statistics request failed (HTTP ${response.status}).`,
      response.status,
      errorBody?.code,
    );
  }
  if (!validate(body)) {
    throw new Error('The statistics service returned an invalid response.');
  }
  return body;
}

class StatisticsService {
  async get(
    filters: StatisticsDashboardFilters,
    rankings: ReadonlyArray<keyof StatisticsRankings>,
    signal?: AbortSignal,
  ): Promise<StatisticsAggregateResponse> {
    return request(buildStatisticsUrl(filters, rankings), isStatisticsAggregateResponse, signal);
  }

  async getUsage(
    range: StatisticsDashboardFilters['range'],
    by: StatisticsDimension,
    sort: StatisticsSort,
    everyWorkspace?: boolean,
    signal?: AbortSignal,
  ): Promise<StatisticsUsageResponse> {
    return request(buildUsageUrl(range, by, sort, everyWorkspace), isUsageResponse, signal);
  }

  async getRanking(
    filters: StatisticsDashboardFilters,
    options: { dimension: StatisticsDimension; cursor?: string; search?: readonly string[]; everyWorkspace?: boolean },
    signal?: AbortSignal,
  ): Promise<StatisticsRankingResponse> {
    return request(buildStatisticsRankingUrl(filters, options), isStatisticsRankingResponse, signal);
  }

  /** Metadata-only rows; never prompts, arguments, or results. */
  async getDetails(
    filters: StatisticsDashboardFilters,
    options: { kind: StatisticsDetailKind; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<StatisticsDetailResponse> {
    return request(
      buildStatisticsDetailUrl(filters, options),
      isStatisticsDetailResponse,
      signal,
    );
  }

  async compare(
    filters: StatisticsDashboardFilters,
    options: {
      baselineRevisionIds?: readonly string[];
      candidateRevisionIds?: readonly string[];
      baselineRange?: { from: string; to: string };
      candidateRange?: { from: string; to: string };
    },
    signal?: AbortSignal,
  ): Promise<StatisticsComparisonResponse> {
    return request(
      buildStatisticsComparisonUrl(filters, options),
      isStatisticsComparisonResponse,
      signal,
    );
  }
}

export const statisticsService = new StatisticsService();
