export declare const LOCALES: readonly ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh'];
export type Locale = typeof LOCALES[number];
export declare const DEFAULT_LOCALE: Locale;
export declare const isLocale: (value: unknown) => value is Locale;
/** The language of the voice for a language tag of the host, such as `zh-CN`. */
export declare function normalizeLocale(value: unknown): Locale;
