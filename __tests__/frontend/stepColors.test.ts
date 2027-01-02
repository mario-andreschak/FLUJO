import { themeColors } from '@/frontend/utils/paletteTokens';
import { stepColors } from '@/frontend/utils/stepColors';

const channels = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
const linear = (value: number) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const luminance = (hex: string) => channels(hex).map(linear).reduce((sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at], 0);
const contrast = (one: string, other: string) => {
  const [light, dark] = [luminance(one), luminance(other)].toSorted((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};
const distance = (one: string, other: string) => Math.hypot(...channels(one).map((value, at) => value - channels(other)[at]));

describe.each(['light', 'dark'] as const)('the colours of the steps in %s', mode => {
  const colors = stepColors[mode];
  const { page, raised, hover, selected, accent } = themeColors[mode];

  it('can be seen on everything they stand on', () => {
    for (const color of Object.values(colors)) {
      for (const surface of [page, raised, hover, selected]) expect(contrast(color, surface)).toBeGreaterThanOrEqual(3);
    }
  });

  it('tell the kinds apart, and only automations share one', () => {
    expect(colors.trigger).toBe(colors.signal);
    const { trigger: _shared, ...kinds } = colors;
    const all = Object.entries(kinds);
    const close = all.flatMap(([one, color], at) => all.slice(at + 1).filter(([, other]) => distance(color, other) < 0.2).map(([other]) => `${one} and ${other}`));
    expect(close).toEqual([]);
  });

  it('gives the AI the colour of FLUJO', () => expect(colors.process).toBe(accent));
});
