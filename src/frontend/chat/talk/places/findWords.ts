import escapeRegExp from 'lodash/escapeRegExp';
import sortBy from 'lodash/sortBy';
import { textIn } from '@/frontend/utils/textIn';
import type { ChatHit, MessagePage } from '@/shared/types/chatPage';
import { holdsWords, plainText, searchWords } from '@/shared/utils/searchWords';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { textOf } from '../messageContent';

/** Where any of these words stands in a text, as pairs of begin and end. */
export function placesOf(words: string, text: string): Array<[from: number, to: number]> {
  const longestFirst = sortBy(searchWords(words), word => -word.length).map(escapeRegExp);
  if (!longestFirst.length) return [];
  return [...plainText(text).matchAll(new RegExp(longestFirst.join('|'), 'g'))]
    .map(({ index, 0: found }) => [index, index + found.length]);
}

/** The words in what an element shows. */
export function rangesOf(words: string, element: Node): StaticRange[] {
  const { text, rangeOf } = textIn(element);
  return placesOf(words, text).map(([from, to]) => rangeOf(from, to));
}

const BEFORE = 40;
const AFTER = 160;

/** The words with some of the text around them, on one line. */
function excerptOf(words: string, text: string): string {
  const [first] = placesOf(words, text);
  const from = Math.max(0, (first?.[0] ?? 0) - BEFORE);
  const piece = text.slice(from, from + BEFORE + AFTER).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${piece}${from + BEFORE + AFTER < text.length ? '…' : ''}`;
}

/** Looks through the messages this page has. Newest first; without words the messages of the person. */
export function hitsIn(pages: readonly MessagePage[], words: string): ChatHit[] {
  const wanted = searchWords(words);
  return pages.flatMap(({ messages }) => messages)
    .filter(message => !message.depth && (wanted.length
      ? (message.role === 'user' || message.role === 'assistant') && holdsWords(textOf(message), wanted)
      : isFromPerson(message)))
    .map(message => ({
      messageId: message.id, role: message.role, at: message.timestamp, text: excerptOf(words, textOf(message)),
    }))
    .reverse();
}
