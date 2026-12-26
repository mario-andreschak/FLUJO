import sortedIndexBy from 'lodash/sortedIndexBy';

/** A part of a text that is read and drawn by itself. */
export interface TextSection {
  text: string;
  /** About how many lines it takes. */
  lines: number;
  /** It begins in the middle of the code the section before it ends with. */
  isInCode: boolean;
  /** It ends in the middle of this code. */
  wholeCode?: string;
}

/** Reading and drawing this much is not felt. */
const LETTERS = 4_000;
const LETTERS_IN_A_LINE = 90;

const FENCE = /^ {0,3}(`{3,}|~{3,}).*$/gm;
/** What a link of the text can name anywhere in it. */
const LINK_TARGET = /^ {0,3}\[[^\]^][^\]\n]*\]:[ \t]*\S.*$/gm;
/** A block begins behind the empty line, whatever stands before it. */
const NEW_BLOCK = /\n[ \t]*\r?\n(?=[^\s\d*+-])/g;
const NEXT_ITEM = /\n(?=(?:[-+*]|\d{1,9}[.)]) )/g;
const TABLE_ROW = /^ {0,3}\|/;
const TABLE_HEAD_END = /^[\s|:-]*-[\s|:-]*$/;

/** `text` begins behind the line that opens the code and ends before the one that closes it. */
interface Code { from: number; to: number; text: { from: number; to: number }; opens: string; closes: string }

function codesIn(text: string): Code[] {
  const codes: Code[] = [];
  let open: Code | undefined;
  for (const { 0: line, 1: marks, index } of text.matchAll(FENCE)) {
    const to = index + line.length + 1;
    if (!open) {
      if (marks[0] === '`' && line.slice(line.indexOf(marks) + marks.length).includes('`')) continue;
      open = { from: index, to: text.length, text: { from: to, to: text.length }, opens: `${line.trimEnd()}\n`, closes: marks };
      codes.push(open);
    } else if (marks.startsWith(open.closes) && line.trim() === marks) {
      open.to = to;
      open.text.to = index;
      open = undefined;
    }
  }
  return codes;
}

/** Between two items, lines or words, and never inside of a letter. */
function cutInBlock(text: string, soonest: number, latest: number): number {
  for (const between of [NEXT_ITEM, /\n/g, / /g]) {
    const last = [...text.slice(soonest, latest).matchAll(between)].at(-1);
    if (last) return soonest + last.index + 1;
  }
  return text.codePointAt(latest - 1)! > 0xffff ? latest - 1 : latest;
}

/** The head of the table a section ends in, when its rows go on behind it. */
function tableHead(section: string, next: string): string {
  if (!TABLE_ROW.test(next)) return '';
  const lines = section.trimEnd().split('\n');
  const begin = lines.findLastIndex(line => !TABLE_ROW.test(line)) + 1;
  return TABLE_HEAD_END.test(lines[begin + 1] ?? '') ? `${lines[begin]}\n${lines[begin + 1]}\n` : '';
}

/**
 * Cuts a text of any length without reading it as Markdown: where a new block begins, or inside of a block that is
 * longer than a section. While a text grows only its last section changes.
 */
export function sectionsOf(text: string): TextSection[] {
  const isLong = text.length > 2 * LETTERS;
  const codes = isLong ? codesIn(text) : [];
  const targets = isLong && text.includes(']:') ? text.match(LINK_TARGET)?.join('\n') : undefined;
  const sections: TextSection[] = [];
  let from = 0;
  let begins = '';
  let isInCode = false;
  const codeAt = (at: number): Code | undefined => {
    const code = codes[sortedIndexBy<Pick<Code, 'from'>>(codes, { from: at }, 'from') - 1];
    return code && at < code.to ? code : undefined;
  };
  const add = (to: number, ends = '', wholeCode?: string) => {
    const section = begins + text.slice(from, to) + ends;
    sections.push({
      text: targets && section.includes('[') ? `${section}\n\n${targets}` : section,
      lines: Math.max(section.split('\n').length, Math.ceil(section.length / LETTERS_IN_A_LINE)),
      isInCode,
      wholeCode,
    });
    return section;
  };

  while (text.length - from > 2 * LETTERS) {
    const latest = from + 2 * LETTERS;
    let cut: number | undefined;
    NEW_BLOCK.lastIndex = from + LETTERS;
    for (let found = NEW_BLOCK.exec(text); cut === undefined && found && found.index < latest; found = NEW_BLOCK.exec(text)) {
      const block = found.index + found[0].length;
      if (!codeAt(block)) cut = block;
    }
    const isBetween = cut !== undefined;
    cut ??= cutInBlock(text, from + LETTERS, latest);
    let code = codeAt(cut);
    if (code && (cut >= code.text.to || (cut <= code.text.from && code.from > from))) {
      cut = cut >= code.text.to ? code.to : code.from;
      code = undefined;
    }
    const section = add(cut, code && `\n${code.closes}`, code && text.slice(code.text.from, code.text.to));
    begins = code?.opens ?? (isBetween ? '' : tableHead(section, text.slice(cut, cut + 4)));
    isInCode = code !== undefined;
    from = cut;
  }
  add(text.length);
  return sections;
}
