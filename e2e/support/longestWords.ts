import type { Page } from '@playwright/test';
import { messageRows } from '@/frontend/i18n/messages';

const FULL_WIDTH = /[\u2e80-\u9fff\uff00-\uffef]/;
const widthOf = (text: string) => [...text].reduce((width, letter) => width + (FULL_WIDTH.test(letter) ? 2 : 1), 0);

const longest = Object.fromEntries(Object.entries(messageRows).map(([key, texts]) => (
  [key, [...texts].sort((one, other) => widthOf(other) - widthOf(one))[0]]
)));

/** Each text of FLUJO comes in the language in which it is longest. */
export const showLongestWords = (page: Page) => page.route(/\/static\/words\/.*\.json/, route => route.fulfill({ json: longest }));
