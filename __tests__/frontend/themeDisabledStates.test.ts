import type { Theme } from '@mui/material/styles';
import { getThemeOptions } from '@/frontend/utils/muiTheme';

// #1650: a theme rule aimed at one kind of control (`&.MuiButton-contained...`)
// outranks MUI's own `&.Mui-disabled` greying, so a switched-off button kept
// its purple fill, white text and shadow and looked clickable.

type Style = Record<string, unknown>;

const PRESETS = [['modern', 'light'], ['modern', 'dark'], ['legacy', 'light'], ['legacy', 'dark']] as const;
const COLOUR_PROPERTIES = ['color', 'background', 'backgroundColor', 'backgroundImage', 'boxShadow', 'borderColor', 'outlineColor', 'opacity'] as const;
/** Parts of the screen that are never switched off, so they need no disabled look. */
const NEVER_DISABLED = new Set([
  'MuiCssBaseline', 'MuiAppBar', 'MuiToolbar', 'MuiPaper', 'MuiCard', 'MuiMenu', 'MuiPopover', 'MuiTooltip', 'MuiDialog',
  'MuiDialogTitle', 'MuiDrawer', 'MuiTabs', 'MuiAlert', 'MuiTableCell', 'MuiDivider', 'MuiLinearProgress', 'MuiSkeleton',
]);
const HOW_TO_FIX = "MUI's own disabled style loses to it. Add an '&.Mui-disabled' rule after it that sets the same properties "
  + "(colours from theme.palette.action.disabled / disabledBackground, else 'none' or 'transparent'), "
  + "or write the selector with ':not(.Mui-disabled)'.";

const isStyle = (value: unknown): value is Style => !!value && typeof value === 'object' && !Array.isArray(value);
const colourProperties = (style: Style) => COLOUR_PROPERTIES.filter((property) => property in style);
const excludesDisabled = (selector: string) => selector.includes('Mui-disabled');

function resolvedOverrides(theme: Theme): Array<[string, Style]> {
  return Object.entries(theme.components ?? {})
    .filter(([component]) => !NEVER_DISABLED.has(component))
    .flatMap(([component, config]) => {
      const overrides = (config as { styleOverrides?: Record<string, unknown> }).styleOverrides ?? {};
      return Object.entries(overrides).flatMap(([slot, style]) => {
        const resolved = typeof style === 'function' ? style({ theme, ownerState: {} }) : style;
        return isStyle(resolved) ? [[`${component}.${slot}`, resolved] as [string, Style]] : [];
      });
    });
}

/**
 * Two kinds of nested rule outrank MUI's disabled greying:
 * - a rule for one kind of control, like `&.MuiButton-contained.MuiButton-colorPrimary`, needs its own
 *   `&.Mui-disabled` block that sets the same colour properties;
 * - a hover or checked rule that colours another part, like `&.Mui-checked + .MuiSwitch-track`, needs a
 *   later `&.Mui-disabled` rule for that part. Focus rules are left out: a switched-off control cannot take focus.
 */
function problems(path: string, style: Style): string[] {
  const keys = Object.keys(style);
  return keys.flatMap((selector, index) => {
    const rule = style[selector];
    if (!isStyle(rule)) return [];
    const where = `${path} '${selector}'`;
    const nested = problems(where, rule);
    if (excludesDisabled(selector)) return nested;
    const colours = colourProperties(rule);
    if (colours.length === 0) return nested;

    if (/^&\.Mui[A-Z]/.test(selector)) {
      const disabled = isStyle(rule['&.Mui-disabled']) ? rule['&.Mui-disabled'] : {};
      const missing = colours.filter((property) => !(property in disabled));
      return missing.length ? [`${where} sets ${missing.join(', ')} for a kind of control. ${HOW_TO_FIX}`, ...nested] : nested;
    }

    const part = /^&(?::hover|\.Mui-(?:checked|selected))\s*([+~ ].+)$/.exec(selector)?.[1].trim();
    if (part) {
      const coveredLater = keys.slice(index + 1).some((later) => later.includes('.Mui-disabled') && later.endsWith(part));
      return coveredLater ? nested : [`${where} colours '${part}'. ${HOW_TO_FIX}`, ...nested];
    }
    return nested;
  });
}

function disabledButtonStyle(theme: Theme): Style | undefined {
  const root = resolvedOverrides(theme).find(([path]) => path === 'MuiButton.root')?.[1];
  const contained = root?.['&.MuiButton-contained.MuiButton-colorPrimary'];
  return isStyle(contained) && isStyle(contained['&.Mui-disabled']) ? contained['&.Mui-disabled'] : undefined;
}

describe('switched-off controls look switched off (#1650)', () => {
  it.each(['light', 'dark'] as const)('a disabled filled main button gets the disabled colours and no shadow (%s)', (mode) => {
    const theme = getThemeOptions(mode, 'modern');

    expect(disabledButtonStyle(theme)).toMatchObject({
      color: theme.palette.action.disabled,
      backgroundColor: theme.palette.action.disabledBackground,
      backgroundImage: 'none',
      boxShadow: 'none',
    });
  });

  it.each(PRESETS)('every theme colour rule that outranks the disabled look also sets one (%s %s)', (style, mode) => {
    const theme = getThemeOptions(mode, style);

    expect(resolvedOverrides(theme).flatMap(([path, slotStyle]) => problems(path, slotStyle))).toEqual([]);
  });
});
