import type { SupportedLocale } from '@/frontend/i18n/locales';
import { messageRows, PLACE_IN_ROW, type TranslationKey } from '@/frontend/i18n/messages';

/** All texts of each language, by their key. */
export const catalogs = Object.fromEntries(Object.entries(PLACE_IN_ROW).map(([locale, place]) => [
  locale, Object.fromEntries(Object.entries(messageRows).map(([key, row]) => [key, row[place]])),
])) as Record<SupportedLocale, Record<TranslationKey, string>>;
