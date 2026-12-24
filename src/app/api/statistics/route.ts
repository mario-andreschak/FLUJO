import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest, NextResponse } from 'next/server';
import { aggregateStatistics, compareStatistics, statisticsRanking } from '@/backend/services/statistics/aggregation';
import { statisticsDetails } from '@/backend/services/statistics/details';
import { parseStatisticsQuery, StatisticsRequestError, type StatisticsQuery } from '@/backend/services/statistics/requests';
import { statisticsUsage } from '@/backend/services/statistics/usage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/statistics/route');

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function answer(query: StatisticsQuery): Promise<unknown> {
  switch (query.view) {
    case 'usage': return statisticsUsage(query.request);
    case 'ranking': return statisticsRanking(query.request);
    case 'detail': return statisticsDetails(query.request);
    case 'compare': return compareStatistics(query.request);
    case 'aggregate': return aggregateStatistics(query.request);
  }
}

/**
 * Returns metadata-only numbers for any range of days in the person's time
 * zone (`timeZone`, UTC without it).
 *
 * `view=usage` is what the Usage page shows of the chosen days in one answer,
 * `view=aggregate` (default) the full page with all rankings, `view=ranking`
 * further rows of one ranking, `view=detail` single runs or calls, and
 * `view=compare` two revisions side by side. Every view keeps the
 * local-request and unlocked-state guards and never returns payload content.
 */
async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const lock = await assertUnlocked();
  if (lock) return lock;

  try {
    const query = new URL(request.url).searchParams;
    const body = await answer(parseStatisticsQuery(query));
    return NextResponse.json(body, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof StatisticsRequestError) {
      return NextResponse.json(
        { error: error.code, message: error.message },
        { status: error.status, headers: NO_STORE },
      );
    }
    log.warn('Statistics aggregation failed');
    return NextResponse.json(
      { error: 'statistics_unavailable', message: 'Statistics are temporarily unavailable.' },
      { status: 500, headers: NO_STORE },
    );
  }
}

export const GET = withWorkspaceRoute(GET_handler);
