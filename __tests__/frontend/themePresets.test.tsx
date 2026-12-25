/** @jest-environment ./jest.environment.jsdom.cjs */

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { CSSObject } from '@mui/material/styles';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { themeColors } from '@/frontend/utils/paletteTokens';
import { Typography } from '@mui/material';
import { ThemeProvider as MuiThemeProvider } from '@mui/material/styles';
import { ThemeProvider, useTheme } from '@/frontend/contexts/ThemeContext';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { loadItem, saveItem, StorageKey } from '@/utils/storage';

jest.mock('@/utils/storage', () => ({
  ...jest.requireActual('@/shared/types/storage'),
  loadItem: jest.fn(),
  saveItem: jest.fn().mockResolvedValue(undefined),
}));

const mockedLoadItem = loadItem as jest.MockedFunction<typeof loadItem>;
const mockedSaveItem = saveItem as jest.MockedFunction<typeof saveItem>;

let systemDark = true;
let mediaListener: ((event: MediaQueryListEvent) => void) | undefined;

function installMatchMedia() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: jest.fn().mockImplementation(() => ({
      matches: systemDark,
      media: '(prefers-color-scheme: dark)',
      onchange: null,
      addEventListener: (_name: string, listener: (event: MediaQueryListEvent) => void) => {
        mediaListener = listener;
      },
      removeEventListener: (_name: string, listener: (event: MediaQueryListEvent) => void) => {
        if (mediaListener === listener) mediaListener = undefined;
      },
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });
}

function ThemeProbe() {
  const {
    mode,
    resolvedMode,
    landscapeMode,
    themeHydrated,
    setMode,
    setLandscapeMode,
  } = useTheme();
  return (
    <div>
      <output>{`${mode}/${resolvedMode}`}</output>
      <output aria-label="Landscape preference">{`${themeHydrated}/${landscapeMode}`}</output>
      <button onClick={() => setMode('light')}>Use light</button>
      <button onClick={() => setMode('system')}>Use computer</button>
      <button onClick={() => setLandscapeMode('off')}>Hide landscape</button>
    </div>
  );
}

describe('calm MUI theme', () => {
  it.each(['light', 'dark'] as const)('maps mock.css values into MUI in %s mode', (mode) => {
    const palette = themeColors[mode];
    const theme = createAppTheme(mode);
    expect(theme.palette.background.default).toBe(palette.page);
    expect(theme.palette.background.paper).toBe(palette.raised);
    expect(theme.palette.text.primary).toBe(palette.text);
    expect(theme.palette.text.secondary).toBe(palette.text2);
    expect(theme.palette.primary.main).toBe(palette.accent);
    expect(theme.palette.divider).toBe(palette.line);
    expect(theme.typography.fontSize).toBe(14);
    expect(theme.typography.h1).toMatchObject({ fontSize: 21, fontWeight: 640 });
    expect(theme.typography.h2).toMatchObject({ fontSize: 16, fontWeight: 620 });
    expect(theme.shape.borderRadius).toBe(8);

    const button = theme.components!.MuiButton!.styleOverrides!.root as CSSObject;
    expect(button).toMatchObject({
      minHeight: 36,
      borderRadius: 8,
      boxShadow: 'none',
      textTransform: 'none',
    });
    expect(JSON.stringify(button['&:focus-visible'])).toContain(palette.accent);
  });

  it.each(['light', 'dark'] as const)('shows the colour a text asks for by its dotted name in %s mode', (mode) => {
    const palette = themeColors[mode];
    render(
      <MuiThemeProvider theme={createAppTheme(mode)}>
        <Typography color="text.secondary">Quiet</Typography>
        <Typography color="error.main">Broken</Typography>
        <Typography>Plain</Typography>
      </MuiThemeProvider>,
    );
    expect(screen.getByText('Quiet')).toHaveStyle({ color: palette.text2 });
    expect(screen.getByText('Broken')).toHaveStyle({ color: palette.bad });
    expect(screen.getByText('Plain')).not.toHaveStyle({ color: palette.text2 });
  });

  it.each(['light', 'dark'] as const)('does not put glass, gradients, glow, or shadow on ordinary controls in %s mode', (mode) => {
    const theme = createAppTheme(mode);
    const ordinary = [
      theme.components!.MuiButton!.styleOverrides!.root,
      theme.components!.MuiCard!.styleOverrides!.root,
      theme.components!.MuiOutlinedInput!.styleOverrides!.root,
    ];
    for (const style of ordinary) {
      const text = JSON.stringify(style);
      expect(text).not.toMatch(/gradient|backdropFilter|blur\(|drop-shadow/i);
      expect(text).not.toMatch(/boxShadow":"(?!none)/);
    }
  });
});

describe('ThemeProvider appearance behavior', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    systemDark = true;
    mediaListener = undefined;
    installMatchMedia();
    mockedSaveItem.mockResolvedValue(undefined);
    mockedLoadItem.mockImplementation(async (_key, defaultValue) => defaultValue);
  });

  it('defaults a person who never chose to the computer colors and reacts immediately to changes', async () => {
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );

    await screen.findByText('system/dark');
    expect(mockedLoadItem).toHaveBeenCalledWith(StorageKey.THEME, 'system');
    expect(document.documentElement).toHaveClass('dark-theme');

    act(() => {
      systemDark = false;
      mediaListener?.({ matches: false } as MediaQueryListEvent);
    });

    expect(screen.getByText('system/light')).toBeInTheDocument();
    expect(document.documentElement).not.toHaveClass('dark-theme');
  });

  it('persists a choice locally before the server save so loading can use the right colors', async () => {
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    await screen.findByText('system/dark');

    fireEvent.click(screen.getByRole('button', { name: 'Use light' }));

    expect(screen.getByText('light/light')).toBeInTheDocument();
    expect(window.localStorage.getItem('flujo-theme')).toBe('light');
    await waitFor(() => expect(mockedSaveItem).toHaveBeenCalledWith(StorageKey.THEME, 'light'));
  });

  it('keeps colors and landscape on this device where several people sign in, also for one who may only look', async () => {
    const own = { name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [] };
    knownWorkspaces.set([{ ...own, may: ['read'] }]);
    const page = () => render(<ThemeProvider><ThemeProbe /></ThemeProvider>);
    const { unmount } = page();
    await screen.findByText('true/start');
    fireEvent.click(screen.getByRole('button', { name: 'Use light' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide landscape' }));
    unmount();
    page();
    expect(await screen.findByText('true/off')).toBeInTheDocument();
    expect(screen.getByText('light/light')).toBeInTheDocument();
    expect(mockedLoadItem).not.toHaveBeenCalled();
    expect(mockedSaveItem).not.toHaveBeenCalled();
    act(() => knownWorkspaces.set([own]));
  });

  it('keeps the colors remembered on this device when the saved choice cannot be read', async () => {
    window.localStorage.setItem('flujo-theme', 'light');
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );

    await screen.findByText('true/start');
    expect(screen.getByText('light/light')).toBeInTheDocument();
    expect(window.localStorage.getItem('flujo-theme')).toBe('light');
  });

  it('defaults the landscape to the start page and persists all three-valued choices', async () => {
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );

    await screen.findByText('true/start');
    expect(mockedLoadItem).toHaveBeenCalledWith(StorageKey.LIVING_WORLD_ENABLED, 'start');

    fireEvent.click(screen.getByRole('button', { name: 'Hide landscape' }));

    expect(screen.getByText('true/off')).toBeInTheDocument();
    expect(mockedSaveItem).toHaveBeenCalledWith(StorageKey.LIVING_WORLD_ENABLED, 'off');
  });
});
