import { getLocaleInfo, type SupportedLocale } from './locales';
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

function withValues(template: string, values: TranslationValues = {}): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

/** Over the words a page has loaded (`loadedWords`), or on the server over those of all languages (`messages`). */
export function createTranslate(wordOf: (locale: SupportedLocale, key: string) => string | undefined) {
  const translate = (locale: SupportedLocale, key: TranslationKey, values?: TranslationValues): string =>
    withValues(wordOf(locale, key) ?? key, values);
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
    return translate(locale, resolvedKey, { ...values, count: formatNumber(locale, count) });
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
