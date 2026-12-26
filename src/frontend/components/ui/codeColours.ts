import { textIn } from '@/frontend/utils/textIn';
import './codeColours.css';

const SLASHES = String.raw`\/\/.*|\/\*[^]*?(?:\*\/|(?![^]))`;
const HASH = String.raw`(?<![\w$])#.*`;
const TEXTS = String.raw`"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'`;
const WORDS = 'abstract and as assert async await break case catch class const continue def default defer del do elif else end enum '
  + 'except export extends false final finally fn for foreach from func function go if impl implements import in instanceof interface is '
  + 'lambda let loop match mod module mut namespace new nil None not null of or package pass private protected pub public raise readonly '
  + 'require return self static struct super switch then this throw throws trait true True False try type typeof undefined unless until '
  + 'use using val var void when where while with yield';
const SQL_WORDS = 'add all alter and as asc begin between by case commit create cross default delete desc distinct drop else end exists '
  + 'foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary '
  + 'references right rollback select set table then union unique update values view when where with';

interface Look { names: string; comment: string; texts: string; words: string; anyCase?: boolean }
const LOOKS: readonly Look[] = [
  { names: 'c cpp c++ cs csharp dart go golang java javascript js jsx kotlin kt mjs cjs php scala swift ts tsx typescript zig',
    comment: SLASHES, texts: `${TEXTS}|\`(?:\\\\[^]|[^\`\\\\])*\``, words: WORDS },
  // An apostrophe also names a lifetime there.
  { names: 'rs rust', comment: SLASHES, texts: String.raw`"(?:\\[^]|[^"\\])*"|'(?:\\.[^']*|[^'\\])'`, words: WORDS },
  { names: 'bash sh shell zsh fish powershell ps1 dockerfile docker makefile make perl py python r rb ruby elixir',
    comment: HASH, texts: String.raw`"""[^]*?(?:"""|(?![^]))|'''[^]*?(?:'''|(?![^]))|${TEXTS}`, words: WORDS },
  { names: 'conf ini toml yaml yml', comment: String.raw`${HASH}|^\s*;.*`, texts: TEXTS, words: 'false no null off on true yes' },
  { names: 'json json5 jsonc jsonl', comment: SLASHES, texts: TEXTS, words: 'false null true' },
  { names: 'sql psql mysql postgresql sqlite', comment: String.raw`--.*|\/\*[^]*?(?:\*\/|(?![^]))`, texts: TEXTS, words: SQL_WORDS, anyCase: true },
  { names: 'html svg vue xml', comment: '<!--[^]*?(?:-->|(?![^]))', texts: String.raw`(?<==)"[^"]*"|(?<==)'[^']*'`, words: '' },
  { names: 'css less scss', comment: String.raw`\/\*[^]*?(?:\*\/|(?![^]))`, texts: TEXTS, words: '' },
];

const KINDS = ['comment', 'text', 'word', 'number'] as const;
type Kind = typeof KINDS[number];

const patterns = new Map(LOOKS.flatMap(({ names, comment, texts, words, anyCase }) => {
  const pattern = new RegExp([
    `(?<comment>${comment})`,
    `(?<text>${texts})`,
    ...(words ? [String.raw`(?<word>(?<![\w$.-])(?:${words.replaceAll(' ', '|')})(?![\w$-]))`] : []),
    String.raw`(?<number>(?<![\w$.-])\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?(?:%|[a-z]{1,4})?(?![\w$-]))`,
  ].join('|'), anyCase ? 'gim' : 'gm');
  return names.split(' ').map((name): [string, RegExp] => [name, pattern]);
}));

/** What has a colour in this code. Nothing in a language that is not known. */
export function colouredIn(code: string, language: string): Array<{ kind: Kind; from: number; to: number }> {
  const pattern = patterns.get(language.toLowerCase());
  if (!pattern) return [];
  return [...code.matchAll(pattern)].map(({ 0: found, index, groups }) => (
    { kind: KINDS.find(kind => groups![kind] !== undefined)!, from: index, to: index + found.length }));
}

function coloursOf(kind: Kind): Highlight {
  const name = `code-${kind}`;
  const known = CSS.highlights.get(name) ?? new Highlight();
  CSS.highlights.set(name, known);
  return known;
}

/** Colours the code an element shows without changing the element. Returns how to take the colours away. */
export function colourCode(element: Element, language: string): () => void {
  if (!globalThis.CSS?.highlights) return () => undefined;
  const coloured: Array<[Highlight, StaticRange]> = [];
  const { text, rangeOf } = textIn(element);
  for (const { kind, from, to } of colouredIn(text, language)) {
    const colours = coloursOf(kind);
    const range = rangeOf(from, to);
    colours.add(range);
    coloured.push([colours, range]);
  }
  return () => coloured.forEach(([colours, range]) => colours.delete(range));
}
