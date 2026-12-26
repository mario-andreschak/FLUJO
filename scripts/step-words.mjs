import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const CATALOG = /^src\/frontend\/i18n\/(?:catalogs\/|messages)/;
const SOURCE = /^(?:src|scripts|mcp-servers)\/.*\.[cm]?[jt]sx?$/;
const TEXT = /^[ \t]*(?:\{\s*)?['"][\w-]+(?:\.[\w-]+)+['"]\s*:\s*\[?\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/gm;

/** The English texts of a catalog: the first of each row. */
export const englishTexts = (source) => [...source.matchAll(TEXT)]
  .map(([, single, double]) => (single ?? double).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1'));

/** What stands for the {values} when a page shows `words` with this text, or undefined when it cannot. A page may show more around the words. */
export function valuesIn(text, words) {
  if (text.includes(words)) return [];
  const [first, ...parts] = text.split(/\{[^{}]*\}/);
  if (!parts.length || !words.startsWith(first)) return undefined;
  const values = [];
  let rest = words.slice(first.length);
  for (const part of parts) {
    const end = part ? rest.indexOf(part) : rest.length;
    if (end < 0) {
      const begun = Array.from(part, (_, length) => part.slice(0, length + 1)).findLast((begin) => rest.endsWith(begin)) ?? '';
      return [...values, rest.slice(0, rest.length - begun.length)];
    }
    values.push(rest.slice(0, end));
    rest = rest.slice(end + part.length);
  }
  return rest ? undefined : values;
}

/** What FLUJO can say: its texts in English, and everything its code, its scripts and their sample data spell out. */
export function readWhatFlujoSays(root) {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity }).split('\n')
    .filter((file) => SOURCE.test(file) && !/\.test\.\w+$/.test(file) && existsSync(path.join(root, file)));
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  return {
    texts: files.filter((file) => CATALOG.test(file)).flatMap((file) => englishTexts(read(file))),
    code: files.filter((file) => !CATALOG.test(file)).map(read).join('\n'),
  };
}

/**
 * Steps that look for words neither FLUJO nor an earlier step says. `isNotOneText` marks words that come from the data
 * a step works with, or from several texts beside each other.
 */
export function stepsWithOldWords(steps, { texts, code }) {
  const typed = steps.map(({ value }) => value).filter((value) => typeof value === 'string').join('\n');
  const isKnown = (words) => typed.includes(words) || code.includes(words) || texts.some((text) => text.includes(words));
  const isShort = (value) => /^[\d.,:]*$/.test(value);
  const canBeSaid = (words) => isKnown(words) || texts.some((text) => valuesIn(text, words)?.every((value) => value !== words && (isShort(value) || isKnown(value))));
  return steps.flatMap((step, index) => (step.isNotOneText ? [] : [step.name, step.label, step.text, step.within?.name])
    .filter((words) => typeof words === 'string' && !canBeSaid(words)).map((words) => ({ step: index + 1, words })));
}
