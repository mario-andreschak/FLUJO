/** Who used how much is for the owner alone, and an admin adds up all workspaces. */
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { appendStatisticsEvent, createStatisticsEvent, flushStatisticsEvents } from '@/backend/services/statistics';
import { _clearStatisticsAggregateCacheForTests, aggregateStatistics } from '@/backend/services/statistics/aggregation';
import { parseStatisticsQuery } from '@/backend/services/statistics/requests';
import { statisticsUsage } from '@/backend/services/statistics/usage';
import { questionFor, statisticsViewer } from '@/backend/services/statistics/viewer';
import { flowService } from '@/backend/services/flow';
import { putInTrash } from '@/backend/services/trash';
import type { AccountPrincipal, AccountUser } from '@/shared/types/accounts';
import type { StatisticsAggregateRequest, StatisticsRankingRequest } from '@/shared/types/statistics';
import { createWorkspace, runWithWorkspace } from '@/utils/workspace';
import { passwordHash } from '../../accounts/fixtures';
import { createPersonaFromRole } from '../../enduringAgents/fixtures/personaFactory';
import { useTemporaryDataDir } from '../../accounts/helpers';

const now = Date.now();
const person = (id: string, displayName: string, role: AccountUser['role'] = 'member'): AccountUser => ({
  id, name: displayName.toLowerCase(), displayName, passwordHash: passwordHash(), role, hostAccess: false, disabled: false, generation: 1, createdAt: now - 1000,
});
const ravi = person('u_ravi00000000000000', 'Ravi', 'admin');
const anna = person('u_anna00000000000000', 'Anna');
const ben = person('u_ben000000000000000', 'Ben');
const as = <T,>({ id }: AccountUser, task: () => T) => runWithAccountPrincipal(
  { kind: 'session', userId: id, sessionId: `s_${id}`, generation: 1 } as unknown as AccountPrincipal, task);

let restore: () => Promise<void>;
beforeEach(async () => {
  _clearStatisticsAggregateCacheForTests();
  ({ restore } = await useTemporaryDataDir());
});
afterEach(async () => {
  await flushStatisticsEvents();
  await restore();
});

const signInIsOn = () => mutateAccounts(() => ({
  schemaVersion: 1, enabled: true, revision: 0, apiTokens: [], users: [ravi, anna, ben],
  teams: [{ id: 't_sales0000000000000', name: 'Sales', generation: 1, createdAt: now, members: [
    { userId: anna.id, role: 'owner', state: 'member' }, { userId: ben.id, role: 'member', state: 'member' },
  ] }],
  workspaces: { 'default-workspace': { ownerType: 'team', ownerId: 't_sales0000000000000', assignedAt: now } },
}));

let count = 0;
async function answered(personId: string, totalTokens: number, automation = 'news') {
  count += 1;
  await appendStatisticsEvent(createStatisticsEvent({
    type: 'model.attempt', runId: `run-${count}`, model: { id: 'ai', name: 'Claude' }, provider: { id: 'openrouter' }, attempt: 1, outcome: 'completed', durationMs: 5,
    usage: { totalTokens }, run: { source: 'schedule', personId, plannedExecution: { id: automation } },
  }));
}
const parsed = (query: string) => parseStatisticsQuery(new URLSearchParams(query));
const table = async (query: string) => (await statisticsUsage(parsed(`view=usage&${query}`).request as StatisticsRankingRequest))
  .rows.map(({ id, name, isGone, usage }) => [name ?? id, usage.totalTokens, ...(isGone ? ['deleted'] : [])]);

it('names the people for the owner of the workspace and an admin, and tells nobody else', async () => {
  await signInIsOn();
  await answered(anna.id, 5);
  await answered(ben.id, 7);
  expect(await table('by=people')).toEqual([['Ben', 7], ['Anna', 5]]);

  for (const one of [ravi, anna]) {
    expect(await as(one, async () => (await statisticsViewer()).seesPeople)).toBe(true);
    expect(await as(one, async () => questionFor(await statisticsViewer(), parsed('view=usage&by=people')))).toMatchObject({ view: 'usage' });
  }
  await as(ben, async () => {
    const viewer = await statisticsViewer();
    expect(viewer.seesPeople).toBe(false);
    for (const query of ['view=usage&by=people', 'view=ranking&dimension=people', `personId=${anna.id}`, `view=detail&personId=${anna.id}`]) {
      await expect(questionFor(viewer, parsed(query))).rejects.toMatchObject({ status: 403 });
    }
    const all = await questionFor(viewer, parsed(''));
    const { rankings } = await aggregateStatistics(all.request as StatisticsAggregateRequest);
    expect([rankings.people, rankings.models.length]).toEqual([[], 1]);
  });
});

it('adds up all workspaces for an admin only, and for the one person of a FLUJO without sign-in', async () => {
  await createWorkspace('Workshop');
  await answered(anna.id, 5);
  await runWithWorkspace('Workshop', () => answered(anna.id, 20));
  expect((await statisticsViewer()).seesEveryWorkspace).toBe(true);
  expect(await table('by=models')).toEqual([['Claude', 5]]);
  expect(await table('by=models&workspaces=all')).toEqual([['Claude', 25]]);

  await signInIsOn();
  const wanted = parsed('view=usage&by=models&workspaces=all');
  expect(await as(ravi, async () => questionFor(await statisticsViewer(), wanted))).toEqual(wanted);
  await as(anna, async () => expect(questionFor(await statisticsViewer(), wanted)).rejects.toMatchObject({ status: 403 }));
});

it('calls what was deleted by the last name it had', async () => {
  await answered(anna.id, 5, 'news');
  await putInTrash({ kind: 'automation', itemId: 'news', label: 'Morning news', payload: {} });
  expect(await table('by=plannedExecutions')).toEqual([['Morning news', 5, 'deleted']]);
});

it('counts what the inner parts of an agent with memory do under the name of the whole agent', async () => {
  const { persona } = await createPersonaFromRole({ id: 'mia', name: 'Mia' });
  const parts = (await flowService.loadFlows()).filter(({ personaOwnership }) => personaOwnership?.personaId === persona.id);
  const core = parts.find(({ personaOwnership }) => personaOwnership?.kind === 'core')!;
  await appendStatisticsEvent(createStatisticsEvent({
    type: 'model.attempt', runId: 'by-mia', model: { id: 'ai', name: 'Claude' }, provider: { id: 'openrouter' }, attempt: 1, outcome: 'completed', durationMs: 5,
    usage: { totalTokens: 3 }, run: { source: 'chat', flow: { id: core.id, name: core.name } },
  }));
  expect(await table('by=flows')).toEqual([['Mia', 3]]);
});
