export const LOCALES = ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh'] as const;
export type Locale = typeof LOCALES[number];
export const DEFAULT_LOCALE: Locale = 'en';
export const isLocale = (value: unknown): value is Locale => LOCALES.some(locale => locale === value);
/** The language of the voice for a language tag of the host, such as `zh-CN`. */
export function normalizeLocale(value: unknown): Locale {
  const language = typeof value === 'string' ? value.toLowerCase().split('-')[0] : undefined;
  return isLocale(language) ? language : DEFAULT_LOCALE;
}
