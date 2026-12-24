import escapeRegExp from 'lodash/escapeRegExp';
import sortBy from 'lodash/sortBy';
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

/** The words in what an element shows, also where a word is made of several pieces of text. */
export function rangesOf(words: string, element: Node): StaticRange[] {
  const pieces: Array<{ node: Node; from: number }> = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = '';
  while (walker.nextNode()) {
    pieces.push({ node: walker.currentNode, from: text.length });
    text += walker.currentNode.nodeValue ?? '';
  }
  let reached = 0;
  const pieceAt = (at: number) => {
    while (pieces[reached + 1]?.from <= at) reached += 1;
    return pieces[reached];
  };
  return placesOf(words, text).map(([from, to]) => {
    const first = pieceAt(from);
    const last = pieceAt(to - 1);
    return new StaticRange({
      startContainer: first.node, startOffset: from - first.from, endContainer: last.node, endOffset: to - last.from,
    });
  });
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
