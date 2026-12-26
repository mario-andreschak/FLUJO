import type { SupportedLocale } from '@/frontend/i18n/locales';
import { ownTimeZone } from '@/utils/shared/timeZone';
import { CITIES } from './timeZoneCities';

const LETTERS = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ');

type Country = { code: string; name: string };
/** Newer browsers answer with a method, older ones with a list. */
type LocaleWithZones = Intl.Locale & { getTimeZones?: () => string[]; timeZones?: string[] };

const countries = new Map<SupportedLocale, Map<string, Country>>();
const words = new Map<string, string>();

/** The countries of all time zones, in this language. */
function countriesIn(locale: SupportedLocale): Map<string, Country> {
  const known = countries.get(locale);
  if (known) return known;
  const found = new Map<string, Country>();
  const names = new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' });
  for (const code of LETTERS.flatMap(first => LETTERS.map(second => first + second))) {
    const name = names.of(code);
    if (!name) continue;
    const region = new Intl.Locale('und', { region: code }) as LocaleWithZones;
    for (const zone of region.getTimeZones?.() ?? region.timeZones ?? []) found.set(zone, { code, name });
  }
  countries.set(locale, found);
  return found;
}

/** "São Paulo" is found as "sao paulo", "sao_paulo" and "Sao Paulo". */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll(/[_/,.-]/g, ' ').toLowerCase();

const partOf = (locale: string, timeZone: string, timeZoneName: Intl.DateTimeFormatOptions['timeZoneName']) => {
  const format = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName });
  return (at: Date) => format.formatToParts(at).find(({ type }) => type === 'timeZoneName')?.value ?? '';
};

/** Everything a person may call a time zone: its place, the large cities in it, its country, "Central European Time" and "CET". */
function wordsOf(zone: string, locale: SupportedLocale): string {
  const key = `${locale} ${zone}`;
  const known = words.get(key);
  if (known !== undefined) return known;
  const { code = 'GB', name = '' } = countriesIn(locale).get(zone) ?? {};
  const year = new Date().getFullYear();
  const [winter, summer] = [new Date(year, 0, 1), new Date(year, 6, 1)];
  const shorts = [`en-${code}`, 'en-GB'].flatMap(place => {
    const short = partOf(place, zone, 'short');
    return [short(winter), short(summer)];
  });
  const all = plain([zone, CITIES.get(zone) ?? '', name, countriesIn('en').get(zone)?.name ?? '', partOf(locale, zone, 'longGeneric')(winter), partOf('en', zone, 'longGeneric')(winter), ...shorts].join(' '));
  words.set(key, all);
  return all;
}

export const allTimeZones = (): string[] => [...new Set([ownTimeZone(), ...Intl.supportedValuesOf('timeZone'), 'UTC'])];

/** How long a page may stand still at once without a person noticing. */
const TURN_MS = 8;

/** Gets to know the words of all zones a few at a time, so that the first letter of a search has them. Answers how to stop. */
export function learnTimeZones(zones: readonly string[], locale: SupportedLocale): () => void {
  let next = 0;
  let turn = setTimeout(function learn() {
    const end = performance.now() + TURN_MS;
    do wordsOf(zones[next++], locale); while (next < zones.length && performance.now() < end);
    if (next < zones.length) turn = setTimeout(learn);
  });
  return () => clearTimeout(turn);
}

export function timeZonesFor(search: string, zones: readonly string[], locale: SupportedLocale): string[] {
  const asked = plain(search).split(' ').filter(Boolean);
  return zones.filter(zone => {
    const known = ` ${wordsOf(zone, locale)}`;
    return asked.every(word => known.includes(` ${word}`));
  });
}

/** "Berlin, Germany" */
export function timeZoneName(zone: string, locale: SupportedLocale): string {
  const place = zone.split('/').at(-1)!.replaceAll('_', ' ');
  const country = countriesIn(locale).get(zone)?.name;
  return country && country !== place ? `${place}, ${country}` : place;
}
