import { wordSearch } from '@/frontend/utils/wordSearch';

export type Matcher = (text: string) => boolean;

const withoutAccents = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '');

/** Tells whether a text has every word of the query in it. Accents and the order of the words do not matter. */
export function matcherOf(query: string): Matcher {
  const matches = wordSearch(withoutAccents(query));
  return (text) => matches(withoutAccents(text));
}
