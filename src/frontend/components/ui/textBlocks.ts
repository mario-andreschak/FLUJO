import { linkTargetsIn, targetsNamedIn, type LinkTargets } from './linkTargets';

/**
 * Code, lists and tables come in pieces that do not change any more, except the last one. They are of that kind from
 * their first lines on: a block that changes its kind while it is being written is read and drawn anew as a whole.
 */
export type TextBlock =
  | { kind: 'markdown'; text: string }
  | { kind: 'code'; language: string; pieces: string[] }
  /**
   * Every piece is a list of its own. An empty line between items puts the items of its piece into paragraphs,
   * not those of all pieces; both look the same. `start` is the first number of a numbered list.
   */
  | { kind: 'list'; start?: number; pieces: string[] }
  /** Every piece is a table of its own, with the same head. */
  | { kind: 'table'; pieces: string[] };

const FENCE = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})\s*([^\s`]*)/;
const FENCE_IN_LIST = /^\s*(?:(?:[-+*]|\d{1,9}[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/;
const CODE_BY_INDENTING = /^(?: {4}|\t)/;
const LIST_ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:\s|$)/;
const LINE_ACROSS = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_ROW = /^ {0,3}\|/;
const TABLE_HEAD_END = /^ {0,3}\|(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/;
/** Definitions of links and footnotes, and HTML that goes on over empty lines, matter for all of the text. */
const FOR_ALL = /^ {0,3}(?:\[[^\]]+\]:|<(?:script|pre|style|textarea|!|\?))/i;
/** A fence right behind it, without an empty line, may be a part of the HTML. */
const HTML = /^ {0,3}<\/?[a-z]/i;
/** The last piece is read again with every word that comes. */
const LINES_OF_A_PIECE = 20;

function endOf(fence: string, indent: string): RegExp {
  return new RegExp(`^${indent}${fence[0]}{${fence.length},}\\s*$`);
}

function piecesOf(lines: string[], canCutBefore: (line: string) => boolean = () => true): string[][] {
  const pieces: string[][] = [];
  for (const line of lines) {
    const last = pieces.at(-1);
    if (last && (last.length < LINES_OF_A_PIECE || !canCutBefore(line))) last.push(line);
    else pieces.push([line]);
  }
  return pieces;
}

function tableOf(lines: string[]): TextBlock | undefined {
  const [head, headEnd, ...rows] = lines.slice(0, lines.findLastIndex(line => line !== '') + 1);
  if (!rows.length || !TABLE_HEAD_END.test(headEnd) || ![head, ...rows].every(line => TABLE_ROW.test(line))) return undefined;
  return { kind: 'table', pieces: piecesOf(rows).map(piece => [head, headEnd, ...piece].join('\n')) };
}

/** Only when it is one list and nothing else: every line begins an item, or stands below the text of one. */
function listOf(lines: string[]): TextBlock | undefined {
  const [, indent, bullet, number, sign] = /^( {0,3})(?:([-+*])|(\d{1,9})([.)]))\s/.exec(lines[0]) ?? [];
  if (indent === undefined) return undefined;
  const item = new RegExp(`^${indent}${bullet ? `\\${bullet}` : `\\d{1,9}\\${sign}`}(?:\\s|$)`);
  const outside = new RegExp(`^ {0,${indent.length}}`);
  const isNumberBegun = !bullet && /^ {0,3}\d{1,9}$/.test(lines.at(-1)!);
  let textBegins = 0;
  for (const line of isNumberBegun ? lines.slice(0, -1) : lines) {
    const begin = item.exec(line);
    if (begin) textBegins = begin[0].length;
    if (LINE_ACROSS.test(line) || (!begin && line.trim() && line.search(/\S/) < textBegins)) return undefined;
  }
  return {
    kind: 'list',
    ...(bullet ? {} : { start: Number(number) }),
    pieces: piecesOf(lines, line => item.test(line)).map(piece => piece.map(line => line.replace(outside, '')).join('\n')),
  };
}

function blockOf(lines: string[]): TextBlock {
  return tableOf(lines) ?? listOf(lines) ?? { kind: 'markdown', text: lines.join('\n') };
}

function withTargets(block: TextBlock, targets: LinkTargets): TextBlock {
  const complete = (text: string) => {
    const named = targetsNamedIn(text, targets);
    return named ? `${text}\n\n${named}` : text;
  };
  if (block.kind === 'code') return block;
  return block.kind === 'markdown' ? { ...block, text: complete(block.text) } : { ...block, pieces: block.pieces.map(complete) };
}

/**
 * Cuts Markdown where one block ends and the next one begins. Every block read alone gives the same as all of the
 * text read at once. While a text is being written only its last block changes, so only that one is read again.
 * `targets`: where links of a part lead, when the rest of its text says that.
 */
export function blocksOf(text: string, targets?: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let lines: string[] = [];
  let hasList = false;
  let afterEmptyLine = false;
  let endOfCodeInList: RegExp | undefined;
  let code: { indent: string; end: RegExp; language: string; lines: string[] } | undefined;

  const closeMarkdown = () => {
    if (lines.length) blocks.push(blockOf(lines));
    lines = [];
    hasList = false;
    endOfCodeInList = undefined;
  };
  const closeCode = () => {
    if (code) blocks.push({ kind: 'code', language: code.language, pieces: piecesOf(code.lines).map(piece => `${piece.join('\n')}\n`) });
    code = undefined;
  };

  for (const line of text.split(/\r?\n/)) {
    if (code) {
      if (code.end.test(line)) closeCode();
      else code.lines.push(line.startsWith(code.indent) ? line.slice(code.indent.length) : line.trimStart());
      continue;
    }
    if (!line.trim()) {
      afterEmptyLine = true;
      if (lines.length) lines.push('');
      continue;
    }
    if (endOfCodeInList) {
      if (endOfCodeInList.test(line)) endOfCodeInList = undefined;
      lines.push(line);
      afterEmptyLine = false;
      continue;
    }
    const goesOn = CODE_BY_INDENTING.test(line) || hasList && (/^\s/.test(line) || LIST_ITEM.test(line));
    if (afterEmptyLine && !goesOn) closeMarkdown();
    afterEmptyLine = false;
    const fence = FENCE.exec(line);
    if ((FOR_ALL.test(line) && !(targets && linkTargetsIn(line).size)) || (fence && lines.some(before => HTML.test(before)))) return [{ kind: 'markdown', text }];
    if (fence && !(hasList && fence[1])) {
      closeMarkdown();
      code = { indent: fence[1], end: endOf(fence[2], ' {0,3}'), language: fence[3], lines: [] };
      continue;
    }
    hasList ||= LIST_ITEM.test(line);
    const fenceInList = hasList && FENCE_IN_LIST.exec(line);
    if (fenceInList) endOfCodeInList = endOf(fenceInList[1], '\\s*');
    lines.push(line);
  }
  if (code?.lines.at(-1) === '') code.lines.pop();
  closeCode();
  closeMarkdown();
  if (!targets) return blocks;
  const known = linkTargetsIn(targets);
  return blocks.map(block => withTargets(block, known));
}
