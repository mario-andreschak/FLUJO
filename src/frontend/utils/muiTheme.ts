import { createTheme, type PaletteMode, type Shadows } from '@mui/material/styles';
import { themeColors } from './paletteTokens';

export type VisualThemeStyle = 'modern' | 'legacy';

const noShadows = Array.from({ length: 25 }, () => 'none') as Shadows;

export function createAppTheme(mode: PaletteMode) {
  const colors = themeColors[mode];
  const focusRing = `2px solid ${colors.accent}`;

  return createTheme({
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
        contrastText: colors.text,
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
      MuiButton: {
        defaultProps: {
          disableElevation: true,
        },
        styleOverrides: {
          root: {
            minHeight: 36,
            borderRadius: 8,
            padding: '6px 12px',
            gap: 8,
            boxShadow: 'none',
            textTransform: 'none',
            '&:focus-visible': {
              outline: focusRing,
              outlineOffset: 2,
            },
            '@media (pointer: coarse)': {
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
            '@media (pointer: coarse)': { width: 44, height: 44 },
          },
          sizeSmall: {
            width: 32,
            height: 32,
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
            '&::placeholder': { color: colors.text3, opacity: 1 },
          },
          multiline: {
            padding: 0,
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
        styleOverrides: {
          select: { minHeight: 20, paddingTop: 8, paddingBottom: 8 },
          icon: { color: colors.text2 },
        },
      },
      MuiCheckbox: {
        styleOverrides: {
          root: {
            color: colors.strong,
            '&.Mui-checked': { color: colors.accent },
            '&:focus-visible': { outline: focusRing, outlineOffset: 0 },
          },
        },
      },
      MuiRadio: {
        styleOverrides: {
          root: {
            color: colors.strong,
            '&.Mui-checked': { color: colors.accent },
            '&:focus-visible': { outline: focusRing, outlineOffset: 0 },
          },
        },
      },
      MuiSwitch: {
        styleOverrides: {
          switchBase: {
            color: colors.strong,
            '&.Mui-checked': {
              color: colors.accent,
              '& + .MuiSwitch-track': { backgroundColor: colors.accent, opacity: 1 },
            },
            '&:focus-visible': { outline: focusRing, outlineOffset: 0 },
          },
          track: { backgroundColor: colors.strong, opacity: 1 },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            minHeight: 32,
            borderRadius: 8,
            padding: '4px 8px',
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
        styleOverrides: {
          paper: {
            color: colors.text,
            backgroundColor: colors.raised,
            border: `1px solid ${colors.line}`,
            borderRadius: 10,
            boxShadow: colors.shadow,
          },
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
            '@media (pointer: coarse)': { minHeight: 44 },
          },
        },
      },
      MuiPopover: {
        styleOverrides: {
          paper: {
            color: colors.text,
            backgroundColor: colors.raised,
            border: `1px solid ${colors.line}`,
            borderRadius: 10,
            boxShadow: colors.shadow,
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            color: colors.text,
            backgroundColor: colors.raised,
            backgroundImage: 'none',
            border: `1px solid ${colors.line}`,
            borderRadius: 12,
            boxShadow: colors.shadow,
          },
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
          root: {
            color: colors.text,
            backgroundColor: colors.raised,
            border: `1px solid ${colors.line}`,
            borderRadius: 10,
            boxShadow: colors.shadow,
          },
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: {
            color: colors.text,
            backgroundColor: colors.raised,
            border: `1px solid ${colors.line}`,
            borderRadius: 8,
            boxShadow: colors.shadow,
            fontSize: 12.5,
            lineHeight: 1.5,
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
            color: colors.text2,
            fontSize: 14,
            fontWeight: 550,
            textTransform: 'none',
            '&.Mui-selected': { color: colors.text },
            '&:focus-visible': { outline: focusRing, outlineOffset: -2 },
          },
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
            '&.MuiAlert-standardError': { color: colors.bad, backgroundColor: colors.badSoft },
            '&.MuiAlert-standardWarning': { color: colors.wait, backgroundColor: colors.waitSoft },
            '&.MuiAlert-standardSuccess': { color: colors.good, backgroundColor: colors.goodSoft },
            '&.MuiAlert-standardInfo': { color: colors.accentText, backgroundColor: colors.accentSoft },
          },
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
}

export function createLegacyAppTheme(mode: PaletteMode) {
  return createAppTheme(mode);
}

export function getThemeOptions(mode: PaletteMode, _visualStyle: VisualThemeStyle = 'modern') {
  return createAppTheme(mode);
}

export default createAppTheme;
