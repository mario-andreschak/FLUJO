"use client";

import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider as MuiThemeProvider } from '@mui/material/styles';
import { createLogger } from '@/utils/logger';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { loadItem, saveItem, StorageKey } from '../../utils/storage';
import { useMyRights } from '@/frontend/access/rights';
import { readUiPreference, writeUiPreference } from '@/frontend/hooks/useUiPreference';

const log = createLogger('frontend/contexts/ThemeContext');

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'dark';
export type LandscapeMode = 'off' | 'start' | 'everywhere';

export interface ThemeContextProps {
  mode: ThemeMode;
  resolvedMode: ResolvedThemeMode;
  isDarkMode: boolean;
  landscapeMode: LandscapeMode;
  themeHydrated: boolean;
  setMode: (mode: ThemeMode) => void;
  setLandscapeMode: (mode: LandscapeMode) => void;
}

export const THEME_CACHE_KEY = 'flujo-theme';
const LANDSCAPE_KEY = 'flujo-ui:landscape';

const ThemeContext = createContext<ThemeContextProps | undefined>(undefined);

function systemMode(): ResolvedThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function cachedMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  try {
    const value = window.localStorage.getItem(THEME_CACHE_KEY);
    return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
  } catch {
    return 'system';
  }
}

function resolveMode(mode: ThemeMode): ResolvedThemeMode {
  return mode === 'system' ? systemMode() : mode;
}

function applyDocumentTheme(mode: ResolvedThemeMode) {
  const root = document.documentElement;
  root.classList.toggle('dark-theme', mode === 'dark');
  root.style.colorScheme = mode;
}

function cacheMode(mode: ThemeMode) {
  try {
    window.localStorage.setItem(THEME_CACHE_KEY, mode);
  } catch {
    return;
  }
}

function normalizeLandscape(value: LandscapeMode | boolean): LandscapeMode {
  if (value === true) return 'everywhere';
  if (value === false) return 'off';
  return value === 'off' || value === 'everywhere' ? value : 'start';
}

const DEFAULT_THEME_CONTEXT: ThemeContextProps = {
  mode: 'system',
  resolvedMode: 'light',
  isDarkMode: false,
  landscapeMode: 'start',
  themeHydrated: false,
  setMode: () => undefined,
  setLandscapeMode: () => undefined,
};

export const ThemeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const initialMode = cachedMode();
  const [mode, setModeState] = useState<ThemeMode>(initialMode);
  const [resolvedMode, setResolvedMode] = useState<ResolvedThemeMode>(() => resolveMode(initialMode));
  const [landscapeMode, setLandscapeModeState] = useState<LandscapeMode>('start');
  const [themeHydrated, setThemeHydrated] = useState(false);
  const keepsColoursPerPerson = useMyRights() !== undefined;
  const changedMode = useRef(false);
  const changedLandscape = useRef(false);

  const chooseMode = useCallback((nextMode: ThemeMode, persist = true) => {
    const nextResolvedMode = resolveMode(nextMode);
    setModeState(nextMode);
    setResolvedMode(nextResolvedMode);
    cacheMode(nextMode);
    applyDocumentTheme(nextResolvedMode);
    if (persist && !keepsColoursPerPerson) void saveItem<ThemeMode>(StorageKey.THEME, nextMode);
  }, [keepsColoursPerPerson]);

  const setMode = useCallback((nextMode: ThemeMode) => {
    changedMode.current = true;
    chooseMode(nextMode);
  }, [chooseMode]);

  const setLandscapeMode = useCallback((nextMode: LandscapeMode) => {
    changedLandscape.current = true;
    setLandscapeModeState(nextMode);
    if (keepsColoursPerPerson) writeUiPreference(LANDSCAPE_KEY, nextMode);
    else void saveItem<LandscapeMode>(StorageKey.LIVING_WORLD_ENABLED, nextMode);
  }, [keepsColoursPerPerson]);

  useEffect(() => {
    applyDocumentTheme(resolvedMode);
  }, [resolvedMode]);

  useEffect(() => {
    const loadTheme = async () => {
      const [storedMode, storedLandscape] = keepsColoursPerPerson ? [
        cachedMode(), readUiPreference<LandscapeMode>(LANDSCAPE_KEY, 'start'),
      ] : await Promise.all([
        loadItem<ThemeMode>(StorageKey.THEME, cachedMode()),
        loadItem<LandscapeMode | boolean>(StorageKey.LIVING_WORLD_ENABLED, 'start'),
      ]);
      if (!changedMode.current) {
        const nextMode = storedMode === 'light' || storedMode === 'dark' ? storedMode : 'system';
        chooseMode(nextMode, false);
      }
      if (!changedLandscape.current) {
        setLandscapeModeState(normalizeLandscape(storedLandscape));
      }
      setThemeHydrated(true);
    };
    void loadTheme();
  }, [chooseMode, keepsColoursPerPerson]);

  useEffect(() => {
    if (mode !== 'system' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => {
      const nextMode: ResolvedThemeMode = event.matches ? 'dark' : 'light';
      setResolvedMode(nextMode);
      applyDocumentTheme(nextMode);
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [mode]);

  const theme = useMemo(() => createAppTheme(resolvedMode), [resolvedMode]);
  const value = useMemo<ThemeContextProps>(() => ({
    mode,
    resolvedMode,
    isDarkMode: resolvedMode === 'dark',
    landscapeMode,
    themeHydrated,
    setMode,
    setLandscapeMode,
  }), [
    landscapeMode,
    mode,
    resolvedMode,
    setLandscapeMode,
    setMode,
    themeHydrated,
  ]);

  return (
    <ThemeContext.Provider value={value}>
      <MuiThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </MuiThemeProvider>
    </ThemeContext.Provider>
  );
};

/** The colours this browser remembers, for a page before the sign-in: FLUJO does not say yet which ones were chosen. */
export function SavedColours({ children }: { children: ReactNode }) {
  const [theme] = useState(() => createAppTheme(resolveMode(cachedMode())));
  return <MuiThemeProvider theme={theme}><CssBaseline />{children}</MuiThemeProvider>;
}

export const useOptionalTheme = (): ThemeContextProps => (
  useContext(ThemeContext) ?? DEFAULT_THEME_CONTEXT
);

export const useTheme = (): ThemeContextProps => {
  const context = useContext(ThemeContext);
  if (!context) {
    log.error('useTheme hook used outside of ThemeProvider');
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
