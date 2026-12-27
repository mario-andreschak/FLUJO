import { allTimeZones, learnTimeZones, timeZoneName, timeZonesFor } from '@/frontend/utils/timeZones';
import type { SupportedLocale } from '@/frontend/i18n/locales';

const zones = allTimeZones();
/** The name this browser has for a zone. */
const ofNow = (timeZone: string) => new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;

it.each<[string, string, SupportedLocale]>([
  ['new york', 'America/New_York', 'en'],
  ['Sao Paulo', 'America/Sao_Paulo', 'en'],
  ['São Paulo', 'America/Sao_Paulo', 'pt'],
  ['CET', 'Europe/Berlin', 'en'],
  ['cest', 'Europe/Berlin', 'fr'],
  ['PST', 'America/Los_Angeles', 'de'],
  ['Germany', 'Europe/Berlin', 'de'],
  ['Deutschland', 'Europe/Berlin', 'de'],
  ['Mitteleuropäische', 'Europe/Berlin', 'de'],
  ['Alemania', 'Europe/Berlin', 'es'],
  ['utc', 'UTC', 'en'],
  ['München', 'Europe/Berlin', 'de'],
  ['munich', 'Europe/Berlin', 'en'],
  ['delhi', ofNow('Asia/Kolkata'), 'en'],
  ['st petersburg', 'Europe/Moscow', 'en'],
])('finds %s', (search, zone, locale) => {
  expect(timeZonesFor(search, zones, locale)).toContain(zone);
});

it('finds only what was asked for, and everything for nothing', () => {
  expect(timeZonesFor('berlin', zones, 'en')).toEqual(['Europe/Berlin']);
  expect(timeZonesFor('nowhere at all', zones, 'en')).toEqual([]);
  expect(timeZonesFor('', zones, 'en')).toEqual(zones);
});

it('knows the words of all zones before the first letter, and lets the page go on meanwhile', async () => {
  const formats = jest.spyOn(Intl, 'DateTimeFormat');
  const asksFor = (search: string) => {
    formats.mockClear();
    timeZonesFor(search, zones, 'it');
    return formats.mock.calls.length;
  };
  const turn = () => new Promise(resolve => { setTimeout(resolve); });
  const stop = learnTimeZones(zones, 'it');
  await turn();
  stop();
  expect(formats.mock.calls.length).toBeGreaterThan(0);
  expect(formats.mock.calls.length).toBeLessThan(zones.length);
  learnTimeZones(zones, 'it');
  let known: number;
  do {
    known = formats.mock.calls.length;
    await turn();
    await turn();
  } while (formats.mock.calls.length > known);
  expect(asksFor('b')).toBe(0);
  formats.mockRestore();
});

it('names a zone by its place and its country, in the language of the person', () => {
  expect(timeZoneName('Europe/Berlin', 'de')).toBe('Berlin, Deutschland');
  expect(timeZoneName('America/New_York', 'en')).toBe('New York, United States');
  expect(timeZoneName('Asia/Singapore', 'en')).toBe('Singapore');
});
