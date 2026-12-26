/** A browser drops a whole rule with `:has()` inside `:has()`, and nobody is told. */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';

const src = path.join(__dirname, '..', '..', 'src');

/** What stands inside the brackets that begin at `from`. */
function inside(css: string, from: number): string {
  let depth = 0;
  for (let at = from; at < css.length; at += 1) {
    if (css[at] === '(') depth += 1;
    if (css[at] === ')') depth -= 1;
    if (depth === 0) return css.slice(from + 1, at);
  }
  return '';
}

it.each(globSync('**/*.css', { cwd: src }))('%s has no :has() inside :has()', (file) => {
  const css = readFileSync(path.join(src, file), 'utf8');
  const nested = [...css.matchAll(/:has(?=\()/g)].map(({ index }) => inside(css, index + 4)).filter((part) => part.includes(':has('));
  expect(nested).toEqual([]);
});
