export type TextBlock =
  | { kind: 'markdown'; text: string }
  /** The lines of a code block, in pieces that do not change any more, except the last one. */
  | { kind: 'code'; pieces: string[] };

const FENCE = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_IN_LIST = /^\s*(?:(?:[-+*]|\d{1,9}[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/;
const CODE_BY_INDENTING = /^(?: {4}|\t)/;
const LIST_ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:\s|$)/;
/** Definitions of links and footnotes, and HTML that goes on over empty lines, matter for all of the text. */
const FOR_ALL = /^ {0,3}(?:\[[^\]]+\]:|<(?:script|pre|style|textarea|!|\?))/i;
/** A fence right behind it, without an empty line, may be a part of the HTML. */
const HTML = /^ {0,3}<\/?[a-z]/i;
const LINES_OF_A_PIECE = 100;

function endOf(fence: string, indent: string): RegExp {
  return new RegExp(`^${indent}${fence[0]}{${fence.length},}\\s*$`);
}

function piecesOf(lines: string[]): string[] {
  const pieces: string[] = [];
  for (let at = 0; at < lines.length; at += LINES_OF_A_PIECE) {
    pieces.push(`${lines.slice(at, at + LINES_OF_A_PIECE).join('\n')}\n`);
  }
  return pieces;
}

/**
 * Cuts Markdown where one block ends and the next one begins. Every block read alone gives the same as all of the
 * text read at once. While a text is being written only its last block changes, so only that one is read again.
 */
export function blocksOf(text: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let lines: string[] = [];
  let hasList = false;
  let afterEmptyLine = false;
  let endOfCodeInList: RegExp | undefined;
  let code: { indent: string; end: RegExp; lines: string[] } | undefined;

  const closeMarkdown = () => {
    if (lines.length) blocks.push({ kind: 'markdown', text: lines.join('\n') });
    lines = [];
    hasList = false;
    endOfCodeInList = undefined;
  };
  const closeCode = () => {
    if (code) blocks.push({ kind: 'code', pieces: piecesOf(code.lines) });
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
    if (FOR_ALL.test(line) || (fence && lines.some(before => HTML.test(before)))) return [{ kind: 'markdown', text }];
    if (fence && !(hasList && fence[1])) {
      closeMarkdown();
      code = { indent: fence[1], end: endOf(fence[2], ' {0,3}'), lines: [] };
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
  return blocks;
}
