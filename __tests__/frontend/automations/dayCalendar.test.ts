import { addCalendarDays, buildMonthGrid, calendarDayBounds, calendarDayKey, calendarDayOf, OFTEN, planOfDay, startsOfDay } from '@/frontend/components/automations/plan/dayCalendar';
import type { AutomationMapExecution, AutomationMapResponse } from '@/shared/types/waves/automationMap';

const DAY = new Date(2026, 11, 24, 12);

const planned = (executionId: string, more: Partial<AutomationMapExecution> = {}): AutomationMapExecution => ({
  executionId, name: executionId, flowId: 'flow', enabled: true, packageNames: [], trigger: { type: 'schedule', cron: '0 8 * * *' }, triggerKind: 'schedule',
  status: { armed: true, running: false }, lastRun: null, isRoot: true, waveIds: [], ...more,
} as AutomationMapExecution);

const mapOf = (executions: AutomationMapExecution[], relations: unknown[] = []) => ({
  paused: false, flows: [{ flow: { id: 'flow', name: 'Writer', nodes: [], edges: [] } }], executions, relations, waves: [],
}) as unknown as AutomationMapResponse;

const after = (producerExecutionId: string, consumerExecutionId: string) => ({ kind: 'completion', producerExecutionId, consumerExecutionId });
const agentStart = { trigger: { type: 'flow-event', source: { flowId: 'flow' } }, triggerKind: 'flow-event' } as Partial<AutomationMapExecution>;

it('lists the starts of a day by time, each on its own even at the same minute', () => {
  const { starts } = planOfDay(mapOf([planned('noon', { trigger: { type: 'schedule', cron: '0 12 * * *' } }), planned('b'), planned('a')]), DAY);
  expect(starts.map(({ name, at }) => [name, new Date(at).getHours()])).toEqual([['a', 8], ['b', 8], ['noon', 12]]);
  expect(new Set(starts.map(({ key }) => key)).size).toBe(3);
});

it('says once what starts many times a day, without counting every start', () => {
  const { startAt, endAt } = calendarDayBounds(DAY);
  expect(startsOfDay('0 * * * *', undefined, startAt, endAt)).toHaveLength(OFTEN);
  expect(startsOfDay('* * * * * *', undefined, startAt, endAt)).toBe('often');
  expect(planOfDay(mapOf([planned('a', { trigger: { type: 'schedule', cron: '*/5 * * * *' } })]), DAY)).toMatchObject({ starts: [], often: [{ name: 'a' }] });
});

it('keeps apart what waits for something, says who starts it and never leaves one out', () => {
  const plan = planOfDay(mapOf([planned('mail', { trigger: { type: 'webhook' } }), planned('morning'), planned('then', agentStart), planned('last', agentStart)], [after('morning', 'then'), after('then', 'last'), after('last', 'morning')]), DAY);
  expect(plan.waiting.map(({ name }) => name)).toEqual(['last', 'mail', 'then']);
  expect(plan.starts[0]).toMatchObject({ name: 'morning', agent: 'Writer', after: ['then', 'last'] });
});

it('tells apart starting and only looking, and uses the schedule of an older automation', () => {
  const plan = planOfDay(mapOf([planned('looks', { trigger: { type: 'mcp-poll', serverName: 's', toolName: 't' }, schedule: { cron: '0 7 * * *' } as AutomationMapExecution['schedule'] })]), DAY);
  expect(plan.starts).toMatchObject([{ name: 'looks', onlyLooks: true }]);
});

it('goes by the clock of the computer FLUJO runs on when an automation names none', () => {
  const at = (timezone?: string) => planOfDay({ ...mapOf([planned('a', { timezone })]), timezone: 'Asia/Tokyo' }, DAY).starts[0].at;
  expect(new Date(at()).getUTCHours()).toBe(23);
  expect(new Date(at('UTC')).getUTCHours()).toBe(8);
});

it('shows only the chosen packages, and a wrong pattern breaks nothing', () => {
  const data = mapOf([planned('a', { packageNames: ['news'] }), planned('b'), planned('broken', { trigger: { type: 'schedule', cron: 'nonsense' } })]);
  expect(planOfDay(data, DAY, packages => packages.includes('news')).starts.map(({ name }) => name)).toEqual(['a']);
  expect(planOfDay(data, DAY).starts.map(({ name }) => name)).toEqual(['a', 'b']);
});

it('goes from day to day by the calendar and builds whole weeks', () => {
  expect(calendarDayKey(addCalendarDays(DAY, 8))).toBe('2027-01-01');
  expect(calendarDayKey(calendarDayOf('2028-02-29')!)).toBe('2028-02-29');
  expect(calendarDayOf(undefined)).toBeUndefined();
  expect(calendarDayOf('soon')).toBeUndefined();
  const month = buildMonthGrid(DAY);
  expect(month).toHaveLength(42);
  expect(month[0].date.getDay()).toBe(0);
  expect(month.filter(({ inMonth }) => inMonth)).toHaveLength(31);
});
