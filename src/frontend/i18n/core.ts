import { getLocaleInfo, resolveLocale, type SupportedLocale } from './locales';
import type { PluralCategory, PluralTranslationKey, TranslationKey } from './messages';

export type TranslationValues = Record<string, string | number>;
export type Translator = (key: TranslationKey, values?: TranslationValues) => string;

const formatters = new Map<string, unknown>();

/**
 * Kept, because a page that makes thousands of them stops for a moment whenever the browser clears them away.
 * A formatter keeps the time zone it was made in, so a computer that is in another one now gets new ones.
 */
function formatterOf<Options, Formatter>(
  Kind: new (languageTag: string, options?: Options) => Formatter,
  locale: SupportedLocale,
  options?: Options,
  preferredLanguageTag?: string,
): Formatter {
  const languageTag = preferredLanguageTag ?? getLocaleInfo(locale).languageTag;
  const timeZone = new Date().getTimezoneOffset();
  const key = JSON.stringify([Kind.name, languageTag, timeZone, options]);
  const kept = formatters.get(key) as Formatter | undefined;
  if (kept) return kept;
  const made = new Kind(languageTag, options);
  formatters.set(key, made);
  return made;
}

/** Numbers that name something instead of counting it. */
const NAMES_IN_DIGITS: ReadonlySet<string> = new Set(['port', 'issue', 'code', 'status']);

function withValues(locale: SupportedLocale, template: string, values: TranslationValues = {}): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = values[name];
    if (value === undefined) return match;
    return typeof value === 'number' && !NAMES_IN_DIGITS.has(name) ? formatNumber(locale, value) : String(value);
  });
}

/** Over the words a page has loaded (`loadedWords`), or on the server over those of all languages (`messages`). */
export function createTranslate(wordOf: (locale: SupportedLocale, key: string) => string | undefined) {
  const translate = (locale: SupportedLocale, key: TranslationKey, values?: TranslationValues): string =>
    withValues(locale, wordOf(locale, key) ?? key, values);
  const translatePlural = (
    locale: SupportedLocale,
    key: PluralTranslationKey,
    count: number,
    values: TranslationValues = {},
  ): string => {
    const category = formatterOf(Intl.PluralRules, locale).select(count) as PluralCategory;
    const localizedKey = `${key}.${category}` as TranslationKey;
    const fallbackKey = `${key}.other` as TranslationKey;
    const resolvedKey = wordOf(locale, localizedKey) === undefined ? fallbackKey : localizedKey;
    return translate(locale, resolvedKey, { ...values, count });
  };
  return { translate, translatePlural };
}

export function formatNumber(
  locale: SupportedLocale,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return formatterOf(Intl.NumberFormat, locale, options).format(value);
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

/** The computer's regional order and clock, but only when it speaks the language shown by FLUJO. */
export function dateLanguageTag(locale: SupportedLocale, systemLanguages = browserLanguages()): string {
  const regional = systemLanguages.find(language => resolveLocale(language) === locale);
  return regional?.replace(/_/g, '-') ?? getLocaleInfo(locale).languageTag;
}

export function formatDate(
  locale: SupportedLocale,
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
  systemLanguages?: readonly string[],
): string {
  const date = value instanceof Date ? value : new Date(value);
  return formatterOf(Intl.DateTimeFormat, locale, options, dateLanguageTag(locale, systemLanguages)).format(date);
}

export interface HumanDateOptions {
  now?: Date | number | string;
  timeZone?: string;
  /** Several things happened within a minute, and the time tells them apart. */
  withSeconds?: boolean;
}

export interface NearTimeOptions extends HumanDateOptions {
  /** Beside a name in a narrow list: the clock for today and yesterday, then only the day. */
  isNarrow?: boolean;
}

function calendarParts(value: Date, timeZone?: string): { year: number; day: number } {
  const parts = formatterOf(Intl.DateTimeFormat, 'en', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone,
  }, 'en-CA').formatToParts(value);
  const numberOf = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value);
  const year = numberOf('year');
  const month = numberOf('month');
  const day = numberOf('day');
  return { year, day: Date.UTC(year, month - 1, day) / 86_400_000 };
}

function clockOptions(withSeconds: boolean): Intl.DateTimeFormatOptions {
  return { hour: 'numeric', minute: '2-digit', ...(withSeconds ? { second: '2-digit' as const } : {}) };
}

function humanDateOptions(value: Date, now: Date, timeZone?: string): Intl.DateTimeFormatOptions {
  const year = calendarParts(value, timeZone).year;
  return {
    day: 'numeric',
    month: 'short',
    ...(year === calendarParts(now, timeZone).year ? {} : { year: 'numeric' as const }),
    timeZone,
  };
}

/** A day in the one short form used throughout ordinary pages. */
export function formatDay(
  locale: SupportedLocale,
  value: Date | number | string,
  { now = new Date(), timeZone }: HumanDateOptions = {},
  systemLanguages?: readonly string[],
): string {
  const date = value instanceof Date ? value : new Date(value);
  const current = now instanceof Date ? now : new Date(now);
  return formatDate(locale, date, humanDateOptions(date, current, timeZone), systemLanguages);
}

/** A day and a time in the one long form used throughout ordinary pages. */
export function formatDayAndTime(
  locale: SupportedLocale,
  value: Date | number | string,
  { now = new Date(), timeZone, withSeconds = false }: HumanDateOptions = {},
  systemLanguages?: readonly string[],
): string {
  const date = value instanceof Date ? value : new Date(value);
  const current = now instanceof Date ? now : new Date(now);
  return formatDate(locale, date, {
    ...humanDateOptions(date, current, timeZone), ...clockOptions(withSeconds),
  }, systemLanguages);
}

/** A nearby time such as “yesterday, 09:44”; older times use the full day-and-time form. */
export function formatNearTime(
  locale: SupportedLocale,
  value: Date | number | string,
  { now = new Date(), timeZone, isNarrow = false, withSeconds = false }: NearTimeOptions = {},
  systemLanguages?: readonly string[],
): string {
  const date = value instanceof Date ? value : new Date(value);
  const current = now instanceof Date ? now : new Date(now);
  const days = calendarParts(date, timeZone).day - calendarParts(current, timeZone).day;
  const time = formatDate(locale, date, { ...clockOptions(withSeconds), timeZone }, systemLanguages);
  if (days === 0 || (isNarrow && days === -1)) return time;
  if (Math.abs(days) === 1) return `${formatRelative(locale, days, 'day')}, ${time}`;
  if (Math.abs(days) < 7) {
    const weekday = formatDate(locale, date, { weekday: 'short', timeZone }, systemLanguages);
    return isNarrow ? weekday : `${weekday}, ${time}`;
  }
  if (isNarrow) return formatDay(locale, date, { now: current, timeZone }, systemLanguages);
  return formatDayAndTime(locale, date, { now: current, timeZone, withSeconds }, systemLanguages);
}

export function formatRelative(
  locale: SupportedLocale,
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
): string {
  return formatterOf(Intl.RelativeTimeFormat, locale, { numeric: 'auto' } as const).format(value, unit);
}

export function formatList(
  locale: SupportedLocale,
  values: Iterable<string>,
  options?: Intl.ListFormatOptions,
): string {
  return formatterOf(Intl.ListFormat, locale, options).format(values);
}
