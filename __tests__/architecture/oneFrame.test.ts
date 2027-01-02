import { globSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

const root = join(__dirname, '..', '..', 'src');
const styles = globSync('**/*.css', { cwd: root }).sort()
  .map(file => ({ file: file.split(sep).join('/'), text: readFileSync(join(root, file), 'utf8') }));

const ruleOf = (text: string, at: number) => text.slice(text.lastIndexOf('}', at) + 1, text.indexOf('{', text.lastIndexOf('}', at))).trim();

describe('one frame around every page', () => {
  it('counts with no bar above the page', () => {
    const counting = styles.filter(({ text }) => /--(?:app-bar|active-subnav|subnav)-height/.test(text));
    expect(counting.map(({ file }) => file)).toEqual([]);
  });

  it('lets nothing in a style sheet float over a page, but the views of apps that somebody put there', () => {
    const fixed = styles.flatMap(({ file, text }) =>
      [...text.matchAll(/position:\s*fixed/g)].map(({ index }) => `${file} ${ruleOf(text, index)}`));
    expect(fixed).toEqual([
      'app/globals.css .skip-link',
      expect.stringMatching(/^app\/living-watershed\.css [^{}]*\.living-watershed$/),
      expect.stringMatching(/^frontend\/appViews\/views\.module\.css [^{}]*\.standing\[data-fullscreen\]$/),
      expect.stringMatching(/^frontend\/appViews\/views\.module\.css [^{}]*\.window:not\(\[data-fullscreen\]\)$/),
    ]);
  });
});
