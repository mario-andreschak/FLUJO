/** An amount per month: FLUJO tells the person once, and stops only automations, only when they wanted that. */
import { getSchedulerService } from '@/backend/services/scheduler';
import { appendStatisticsEvent, createStatisticsEvent, flushStatisticsEvents } from '@/backend/services/statistics';
import { _clearStatisticsAggregateCacheForTests } from '@/backend/services/statistics/aggregation';
import { lookAtMonthAmount, monthSpending, seeMonthAmount, setMonthAmount } from '@/backend/services/statistics/monthAmount';
import { useTemporaryDataDir } from '../../accounts/helpers';

const timeZone = 'Europe/Berlin';
let restore: () => Promise<void>;
beforeEach(async () => {
  // The last evening of November in Berlin is still November there, and December begins at 23:00 UTC.
  jest.useFakeTimers({ now: new Date('2026-11-30T20:00:00Z'), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'performance'] });
  _clearStatisticsAggregateCacheForTests();
  ({ restore } = await useTemporaryDataDir());
});
afterEach(async () => {
  await flushStatisticsEvents();
  await lookAtMonthAmount();
  jest.useRealTimers();
  await restore();
});

let count = 0;
async function costs(usd?: number) {
  count += 1;
  await appendStatisticsEvent(createStatisticsEvent({
    type: 'model.attempt', runId: `run-${count}`, model: { id: 'ai' }, provider: { id: 'openrouter' }, attempt: 1, outcome: 'completed', durationMs: 5,
    usage: { totalTokens: 10, ...(usd === undefined ? {} : { reportedCostUsd: usd }) },
  }));
  await lookAtMonthAmount();
}
const now = () => monthSpending(timeZone, true);

it('tells once a month that the amount is spent, and counts only what was reported', async () => {
  await setMonthAmount({ usd: 1, timeZone });
  await costs(0.4);
  await costs();
  expect(await now()).toEqual({ month: '2026-11', usd: 0.4, isForYou: true, amount: { usd: 1, timeZone } });
  await costs(0.7);
  expect(await now()).toMatchObject({ usd: 1.1, isNews: true });
  await seeMonthAmount();
  await costs(1);
  expect((await now()).isNews).toBeUndefined();
  expect(await getSchedulerService().isPaused()).toBe(false);

  jest.setSystemTime(new Date('2026-11-30T23:30:00Z'));
  expect(await now()).toMatchObject({ month: '2026-12', usd: 0 });
  await costs(2);
  expect((await now()).isNews).toBe(true);
});

it('says it at once when the new amount is already spent', async () => {
  await costs(3);
  await setMonthAmount({ usd: 2, timeZone });
  expect((await now()).isNews).toBe(true);
  await setMonthAmount({ usd: 5, timeZone });
  expect((await now()).isNews).toBeUndefined();
});

it('lets automations rest until the month is over when the person wants that, and not again after they let them go on', async () => {
  const scheduler = getSchedulerService();
  await setMonthAmount({ usd: 1, timeZone, pausesAutomations: true });
  await costs(1);
  expect([await scheduler.isPaused(), await scheduler.goesOnAt()]).toEqual([true, '2026-11-30T23:00:00.000Z']);
  await scheduler.setPaused(false);
  await costs(1);
  expect(await scheduler.isPaused()).toBe(false);
});

it.each([
  ['raised', { usd: 500, timeZone, pausesAutomations: true as const }],
  ['removed', undefined],
  ['kept without the pause', { usd: 1, timeZone }],
])('lets the automations go on when the amount is %s', async (_how, next) => {
  const scheduler = getSchedulerService();
  await setMonthAmount({ usd: 1, timeZone, pausesAutomations: true });
  await costs(1);
  await setMonthAmount({ usd: 0.5, timeZone, pausesAutomations: true });
  expect(await scheduler.goesOnAt()).toBe('2026-11-30T23:00:00.000Z');
  await setMonthAmount(next);
  expect(await scheduler.isPaused()).toBe(false);

  await scheduler.setPaused(true);
  await setMonthAmount(next);
  expect(await scheduler.isPaused()).toBe(true);
});

it('goes on by itself when the next month begins, but not with what a person paused', async () => {
  const scheduler = getSchedulerService();
  await setMonthAmount({ usd: 1, timeZone, pausesAutomations: true });
  await costs(1);
  jest.setSystemTime(new Date('2026-11-30T23:00:01Z'));
  expect(await scheduler.isPaused()).toBe(false);
  await scheduler.setPaused(true);
  await costs(1);
  expect([await scheduler.isPaused(), await scheduler.goesOnAt()]).toEqual([true, undefined]);
});
