import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import type { ModelAllowance } from '@/shared/types/model/allowance';

const workspaceAllowance = jest.fn();
const listLinks = jest.fn();
jest.mock('@/backend/services/model/allowance', () => ({ workspaceAllowance: () => workspaceAllowance() }));
jest.mock('@/backend/services/fleet/links', () => ({
  listLinks: () => listLinks(),
  linkName: (link: { localName: string }) => link.localName,
}));

import { _setStatisticsDirForTests, createStatisticsEvent } from '@/backend/services/statistics';
import { _clearStatisticsAggregateCacheForTests, aggregateStatistics, statisticsRanking } from '@/backend/services/statistics/aggregation';
import { parseStatisticsQuery } from '@/backend/services/statistics/requests';
import { statisticsUsage } from '@/backend/services/statistics/usage';
import type { StatisticsAggregateRequest, StatisticsRankingRequest, StatisticsUsageRequest } from '@/shared/types/statistics';

const MACHINE = `m_${'a'.repeat(26)}`;
/** A Wednesday, late in the evening in Berlin. */
const NOW = new Date('2026-07-15T21:30:00.000Z');

describe('the numbers of the Usage page', () => {
  let folder: string;
  let previous: string;

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-usage-page-'));
    previous = _setStatisticsDirForTests(folder);
    _clearStatisticsAggregateCacheForTests();
    workspaceAllowance.mockResolvedValue({ models: [], observedAt: NOW.toISOString() });
    listLinks.mockResolvedValue([{ machineId: MACHINE, localName: 'Office PC' }]);
  });

  afterEach(async () => {
    _setStatisticsDirForTests(previous);
    await fs.rm(folder, { recursive: true, force: true });
  });

  async function calls(...list: Array<{ at: string; tokens: number; usd?: number; ai?: string }>) {
    for (const [index, { at, tokens, usd, ai = 'ai-1' }] of list.entries()) {
      const event = createStatisticsEvent({
        type: 'model.attempt', runId: `run-${index}`, timestamp: at, model: { id: ai, name: ai.toUpperCase() },
        provider: { id: 'openrouter', name: 'OpenRouter' }, attempt: 1, outcome: 'completed', durationMs: 5,
        usage: { totalTokens: tokens, ...(usd === undefined ? {} : { reportedCostUsd: usd }) },
      });
      await fs.appendFile(path.join(folder, `${at.slice(0, 10)}.jsonl`), `${JSON.stringify(event)}\n`);
    }
  }

  const ask = (query: string) => {
    const parsed = parseStatisticsQuery(new URLSearchParams(`view=usage&${query}`), NOW);
    return statisticsUsage(parsed.request as StatisticsUsageRequest, NOW.getTime());
  };

  it('gives today, this week and this month whatever range the table shows', async () => {
    await calls(
      { at: '2026-06-30T21:59:00.000Z', tokens: 1 },
      { at: '2026-06-30T22:00:00.000Z', tokens: 10 },
      { at: '2026-07-12T22:00:00.000Z', tokens: 100 },
      { at: '2026-07-14T22:00:00.000Z', tokens: 1000 },
    );
    const answer = await ask('timeZone=Europe/Berlin&from=2026-06-30&to=2026-06-30');
    expect([answer.today, answer.week, answer.month, answer.total].map(numbers => numbers.usage.totalTokens))
      .toEqual([1000, 1100, 1110, 1]);
    expect(answer.firstDay).toBe('2026-06-30');
    expect((await ask('timeZone=Europe/Berlin&weekStartsOn=3')).week.usage.totalTokens).toBe(1000);
  });

  it('reaches back into last month for a week that began there', async () => {
    await calls({ at: '2026-06-29T12:00:00.000Z', tokens: 5 }, { at: '2026-07-01T12:00:00.000Z', tokens: 7 });
    const request = parseStatisticsQuery(new URLSearchParams('view=usage'), new Date('2026-07-02T12:00:00Z')).request;
    const answer = await statisticsUsage(request as StatisticsUsageRequest, Date.parse('2026-07-02T12:00:00Z'));
    expect(answer.week.usage.totalTokens).toBe(12);
    expect(answer.month.usage.totalTokens).toBe(7);
  });

  it('shows what is left once per plan, and the money services reported', async () => {
    const plan = (modelId: string, accountGroup: string, remainingPercent: number): ModelAllowance => ({
      modelId, modelName: modelId.toUpperCase(), provider: 'claude', billing: 'subscription', accountGroup,
      status: 'available', observedAt: NOW.toISOString(), source: 'claude-sdk-usage',
      windows: [{ id: 'week', label: 'Weekly', remainingPercent, resetAt: '2026-07-19T00:00:00.000Z' }],
    });
    workspaceAllowance.mockResolvedValue({
      models: [plan('ai-1', 'one', 41), plan('ai-2', 'one', 41), plan('ai-3', 'two', 90), { ...plan('ai-4', 'x', 1), billing: 'api' }],
    });
    await calls({ at: '2026-07-15T10:00:00.000Z', tokens: 3, usd: 1.25 }, { at: '2026-07-15T11:00:00.000Z', tokens: 4, ai: 'ai-4', usd: 0.5 });
    const answer = await ask('by=models');
    expect(answer.plans?.map(({ modelIds, remainingPercent }) => ({ modelIds, remainingPercent }))).toEqual([
      { modelIds: ['ai-1', 'ai-2'], remainingPercent: 41 }, { modelIds: ['ai-3'], remainingPercent: 90 },
    ]);
    expect(answer.costs).toEqual([{ id: 'openrouter', name: 'OpenRouter', usd: 1.75, calls: 2 }]);
    expect(answer.rows.map(row => [row.id, row.billing, row.cost?.usd])).toEqual([['ai-4', 'api', 0.5], ['ai-1', 'subscription', 1.25]]);
  });

  it('names the machines, and still answers when plans and names cannot be read', async () => {
    await calls({ at: '2026-07-15T10:00:00.000Z', tokens: 3, ai: `fleet:${MACHINE}:0123456789ab` }, { at: '2026-07-15T10:00:00.000Z', tokens: 2 });
    expect((await ask('by=machines')).rows.map(row => row.name ?? row.id)).toEqual(['Office PC', 'this']);
    workspaceAllowance.mockRejectedValue(new Error('locked'));
    listLinks.mockRejectedValue(new Error('locked'));
    const answer = await ask('by=machines');
    expect(answer.plans).toBeNull();
    expect(answer.rows.map(row => row.id)).toEqual([MACHINE, 'this']);
  });

  it('says how an AI is paid and what a machine is called on later pages and among all numbers too', async () => {
    workspaceAllowance.mockResolvedValue({ models: ['ai-1', 'ai-2'].map(modelId => ({ modelId, billing: 'subscription' })) });
    await calls(
      { at: '2026-07-15T10:00:00.000Z', tokens: 3 }, { at: '2026-07-15T10:00:00.000Z', tokens: 2, ai: 'ai-2' },
      { at: '2026-07-15T10:00:00.000Z', tokens: 1, ai: `fleet:${MACHINE}:0123456789ab` },
    );
    const parsed = (query: string) => parseStatisticsQuery(new URLSearchParams(query), NOW).request;
    const { nextCursor } = await ask('by=models&limit=1');
    const later = await statisticsRanking(parsed(`view=ranking&dimension=models&sort=tokens&direction=desc&limit=1&cursor=${nextCursor}`) as StatisticsRankingRequest);
    expect(later.rows.map(({ id, billing }) => [id, billing])).toEqual([['ai-2', 'subscription']]);
    const { rankings } = await aggregateStatistics(parsed('') as StatisticsAggregateRequest);
    expect(rankings.models.map(({ billing }) => billing)).toEqual(expect.arrayContaining(['subscription', 'subscription', undefined]));
    expect(rankings.machines.map(({ name }) => name)).toContain('Office PC');
  });

  it('calls a version of an agent by the name of the agent', async () => {
    const started = createStatisticsEvent({
      type: 'run.started', runId: 'run-1', timestamp: '2026-07-15T10:00:00.000Z', source: 'chat',
      flow: { id: 'flow-1', name: 'Newsletter' }, revisions: { flowRevisionId: 'rev_one' },
    });
    await fs.writeFile(path.join(folder, '2026-07-15.jsonl'), `${JSON.stringify(started)}\n`);
    const { rankings } = await aggregateStatistics(parseStatisticsQuery(new URLSearchParams(), NOW).request as StatisticsAggregateRequest);
    expect(rankings.revisions.map(({ id, name }) => [id, name])).toEqual([['rev_one', 'Newsletter']]);
  });
});
