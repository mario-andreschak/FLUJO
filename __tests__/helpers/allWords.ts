import { createTranslate } from '@/frontend/i18n/core';
import * as allLanguages from '@/frontend/i18n/messages';

/** What a page has loaded: in the tests of pages everything, on the server nothing, as in FLUJO. */
const isPage = typeof window !== 'undefined';
export const { translate, translatePlural } = isPage ? allLanguages : createTranslate(() => undefined);
export const wordOf: typeof allLanguages.wordOf = (locale, key) => (isPage ? allLanguages.wordOf(locale, key) : undefined);
const everything = {};
export const wordsOf = () => everything;
export const watchWords = () => () => {};
export const bringWords = () => {};
