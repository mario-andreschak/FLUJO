import { createElement } from 'react';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import { touchRippleClasses } from '@mui/material/ButtonBase';
import { createTheme, type Palette, type PaletteMode, type Shadows } from '@mui/material/styles';
import { modalDefaults, windowDefaults } from '@/frontend/components/ui/ModalRoot';
import { themeColors } from './paletteTokens';
import { spacesInNames } from './spacesInNames';

const noShadows = Array.from({ length: 25 }, () => 'none') as Shadows;
const TOUCH = '@media (pointer: coarse)';
const FORCED_COLOURS = '@media (forced-colors: active)';

export function createAppTheme(mode: PaletteMode) {
  const colors = themeColors[mode];
  const focusRing = `2px solid ${colors.accent}`;
  const overlay = {
    color: colors.text,
    backgroundColor: colors.raised,
    backgroundImage: 'none',
    border: `1px solid ${colors.line}`,
    boxShadow: colors.shadow,
  };

  const theme = createTheme({
    palette: {
      mode,
      primary: {
        main: colors.accent,
        dark: colors.accentText,
        light: mode === 'dark' ? colors.accentText : colors.accent,
        contrastText: colors.onAccent,
      },
      secondary: {
        main: colors.accent,
        dark: colors.accentText,
        light: mode === 'dark' ? colors.accentText : colors.accent,
        contrastText: colors.onAccent,
      },
      error: {
        main: colors.bad,
        dark: colors.bad,
        light: colors.badSoft,
        contrastText: colors.onAccent,
      },
      warning: {
        main: colors.wait,
        dark: colors.wait,
        light: colors.waitSoft,
        contrastText: mode === 'dark' ? colors.page : colors.onAccent,
      },
      success: {
        main: colors.good,
        dark: colors.good,
        light: colors.goodSoft,
        contrastText: mode === 'dark' ? colors.page : colors.onAccent,
      },
      info: {
        main: colors.accent,
        dark: colors.accentText,
        light: colors.accentSoft,
        contrastText: colors.onAccent,
      },
      background: {
        default: colors.page,
        paper: colors.raised,
      },
      text: {
        primary: colors.text,
        secondary: colors.text2,
        disabled: colors.text3,
      },
      divider: colors.line,
      action: {
        active: colors.text2,
        hover: colors.hover,
        selected: colors.selected,
        disabled: colors.text3,
        disabledBackground: colors.sunken,
        focus: colors.accentSoft,
      },
      grey: {
        50: colors.page,
        100: colors.side,
        200: colors.sunken,
        300: colors.line,
        400: colors.strong,
        500: colors.strong,
        600: colors.text3,
        700: colors.text2,
        800: colors.text,
        900: colors.text,
      },
    },
    typography: {
      fontFamily: 'var(--font-geist-sans), Geist, Arial, sans-serif',
      fontSize: 14,
      fontWeightRegular: 400,
      fontWeightMedium: 550,
      fontWeightBold: 640,
      h1: { fontSize: 21, fontWeight: 640, lineHeight: 1.25, letterSpacing: 0 },
      h2: { fontSize: 16, fontWeight: 620, lineHeight: 1.35, letterSpacing: 0 },
      h3: { fontSize: 15, fontWeight: 600, lineHeight: 1.4, letterSpacing: 0 },
      h4: { fontSize: 15, fontWeight: 600, lineHeight: 1.4, letterSpacing: 0 },
      h5: { fontSize: 14, fontWeight: 600, lineHeight: 1.5, letterSpacing: 0 },
      h6: { fontSize: 14, fontWeight: 600, lineHeight: 1.5, letterSpacing: 0 },
      subtitle1: { fontSize: 14, fontWeight: 570, lineHeight: 1.5 },
      subtitle2: { fontSize: 12.5, fontWeight: 570, lineHeight: 1.5 },
      body1: { fontSize: 14, lineHeight: 1.5 },
      body2: { fontSize: 12.5, lineHeight: 1.5 },
      button: { fontSize: 14, fontWeight: 570, lineHeight: 1.4, textTransform: 'none' },
      caption: { fontSize: 12.5, lineHeight: 1.5 },
      overline: { fontSize: 12.5, fontWeight: 570, lineHeight: 1.5, textTransform: 'none' },
    },
    shape: {
      borderRadius: 8,
    },
    shadows: noShadows,
    motion: { reducedMotion: 'system' },
    transitions: {
      duration: {
        shortest: 100,
        shorter: 120,
        short: 150,
        standard: 180,
        complex: 200,
        enteringScreen: 150,
        leavingScreen: 120,
      },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          /** MUI says `inherit`. With that the browser can not reuse the style of one element for the next like it. */
          '*, *::before, *::after': {
            boxSizing: 'border-box',
          },
          html: {
            colorScheme: mode,
            backgroundColor: colors.page,
          },
          body: {
            margin: 0,
            color: colors.text,
            backgroundColor: colors.page,
            overflowWrap: 'break-word',
          },
          code: {
            fontFamily: 'var(--font-geist-mono), "Geist Mono", monospace',
            fontVariantLigatures: 'none',
            backgroundColor: colors.code,
          },
          pre: {
            fontFamily: 'var(--font-geist-mono), "Geist Mono", monospace',
            fontVariantLigatures: 'none',
            backgroundColor: colors.code,
          },
          '*:focus-visible': {
            outline: focusRing,
            outlineOffset: 2,
          },
          '@media (prefers-reduced-motion: reduce)': {
            '*, *::before, *::after': {
              animationDuration: '0.01ms',
              animationIterationCount: 1,
              transitionDuration: '0.01ms',
              scrollBehavior: 'auto',
            },
          },
        },
      },
      MuiModal: { defaultProps: modalDefaults },
      MuiPaper: {
        styleOverrides: {
          root: {
            color: colors.text,
            backgroundColor: colors.raised,
            backgroundImage: 'none',
            boxShadow: 'none',
          },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: {
            color: colors.text,
            backgroundColor: colors.raised,
            backgroundImage: 'none',
            border: `1px solid ${colors.line}`,
            borderRadius: 12,
            boxShadow: 'none',
          },
        },
      },
      MuiCardHeader: {
        styleOverrides: {
          root: { padding: 16 },
          title: { fontSize: 16, fontWeight: 620 },
          subheader: { color: colors.text2, fontSize: 12.5 },
        },
      },
      MuiCardContent: {
        styleOverrides: {
          root: { padding: 16, '&:last-child': { paddingBottom: 16 } },
        },
      },
      MuiButtonBase: {
        styleOverrides: {
          root: {
            '&:focus-visible': { outline: focusRing, outlineOffset: 2 },
            [`& .${touchRippleClasses.ripplePulsate}`]: { display: 'none' },
          },
        },
      },
      MuiButton: {
        defaultProps: {
          disableElevation: true,
        },
        styleOverrides: {
          root: {
            minHeight: 36,
            borderRadius: 8,
            padding: '6px 12px',
            boxShadow: 'none',
            textTransform: 'none',
            '&:focus-visible': {
              outline: focusRing,
              outlineOffset: 2,
            },
            [TOUCH]: {
              minHeight: 44,
            },
            '&.MuiButton-contained.MuiButton-colorPrimary': {
              color: colors.onAccent,
              backgroundColor: colors.accent,
              backgroundImage: 'none',
              boxShadow: 'none',
              '&:hover': {
                backgroundColor: colors.accentText,
                boxShadow: 'none',
              },
              '&.Mui-disabled': {
                color: colors.text3,
                backgroundColor: colors.sunken,
                backgroundImage: 'none',
                boxShadow: 'none',
              },
            },
          },
          contained: {
            color: colors.onAccent,
            backgroundColor: colors.accent,
            boxShadow: 'none',
            '&:hover': {
              backgroundColor: colors.accentText,
              boxShadow: 'none',
            },
            [FORCED_COLOURS]: { border: '1px solid' },
          },
          outlined: {
            color: colors.text,
            borderColor: colors.strong,
            '&:hover': {
              borderColor: colors.strong,
              backgroundColor: colors.hover,
            },
          },
          text: {
            color: colors.text2,
            '&:hover': {
              color: colors.text,
              backgroundColor: colors.hover,
            },
          },
          sizeSmall: {
            minHeight: 32,
            padding: '4px 10px',
            fontSize: 12.5,
            [TOUCH]: { minHeight: 44 },
          },
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: {
            width: 36,
            height: 36,
            borderRadius: 8,
            color: colors.text2,
            '&:hover': { color: colors.text, backgroundColor: colors.hover },
            '&:focus-visible': { outline: focusRing, outlineOffset: 2 },
            [TOUCH]: { width: 44, height: 44 },
          },
          sizeSmall: {
            width: 32,
            height: 32,
            [TOUCH]: { width: 44, height: 44 },
          },
        },
      },
      MuiFab: {
        defaultProps: { disableRipple: false },
        styleOverrides: {
          root: {
            boxShadow: 'none',
            '&:hover': { boxShadow: 'none' },
            '&:focus-visible': { outline: focusRing, outlineOffset: 2 },
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            minHeight: 36,
            borderRadius: 8,
            color: colors.text,
            backgroundColor: colors.raised,
            boxShadow: 'none',
            '& .MuiOutlinedInput-notchedOutline': {
              borderColor: colors.strong,
            },
            '&:not(.Mui-disabled):hover .MuiOutlinedInput-notchedOutline': {
              borderColor: colors.strong,
            },
            '&.Mui-focused': {
              outline: focusRing,
              outlineOffset: 2,
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: colors.accent,
              borderWidth: 1,
            },
          },
          input: {
            padding: '8px 12px',
            [TOUCH]: { paddingTop: 12, paddingBottom: 12 },
          },
          adornedStart: { paddingLeft: 12, '& > .MuiInputBase-input': { paddingLeft: 0 } },
          adornedEnd: { paddingRight: 12, '& > .MuiInputBase-input': { paddingRight: 0 } },
          multiline: {
            padding: 0,
          },
          notchedOutline: {
            '& legend': { fontSize: '0.86em' },
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          root: { color: colors.text },
          input: {
            fontSize: 14,
            '&::placeholder': { color: colors.text3, opacity: 1 },
          },
        },
      },
      MuiInputLabel: {
        styleOverrides: {
          root: {
            color: colors.text2,
            fontSize: 14,
            '&.Mui-focused': { color: colors.accentText },
          },
          outlined: {
            '&:not(.MuiInputLabel-shrink)': {
              transform: 'translate(13px, 8px) scale(1)',
              [TOUCH]: { transform: 'translate(13px, 12px) scale(1)' },
            },
            '&.MuiInputLabel-shrink': {
              maxWidth: 'calc(116% - 32px)',
              transform: 'translate(14px, -9px) scale(0.86)',
            },
          },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: {
            color: colors.text2,
            fontSize: 14,
            '&.Mui-focused': { color: colors.accentText },
          },
        },
      },
      MuiFormHelperText: {
        styleOverrides: {
          root: { color: colors.text2, fontSize: 12.5, marginLeft: 0 },
        },
      },
      MuiSelect: {
        defaultProps: { IconComponent: ExpandMoreRounded },
        styleOverrides: {
          select: { minHeight: 20 },
          icon: { color: colors.text2 },
        },
      },
      MuiAutocomplete: {
        defaultProps: { popupIcon: createElement(ExpandMoreRounded) },
        styleOverrides: {
          root: {
            '& .MuiOutlinedInput-root, & .MuiOutlinedInput-root.MuiInputBase-sizeSmall': {
              paddingTop: 0,
              paddingBottom: 0,
              paddingLeft: 7,
              '& .MuiAutocomplete-input': {
                padding: '7px 5px',
                [TOUCH]: { paddingTop: 11, paddingBottom: 11 },
              },
            },
          },
          paper: { ...overlay, borderRadius: 10 },
          listbox: { '& .MuiAutocomplete-option.Mui-focusVisible': { outline: focusRing, outlineOffset: -2 } },
        },
      },
      MuiCheckbox: {
        styleOverrides: {
          root: {
            color: colors.strong,
            '&.Mui-checked': { color: colors.accent },
            '&.Mui-focusVisible': { outline: focusRing, outlineOffset: -4 },
            [TOUCH]: { minWidth: 44, minHeight: 44 },
          },
        },
      },
      MuiRadio: {
        styleOverrides: {
          root: {
            color: colors.strong,
            '&.Mui-checked': { color: colors.accent },
            '&.Mui-focusVisible': { outline: focusRing, outlineOffset: -4 },
            [TOUCH]: { minWidth: 44, minHeight: 44 },
          },
        },
      },
      MuiSwitch: {
        styleOverrides: {
          root: {
            width: 56,
            height: 40,
            padding: 8,
            [TOUCH]: { height: 44, padding: '10px 8px' },
          },
          switchBase: {
            padding: 11,
            color: colors.page,
            [TOUCH]: { padding: '13px 11px' },
            '&.Mui-checked': {
              color: colors.onAccent,
              transform: 'translateX(16px)',
              '& + .MuiSwitch-track': { backgroundColor: colors.accent, opacity: 1 },
            },
            '&.Mui-focusVisible + .MuiSwitch-track': { outline: focusRing, outlineOffset: 2 },
            '&.Mui-disabled, &.Mui-checked.Mui-disabled': { color: colors.text3 },
            '&.Mui-disabled + .MuiSwitch-track': { backgroundColor: colors.line, opacity: 1 },
          },
          thumb: { width: 18, height: 18, boxShadow: 'none', [FORCED_COLOURS]: { border: '9px solid' } },
          track: { borderRadius: 12, backgroundColor: colors.strong, opacity: 1, [FORCED_COLOURS]: { border: '1px solid' } },
          sizeSmall: {
            width: 40,
            height: 28,
            padding: 4,
            '& .MuiSwitch-thumb': { width: 14, height: 14 },
            '& .MuiSwitch-switchBase': {
              padding: 7,
              '&.Mui-checked': { transform: 'translateX(12px)' },
              [TOUCH]: { padding: '15px 9px' },
            },
            [TOUCH]: { width: 44, padding: '12px 6px' },
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            minHeight: 32,
            borderRadius: 8,
            padding: '4px 8px',
            [TOUCH]: { minHeight: 44 },
            '&:hover': { backgroundColor: colors.hover },
            '&.Mui-selected': {
              color: colors.text,
              backgroundColor: colors.selected,
              '&:hover': { backgroundColor: colors.selected },
            },
            '&:focus-visible': { outline: focusRing, outlineOffset: 1 },
          },
        },
      },
      MuiListItemIcon: {
        styleOverrides: {
          root: { minWidth: 32, color: colors.text2 },
        },
      },
      MuiMenu: {
        defaultProps: { slotProps: { list: spacesInNames() } },
        styleOverrides: {
          paper: { ...overlay, borderRadius: 10 },
          list: { padding: 4 },
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: {
            minHeight: 32,
            borderRadius: 6,
            fontSize: 14,
            '&:hover': { backgroundColor: colors.hover },
            '&.Mui-selected': { backgroundColor: colors.selected },
            '&:focus-visible': { outline: focusRing, outlineOffset: -2 },
            [TOUCH]: { minHeight: 44 },
          },
        },
      },
      MuiPopover: {
        styleOverrides: {
          paper: { ...overlay, borderRadius: 10 },
        },
      },
      MuiDialog: {
        defaultProps: windowDefaults,
        styleOverrides: {
          paper: { ...overlay, borderRadius: 12 },
          paperFullScreen: { border: 0, borderRadius: 0 },
        },
      },
      MuiDialogTitle: {
        styleOverrides: {
          root: { padding: '16px 20px 8px', fontSize: 16, fontWeight: 620 },
        },
      },
      MuiDialogContent: {
        styleOverrides: {
          root: { padding: '8px 20px', color: colors.text },
        },
      },
      MuiDialogActions: {
        styleOverrides: {
          root: { padding: '12px 20px 16px', gap: 8 },
        },
      },
      MuiDrawer: {
        defaultProps: windowDefaults,
        styleOverrides: {
          paper: {
            color: colors.text,
            backgroundColor: colors.raised,
            backgroundImage: 'none',
            borderColor: colors.line,
            boxShadow: colors.shadow,
          },
        },
      },
      MuiSnackbarContent: {
        styleOverrides: {
          root: { ...overlay, borderRadius: 10 },
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: {
            ...overlay,
            borderRadius: 8,
            fontSize: 12.5,
            lineHeight: 1.5,
            overflowWrap: 'anywhere',
          },
          arrow: { color: colors.raised },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            minHeight: 24,
            color: colors.text,
            backgroundColor: colors.sunken,
            borderRadius: 8,
            fontSize: 12.5,
            boxShadow: 'none',
          },
          outlined: { borderColor: colors.strong },
        },
      },
      MuiDivider: {
        styleOverrides: { root: { borderColor: colors.line } },
      },
      MuiTabs: {
        styleOverrides: {
          indicator: { height: 2, backgroundColor: colors.accent },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: {
            minHeight: 36,
            [TOUCH]: { minHeight: 44 },
            color: colors.text2,
            fontSize: 14,
            fontWeight: 550,
            textTransform: 'none',
            '&.Mui-selected': { color: colors.text },
            '&:focus-visible': { outline: focusRing, outlineOffset: -2 },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            minHeight: 36,
            padding: '6px 12px',
            color: colors.text2,
            borderColor: colors.strong,
            textTransform: 'none',
            [TOUCH]: { minHeight: 44 },
            '&:hover': { backgroundColor: colors.hover },
            '&.Mui-selected, &.Mui-selected:hover': { color: colors.text, backgroundColor: colors.selected },
            '&:focus-visible': { outline: focusRing, outlineOffset: -2 },
          },
          sizeSmall: { minHeight: 32, padding: '4px 10px', fontSize: 12.5, [TOUCH]: { minHeight: 44 } },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { color: colors.text, borderColor: colors.line, fontSize: 14 },
          head: { color: colors.text2, fontWeight: 570 },
        },
      },
      MuiAccordion: {
        styleOverrides: {
          root: {
            backgroundColor: colors.raised,
            backgroundImage: 'none',
            borderBottom: `1px solid ${colors.line}`,
            boxShadow: 'none',
            '&::before': { display: 'none' },
          },
        },
      },
      MuiAlert: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            boxShadow: 'none',
            flexWrap: 'wrap',
            '&.MuiAlert-standard': { color: colors.text },
            '&.MuiAlert-standard.MuiAlert-colorError': { backgroundColor: colors.badSoft },
            '&.MuiAlert-standard.MuiAlert-colorWarning': { backgroundColor: colors.waitSoft },
            '&.MuiAlert-standard.MuiAlert-colorSuccess': { backgroundColor: colors.goodSoft },
            '&.MuiAlert-standard.MuiAlert-colorInfo': { backgroundColor: colors.accentSoft },
          },
          message: { flex: '1 1 180px', minWidth: 0, overflow: 'visible', overflowWrap: 'anywhere' },
        },
      },
      MuiLink: {
        styleOverrides: {
          root: {
            color: colors.accentText,
            textDecorationColor: colors.accentText,
            textUnderlineOffset: 2,
            '&:focus-visible': { outline: focusRing, outlineOffset: 2 },
          },
        },
      },
      MuiSkeleton: {
        defaultProps: { animation: false },
        styleOverrides: {
          root: { backgroundColor: colors.sunken },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: { backgroundColor: colors.sunken, borderRadius: 4 },
          bar: { backgroundColor: colors.accent },
        },
      },
      MuiCircularProgress: {
        styleOverrides: {
          root: { color: colors.accent },
        },
      },
    },
  });

  theme.components!.MuiTypography = { variants: dottedTextColours(theme.palette) };
  return theme;
}

const PALETTE_COLOURS = ['primary', 'secondary', 'error', 'warning', 'success', 'info'] as const;
const SHADES = ['main', 'dark', 'light'] as const;

/** `<Typography color="text.secondary">`: Material UI 9 knows only names without a dot and would show the ordinary text colour. */
function dottedTextColours(palette: Palette) {
  const { primary, secondary, disabled } = palette.text;
  const colours: Record<string, string> = { 'text.primary': primary, 'text.secondary': secondary, 'text.disabled': disabled };
  for (const name of PALETTE_COLOURS) {
    for (const shade of SHADES) colours[`${name}.${shade}`] = palette[name][shade];
  }
  return Object.entries(colours).map(([name, color]) => ({ props: { color: name }, style: { color } }));
}
