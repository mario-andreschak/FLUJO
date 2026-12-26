import { currentAccountPrincipal, currentAutomationStarter } from '@/backend/services/accounts/context';
import { STATISTICS_WORKSPACE_OWNER, type StatisticsRunContext, type StatisticsRunSource } from '@/shared/types/statistics';

/** The person the current work is for, as Usage names them. */
export function currentStatisticsPerson(): string {
  return currentAccountPrincipal()?.userId ?? currentAutomationStarter() ?? STATISTICS_WORKSPACE_OWNER;
}

/** Where calls count that belong to no run: together for one day, person and source. */
export function callsWithoutRun(source: StatisticsRunSource): { runId: string; run: StatisticsRunContext } {
  const startedAt = new Date().toISOString();
  const personId = currentStatisticsPerson();
  return { runId: `calls-without-run:${startedAt.slice(0, 10)}:${source}:${personId}`, run: { source, personId, startedAt } };
}
