import { startsBetween } from '@/backend/services/scheduler/triggers/schedule';
import type { ScheduleTriggerConfig } from '@/shared/types/plannedExecution';
import { nextStarts } from '@/utils/shared/timetable';

const NEW_YEAR = new Date('2027-01-01T00:00:00Z');
const starts = (cron: string, more: Partial<ScheduleTriggerConfig> = {}, count = 3) =>
  nextStarts({ cron, timezone: 'Europe/Berlin', ...more }, count, NEW_YEAR).map(at => at.toISOString().slice(0, 16));

it.each([
  ['once', '2027-01-03T15:00:00', {}, ['2027-01-03T14:00']],
  ['on several days', '0 9 * * 1,4', {}, ['2027-01-04T08:00', '2027-01-07T08:00', '2027-01-11T08:00']],
  ['every other week', '0 9 * * 1', { everyWeeks: { count: 2, from: '2027-01-06' } }, ['2027-01-04T08:00', '2027-01-18T08:00', '2027-02-01T08:00']],
  ['on the last day of the month', '0 9 L * *', {}, ['2027-01-31T08:00', '2027-02-28T08:00', '2027-03-31T07:00']],
  ['on the first Monday', '0 9 * * 1#1', {}, ['2027-01-04T08:00', '2027-02-01T08:00', '2027-03-01T08:00']],
  ['on the last Friday', '0 9 * * 5#L', {}, ['2027-01-29T08:00', '2027-02-26T08:00', '2027-03-26T08:00']],
  ['once a year', '0 9 24 12 *', {}, ['2027-12-24T08:00', '2028-12-24T08:00', '2029-12-24T08:00']],
])('works out when something starts %s', (_name, cron, more, expected) => {
  expect(starts(cron, more)).toEqual(expected);
});

it('counts a week from Monday to Sunday in the zone of the timetable, also over the change of the clocks', () => {
  expect(starts('30 23 * * 0', { everyWeeks: { count: 2, from: '2027-01-04' } }, 7).at(-1)).toBe('2027-04-04T21:30');
});

it.each([
  ['at even distances', '*/5 * * * *', 288, {}],
  ['at a time of the day', '0 9 * * *', 1, {}],
  ['every other week', '0 9 * * *', 0, { everyWeeks: { count: 2, from: '2027-01-08' } }],
] as Array<[string, string, number, Partial<ScheduleTriggerConfig>]>)('counts the starts of a day %s', async (_name, cron, count, more) => {
  const missed = await startsBetween({ type: 'schedule', cron, timezone: 'UTC', ...more }, NEW_YEAR.getTime(), Date.parse('2027-01-02T00:00:00Z'));
  expect(missed?.count ?? 0).toBe(count);
});
