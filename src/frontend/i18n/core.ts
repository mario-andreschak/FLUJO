import {
  messageRows,
  PLACE_IN_ROW,
  type PluralCategory,
  type PluralTranslationKey,
  type TranslationKey,
} from './messages';
import { DEFAULT_LOCALE, getLocaleInfo, type SupportedLocale } from './locales';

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
): Formatter {
  const { languageTag } = getLocaleInfo(locale);
  const timeZone = new Date().getTimezoneOffset();
  const key = JSON.stringify([Kind.name, languageTag, timeZone, options]);
  const kept = formatters.get(key) as Formatter | undefined;
  if (kept) return kept;
  const made = new Kind(languageTag, options);
  formatters.set(key, made);
  return made;
}

export function translate(
  locale: SupportedLocale,
  key: TranslationKey,
  values: TranslationValues = {},
): string {
  const row: readonly string[] | undefined = messageRows[key];
  const template = row?.[PLACE_IN_ROW[locale]] ?? row?.[PLACE_IN_ROW[DEFAULT_LOCALE]] ?? key;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

export function translatePlural(
  locale: SupportedLocale,
  key: PluralTranslationKey,
  count: number,
  values: TranslationValues = {},
): string {
  const category = formatterOf(Intl.PluralRules, locale).select(count) as PluralCategory;
  const localizedKey = `${key}.${category}` as TranslationKey;
  const fallbackKey = `${key}.other` as TranslationKey;
  const resolvedKey = localizedKey in messageRows ? localizedKey : fallbackKey;
  return translate(locale, resolvedKey, { ...values, count: formatNumber(locale, count) });
}

export function formatNumber(
  locale: SupportedLocale,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return formatterOf(Intl.NumberFormat, locale, options).format(value);
}

export function formatDate(
  locale: SupportedLocale,
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value);
  return formatterOf(Intl.DateTimeFormat, locale, options).format(date);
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
