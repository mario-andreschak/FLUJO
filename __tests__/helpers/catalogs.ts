import { SUPPORTED_LOCALES, type SupportedLocale } from '@/frontend/i18n/locales';
import { wordsIn, type TranslationKey } from '@/frontend/i18n/messages';

/** All texts of each language, by their key. */
export const catalogs = Object.fromEntries(SUPPORTED_LOCALES.map(({ code }) => [code, wordsIn(code)])) as Record<SupportedLocale, Record<TranslationKey, string>>;
