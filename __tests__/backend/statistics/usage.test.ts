import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

const loadModels = jest.fn();
const loadFlows = jest.fn();
const listLinks = jest.fn();
const listPersonas = jest.fn();
jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: () => loadModels() } }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: () => loadFlows() } }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: () => listPersonas() }));
jest.mock('@/backend/services/fleet/links', () => ({
  listLinks: () => listLinks(),
  linkName: (link: { localName: string }) => link.localName,
}));

import { createProviderAttemptRecorder } from '@/backend/execution/flow/handlers/providerAttemptStatistics';
import { _setStatisticsDirForTests, createStatisticsEvent, flushStatisticsEvents, readStatisticsEvents } from '@/backend/services/statistics';
import { _clearStatisticsAggregateCacheForTests, aggregateStatistics, statisticsRanking } from '@/backend/services/statistics/aggregation';
import { parseStatisticsQuery } from '@/backend/services/statistics/requests';
import { statisticsUsage } from '@/backend/services/statistics/usage';
import type { Model } from '@/shared/types/model';
import type { StatisticsAggregateRequest, StatisticsEvent, StatisticsRankingRequest } from '@/shared/types/statistics';

const MACHINE = `m_${'a'.repeat(26)}`;
/** A Wednesday, late in the evening in Berlin. */
const NOW = new Date('2026-07-15T21:30:00.000Z');
const NOON = '2026-07-15T10:00:00.000Z';

const ai = (id: string, known: Partial<Model> = {}) => ({ id, name: `${id}-technical`, displayName: id.toUpperCase(), ApiKey: '', ...known }) as Model;
const agent = (id: string, name: string, steps: Array<[string, string]> = [], folder?: string) =>
  ({ id, name, folder, nodes: steps.map(([step, label]) => ({ id: step, data: { label } })), edges: [] });

describe('the numbers of the Usage page', () => {
  let folder: string;
  let previous: string;

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-usage-page-'));
    previous = _setStatisticsDirForTests(folder);
    _clearStatisticsAggregateCacheForTests();
    loadModels.mockResolvedValue([]);
    loadFlows.mockResolvedValue([]);
    listPersonas.mockResolvedValue([]);
    listLinks.mockResolvedValue([{ machineId: MACHINE, localName: 'Office PC' }]);
  });

  afterEach(async () => {
    _setStatisticsDirForTests(previous);
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function record(...events: StatisticsEvent[]) {
    for (const event of events) await fs.appendFile(path.join(folder, `${event.timestamp.slice(0, 10)}.jsonl`), `${JSON.stringify(event)}\n`);
  }
  const calls = (...list: Array<{ at?: string; tokens: number; usd?: number; ai?: string; provider?: { id: string; name?: string }; step?: string }>) =>
    record(...list.map(({ at = NOON, tokens, usd, ai: id = 'ai-1', provider = { id: 'openrouter' }, step }, index) => createStatisticsEvent({
      type: 'model.attempt', runId: `run-${index}`, timestamp: at, model: { id, name: 'Claude' }, provider,
      ...(step ? { node: { id: step, name: 'Process' } } : {}), attempt: 1, outcome: 'completed', durationMs: 5,
      usage: { totalTokens: tokens, ...(usd === undefined ? {} : { reportedCostUsd: usd }) },
    })));

  const parsed = (query: string) => parseStatisticsQuery(new URLSearchParams(query), NOW).request;
  const ask = (query: string) => statisticsUsage(parsed(`view=usage&${query}`) as StatisticsRankingRequest);
  const all = (query = '') => aggregateStatistics(parsed(query) as StatisticsAggregateRequest);

  it('gives the sum and the days on which something happened', async () => {
    await calls({ at: '2026-06-30T22:00:00.000Z', tokens: 10 }, { at: '2026-07-14T22:00:00.000Z', tokens: 1000 });
    const answer = await ask('timeZone=Europe/Berlin&from=1970-01-01&to=2026-07-15');
    expect(answer.total.usage.totalTokens).toBe(1010);
    expect(answer.daily.map(({ date, summary }) => [date, summary.usage.totalTokens])).toEqual([['2026-07-01', 10], ['2026-07-15', 1000]]);
    expect(answer.firstDay).toBe('2026-06-30');
  });

  it('names each AI service as people know it, also in days recorded with the name of the connection', async () => {
    const connection = 'openai-responses';
    await calls(
      { tokens: 3, usd: 1.25, provider: { id: 'openrouter', name: connection } },
      { tokens: 4, usd: 0.5, provider: { id: 'openai', name: connection } },
      { tokens: 1, provider: { id: 'claude-subscription', name: 'claude-cli' } },
      { tokens: 1, provider: { id: connection, name: connection } },
      { tokens: 1, provider: { id: 'something-new', name: 'Something new' } },
    );
    expect((await ask('')).costs).toEqual([
      { id: 'openrouter', name: 'OpenRouter', usd: 1.25, calls: 1 }, { id: 'openai', name: 'OpenAI', usd: 0.5, calls: 1 },
    ]);
    const { rankings } = await all();
    expect(Object.fromEntries(rankings.providers.map(({ id, name }) => [id, name]))).toEqual({
      openrouter: 'OpenRouter', openai: 'OpenAI', 'claude-subscription': 'Claude', [connection]: 'OpenAI', 'something-new': 'Something new',
    });
  });

  it('records the name of the service from now on', async () => {
    const model = ai('ai-1', { provider: 'openrouter', adapter: 'openai-responses' });
    createProviderAttemptRecorder({ runId: 'run-1', invocationId: 'call-1', contextWindow: undefined, routing: () => ({ model, credentialId: undefined }) } as never)(
      { outcome: 'completed', durationMs: 5, result: {} } as never,
    );
    await flushStatisticsEvents();
    const events = await readStatisticsEvents(new Date().toISOString().slice(0, 10));
    expect(events).toEqual([expect.objectContaining({ provider: { id: 'openrouter', name: 'OpenRouter' } })]);
  });

  it('gives things with the same name what tells them apart, on every page of rows and with filters', async () => {
    loadModels.mockResolvedValue([
      ai('ai-1', { displayName: 'Claude', provider: 'claude-subscription', adapter: 'claude-cli' }),
      ai('ai-2', { displayName: 'Claude', provider: 'openrouter', adapter: 'openai-responses' }),
    ]);
    loadFlows.mockResolvedValue([
      agent('flow-1', 'New agent', [['step-1', 'Process'], ['step-2', 'Process']], 'Bakery'), agent('flow-2', 'New agent', [['step-3', 'Process']], 'Workshop'),
      agent('flow-3', 'Copy', [['step-3', 'Process']]),
    ]);
    await calls({ tokens: 3, step: 'step-1' }, { tokens: 2, ai: 'ai-2', step: 'step-2' }, { tokens: 1, ai: 'gone', step: 'step-3' });
    const first = await ask('by=models&limit=1');
    expect(first.rows.map(({ name, billing }) => [name, billing])).toEqual([['Claude (Claude Subscription)', 'subscription']]);
    const later = await statisticsRanking(parsed(`view=ranking&dimension=models&sort=tokens&limit=1&cursor=${first.nextCursor}`) as StatisticsRankingRequest);
    expect(later.rows.map(({ name, billing }) => [name, billing])).toEqual([['Claude (OpenRouter)', 'api']]);
    const { rankings } = await all('modelId=ai-1&modelId=gone&sort=tokens');
    expect(rankings.models.map(({ name, billing }) => [name, billing])).toEqual([['Claude (Claude Subscription)', 'subscription'], ['Claude', undefined]]);
    expect(rankings.nodes.map(({ name }) => name)).toEqual(['Process · New agent (Bakery)', 'Process · New agent (Workshop) +1']);
  });

  it('counts what the inner parts of an agent with memory did for that agent, also when somebody asks for it', async () => {
    const part = (id: string, name: string, kind: string) => ({ ...agent(id, name, [[`step-${id}`, 'Answer']]), personaOwnership: { personaId: 'rosa', kind } });
    loadFlows.mockResolvedValue([part('rosa-core', 'Rosa_Core', 'core'), part('rosa-mail', 'Rosa_Mail', 'behavior'), agent('flow-1', 'Writer')]);
    listPersonas.mockResolvedValue([{ id: 'rosa', name: 'Rosa' }]);
    const run = (runId: string, id: string, name: string) => createStatisticsEvent({
      type: 'run.finished', runId, timestamp: NOON, source: 'api', flow: { id, name }, outcome: 'completed', durationMs: 5,
    } as never);
    await record(run('run-1', 'rosa-core', 'Rosa_Core'), run('run-2', 'rosa-mail', 'Rosa_Mail'), run('run-3', 'flow-1', 'Writer'));
    expect((await ask('by=flows')).rows.map(({ id, name, runs }) => [id, name, runs])).toEqual(expect.arrayContaining([['rosa', 'Rosa', 2], ['flow-1', 'Writer', 1]]));
    const { summary, filters, rankings } = await all('flowId=rosa');
    expect([summary.runs, filters, rankings.flows.map(({ name }) => name)]).toEqual([2, { flowIds: ['rosa'] }, ['Rosa']]);
  });

  it('names the machines, and still answers when names cannot be read', async () => {
    await calls({ tokens: 3, ai: `fleet:${MACHINE}:0123456789ab` }, { tokens: 2 });
    expect((await ask('by=machines')).rows.map(row => row.name ?? row.id)).toEqual(['Office PC', 'this']);
    loadModels.mockRejectedValue(new Error('locked'));
    listLinks.mockRejectedValue(new Error('locked'));
    expect((await ask('by=machines')).rows.map(row => row.id)).toEqual([MACHINE, 'this']);
    expect((await ask('by=models')).rows.map(row => row.name)).toEqual(['Claude', 'Claude']);
  });

  it('calls a version of an agent by the name of the agent', async () => {
    await record(createStatisticsEvent({
      type: 'run.started', runId: 'run-1', timestamp: NOON, source: 'chat', flow: { id: 'flow-1', name: 'Newsletter' }, revisions: { flowRevisionId: 'rev_one' },
    }));
    expect((await all()).rankings.revisions.map(({ id, name }) => [id, name])).toEqual([['rev_one', 'Newsletter']]);
  });

  it('finds rows by the name they have now, over all pages and each once', async () => {
    loadModels.mockResolvedValue([ai('ai-1', { displayName: 'Bakery' }), ai('ai-2', { displayName: 'Workshop' }), ai('ai-3', { displayName: 'bakery at night' })]);
    await calls({ ai: 'ai-1', tokens: 1 }, { ai: 'ai-2', tokens: 3 }, { ai: 'ai-3', tokens: 2 }, { ai: 'gone', tokens: 4 });
    const search = async (query: string) => {
      const { rows, nextCursor } = await statisticsRanking(parsed(`view=ranking&dimension=models&sort=tokens&limit=1&${query}`) as StatisticsRankingRequest);
      return { ids: rows.map(({ id }) => id), nextCursor };
    };
    const first = await search('search=BAKERY');
    expect(first.ids).toEqual(['ai-3']);
    expect(await search(`search=BAKERY&cursor=${first.nextCursor}`)).toEqual({ ids: ['ai-1'], nextCursor: undefined });
    expect((await search('search=claude')).ids).toEqual(['gone']);
    expect((await search('search=nobody')).ids).toEqual([]);
    expect((await search('search=nobody&search=ai-2')).ids).toEqual(['ai-2']);
  });

  it('knows the first day of a version without a name, whatever days are asked for', async () => {
    const run = (at: string, revision: string) => createStatisticsEvent({
      type: 'run.started', runId: `run-${at}`, timestamp: at, source: 'chat', flow: { id: 'flow-1' }, revisions: { flowRevisionId: revision },
    });
    await record(run('2025-11-03T10:00:00.000Z', 'rev_old'), run('2026-07-14T10:00:00.000Z', 'rev_old'), run('2026-07-14T11:00:00.000Z', 'rev_old'), run(NOON, 'rev_new'));
    const versions = async () => (await all('from=2026-07-10&to=2026-07-15&sort=runs')).rankings.revisions.map(({ id, name, since }) => [id, name, since]);
    const expected = [['rev_old', undefined, '2025-11-03'], ['rev_new', undefined, '2026-07-15']];
    expect(await versions()).toEqual(expected);
    _clearStatisticsAggregateCacheForTests();
    expect(await versions()).toEqual(expected);
  });

  it('answers that nothing fits an ID nothing can have', async () => {
    await calls({ tokens: 3 });
    for (const query of ['flowId=Agent number 7', 'credentialId=my key', 'personaId=Ada%20L.', 'appId=']) {
      expect((await all(query)).summary.providerAttempts).toBe(0);
    }
  });
});
