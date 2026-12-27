import type { StatisticsRankingRequest, StatisticsUsageResponse } from '@/shared/types/statistics';
import { rankingPage, totalsOfRequest } from './aggregation';
import { describedRows, rowsOfAgents } from './names';
import { numbersOf, summaryOf } from './numbers';
import { pendingStatisticsEventCount } from './index';
import { assertRequest, canonicalFilters } from './requests';

/** What the Usage page shows of the chosen days, in one answer: the sum, the days, what services charged and one table. */
export async function statisticsUsage(request: StatisticsRankingRequest): Promise<StatisticsUsageResponse> {
  assertRequest(request);
  const [range, pendingEvents] = await Promise.all([
    totalsOfRequest(request, [...new Set(['providers', request.dimension] as const)]),
    pendingStatisticsEventCount(),
  ]);
  const { rows, nextCursor } = rankingPage(await rowsOfAgents(request.dimension, range.totals.rows(request.dimension), request.everyWorkspace), request.dimension, {
    ...request, sort: request.sort ?? { field: 'tokens', direction: 'desc' },
  });
  const services = await describedRows('providers', range.totals.rows('providers').map(({ id, name, totals }) => ({ id, name, ...numbersOf(totals) })));
  return {
    range: { ...request.range },
    timeZone: request.timeZone ?? 'UTC',
    filters: canonicalFilters(request.filters),
    firstDay: range.firstDay,
    ...(range.isPreparing ? { isPreparing: true } : {}),
    ...(pendingEvents > 0 ? { pendingEvents } : {}),
    total: summaryOf(range.totals.total),
    daily: [...range.totals.buckets].sort(([one], [other]) => one.localeCompare(other)).map(([date, totals]) => ({ date, summary: numbersOf(totals) })),
    costs: services.flatMap(({ id, name, cost }) => (cost ? [{ id, ...(name ? { name } : {}), ...cost }] : []))
      .sort((left, right) => right.usd - left.usd),
    by: request.dimension,
    rows: await describedRows(request.dimension, rows, request.everyWorkspace),
    ...(nextCursor ? { nextCursor } : {}),
  };
}
