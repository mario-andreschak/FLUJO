import { createTranslate } from '@/frontend/i18n/core';
import * as allLanguages from '@/frontend/i18n/messages';

/** What a page has loaded: in the tests of pages everything, on the server nothing, as in FLUJO. */
export const { translate, translatePlural } = typeof window === 'undefined' ? createTranslate(() => undefined) : allLanguages;
const everything = {};
export const wordsOf = () => everything;
export const watchWords = () => () => {};
export const bringWords = () => {};
