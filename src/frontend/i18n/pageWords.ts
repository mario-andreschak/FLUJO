import type { Translator } from './core';
import { translate, wordOf } from './loadedWords';
import { DEFAULT_LOCALE, resolveLocale } from './locales';

export const pageLocale = () => resolveLocale(globalThis.document?.documentElement.lang) ?? DEFAULT_LOCALE;

export const pageHasWords = (key: string) => wordOf(pageLocale(), key) !== undefined;

/** Words made outside a component, in the language the page shows. */
export const pageWords: Translator = (key, values) => translate(pageLocale(), key, values);
