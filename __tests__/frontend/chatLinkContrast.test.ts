/**
 * Links and text in chat bubbles must stay readable (WCAG AA) in both modes.
 * Every bubble is pale: paper, a faint accent for the person's own messages,
 * and `info.light` for the rest. Links carry the surface color and are always
 * underlined, so they do not depend on color alone.
 */
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { LINK_COLOR_VAR, markdownLinkVars, surfaceLinkColor } from '@/frontend/components/shared/MarkdownLink';

// --- WCAG 2.1 relative luminance & contrast ratio --------------------------
function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Accepts #rgb / #rrggbb / rgb(...) / rgba(...) as produced by the palettes. */
function rgb(color: string): [number, number, number] {
  const value = color.trim();
  const fn = value.match(/^rgba?\(([^)]+)\)$/i);
  if (fn) {
    const parts = fn[1].split(',').map((p) => parseFloat(p));
    return [parts[0], parts[1], parts[2]];
  }
  let hex = value.replace('#', '');
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return [
    parseInt(hex.substring(0, 2), 16),
    parseInt(hex.substring(2, 4), 16),
    parseInt(hex.substring(4, 6), 16),
  ];
}

function luminance(color: string): number {
  const [r, g, b] = rgb(color);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe.each(['light', 'dark'] as const)('chat bubbles in %s mode', (mode) => {
  const theme = createAppTheme(mode);
  const { background, info, text } = theme.palette;

  it.each([
    ['the assistant bubble', background.paper],
    ['the page', background.default],
    ['the system bubble', info.light],
  ])('keeps links and text on %s readable', (_where, surface) => {
    expect(contrast(surfaceLinkColor(theme), surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(text.primary, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('publishes the readable color for the links inside', () => {
    expect(markdownLinkVars(theme)).toEqual({ [LINK_COLOR_VAR]: surfaceLinkColor(theme) });
  });
});
