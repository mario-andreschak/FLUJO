import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { gunzipSync } from 'zlib';
import {
  _setStatisticsDirForTests,
  anonymizeStatisticsPersonaAttribution,
  appendStatisticsEvent,
  createStatisticsEvent,
  flushStatisticsEvents,
  packStatistics,
  readStatisticsEvents,
} from '@/backend/services/statistics';
import {
  _clearStatisticsAggregateCacheForTests,
  aggregateStatistics,
  statisticsRanking,
} from '@/backend/services/statistics/aggregation';
import { FORMAT } from '@/backend/services/statistics/days';
import { statisticsDetails } from '@/backend/services/statistics/details';
import { startOfDay } from '@/backend/services/statistics/timeZones';
import type { StatisticsAggregateRequest, StatisticsDetailRow, StatisticsFilters, StatisticsRankingRow } from '@/shared/types/statistics';

type Input = Parameters<typeof createStatisticsEvent>[0];

const files = async (folder: string) => (await fs.readdir(folder).catch(() => [])).sort();

describe('usage numbers for any range of days', () => {
  let folder: string;
  let previous: string;

  beforeEach(async () => {
    folder = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-usage-')), 'statistics');
    previous = _setStatisticsDirForTests(folder);
    _clearStatisticsAggregateCacheForTests();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await flushStatisticsEvents();
    _setStatisticsDirForTests(previous);
    await fs.rm(path.dirname(folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** Writes records the way the recorder does, many at once. */
  async function write(...inputs: Input[]): Promise<void> {
    const days = Map.groupBy(inputs.map(input => createStatisticsEvent(input)), event => event.timestamp.slice(0, 10));
    await fs.mkdir(folder, { recursive: true });
    for (const [day, events] of days) {
      await fs.appendFile(path.join(folder, `${day}.jsonl`), `${events.map(event => JSON.stringify(event)).join('\n')}\n`);
    }
  }

  const call = (runId: string, timestamp: string, more: Partial<Extract<Input, { type: 'model.attempt' }>> = {}): Input => ({
    type: 'model.attempt', runId, timestamp, model: { id: 'ai-1', name: 'AI One' }, provider: { id: 'service-1' },
    attempt: 1, outcome: 'completed', durationMs: 100, usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 }, ...more,
  });
  const started = (runId: string, timestamp: string, flow = 'agent-1'): Input =>
    ({ type: 'run.started', runId, timestamp, source: 'chat', flow: { id: flow } });
  const finished = (runId: string, timestamp: string, flow = 'agent-1'): Input =>
    ({ type: 'run.finished', runId, timestamp, source: 'chat', flow: { id: flow }, outcome: 'completed', durationMs: 1000 });
  const run = (runId: string, day: string): Input[] =>
    [started(runId, `${day}T10:00:00.000Z`), call(runId, `${day}T10:00:01.000Z`), finished(runId, `${day}T10:00:02.000Z`)];

  /** The answer without anything remembered from the last one. */
  function ask(request: StatisticsAggregateRequest) {
    _clearStatisticsAggregateCacheForTests();
    return aggregateStatistics(request);
  }

  it('adds up more than a year and has one entry for each of its days', async () => {
    await write(...run('first', '2025-03-01'), ...run('last', '2026-07-30'));
    const answer = await ask({ range: { from: '2025-03-01', to: '2026-07-30' } });
    expect(answer.summary.runs).toBe(2);
    expect(answer.daily).toHaveLength(517);
    expect(answer.daily.at(-1)).toMatchObject({ date: '2026-07-30', summary: { runs: 1 } });
  });

  it('answers a range from the beginning of time to its end', async () => {
    await write(...run('early', '2024-07-30'), ...run('late', '2026-07-30'));
    const answer = await ask({ range: { from: '0001-01-01', to: '9999-12-31' }, timeZone: 'Pacific/Kiritimati' });
    expect(answer.summary.runs).toBe(2);
    expect(answer.daily.reduce((total, day) => total + day.summary.runs, 0)).toBe(2);
  });

  it('leads through a ranking to its last row, each row once', async () => {
    const calls = Array.from({ length: 250 }, (_, index) =>
      call('run-1', '2026-07-30T10:00:00.000Z', { attempt: index + 1, model: { id: `ai-${index}` }, usage: { totalTokens: index % 7 } }));
    await write(started('run-1', '2026-07-30T09:00:00.000Z'), ...calls);
    const request = { range: { from: '2026-07-30', to: '2026-07-30' }, sort: { field: 'tokens', direction: 'desc' } } as const;
    const first = await ask(request);
    const rows: StatisticsRankingRow[] = [...first.rankings.models];
    let cursor = first.rankingCursors?.models;
    while (cursor) {
      const page = await statisticsRanking({ ...request, dimension: 'models', cursor });
      rows.push(...page.rows);
      cursor = page.nextCursor;
    }
    expect(first.rankings.models).toHaveLength(100);
    expect(new Set(rows.map(row => row.id)).size).toBe(250);
    expect(rows).toHaveLength(250);
    expect(rows.map(row => row.usage.totalTokens)).toEqual(rows.map(row => row.usage.totalTokens).sort((a, b) => b - a));
  });

  describe('days of the person', () => {
    const daysOf = async (timeZone: string, ...moments: string[]) => {
      await write(...moments.map((moment, index) => call(`run-${index}`, moment)));
      const { daily } = await ask({ range: { from: '2026-01-01', to: '2026-12-31' }, timeZone });
      return Object.fromEntries(daily.filter(day => day.summary.providerAttempts > 0)
        .map(day => [day.date, day.summary.providerAttempts]));
    };

    it('gives the day of the spring clock change 23 hours', async () => {
      expect(await daysOf('America/New_York',
        '2026-03-08T04:59:00.000Z', '2026-03-08T05:00:00.000Z', '2026-03-09T03:59:00.000Z', '2026-03-09T04:00:00.000Z',
      )).toEqual({ '2026-03-07': 1, '2026-03-08': 2, '2026-03-09': 1 });
    });

    it('gives the day of the autumn clock change 25 hours', async () => {
      expect(await daysOf('Europe/Berlin',
        '2026-10-24T21:59:00.000Z', '2026-10-24T22:00:00.000Z', '2026-10-25T22:59:00.000Z', '2026-10-25T23:00:00.000Z',
      )).toEqual({ '2026-10-24': 1, '2026-10-25': 2, '2026-10-26': 1 });
    });

    it('follows zones that differ from UTC by a quarter of an hour', async () => {
      expect(await daysOf('Asia/Kathmandu', '2026-07-30T18:14:59.000Z', '2026-07-30T18:15:00.000Z'))
        .toEqual({ '2026-07-30': 1, '2026-07-31': 1 });
    });

    it.each([
      ['Pacific/Kiritimati', '2026-07-30', '2026-07-29T10:00:00.000Z'],
      ['Pacific/Pago_Pago', '2026-07-30', '2026-07-30T11:00:00.000Z'],
      // The clock goes from 24:00 straight to 01:00.
      ['America/Santiago', '2026-09-06', '2026-09-06T04:00:00.000Z'],
    ])('knows when a day begins in %s', (timeZone, day, moment) => {
      expect(new Date(startOfDay(day, timeZone)).toISOString()).toBe(moment);
    });

    it('cuts the first and last day out of finished UTC days, with every ranking', async () => {
      await write(
        started('run-1', '2026-07-29T20:00:00.000Z'),
        call('run-1', '2026-07-29T20:00:01.000Z'),
        call('run-1', '2026-07-30T05:00:00.000Z', { attempt: 2 }),
        finished('run-1', '2026-07-30T05:00:01.000Z'),
      );
      const request = { range: { from: '2026-07-30', to: '2026-07-30' }, timeZone: 'America/Bogota' };
      for (const filters of [{}, { modelIds: ['ai-1'] }]) {
        const { summary, rankings } = await ask({ ...request, filters });
        expect(summary).toMatchObject({ runs: 1, successes: 1, providerAttempts: 1 });
        expect(rankings.models).toEqual([expect.objectContaining({ id: 'ai-1', runs: 1, providerAttempts: 1 })]);
        expect(rankings.flows).toEqual([expect.objectContaining({ id: 'agent-1', runs: 1 })]);
      }
    });
  });

  it('counts a run that worked past midnight once, with the outcome it had in the end', async () => {
    await write(
      started('long', '2026-07-28T23:00:00.000Z'), call('long', '2026-07-28T23:30:00.000Z'),
      call('long', '2026-07-29T12:00:00.000Z', { attempt: 2 }),
      call('long', '2026-07-30T01:00:00.000Z', { attempt: 3 }), finished('long', '2026-07-30T01:00:01.000Z'),
    );
    const range = { from: '2026-07-28', to: '2026-07-30' };
    for (const filters of [{}, { statuses: ['completed'] as const }, { modelIds: ['ai-1'] }]) {
      const { summary, rankings } = await ask({ range, filters });
      expect(summary).toMatchObject({ runs: 1, successes: 1, runsIncomplete: 0, providerAttempts: 3 });
      expect(rankings.models[0]).toMatchObject({ runs: 1, providerAttempts: 3 });
      const list = await statisticsDetails({ range, filters, kind: 'runs' });
      expect(list).toMatchObject({ total: 1, rows: [{ runId: 'long', status: 'completed', providerAttempts: 3 }] });
    }
  });

  describe('a helper left in the background that ends after its run', () => {
    const helper = (day: string): Input => ({
      type: 'subflow.invocation', runId: 'evening', timestamp: `${day}T03:00:00.000Z`, subflow: { id: 'helper-1' },
      mode: 'detached', invocationId: `call-${day}`, outcome: 'completed', durationMs: 5000, waitMs: 0,
      run: { flow: { id: 'agent-1' }, conversationId: 'chat-1', personId: 'person-1', startedAt: '2026-07-10T10:00:00.000Z' },
    });
    const tool: Input = {
      type: 'tool.invocation', runId: 'evening', timestamp: '2026-07-10T10:00:01.500Z',
      tool: { id: 'tool-1', kind: 'mcp' }, outcome: 'completed', durationMs: 5,
    };
    const range = { from: '2026-07-01', to: '2026-07-31' };

    it.each([
      ['the next day', ['2026-07-11']],
      ['two days later', ['2026-07-12']],
      ['on both days', ['2026-07-11', '2026-07-12']],
    ])('counts for the run, %s', async (_when, days) => {
      await write(...run('evening', '2026-07-10'), tool, ...days.map(helper));
      const calls = days.length;
      for (const packed of [false, true]) {
        if (packed) await packStatistics();
        for (const filters of [{}, { toolIds: ['tool-1'] }, { subflowIds: ['helper-1'] }, { subflowIds: ['helper-1'], modelIds: ['ai-1'] }]) {
          const { summary, rankings } = await ask({ range, filters });
          expect(summary).toMatchObject({ runs: 1, successes: 1, subflowCalls: calls });
          expect(rankings.subflows).toEqual([expect.objectContaining({ id: 'helper-1', runs: 1, subflowCalls: calls })]);
          expect(rankings.flows).toEqual([expect.objectContaining({ id: 'agent-1', runs: 1, subflowCalls: calls })]);
          expect((await statisticsDetails({ range, filters, kind: 'runs' })))
            .toMatchObject({ total: 1, rows: [{ runId: 'evening', status: 'completed', subflowCalls: calls }] });
          expect((await statisticsDetails({ range, filters, kind: 'subflows' })).rows).toHaveLength(calls);
        }
        const tools = await statisticsDetails({ range, filters: { toolIds: ['tool-1'] }, kind: 'tools' });
        expect(tools).toMatchObject({ total: 1, rows: [{ kind: 'tool', toolId: 'tool-1' }] });
      }
      const later = await ask({ range: { from: '2026-07-11', to: '2026-07-31' } });
      expect(later.summary).toMatchObject({ runs: 0, subflowCalls: calls });
      expect(later.rankings.flows).toEqual([expect.objectContaining({ id: 'agent-1', runs: 0, subflowCalls: calls })]);
    });

    it('counts today for a run of yesterday, also when its record does not say what the run was about', async () => {
      const [today, yesterday] = [0, 1].map(days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10));
      await write(...run('evening', yesterday), { ...helper(today), run: undefined, timestamp: `${today}T00:00:00.000Z` });
      const { summary, rankings } = await ask({ range: { from: yesterday, to: today }, filters: { modelIds: ['ai-1'] } });
      expect(summary).toMatchObject({ runs: 1, subflowCalls: 1 });
      expect(rankings.flows).toEqual([expect.objectContaining({ id: 'agent-1', subflowCalls: 1 })]);
    });
  });

  describe('finished days', () => {
    const range = { from: '2026-07-01', to: '2026-07-31' };
    const numbers = async () => {
      const { summary, daily, rankings } = await ask({ range });
      const filtered = await ask({ range, filters: { modelIds: ['ai-1'] } });
      return { summary, daily, rankings, filtered: filtered.summary };
    };

    const diskMissing = (missing: number) => {
      const [blocks, bsize] = [1_000_000, 1];
      jest.spyOn(fs, 'statfs').mockResolvedValue({ blocks, bsize, bavail: blocks / 10 - missing } as Awaited<ReturnType<typeof fs.statfs>>);
    };
    /** So many bytes that everything goes that can be made again, and then the oldest records. */
    const onlyRecordsAreEnough = async () => {
      const again = await Promise.all(['columns', 'months'].map(async kind =>
        (await files(path.join(folder, kind))).map(file => path.join(folder, kind, file))));
      const sizes = await Promise.all(again.flat().map(async file => (await fs.stat(file)).size));
      diskMissing(sizes.reduce((total, size) => total + size, 1));
    };
    const withoutMonths = () => fs.rm(path.join(folder, 'months'), { recursive: true, maxRetries: 10, retryDelay: 100 });
    beforeEach(() => diskMissing(0));

    it('keep their numbers when the records are packed and when they are gone', async () => {
      await write(...run('a', '2026-07-10'), ...run('b', '2026-07-11'));
      const before = await numbers();
      await packStatistics();
      expect(await files(folder)).toEqual(['2026-07-10.jsonl.gz', '2026-07-11.jsonl.gz', 'columns', 'months', 'runs', 'totals']);
      expect(await numbers()).toEqual(before);
      expect(await readStatisticsEvents('2026-07-10')).toHaveLength(3);

      for (const day of ['2026-07-10', '2026-07-11']) await fs.rm(path.join(folder, `${day}.jsonl.gz`));
      await fs.rm(path.join(folder, 'totals'), { recursive: true, maxRetries: 10, retryDelay: 100 });
      expect(await numbers()).toEqual(before);
      await withoutMonths();
      expect(await numbers()).toEqual(before);
    });

    it.each(['are missing', 'are damaged', 'come from another version'])('are added up again when their totals %s', async (what) => {
      await write(...run('a', '2026-07-10'));
      const before = await numbers();
      await packStatistics();
      for (const kind of ['columns', 'months', 'runs', 'totals']) {
        for (const file of await files(path.join(folder, kind))) {
          const target = path.join(folder, kind, file);
          if (what === 'are missing') await fs.rm(target);
          else if (what === 'are damaged') await fs.writeFile(target, 'not what it was');
          else if (kind !== 'runs') {
            await fs.writeFile(target, (await fs.readFile(target, 'latin1')).replace(`"format":${FORMAT}`, '"format":0'), 'latin1');
          }
        }
      }
      expect(await numbers()).toEqual(before);
      expect(await files(path.join(folder, 'totals'))).toHaveLength(1);
    });

    it('take in a record that comes late, before and after they were packed', async () => {
      await write(...run('a', '2026-07-10'));
      await numbers();
      const counted = async () => {
        const { summary, filtered } = await numbers();
        return [summary.runs, filtered.runs];
      };
      await write(...run('b', '2026-07-10'));
      expect(await counted()).toEqual([2, 2]);
      await packStatistics();
      await write(...run('c', '2026-07-10'));
      expect(await counted()).toEqual([3, 3]);
      await packStatistics();
      expect(await counted()).toEqual([3, 3]);
      expect(await readStatisticsEvents('2026-07-10')).toHaveLength(9);
      expect(await files(folder)).toEqual(['2026-07-10.jsonl.gz', 'columns', 'months', 'runs', 'totals']);
    });

    it('are answered from their totals alone, which do not grow with the number of calls', async () => {
      const calls = (runId: string, day: string, count: number) => Array.from({ length: count }, (_, index) =>
        call(runId, `${day}T10:00:01.000Z`, { attempt: index + 1 }));
      await write(...run('few', '2026-07-10'), ...calls('few', '2026-07-10', 20));
      await write(...run('many', '2026-07-11'), ...calls('many', '2026-07-11', 4000));
      await packStatistics();
      const size = async (day: string) => (await fs.stat(path.join(folder, 'totals', `${day}.jsonl`))).size;
      expect(await size('2026-07-11') / await size('2026-07-10')).toBeLessThan(1.2);
      await withoutMonths();

      for (const day of ['2026-07-10', '2026-07-11']) {
        await fs.writeFile(path.join(folder, 'runs', `${day}.json.gz`), 'unreadable');
        await fs.writeFile(path.join(folder, `${day}.jsonl.gz`), 'unreadable');
      }
      const { summary, rankings } = await ask({ range });
      expect(summary).toMatchObject({ runs: 2, providerAttempts: 4022 });
      expect(rankings.models[0].providerAttempts).toBe(4022);
    });

    it('answer filters from their columns alone', async () => {
      await write(...run('a', '2026-07-10'), ...run('b', '2026-07-11'), call('b', '2026-07-11T10:00:03.000Z', { model: { id: 'ai-2' } }));
      await packStatistics();
      await withoutMonths();
      for (const file of ['runs/2026-07-10.json.gz', 'runs/2026-07-11.json.gz', '2026-07-10.jsonl.gz', '2026-07-11.jsonl.gz']) {
        await fs.writeFile(path.join(folder, file), 'unreadable');
      }
      const { summary, rankings } = await ask({ range, filters: { modelIds: ['ai-2'] } });
      expect(summary).toMatchObject({ runs: 1, providerAttempts: 1 });
      expect(rankings.flows).toEqual([expect.objectContaining({ id: 'agent-1', runs: 1, providerAttempts: 1 })]);
    });

    it.each(['are missing', 'are damaged', 'come from another version'])(
      'answer filters at once while their columns %s, and the clean-up makes them again', async (what) => {
        await write(...run('a', '2026-07-10'));
        await packStatistics();
        await withoutMonths();
        const { filtered } = await numbers();
        const target = path.join(folder, 'columns', '2026-07-10');
        const right = await fs.readFile(target);
        const wrong = {
          'are missing': undefined,
          'are damaged': right.subarray(0, 700),
          'come from another version': Buffer.from(right.toString('latin1').replace(`"format":${FORMAT}`, '"format":0'), 'latin1'),
        }[what];
        await fs.rm(target);
        if (wrong) await fs.writeFile(target, wrong);
        expect((await numbers()).filtered).toEqual(filtered);
        expect(await fs.readFile(target).catch(() => undefined)).not.toEqual(right);
        await packStatistics();
        // The first line differs: the records the columns were made from are packed by now.
        expect((await fs.readFile(target)).subarray(512)).toEqual(right.subarray(512));
      },
    );

    it('are saved also when their columns cannot be, and no outdated columns stay', async () => {
      await write(...run('a', '2026-07-10'));
      await packStatistics();
      await write(...run('b', '2026-07-10'));
      const temporary = path.join(folder, 'columns', '2026-07-10.tmp');
      await fs.mkdir(temporary);
      expect(await packStatistics()).toEqual({ packed: 1 });
      expect(await files(folder)).toEqual(['2026-07-10.jsonl.gz', 'columns', 'months', 'runs', 'totals']);
      expect(await files(path.join(folder, 'columns'))).toEqual(['2026-07-10.tmp']);
      expect((await numbers()).filtered.runs).toBe(2);
      await fs.rmdir(temporary);
      await packStatistics();
      expect(await files(path.join(folder, 'columns'))).toEqual(['2026-07-10']);
    });

    it('give their columns away before any record, and get them again once there is room', async () => {
      const days = ['2026-07-10', '2026-07-11', '2026-07-12'];
      await write(...days.flatMap(day => run(day, day)));
      await packStatistics();
      const before = await numbers();
      diskMissing(1);
      for (let hour = 0; hour < 2; hour += 1) {
        await packStatistics();
        expect(await files(path.join(folder, 'columns'))).toEqual(days.slice(hour + 1));
        expect((await files(folder)).filter(file => file.endsWith('.gz'))).toHaveLength(3);
        expect(await numbers()).toEqual(before);
      }
      diskMissing(0);
      await packStatistics();
      expect(await files(path.join(folder, 'columns'))).toEqual(days);
    });

    it('give only as many of the oldest records away as a nearly full disk needs', async () => {
      await write(...run('a', '2026-07-10'), ...run('b', '2026-07-11'), ...run('c', '2026-07-12'));
      const before = await numbers();
      await packStatistics();
      await onlyRecordsAreEnough();
      await packStatistics();
      expect((await files(folder)).filter(file => file.endsWith('.gz'))).toEqual(['2026-07-11.jsonl.gz', '2026-07-12.jsonl.gz']);
      expect(await numbers()).toEqual(before);

      const calls = await statisticsDetails({ range, kind: 'tools' });
      expect(calls.recordsFrom).toBe('2026-07-11');
      const only = { from: '2026-07-01', to: '2026-07-10' };
      expect((await statisticsDetails({ range: only, kind: 'tools' })).recordsFrom).toBe('2026-07-11');
      expect((await statisticsDetails({ range, kind: 'runs' })).rows).toHaveLength(3);
    });

    it('take in records that come after the others made room, each once', async () => {
      await write(...run('a', '2026-07-10'), ...run('b', '2026-07-10'));
      await packStatistics();
      await onlyRecordsAreEnough();
      await packStatistics();
      expect(await files(folder)).toEqual(['columns', 'months', 'runs', 'totals']);
      await write(...run('c', '2026-07-10'));
      expect((await numbers()).summary).toMatchObject({ runs: 3, providerAttempts: 3 });
      await write(call('c', '2026-07-10T11:00:00.000Z', { attempt: 2 }));
      expect((await numbers()).summary).toMatchObject({ runs: 3, providerAttempts: 4 });
      await packStatistics();
      expect(await files(folder)).toEqual(['columns', 'months', 'runs', 'totals']);
      await write(...run('d', '2026-07-10'));
      await packStatistics();
      expect(await files(folder)).toEqual(['columns', 'months', 'runs', 'totals']);
      expect((await numbers()).summary).toMatchObject({ runs: 4, providerAttempts: 5 });
    });

    it('keep their records when their numbers cannot be read back, or when the room would not be enough', async () => {
      await write(...run('a', '2026-07-10'), ...run('b', '2026-07-11'));
      const before = await numbers();
      diskMissing(100_000);
      await packStatistics();
      expect(await files(folder)).toEqual(['2026-07-10.jsonl.gz', '2026-07-11.jsonl.gz', 'columns', 'runs', 'totals']);

      await fs.writeFile(path.join(folder, 'runs', '2026-07-10.json.gz'), 'not what it was');
      await fs.mkdir(path.join(folder, 'runs', '2026-07-10.json.gz.tmp'));
      diskMissing(1);
      await packStatistics();
      expect(await files(folder)).toEqual(['2026-07-10.jsonl.gz', 'columns', 'runs', 'totals']);
      await fs.rmdir(path.join(folder, 'runs', '2026-07-10.json.gz.tmp'));
      expect(await numbers()).toEqual(before);
    });

    it('leave a damaged file of single calls out of a list', async () => {
      const tool = (day: string): Input => ({
        type: 'tool.invocation', runId: day, timestamp: `${day}T10:00:01.000Z`, tool: { id: 'tool-1', kind: 'mcp' }, outcome: 'completed', durationMs: 1,
      });
      await write(...run('2026-07-10', '2026-07-10'), tool('2026-07-10'), ...run('2026-07-11', '2026-07-11'), tool('2026-07-11'));
      await packStatistics();
      await fs.writeFile(path.join(folder, '2026-07-10.jsonl.gz'), 'not what it was');
      expect(await statisticsDetails({ range, kind: 'tools' })).toMatchObject({ total: 2, rows: [{ runId: '2026-07-11' }] });
    });

    it('are packed even when one of them cannot be, and the oldest make room on a full disk', async () => {
      await write(...run('a', '2026-07-10'));
      await packStatistics();
      await write(...run('b', '2026-07-11'), ...run('c', '2026-07-12'));
      const before = await numbers();
      await fs.mkdir(path.join(folder, '2026-07-11.jsonl.gz.tmp'));
      await fs.rm(path.join(folder, 'columns'), { recursive: true, maxRetries: 10, retryDelay: 100 });
      await withoutMonths();
      diskMissing(1);
      expect(await packStatistics()).toEqual({ packed: 1 });
      expect(await files(folder)).toEqual(expect.arrayContaining(['2026-07-11.jsonl']));
      expect(await files(folder)).not.toContain('2026-07-10.jsonl.gz');
      expect(await numbers()).toEqual(before);
    });

    describe('of a finished month', () => {
      const monthFile = () => path.join(folder, 'months', '2026-07');
      const onlyMonths = async () => {
        for (const kind of ['columns', 'totals']) await fs.rm(path.join(folder, kind), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      };
      const july = { from: '2026-06-15', to: '2026-08-15' };
      const context = { flow: { id: 'agent-1' }, personId: 'person-1', startedAt: '2026-07-10T10:00:00.000Z' };
      const history = (): Input[] => [
        ...run('a', '2026-07-10').map(event => ({ ...event, run: context })), ...run('b', '2026-07-11'),
        { type: 'tool.invocation', runId: 'a', timestamp: '2026-07-10T10:00:01.500Z', tool: { id: 'tool-1', kind: 'mcp' }, provider: { id: 'app-1' },
          outcome: 'completed', durationMs: 5, run: context },
      ];

      it('answer a question with one filter from one file, and say so until there is one', async () => {
        await write(...history());
        const questions: StatisticsFilters[] = [
          {}, { modelIds: ['ai-1'] }, { flowIds: ['agent-1'] }, { appIds: ['app-1'] }, { personIds: ['person-1'] }, { machineIds: ['this'] }, { modelIds: ['nobody'] },
        ];
        const answers = () => Promise.all(questions.map(filters => aggregateStatistics({ range: july, filters })));
        const before = await answers();
        expect(before.map(({ isPreparing }) => isPreparing)).toEqual(questions.map(() => true));
        expect(before.map(({ summary }) => summary.runs)).toEqual([2, 2, 2, 1, 1, 2, 0]);
        await packStatistics();
        await onlyMonths();
        _clearStatisticsAggregateCacheForTests();
        expect(await answers()).toEqual(before.map(({ isPreparing: _isPreparing, ...answer }) => answer));
      });

      it.each([600, 1_500])('are added up again by the clean-up when the file ends after %i bytes', async (length) => {
        await write(...history());
        await packStatistics();
        const [before, right] = [await numbers(), await fs.readFile(monthFile())];
        expect(right.length).toBeGreaterThan(length);
        await fs.writeFile(monthFile(), right.subarray(0, length));
        expect(await numbers()).toEqual(before);
        await packStatistics();
        expect(await fs.readFile(monthFile())).toEqual(right);
      });

      it('take in a late record with the next clean-up, and count it before', async () => {
        await write(...history());
        await packStatistics();
        await write(...run('c', '2026-07-20'));
        const request = { range: july, filters: { modelIds: ['ai-1'] } };
        expect(await ask(request)).toMatchObject({ summary: { runs: 3 }, isPreparing: true });
        await packStatistics();
        await onlyMonths();
        const answer = await ask(request);
        expect(answer.summary.runs).toBe(3);
        expect(answer.isPreparing).toBeUndefined();
      });

      it('take no room on a nearly full disk, and nobody is told to wait for them', async () => {
        await write(...history());
        diskMissing(100_000);
        await packStatistics();
        expect(await files(path.join(folder, 'months'))).toEqual([]);
        expect((await ask({ range: july })).isPreparing).toBeUndefined();
      });

      it('are added up once when two ask for it at the same time', async () => {
        await write(...history());
        expect(await Promise.all([packStatistics(), packStatistics()])).toEqual([{ packed: 2 }, { packed: 2 }]);
        expect(await packStatistics()).toEqual({ packed: 0 });
      });

      it('are left to the days on a disk that does not say how full it is, without an error', async () => {
        await write(...history());
        jest.spyOn(fs, 'statfs').mockRejectedValue(new Error('not supported'));
        expect(await packStatistics()).toEqual({ packed: 2 });
        for (const filters of [{}, { modelIds: ['ai-1'] }]) {
          const answer = await ask({ range: july, filters });
          expect(answer.summary.runs).toBe(2);
          expect(answer.isPreparing).toBeUndefined();
        }
      });

      it('are left to the days while another program holds their file', async () => {
        await write(...history());
        await packStatistics();
        const before = await numbers();
        const open = fs.open;
        jest.spyOn(fs, 'open').mockImplementation(async (file, ...more) => {
          if (file === monthFile()) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
          return open(file, ...more);
        });
        expect(await numbers()).toEqual(before);
      });

      it('are finished also with a day of which only the totals are left, and count these', async () => {
        await write(...history());
        await packStatistics();
        await fs.rm(path.join(folder, '2026-07-10.jsonl.gz'));
        await fs.rm(path.join(folder, 'columns', '2026-07-10'));
        await fs.writeFile(path.join(folder, 'runs', '2026-07-10.json.gz'), 'not what it was');
        const questions: StatisticsFilters[] = [{}, { modelIds: ['ai-1'] }, { modelIds: ['ai-1'], flowIds: ['agent-1'] }];
        const answers = () => Promise.all(questions.map(async (filters) => {
          const { summary, isPreparing } = await ask({ range: july, filters });
          return { runs: summary.runs, isPreparing };
        }));
        expect(await answers()).toEqual([{ runs: 2, isPreparing: true }, { runs: 1, isPreparing: true }, { runs: 1 }]);
        await packStatistics();
        expect(await answers()).toEqual([{ runs: 2 }, { runs: 1 }, { runs: 1 }]);
      });

      it('are not waited for by reading the finished days again with every question', async () => {
        await write(...history());
        const request = { range: july, filters: { modelIds: ['ai-1'], flowIds: ['agent-1'] } };
        await packStatistics();
        await fs.rm(path.join(folder, 'columns'), { recursive: true, maxRetries: 10, retryDelay: 100 });
        expect((await ask(request)).isPreparing).toBe(true);
        const read = jest.spyOn(fs, 'readFile');
        expect((await aggregateStatistics(request)).isPreparing).toBe(true);
        expect(read.mock.calls.filter(([file]) => String(file).startsWith(folder))).toEqual([]);
        await packStatistics();
        expect((await aggregateStatistics(request)).isPreparing).toBeUndefined();
      });

      it('go when an agent with memory is deleted while they are written, and outdated ones also without room', async () => {
        await write(...history().map(event => ({ ...event, personaAttribution: { personaId: 'persona-1' } })));
        const rename = fs.rename;
        const disturbed = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
          if (to === monthFile()) {
            disturbed.mockRestore();
            await anonymizeStatisticsPersonaAttribution('persona-1');
          }
          return rename(from, to);
        });
        await packStatistics();
        expect(await files(path.join(folder, 'months'))).toEqual([]);

        await packStatistics();
        expect(await files(path.join(folder, 'months'))).toEqual(['2026-07']);
        await write(...run('c', '2026-07-20'));
        diskMissing(100_000);
        await packStatistics();
        expect(await files(path.join(folder, 'months'))).toEqual([]);
      });

      it('no longer name a deleted agent with memory', async () => {
        const read = async () => {
          const file = await fs.readFile(monthFile());
          const { headAt } = JSON.parse(file.subarray(0, 512).toString());
          const { common, totals } = JSON.parse(file.subarray(headAt).toString()) as { common: number[]; totals: Record<string, number[]> };
          return [common, ...Object.values(totals)].map(([at, length]) => gunzipSync(file.subarray(512 + at, 512 + at + length)).toString()).join('\n');
        };
        await write(...history().map(event => ({ ...event, personaAttribution: { personaId: 'persona-1' } })));
        await packStatistics();
        expect(await read()).toContain('persona-1');
        await anonymizeStatisticsPersonaAttribution('persona-1');
        await packStatistics();
        expect(await read()).not.toContain('persona-1');
      });
    });

    it('count only the tables somebody asks for', async () => {
      await write(...run('a', '2026-07-10'));
      const { rankings, summary } = await ask({ range, rankings: ['models'] });
      expect(summary.runs).toBe(1);
      expect(rankings.models).toHaveLength(1);
      expect(rankings.flows).toEqual([]);
      expect((await ask({ range, rankings: [] })).rankings.models).toEqual([]);
    });

    it('forget a deleted agent with memory everywhere', async () => {
      const personaAttribution = { personaId: 'persona-1' };
      await write(...run('a', '2026-07-10').map(event => ({ ...event, personaAttribution })), ...run('b', '2026-07-10'));
      await packStatistics();
      expect((await ask({ range, filters: { personaIds: ['persona-1'] } })).summary.runs).toBe(1);
      expect(await anonymizeStatisticsPersonaAttribution('persona-1')).toBe(3);
      expect(await anonymizeStatisticsPersonaAttribution('persona-1')).toBe(0);
      expect(JSON.stringify(await readStatisticsEvents('2026-07-10'))).not.toContain('persona-1');
      expect((await ask({ range, filters: { personaIds: ['persona-1'] } })).summary.runs).toBe(0);
      expect(await files(path.join(folder, 'months'))).toEqual([]);
      for (const kind of ['columns', 'totals']) {
        for (const file of await files(path.join(folder, kind))) {
          expect(await fs.readFile(path.join(folder, kind, file), 'latin1')).not.toContain('persona-1');
        }
      }
      const answer = await ask({ range });
      expect(answer.summary.runs).toBe(2);
      expect(answer.rankings.personas).toEqual([]);
    });
  });

  it('adds today live to what it remembers of the finished days', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const request = { range: { from: yesterday, to: today } };
    await write(...run('a', yesterday), started('b', `${today}T00:00:00.000Z`));
    expect((await aggregateStatistics(request)).summary).toMatchObject({ runs: 2, providerAttempts: 1 });
    await appendStatisticsEvent(createStatisticsEvent(call('b', `${today}T00:00:01.000Z`)));
    expect((await aggregateStatistics(request)).summary).toMatchObject({ runs: 2, providerAttempts: 2 });
    await fs.appendFile(path.join(folder, `${today}.jsonl`), JSON.stringify(createStatisticsEvent(call('b', `${today}T00:00:02.000Z`, { attempt: 2 }))));
    expect((await aggregateStatistics(request)).summary.providerAttempts).toBe(2);
    await fs.appendFile(path.join(folder, `${today}.jsonl`), '\n');
    expect((await aggregateStatistics(request)).summary.providerAttempts).toBe(3);
  });

  it('lists every single call, newest first, over as many pages as it takes', async () => {
    const tools = Array.from({ length: 130 }, (_, index): Input => ({
      type: 'tool.invocation', runId: 'run-1', timestamp: new Date(Date.UTC(2026, 6, 1 + Math.floor(index / 3), 12)).toISOString(),
      tool: { id: `tool-${index}`, kind: 'mcp' }, provider: { id: 'My app' }, outcome: 'completed', durationMs: 1,
    }));
    await write(started('run-1', '2026-07-01T00:00:00.000Z'), ...tools);
    await packStatistics();
    const rows: StatisticsDetailRow[] = [];
    let cursor: string | undefined;
    do {
      const page = await statisticsDetails({
        range: { from: '2026-01-01', to: '2026-12-31' }, kind: 'tools', limit: 40, cursor, filters: { appIds: ['My app'] },
      });
      expect(page.total).toBe(130);
      rows.push(...page.rows);
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(rows.map(row => row.kind === 'tool' && row.toolId)).size).toBe(130);
    expect(rows).toHaveLength(130);
    expect(rows.map(row => row.timestamp)).toEqual(rows.map(row => row.timestamp).sort().reverse());
  });
});
