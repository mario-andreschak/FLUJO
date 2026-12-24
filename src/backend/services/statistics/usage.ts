import type { ModelAllowance } from '@/shared/types/model/allowance';
import { isSubscriptionAllowance, modelAllowancePercent } from '@/shared/types/model/allowance';
import {
  STATISTICS_THIS_MACHINE,
  type StatisticsNumbers,
  type StatisticsPlan,
  type StatisticsRankingRow,
  type StatisticsUsageRequest,
  type StatisticsUsageResponse,
  type StatisticsUsageRow,
} from '@/shared/types/statistics';
import { createLogger } from '@/utils/logger';
import { dailyOf, rankingPage, totalsOf } from './aggregation';
import { dayName, dayNumber } from './files';
import { addTally, emptyTotals, numbersOf, summaryOf, tallyOf } from './numbers';
import { assertRequest, canonicalFilters } from './requests';
import { localDay } from './timeZones';

const log = createLogger('backend/services/statistics/usage');

async function allowanceRows(): Promise<ModelAllowance[] | null> {
  try {
    const { workspaceAllowance } = await import('@/backend/services/model/allowance');
    return (await workspaceAllowance()).models;
  } catch (error) {
    log.warn('What is left of the plans could not be read', { error });
    return null;
  }
}

/** AI models that share an account share its plan. */
function plansOf(rows: readonly ModelAllowance[]): StatisticsPlan[] {
  const accounts = Map.groupBy(rows.filter(isSubscriptionAllowance), row => row.accountGroup ?? `model ${row.modelId}`);
  return [...accounts.values()].map((models) => {
    const [first] = models;
    return {
      provider: first.provider,
      modelIds: models.map(model => model.modelId),
      modelNames: models.map(model => model.modelName ?? model.modelId),
      status: first.status,
      ...(first.reason ? { reason: first.reason } : {}),
      observedAt: first.observedAt,
      remainingPercent: modelAllowancePercent(first),
      windows: first.windows,
    };
  });
}

/** The names machines have now; one that is no longer linked keeps its id. */
async function machineNames(): Promise<Map<string, string>> {
  try {
    const { linkName, listLinks } = await import('@/backend/services/fleet/links');
    return new Map((await listLinks({ includeRevoked: true })).map(link => [link.machineId, linkName(link)]));
  } catch (error) {
    log.warn('The names of the machines could not be read', { error });
    return new Map();
  }
}

async function namedRows(
  { dimension }: StatisticsUsageRequest, rows: StatisticsRankingRow[], models: ModelAllowance[] | null,
): Promise<StatisticsUsageRow[]> {
  if (dimension === 'models') {
    const billing = new Map(models?.map(model => [model.modelId, model.billing]));
    return rows.map(row => ({ ...row, ...(billing.get(row.id) ? { billing: billing.get(row.id) } : {}) }));
  }
  if (dimension === 'machines' && rows.some(row => row.id !== STATISTICS_THIS_MACHINE)) {
    const names = await machineNames();
    return rows.map(row => ({ ...row, ...(names.has(row.id) ? { name: names.get(row.id) } : {}) }));
  }
  return rows;
}

/** Everything the Usage page shows, in one answer: plans, today, week and month, one entry per day and one table. */
export async function statisticsUsage(
  request: StatisticsUsageRequest, now = Date.now(),
): Promise<StatisticsUsageResponse> {
  assertRequest(request);
  const timeZone = request.timeZone ?? 'UTC';
  const today = localDay(now, timeZone);
  // 1970-01-01, day number 0, was a Thursday, which is day 4 of a week from Monday.
  const weekday = ((dayNumber(today) + 3) % 7) + 1;
  const weekStart = dayName(dayNumber(today) - ((weekday - (request.weekStartsOn ?? 1) + 7) % 7));
  const monthStart = `${today.slice(0, 7)}-01`;

  const recentDays = { from: weekStart < monthStart ? weekStart : monthStart, to: today };

  const [range, models] = await Promise.all([
    totalsOf(request, [...new Set(['providers', request.dimension] as const)]),
    allowanceRows(),
  ]);
  const recent = request.range.from <= recentDays.from && request.range.to >= today
    ? range
    : await totalsOf({ ...request, range: recentDays }, []);
  const since = (first: string): StatisticsNumbers => {
    const totals = emptyTotals();
    for (const [day, numbers] of recent.totals.buckets) if (day >= first) addTally(totals, tallyOf(numbers));
    return numbersOf(totals);
  };
  const { rows, nextCursor } = rankingPage(range.totals, request.dimension, {
    ...request, sort: request.sort ?? { field: 'tokens', direction: 'desc' },
  });
  return {
    range: { ...request.range },
    timeZone,
    filters: canonicalFilters(request.filters),
    firstDay: range.firstDay,
    plans: models && plansOf(models),
    today: since(today),
    week: since(weekStart),
    month: since(monthStart),
    total: summaryOf(range.totals.total),
    daily: dailyOf(range),
    costs: range.totals.rows('providers').flatMap(({ id, name, totals }) => {
      const { cost } = numbersOf(totals);
      return cost ? [{ id, ...(name ? { name } : {}), ...cost }] : [];
    }).sort((left, right) => right.usd - left.usd),
    by: request.dimension,
    rows: await namedRows(request, rows, models),
    ...(nextCursor ? { nextCursor } : {}),
  };
}
