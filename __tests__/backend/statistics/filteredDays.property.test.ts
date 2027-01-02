/**
 * A question is answered from the totals of finished months, or from the
 * columns of finished days. On any history and for any filters the answer is
 * the one that comes from reading every single run, which is what happens
 * while those files are not there.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as fc from 'fast-check';
import { _setStatisticsDirForTests, createStatisticsEvent, packStatistics } from '@/backend/services/statistics';
import {
  _clearStatisticsAggregateCacheForTests,
  aggregateStatistics,
  statisticsRanking,
} from '@/backend/services/statistics/aggregation';
import { statisticsDetails } from '@/backend/services/statistics/details';
import { STATISTICS_WITHOUT_AGENT, type StatisticsDateRange, type StatisticsFilters } from '@/shared/types/statistics';
import { helperFlowId } from '@/utils/shared/helperFlowId';
import { quickChatFlowId } from '@/utils/shared/quickChat';

type Input = Parameters<typeof createStatisticsEvent>[0];

const DAYS = 4;
/** Two days before the end of a month. */
const FIRST = Date.UTC(2026, 6, 30);
const KEYS = ['a', 'b'].map(letter => `cred_${letter.repeat(22)}`);
const RANGES = [
  { from: '2026-07-01', to: '2026-08-31' }, { from: '2026-07-01', to: '2026-07-31' }, { from: '2026-07-31', to: '2026-08-31' }, { from: '2026-07-30', to: '2026-08-02' },
];

const id = (name: string) => fc.integer({ min: 1, max: 3 }).map(number => `${name}-${number}`);
const item = (name: string) => id(name).map(value => ({ id: value, name: value.toUpperCase() }));
/** A saved agent, or what runs for one chat with an AI alone or one helper. */
const agent = fc.oneof(item('agent'), fc.constantFrom(quickChatFlowId('chat-1'), quickChatFlowId('chat-2'), helperFlowId('chat-3')).map(made => ({ id: made })));
const sometimes = <Value>(value: fc.Arbitrary<Value>) => fc.option(value, { nil: undefined, freq: 2 });
const duration = fc.oneof(fc.integer({ min: 0, max: 90 }), fc.integer({ min: 0, max: 5_000_000 }), fc.integer({ min: 0, max: 900 }).map(ms => ms / 8));
const outcome = fc.constantFrom('completed' as const, 'error' as const, 'cancelled' as const);
const errorClass = sometimes(fc.constantFrom('timeout' as const, 'provider' as const));
const cacheOutcome = sometimes(fc.constantFrom('hit' as const, 'miss' as const, 'write' as const, 'mixed' as const, 'unknown' as const));
const category = sometimes(fc.constantFrom('json' as const, 'text' as const));

const call = fc.oneof(
  { weight: 4, arbitrary: fc.record({
    type: fc.constant('model.attempt' as const), node: sometimes(item('step')), model: item('ai'), provider: item('service'),
    credentialId: sometimes(fc.constantFrom(...KEYS)), attempt: fc.constant(1), outcome, errorClass, durationMs: duration, cacheOutcome,
    phases: sometimes(fc.record({ provider: duration })),
    usage: sometimes(fc.record({
      inputTokens: fc.integer({ min: 0, max: 300_000 }), outputTokens: fc.integer({ min: 0, max: 900 }),
      contextWindow: fc.constant(200_000), reportedCostUsd: sometimes(fc.integer({ min: 0, max: 99 }).map(cost => cost / 64)),
    })),
  }) },
  { weight: 3, arbitrary: fc.record({
    type: fc.constant('tool.invocation' as const), node: sometimes(item('step')), tool: item('tool').map(tool => ({ ...tool, kind: 'mcp' as const })),
    provider: sometimes(item('app')), machineId: sometimes(fc.constant(`m_${'a'.repeat(26)}`)), outcome, errorClass, durationMs: duration, cacheOutcome,
    payload: sometimes(fc.record({ requestBytes: duration.map(Math.floor), requestCategory: category, responseCategory: category })),
  }) },
  { weight: 2, arbitrary: fc.record({
    type: fc.constant('node.visit' as const), node: item('step'), outcome, errorClass, durationMs: duration,
  }) },
  { weight: 2, arbitrary: fc.record({
    type: fc.constant('subflow.invocation' as const), node: sometimes(item('step')), subflow: item('helper'),
    mode: fc.constantFrom('inline' as const, 'detached' as const), outcome, durationMs: duration, waitMs: sometimes(duration),
  }) },
  { weight: 1, arbitrary: fc.record({
    type: fc.constant('model.steering' as const), kind: fc.constant('repeat_hint' as const), node: sometimes(item('step')), model: sometimes(item('ai')),
  }) },
);

/** Most runs stay within an hour; some go on for days, never end, or have calls long after their end. */
const run = fc.record({
  begin: fc.integer({ min: 0, max: DAYS * 24 * 60 - 1 }),
  minutes: fc.oneof({ weight: 5, arbitrary: fc.integer({ min: 0, max: 60 }) }, { weight: 1, arbitrary: fc.integer({ min: 0, max: 3000 }) }),
  about: fc.record({
    source: fc.constantFrom('chat' as const, 'schedule' as const, 'subflow' as const), flow: agent,
    plannedExecution: sometimes(item('automation')), conversationId: sometimes(id('chat')), personId: sometimes(id('person')),
    flowRevisionId: sometimes(id('rev')), parentRunId: sometimes(id('parent')),
  }, { requiredKeys: ['source', 'flow'] }),
  persona: sometimes(fc.record({ personaId: id('persona'), activityId: sometimes(id('activity')), behaviorRevisionId: sometimes(id('behavior')) })),
  end: fc.constantFrom('completed' as const, 'completed' as const, 'error' as const, 'capped' as const, 'paused' as const, undefined),
  durationMs: duration,
  calls: fc.array(fc.tuple(fc.double({ min: 0, max: 1.05, noNaN: true }), call), { maxLength: 8 }),
  late: sometimes(fc.tuple(fc.integer({ min: 1, max: 3000 }), call)),
});

const history = fc.record({
  runs: fc.array(run, { minLength: 1, maxLength: 12 }),
  skips: fc.array(fc.tuple(fc.integer({ min: 0, max: DAYS * 24 * 60 - 1 }), item('automation')), { maxLength: 3 }),
});

function eventsOf({ runs, skips }: typeof history extends fc.Arbitrary<infer Value> ? Value : never) {
  const inputs = runs.flatMap(({ begin, minutes, about, persona, end, durationMs, calls, late }, index): Input[] => {
    const { source, flow, plannedExecution, parentRunId } = about;
    const startedAt = new Date(FIRST + begin * 60_000).toISOString();
    const event = (after: number, more: object) => ({
      flow, ...more, runId: `run-${index}`, run: { ...about, startedAt }, personaAttribution: persona,
      timestamp: new Date(FIRST + (begin + after) * 60_000).toISOString(),
    }) as Input;
    const ofRun = { source, flow, plannedExecution, parentRunId };
    return [
      event(0, { type: 'run.started', ...ofRun }),
      ...calls.map(([part, made]) => event(Math.floor(part * minutes), made)),
      ...(end === 'paused' ? [event(minutes, { type: 'run.paused', ...ofRun, pauseKind: 'approval', durationMs })]
        : end ? [event(minutes, { type: 'run.finished', ...ofRun, outcome: end, durationMs })] : []),
      ...(late ? [event(minutes + late[0], late[1])] : []),
    ];
  });
  return [...inputs, ...skips.map(([minute, plannedExecution]): Input => ({
    type: 'scheduler.skip', runId: `skip-${minute}`, source: 'schedule', plannedExecution, reason: 'overlap',
    timestamp: new Date(FIRST + minute * 60_000).toISOString(),
  }))].map(input => createStatisticsEvent(input));
}

const some = <Value>(...values: Value[]) => fc.subarray(values, { minLength: 1, maxLength: 2 });
const three = (name: string) => some(`${name}-1`, `${name}-2`, `${name}-3`);
const FILTERS: { [Key in keyof Required<StatisticsFilters>]: fc.Arbitrary<unknown> } = {
  modelIds: three('ai'), flowIds: some('agent-1', 'agent-2', 'agent-3', STATISTICS_WITHOUT_AGENT), appIds: three('app'), personIds: three('person'), conversationIds: three('chat'),
  machineIds: some('this', `m_${'a'.repeat(26)}`), personaIds: three('persona'), activityIds: three('activity'), behaviorRevisionIds: three('behavior'),
  plannedExecutionIds: three('automation'), providerIds: three('service'), credentialIds: some(...KEYS), nodeIds: three('step'), toolIds: three('tool'),
  subflowIds: three('helper'), revisionIds: three('rev'), parentRunIds: three('parent'), sources: some('chat', 'schedule', 'subflow'),
  statuses: some('completed', 'error', 'capped', 'paused', 'skipped'), subflowModes: some('inline', 'detached'),
  cacheOutcomes: some('hit', 'miss', 'mixed', 'unknown'), contentCategories: some('json', 'text'),
};
const one = <Key extends keyof typeof FILTERS>(key: Key, name: string) => id(name).map((value): StatisticsFilters => ({ [key]: [value] }));
const single = fc.oneof(
  one('modelIds', 'ai'), FILTERS.flowIds.map(flowIds => ({ flowIds }) as StatisticsFilters), one('appIds', 'app'), one('personIds', 'person'), one('conversationIds', 'chat'),
  fc.constant<StatisticsFilters>({ machineIds: ['this'] }),
);
const several = fc.subarray(Object.keys(FILTERS) as Array<keyof typeof FILTERS>, { minLength: 1, maxLength: 3 })
  .chain(keys => fc.record(Object.fromEntries(keys.map(key => [key, FILTERS[key]])))) as fc.Arbitrary<StatisticsFilters>;

it('answers from months and from days exactly as from every single run', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-filtered-'));
  const previous = _setStatisticsDirForTests(undefined);
  const roomy = { blocks: 10, bsize: 1, bavail: 10 } as Awaited<ReturnType<typeof fs.statfs>>;
  const disk = jest.spyOn(fs, 'statfs').mockResolvedValue(roomy);
  let round = 0;
  const answers = async (range: StatisticsDateRange, questions: readonly StatisticsFilters[], timeZone?: string) => Promise.all(questions.map(async (asked) => {
    const request = { range, filters: asked, timeZone };
    return {
      all: { ...await aggregateStatistics(request), isPreparing: undefined },
      chats: await statisticsRanking({ ...request, dimension: 'chats' }),
      runs: await statisticsDetails({ ...request, kind: 'runs', limit: 3 }),
      tools: await statisticsDetails({ ...request, kind: 'tools' }),
    };
  }));
  try {
    await fc.assert(fc.asyncProperty(
      history, fc.array(fc.oneof(single, several), { minLength: 1, maxLength: 5 }), fc.constantFrom(...RANGES), fc.constantFrom(undefined, 'America/Bogota'),
      async (past, questions, range, timeZone) => {
        const folder = path.join(parent, `${round += 1}`);
        await fs.mkdir(folder);
        _setStatisticsDirForTests(folder);
        for (const [day, events] of Map.groupBy(eventsOf(past), event => event.timestamp.slice(0, 10))) {
          await fs.writeFile(path.join(folder, `${day}.jsonl`), `${events.map(event => JSON.stringify(event)).join('\n')}\n`);
        }
        await packStatistics();
        _clearStatisticsAggregateCacheForTests();
        const fromMonths = await answers(range, [...questions, {}], timeZone);
        await fs.rm(path.join(folder, 'months'), { recursive: true, maxRetries: 10, retryDelay: 100 });
        _clearStatisticsAggregateCacheForTests();
        const fromColumns = await answers(range, [...questions, {}], timeZone);
        expect(fromMonths).toEqual(fromColumns);
        await fs.rm(path.join(folder, 'columns'), { recursive: true, maxRetries: 10, retryDelay: 100 });
        _clearStatisticsAggregateCacheForTests();
        const everything = { sources: ['chat', 'schedule', 'subflow'] } satisfies StatisticsFilters;
        const fromRuns = await answers(range, [...questions, everything], timeZone);
        for (const { all, runs, tools } of [fromColumns.at(-1)!, fromRuns.at(-1)!]) for (const answer of [all, runs, tools]) answer.filters = {};
        expect(fromColumns).toEqual(fromRuns);
      },
    ), { numRuns: 50 });
  } finally {
    disk.mockRestore();
    _setStatisticsDirForTests(previous);
    await fs.rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
