import type { SupportedLocale } from './locales';

export type MessageRow = readonly [string, string, string, string, string, string, string];

/** The place of each language in a row of messages. */
export const PLACE_IN_ROW: Record<SupportedLocale, number> = { en: 0, es: 1, de: 2, fr: 3, it: 4, pt: 5, 'zh-CN': 6 };
