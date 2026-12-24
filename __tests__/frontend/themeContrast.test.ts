import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PaletteColor } from '@mui/material/styles';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { themeColors } from '@/frontend/utils/paletteTokens';

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : Math.pow((normalized + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const value = hex.replace('#', '');
  return (
    0.2126 * channel(parseInt(value.slice(0, 2), 16))
    + 0.7152 * channel(parseInt(value.slice(2, 4), 16))
    + 0.0722 * channel(parseInt(value.slice(4, 6), 16))
  );
}

function contrast(first: string, second: string): number {
  const light = Math.max(luminance(first), luminance(second));
  const dark = Math.min(luminance(first), luminance(second));
  return (light + 0.05) / (dark + 0.05);
}

const expected = {
  light: {
    page: '#ffffff',
    side: '#f7f7fa',
    raised: '#ffffff',
    sunken: '#f3f3f7',
    hover: '#ededf3',
    selected: '#e6e4f8',
    text: '#17181f',
    text2: '#5c6070',
    text3: '#6f7383',
    line: '#e4e5ec',
    strong: '#8b8fa0',
    accent: '#5546d8',
    accentText: '#4a3cc4',
    onAccent: '#ffffff',
    accentSoft: '#efedfd',
    wait: '#96500a',
    waitSoft: '#fdf3e3',
    waitLine: '#ecc88e',
    bad: '#b3213d',
    badSoft: '#fdeef0',
    good: '#17714a',
    goodSoft: '#e8f6ee',
    code: '#f6f6f9',
    shadow: '0 1px 2px rgba(20,22,40,.05), 0 6px 20px rgba(20,22,40,.06)',
  },
  dark: {
    page: '#12131a',
    side: '#0c0d12',
    raised: '#1a1c25',
    sunken: '#0c0d12',
    hover: '#20222d',
    selected: '#2a2748',
    text: '#eceef5',
    text2: '#a9adbc',
    text3: '#9095a6',
    line: '#282b37',
    strong: '#747a8c',
    accent: '#9a8dff',
    accentText: '#b3a9ff',
    onAccent: '#0d0b1e',
    accentSoft: '#221f3c',
    wait: '#f0b45c',
    waitSoft: '#2b2113',
    waitLine: '#6d5223',
    bad: '#ff8f9f',
    badSoft: '#2f161b',
    good: '#63d29b',
    goodSoft: '#12281e',
    code: '#0c0d12',
    shadow: '0 1px 2px rgba(0,0,0,.4), 0 8px 24px rgba(0,0,0,.35)',
  },
} as const;

describe('calm palette', () => {
  it.each(['light', 'dark'] as const)('matches every mock.css token in %s mode', (mode) => {
    expect(themeColors[mode]).toMatchObject(expected[mode]);
  });

  it.each(['light', 'dark'] as const)('keeps normal text readable on every normal surface in %s mode', (mode) => {
    const palette = themeColors[mode];
    const surfaces = [
      palette.page,
      palette.side,
      palette.raised,
      palette.sunken,
      palette.hover,
      palette.selected,
      palette.accentSoft,
      palette.code,
    ];
    for (const text of [palette.text, palette.text2]) {
      for (const surface of surfaces) {
        expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const surface of [palette.page, palette.raised]) {
      expect(contrast(palette.text3, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['light', 'dark'] as const)('keeps semantic words readable on their semantic surfaces in %s mode', (mode) => {
    const palette = themeColors[mode];
    expect(contrast(palette.wait, palette.waitSoft)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.bad, palette.badSoft)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.good, palette.goodSoft)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.onAccent, palette.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['light', 'dark'] as const)('keeps edges of fields and focus visible on every surface they stand on in %s mode', (mode) => {
    const palette = themeColors[mode];
    const theme = createAppTheme(mode);
    for (const surface of [palette.page, palette.raised, palette.side]) {
      expect(contrast(palette.strong, surface)).toBeGreaterThanOrEqual(3);
    }
    const field = theme.components!.MuiOutlinedInput!.styleOverrides!.root as { backgroundColor: string };
    expect(contrast(palette.strong, field.backgroundColor)).toBeGreaterThanOrEqual(3);
    for (const surface of [palette.page, palette.raised, palette.side, palette.sunken, palette.selected]) {
      expect(contrast(palette.accent, surface)).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(['light', 'dark'] as const)('keeps every filled colour of the theme readable in %s mode', (mode) => {
    const theme = createAppTheme(mode);
    for (const name of ['primary', 'secondary', 'error', 'warning', 'success', 'info'] as const) {
      const color: PaletteColor = theme.palette[name];
      expect(contrast(color.contrastText, color.main)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color.contrastText, color.dark)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives a small switch 44 px on a touch screen without squeezing its track', () => {
    const touch = '@media (pointer: coarse)';
    const small = (createAppTheme('light').components!.MuiSwitch!.styleOverrides as Record<string, Record<string, unknown>>).sizeSmall;
    const onTouch = small[touch] as { width: number; padding: string };
    const [, side] = onTouch.padding.split(' ').map(parseFloat);
    expect(onTouch.width).toBeGreaterThanOrEqual(44);
    expect(onTouch.width - 2 * side).toBe((small.width as number) - 2 * (small.padding as number));
  });

  it.each(['light', 'dark'] as const)('keeps the knob of a switch visible on its track in %s mode', (mode) => {
    const palette = themeColors[mode];
    const root = createAppTheme(mode).components!.MuiSwitch!.styleOverrides as Record<string, Record<string, unknown>>;
    const base = root.switchBase as { color: string; '&.Mui-checked': { color: string; '& + .MuiSwitch-track': { backgroundColor: string } } };
    const checked = base['&.Mui-checked'];
    expect(contrast(base.color, root.track.backgroundColor as string)).toBeGreaterThanOrEqual(3);
    expect(contrast(checked.color, checked['& + .MuiSwitch-track'].backgroundColor)).toBeGreaterThanOrEqual(3);
    for (const surface of [palette.page, palette.raised]) {
      expect(contrast(root.track.backgroundColor as string, surface)).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(['light', 'dark'] as const)('gives the stylesheet and the components the same values in %s mode', (mode) => {
    const css = readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');
    const block = css.split(mode === 'light' ? /^:root \{/m : /^:root\.dark-theme \{/m)[1].split('\n}')[0];
    const inCss = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
    const { shadow, ...colors } = expected[mode];
    for (const [name, value] of Object.entries(colors)) {
      const cssName = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`).replace(/(\d)$/, '-$1');
      expect([cssName, inCss[cssName]]).toEqual([cssName, value]);
    }
    expect(inCss['overlay-shadow']).toBe(shadow);
  });
});
