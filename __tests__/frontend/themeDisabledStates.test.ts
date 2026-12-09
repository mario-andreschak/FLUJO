import type { Theme } from '@mui/material/styles';
import { getThemeOptions } from '@/frontend/utils/muiTheme';

// #1650: a theme rule aimed at one kind of control (`&.MuiButton-contained...`)
// outranks MUI's own `&.Mui-disabled` greying, so a switched-off button kept
// its purple fill, white text and shadow and looked clickable.

type Style = Record<string, unknown>;

const PRESETS = [['modern', 'light'], ['modern', 'dark'], ['legacy', 'light'], ['legacy', 'dark']] as const;
const COLOUR_PROPERTIES = ['color', 'backgroundColor', 'backgroundImage', 'boxShadow', 'borderColor'] as const;

const isStyle = (value: unknown): value is Style => !!value && typeof value === 'object' && !Array.isArray(value);

function resolvedOverrides(theme: Theme): Array<[string, Style]> {
  return Object.entries(theme.components ?? {}).flatMap(([component, config]) => {
    const overrides = (config as { styleOverrides?: Record<string, unknown> }).styleOverrides ?? {};
    return Object.entries(overrides).flatMap(([slot, style]) => {
      const resolved = typeof style === 'function' ? style({ theme, ownerState: {} }) : style;
      return isStyle(resolved) ? [[`${component}.${slot}`, resolved] as [string, Style]] : [];
    });
  });
}

/** Nested rules aimed at a kind of control, like `&.MuiButton-contained.MuiButton-colorPrimary` (not state classes like `&.Mui-selected`). */
function controlKindRules(path: string, style: Style): Array<[string, Style]> {
  return Object.entries(style).flatMap(([selector, value]) => {
    if (!isStyle(value)) return [];
    const nested = controlKindRules(`${path} ${selector}`, value);
    return /^&\.Mui[A-Z]/.test(selector) ? [[`${path} ${selector}`, value] as [string, Style], ...nested] : nested;
  });
}

function disabledButtonStyle(theme: Theme) {
  const [, root] = resolvedOverrides(theme).find(([path]) => path === 'MuiButton.root')!;
  const contained = root['&.MuiButton-contained.MuiButton-colorPrimary'] as Style;
  return contained['&.Mui-disabled'] as Style;
}

describe('switched-off buttons look switched off (#1650)', () => {
  it.each(['light', 'dark'] as const)('a disabled filled main button gets the disabled colours and no shadow (%s)', (mode) => {
    const theme = getThemeOptions(mode, 'modern');

    expect(disabledButtonStyle(theme)).toMatchObject({
      color: theme.palette.action.disabled,
      backgroundColor: theme.palette.action.disabledBackground,
      backgroundImage: 'none',
      boxShadow: 'none',
    });
  });

  it.each(PRESETS)('every colour rule for a kind of control also sets its disabled look (%s %s)', (style, mode) => {
    const theme = getThemeOptions(mode, style);
    const missing = resolvedOverrides(theme).flatMap(([path, slotStyle]) => controlKindRules(path, slotStyle))
      .flatMap(([path, rule]) => {
        const disabled = isStyle(rule['&.Mui-disabled']) ? rule['&.Mui-disabled'] : {};
        return COLOUR_PROPERTIES.filter((property) => property in rule && !(property in disabled))
          .map((property) => `${path} sets ${property} but its '&.Mui-disabled' does not`);
      });

    // A rule like `&.MuiButton-contained.MuiButton-colorPrimary` outranks MUI's
    // own greyed-out disabled style. Give it an '&.Mui-disabled' block that
    // sets the same properties from theme.palette.action (disabled,
    // disabledBackground) or to 'none'/'transparent'.
    expect(missing).toEqual([]);
  });
});
