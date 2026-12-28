import { activeUser, decideWorkspaceAccess } from '@/backend/services/accounts/access';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { loadEnabledAccounts } from '@/backend/services/accounts/store';
import type { StatisticsViewer } from '@/shared/types/statistics';
import { getCurrentWorkspace, listWorkspaces } from '@/utils/workspace';
import { FIRST_ROWS } from './aggregation';
import { StatisticsRequestError, type StatisticsQuery } from './requests';

export async function mayLookAfterWorkspace(now = Date.now()): Promise<boolean> {
  return decideWorkspaceAccess(await loadEnabledAccounts(), currentAccountPrincipal(), getCurrentWorkspace(), 'admin', now).allowed;
}

async function maySeeEveryWorkspace(now = Date.now()): Promise<boolean> {
  const accounts = await loadEnabledAccounts();
  const principal = currentAccountPrincipal();
  const isLimited = principal?.kind === 'api-token' && principal.workspaceId !== undefined;
  return !accounts || (activeUser(accounts, principal, now)?.role === 'admin' && !isLimited);
}

export async function statisticsViewer(now = Date.now()): Promise<StatisticsViewer> {
  const accounts = await loadEnabledAccounts();
  const isForAll = await maySeeEveryWorkspace(now);
  return {
    seesPeople: accounts !== null && accounts.users.length > 1 && await mayLookAfterWorkspace(now),
    seesEveryWorkspace: isForAll && (await listWorkspaces()).length > 1,
  };
}

const forbidden = (message: string) => new StatisticsRequestError('not_allowed', message, 403);

/** The question as far as this person may ask it. */
export async function questionFor(viewer: StatisticsViewer, query: StatisticsQuery): Promise<StatisticsQuery> {
  const { request } = query;
  if ('everyWorkspace' in request && request.everyWorkspace && !(viewer.seesEveryWorkspace || await maySeeEveryWorkspace())) {
    throw forbidden('Only an admin can add up all workspaces.');
  }
  if (viewer.seesPeople || !await loadEnabledAccounts()) return query;
  if (request.filters?.personIds || ('dimension' in request && request.dimension === 'people')) {
    throw forbidden('Only the owner of this workspace can see who used how much.');
  }
  if (query.view !== 'aggregate') return query;
  return { ...query, request: { ...query.request, rankings: (query.request.rankings ?? FIRST_ROWS).filter(dimension => dimension !== 'people') } };
}
