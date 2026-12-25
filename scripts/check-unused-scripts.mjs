import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEXT = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|sh|ps1|py|html|toml)$|(?:^|\/)Dockerfile/;
const TEST = /\.test\.[cm]?[jt]s$/;
const stemOf = file => path.posix.basename(file).replace(/(?:\.test|\.d)?\.[^.]+$/, '');

/** Names of files in a source: with their ending, or without it at the end of an import. */
const namedIn = source => new Set([...source.matchAll(/[\w-][\w.-]*\.[a-z]\w*|(?<=\/)[\w-]+(?=['"`])/g)].map(([name]) => name));

/** Scripts that no command, workflow, document or other script leads to. Their own test does not count. `files` maps paths to sources. */
export function unusedScripts(files) {
  const scripts = [...files.keys()].filter(file => file.startsWith('scripts/') && !TEST.test(file) && !/\.d\.[cm]?ts$/.test(file));
  const byName = Map.groupBy(scripts.flatMap(file => [[path.posix.basename(file), file], [stemOf(file), file]]), ([name]) => name);
  const reached = new Set();
  const open = [...files.keys()].filter(file => !scripts.includes(file));
  for (let file = open.pop(); file; file = open.pop()) {
    for (const name of namedIn(files.get(file))) {
      for (const [, script] of byName.get(name) ?? []) {
        if (reached.has(script) || (TEST.test(file) && stemOf(file) === stemOf(script))) continue;
        reached.add(script);
        open.push(script);
      }
    }
  }
  return scripts.filter(script => !reached.has(script));
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = new Map(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity }).split('\n')
    .filter(file => TEXT.test(file) && existsSync(path.join(root, file)))
    .map(file => [file, readFileSync(path.join(root, file), 'utf8')]));
  const unused = unusedScripts(files);
  for (const file of unused) console.error(`${file}: nothing leads to it`);
  if (!unused.length) return console.log('Every script is used or described somewhere.');
  console.error('\nDelete a script that did its work. Name one that people start by hand where they look for it: in package.json or in the guide it belongs to.');
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
