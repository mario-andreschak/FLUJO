import escapeRegExp from 'lodash/escapeRegExp';
import type { Mentions } from './state';

const markdownSigns = /[\\`*_[\]<>]/g;
const linkedName = /\[@((?:\\.|[^\]\\])+)\]\((\/[^)\s]+)\)/g;

/** The words for something inside FLUJO: a link that people, copies and every AI understand. */
export function wordsForAddress(name: string, address: string): string {
  return `[@${name.replace(markdownSigns, '\\$&')}](${address})`;
}

/** A name nothing else in this text has: two chats may be called the same. */
export function freeName(wanted: string, words: string, mentions: Mentions): string {
  const plain = wanted.replace(/[\s@]+/g, ' ').trim();
  for (let count = 1; ; count += 1) {
    const candidate = count === 1 ? plain : `${plain} (${count})`;
    if (mentions[candidate] === undefined || mentions[candidate] === words) return candidate;
  }
}

/** The text as it is sent: with the words for every name that stands in it. */
export function withWords(text: string, mentions: Mentions = {}): string {
  const names = Object.keys(mentions).filter(name => text.includes(`@${name}`));
  if (!names.length) return text;
  const longestFirst = names.sort((left, right) => right.length - left.length).map(escapeRegExp);
  const named = new RegExp(`(?<![\\p{L}\\p{N}_])@(${longestFirst.join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  return text.replace(named, (_, name: string) => mentions[name]);
}

/** The text as it stood in the box, from a text that was sent. */
export function withNames(text: string): { text: string; mentions: Mentions } {
  const mentions: Record<string, string> = {};
  const named = text.replace(linkedName, (words, escaped: string) => {
    const name = freeName(escaped.replace(/\\(.)/g, '$1'), words, mentions);
    mentions[name] = words;
    return `@${name}`;
  });
  return { text: named, mentions };
}
