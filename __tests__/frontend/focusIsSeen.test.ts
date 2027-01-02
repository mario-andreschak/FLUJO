/** @jest-environment node */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { globSync } from 'glob';
import { createAppTheme } from '@/frontend/utils/muiTheme';

const src = path.resolve(__dirname, '../../src');

/** Only the page puts the focus here, to read on from. Nobody presses or types anything there. */
const PLACES_TO_READ_FROM = /^(?:\.app-main:focus|\.panel:focus|\.whoTitle\.whoTitle|\.scroller|\.rows|\.list|\.standing\[data-fullscreen\])$/;

it('shows a ring around every field whose own ring is taken away', () => {
  const without = globSync('**/*.css', { cwd: src }).flatMap(file => {
    const css = readFileSync(path.join(src, file), 'utf8').replace(/\/\*[^]*?\*\//g, '');
    const taken = [...css.matchAll(/([^{}]+)\{[^{}]*\boutline:\s*(?:none|0)\b[^{}]*\}/g)]
      .map(([, selector]) => selector.trim()).filter(selector => !PLACES_TO_READ_FROM.test(selector));
    const hasRing = /:focus(?:-visible|-within)?[^{}]*\{[^{}]*(?:outline:\s*2px|border-left:\s*[23]px|background:\s*var\(--accent\))/.test(css);
    return hasRing ? [] : taken.map(selector => `${file}: ${selector}`);
  });
  expect(without).toEqual([]);
});

it.each(['light', 'dark'] as const)('shows a ring on every button and entry of the theme: %s', mode => {
  const { MuiButtonBase, MuiMenuItem } = createAppTheme(mode).components!;
  for (const component of [MuiButtonBase, MuiMenuItem]) {
    expect(component?.styleOverrides?.root).toMatchObject({ '&:focus-visible': { outline: expect.stringMatching(/^2px solid/) } });
  }
});
