import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CATALOG = /^src\/frontend\/i18n\/(?:catalogs\/|messages)/;
const KEY = String.raw`[\w-]+(?:\.[\w-]+)+`;
const ENTRY = new RegExp(String.raw`^[ \t]*(?:\{\s*)?['"](${KEY})['"]\s*:`, 'gm');
const SOME_VALUE = '\u0000';

function asPattern(template) {
  const shape = template.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, SOME_VALUE);
  const startsWithWords = new RegExp(String.raw`^[\w-]+[\w.${SOME_VALUE}-]*$`);
  return startsWithWords.test(shape) && shape.includes('.')
    ? new RegExp(`^${shape.split(SOME_VALUE).map(part => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('.+')}$`)
    : undefined;
}

/** Texts of the catalogs whose name the code neither says nor can put together, by file. `files` maps paths to sources. */
export function unusedTexts(files) {
  const entries = [];
  let code = '';
  for (const [file, source] of files) {
    if (CATALOG.test(file)) for (const [, key] of source.matchAll(ENTRY)) entries.push({ file, key });
    code += `${CATALOG.test(file) ? source.replace(ENTRY, '') : source}\n`;
  }
  const said = new Set([...code.matchAll(new RegExp(String.raw`(['"\`])(${KEY})\1`, 'g'))].map(match => match[2]));
  const putTogether = [...new Set([...code.matchAll(/`([^`\n]*\$\{[^`\n]*)`/g)].map(match => match[1]))].map(asPattern).filter(Boolean);
  const isShown = key => said.has(key) || putTogether.some(pattern => pattern.test(key));
  return entries.filter(({ key }) => !isShown(key) && !isShown(key.replace(/\.(?:one|other)$/, '')));
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = execFileSync('git', ['ls-files', 'src'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity }).split('\n')
    .filter(file => /\.tsx?$/.test(file) && existsSync(path.join(root, file)))
    .map(file => [file, readFileSync(path.join(root, file), 'utf8')]);
  const unused = unusedTexts(files);
  for (const { file, key } of unused) console.error(`${file}: nothing shows '${key}'`);
  if (!unused.length) return console.log('Every text of the catalogs is shown somewhere.');
  console.error('\nDelete these texts in every language. One that is shown needs its whole name, or a template that starts with its words, in the code.');
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
