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
    shadow: '0 1px 2px rgba(0,0,0,.22), 0 8px 24px rgba(0,0,0,.22)',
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
    expect(contrast(palette.text3, palette.page)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['light', 'dark'] as const)('keeps semantic words readable on their semantic surfaces in %s mode', (mode) => {
    const palette = themeColors[mode];
    expect(contrast(palette.wait, palette.waitSoft)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.bad, palette.badSoft)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.good, palette.goodSoft)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(palette.onAccent, palette.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['light', 'dark'] as const)('keeps field edges and focus visible against adjacent surfaces in %s mode', (mode) => {
    const palette = themeColors[mode];
    for (const surface of [palette.page, palette.raised]) {
      expect(contrast(palette.strong, surface)).toBeGreaterThanOrEqual(3);
    }
    for (const surface of [palette.page, palette.raised, palette.sunken]) {
      expect(contrast(palette.accent, surface)).toBeGreaterThanOrEqual(3);
    }
  });
});
