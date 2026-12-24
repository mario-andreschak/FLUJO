import type { Mentions } from '../store';

/** What the person looks for while typing: a command at the start of the text, or a name at the cursor. */
export interface Search {
  sign: '/' | '@';
  /** Where the sign stands. */
  start: number;
  query: string;
}

const command = /^\/([\w-]*)$/;
const name = /(?:^|[\s([{"'„“«])@([^\n@]*)$/u;

function isWritten(query: string, mentions: Mentions): boolean {
  return Object.keys(mentions).some(known => query.startsWith(known) && !/^[\p{L}\p{N}_]/u.test(query.slice(known.length)));
}

export function searchAt(text: string, cursor: number, mentions: Mentions = {}): Search | undefined {
  const before = text.slice(0, cursor);
  const typed = command.exec(before);
  if (typed) return { sign: '/', start: 0, query: typed[1] };
  const named = name.exec(before);
  if (!named || isWritten(named[1], mentions)) return undefined;
  return { sign: '@', start: cursor - named[1].length - 1, query: named[1] };
}

export interface Written {
  text: string;
  cursor: number;
}

/** Puts words where the cursor or the selection is, with a space towards what stands around them. */
export function writeInto(text: string, start: number, end: number, words: string): Written {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const front = before && !/\s$/.test(before) ? ' ' : '';
  const back = after && !/^\s/.test(after) ? ' ' : '';
  const cursor = before.length + front.length + words.length;
  return { text: `${before}${front}${words}${back}${after}`, cursor };
}

/** Puts a chosen name or command in place of what was typed to find it. */
export function writeFound(text: string, search: Search, words: string): Written {
  const before = text.slice(0, search.start);
  const after = text.slice(search.start + 1 + search.query.length);
  const space = /^\s/.test(after) ? '' : ' ';
  return { text: `${before}${words}${space}${after}`, cursor: before.length + words.length + 1 };
}

/** A name nothing else in this text has: two chats may be called the same. */
export function freeName(wanted: string, words: string, mentions: Mentions): string {
  const plain = wanted.replace(/[\s@]+/g, ' ').trim();
  for (let count = 1; ; count += 1) {
    const candidate = count === 1 ? plain : `${plain} (${count})`;
    if (mentions[candidate] === undefined || mentions[candidate] === words) return candidate;
  }
}

/** Whether a text is higher than `rows` lines that hold `columns` characters each. */
export function isHigherThan(text: string, { rows, columns }: { rows: number; columns: number }): boolean {
  if (text.length > rows * columns) return true;
  let lines = 0;
  for (const line of text.split('\n')) {
    lines += Math.max(1, Math.ceil(line.length / columns));
    if (lines > rows) return true;
  }
  return false;
}

export interface TextPart {
  text: string;
  isMarked: boolean;
}

const workflowWord = /\bultracode\b/gi;

/** The parts of the text that mean more than their letters: names, and the word that turns workflows on. */
export function markedParts(text: string, mentions: Mentions = {}): TextPart[] {
  const marks: Array<[number, number]> = [];
  for (const known of Object.keys(mentions)) {
    for (let at = text.indexOf(`@${known}`); at >= 0; at = text.indexOf(`@${known}`, at + 1)) {
      marks.push([at, at + known.length + 1]);
    }
  }
  for (const found of text.matchAll(workflowWord)) marks.push([found.index, found.index + found[0].length]);
  const parts: TextPart[] = [];
  let reached = 0;
  for (const [start, end] of marks.sort((left, right) => left[0] - right[0] || right[1] - left[1])) {
    if (start < reached) continue;
    if (start > reached) parts.push({ text: text.slice(reached, start), isMarked: false });
    parts.push({ text: text.slice(start, end), isMarked: true });
    reached = end;
  }
  if (reached < text.length) parts.push({ text: text.slice(reached), isMarked: false });
  return parts;
}
