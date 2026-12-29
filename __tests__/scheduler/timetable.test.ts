import { startsBetween } from '@/backend/services/scheduler/triggers/schedule';
import type { ScheduleTriggerConfig } from '@/shared/types/plannedExecution';
import { clockOf, nextStarts } from '@/utils/shared/timetable';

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

it.each([
  ['0 1-24/2 * * *', '0 1-23/2 * * *'],
  ['5-60/20 9 * * *', '5-59/20 9 * * *'],
  ['1-60/20 0 9 * * *', '1-59/20 0 9 * * *'],
  ['0 9 1-32/2 * 0-8/3', '0 9 1-31/2 * 0-7/3'],
])('keeps the starts of %s, whose range ends after the last hour, minute, second or day', (saved, same) => {
  expect(starts(saved, {}, 20)).toEqual(starts(same, {}, 20));
});

it.each(['0 0-24/2 * * *', '0 1-24 * * *', '0 25-30/2 * * *', '0 1-23/0 * * *'])('has no starts for %s, which was never a pattern', (cron) => {
  expect(() => clockOf({ cron }, { paused: true })).toThrow();
});

it('counts a week from Monday to Sunday in the zone of the timetable, also over the change of the clocks', () => {
  expect(starts('30 23 * * 0', { everyWeeks: { count: 2, from: '2027-01-04' } }, 7).at(-1)).toBe('2027-04-04T21:30');
});

it.each([
  ['at even distances', '*/5 * * * *', 288, {}],
  ['at every minute with seconds', '0 * * * * *', 1440, {}],
  ['at a time of the day', '0 9 * * *', 1, {}],
  ['every other week', '0 9 * * *', 0, { everyWeeks: { count: 2, from: '2027-01-08' } }],
] as Array<[string, string, number, Partial<ScheduleTriggerConfig>]>)('counts the starts of a day %s', async (_name, cron, count, more) => {
  const missed = await startsBetween({ type: 'schedule', cron, timezone: 'UTC', ...more }, NEW_YEAR.getTime(), Date.parse('2027-01-02T00:00:00Z'));
  expect(missed?.count ?? 0).toBe(count);
});

it('keeps exact local times when clocks jump forward by an hour or half an hour', async () => {
  const berlin = await startsBetween(
    { type: 'schedule', cron: '0  */4 * * *', timezone: 'Europe/Berlin' },
    Date.parse('2026-03-28T22:30:00.000Z'),
    Date.parse('2026-03-29T07:30:00.000Z'),
  );
  expect(berlin).toEqual({ count: 3, from: '2026-03-28T23:00:00.000Z', to: '2026-03-29T06:00:00.000Z' });

  const lordHowe = await startsBetween(
    { type: 'schedule', cron: '*/20 * * * *', timezone: 'Australia/Lord_Howe' },
    Date.parse('2026-10-03T15:05:00.000Z'),
    Date.parse('2026-10-03T16:05:00.000Z'),
  );
  expect(lordHowe).toEqual({ count: 3, from: '2026-10-03T15:10:00.000Z', to: '2026-10-03T16:00:00.000Z' });
});
