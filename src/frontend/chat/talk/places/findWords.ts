import type { ChatHit, MessagePage } from '@/shared/types/chatPage';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { textOf } from '../messageContent';

/** Upper and lower case and accents make no difference. The text stays as long as it is. */
function plain(text: string): string {
  return text.replace(/[^\0-\x7f]/g, sign => {
    const bare = sign.normalize('NFD').replace(/\p{M}/gu, '');
    return bare.length === 1 ? bare : sign;
  }).toLowerCase();
}

/** Where these words stand in a text, as pairs of begin and end. */
export function placesOf(words: string, text: string): Array<[from: number, to: number]> {
  const wanted = plain(words.trim());
  if (!wanted) return [];
  const searched = plain(text);
  const places: Array<[number, number]> = [];
  for (let at = searched.indexOf(wanted); at >= 0; at = searched.indexOf(wanted, at + wanted.length)) {
    places.push([at, at + wanted.length]);
  }
  return places;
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
  return pages.flatMap(({ messages }) => messages)
    .filter(message => !message.depth && (words.trim()
      ? (message.role === 'user' || message.role === 'assistant') && placesOf(words, textOf(message)).length > 0
      : isFromPerson(message)))
    .map(message => ({
      messageId: message.id, role: message.role, at: message.timestamp, text: excerptOf(words, textOf(message)),
    }))
    .reverse();
}
