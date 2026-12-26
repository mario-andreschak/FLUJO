import { allTimeZones, timeZoneName, timeZonesFor } from '@/frontend/utils/timeZones';
import type { SupportedLocale } from '@/frontend/i18n/locales';

const zones = allTimeZones();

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
])('finds %s', (search, zone, locale) => {
  expect(timeZonesFor(search, zones, locale)).toContain(zone);
});

it('finds only what was asked for, and everything for nothing', () => {
  expect(timeZonesFor('berlin', zones, 'en')).toEqual(['Europe/Berlin']);
  expect(timeZonesFor('nowhere at all', zones, 'en')).toEqual([]);
  expect(timeZonesFor('', zones, 'en')).toEqual(zones);
});

it('names a zone by its place and its country, in the language of the person', () => {
  expect(timeZoneName('Europe/Berlin', 'de')).toBe('Berlin, Deutschland');
  expect(timeZoneName('America/New_York', 'en')).toBe('New York, United States');
  expect(timeZoneName('Asia/Singapore', 'en')).toBe('Singapore');
});
