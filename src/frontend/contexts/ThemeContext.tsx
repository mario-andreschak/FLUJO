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
import { getThemeOptions, type VisualThemeStyle } from '@/frontend/utils/muiTheme';
import { loadItem, saveItem, StorageKey } from '../../utils/storage';

const log = createLogger('frontend/contexts/ThemeContext');

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'dark';
export type LandscapeMode = 'off' | 'start' | 'everywhere';

export interface ThemePreset {
  mode: ThemeMode;
  style: VisualThemeStyle;
}

export interface ThemeContextProps {
  mode: ThemeMode;
  resolvedMode: ResolvedThemeMode;
  isDarkMode: boolean;
  visualStyle: 'modern';
  landscapeMode: LandscapeMode;
  livingWorldEnabled: boolean;
  themeHydrated: boolean;
  toggleTheme: () => void;
  setMode: (mode: ThemeMode) => void;
  setVisualStyle: (style: VisualThemeStyle) => void;
  setLandscapeMode: (mode: LandscapeMode) => void;
  setLivingWorldEnabled: (enabled: boolean) => void;
  setThemePreset: (preset: ThemePreset) => void;
}

export const THEME_CACHE_KEY = 'flujo-theme';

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
  root.classList.add('modern-theme');
  root.classList.remove('legacy-theme');
  root.dataset.visualStyle = 'modern';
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
  visualStyle: 'modern',
  landscapeMode: 'start',
  livingWorldEnabled: true,
  themeHydrated: false,
  toggleTheme: () => undefined,
  setMode: () => undefined,
  setVisualStyle: () => undefined,
  setLandscapeMode: () => undefined,
  setLivingWorldEnabled: () => undefined,
  setThemePreset: () => undefined,
};

export const ThemeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const initialMode = cachedMode();
  const [mode, setModeState] = useState<ThemeMode>(initialMode);
  const [resolvedMode, setResolvedMode] = useState<ResolvedThemeMode>(() => resolveMode(initialMode));
  const [landscapeMode, setLandscapeModeState] = useState<LandscapeMode>('start');
  const [themeHydrated, setThemeHydrated] = useState(false);
  const changedMode = useRef(false);
  const changedLandscape = useRef(false);

  const chooseMode = useCallback((nextMode: ThemeMode, persist = true) => {
    const nextResolvedMode = resolveMode(nextMode);
    setModeState(nextMode);
    setResolvedMode(nextResolvedMode);
    cacheMode(nextMode);
    applyDocumentTheme(nextResolvedMode);
    if (persist) void saveItem<ThemeMode>(StorageKey.THEME, nextMode);
  }, []);

  const setMode = useCallback((nextMode: ThemeMode) => {
    changedMode.current = true;
    chooseMode(nextMode);
  }, [chooseMode]);

  const setLandscapeMode = useCallback((nextMode: LandscapeMode) => {
    changedLandscape.current = true;
    setLandscapeModeState(nextMode);
    void saveItem<LandscapeMode>(StorageKey.LIVING_WORLD_ENABLED, nextMode);
  }, []);

  useEffect(() => {
    applyDocumentTheme(resolvedMode);
  }, [resolvedMode]);

  useEffect(() => {
    const loadTheme = async () => {
      const [storedMode, storedStyle, storedLandscape] = await Promise.all([
        loadItem<ThemeMode>(StorageKey.THEME, 'system'),
        loadItem<VisualThemeStyle>(StorageKey.THEME_STYLE, 'modern'),
        loadItem<LandscapeMode | boolean>(StorageKey.LIVING_WORLD_ENABLED, 'start'),
      ]);
      if (!changedMode.current) {
        const nextMode = storedMode === 'light' || storedMode === 'dark' ? storedMode : 'system';
        chooseMode(nextMode, false);
      }
      if (!changedLandscape.current) {
        setLandscapeModeState(normalizeLandscape(storedLandscape));
      }
      if (storedStyle === 'legacy') {
        void saveItem<VisualThemeStyle>(StorageKey.THEME_STYLE, 'modern');
      }
      setThemeHydrated(true);
    };
    void loadTheme();
  }, [chooseMode]);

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

  const toggleTheme = useCallback(() => {
    setMode(resolvedMode === 'dark' ? 'light' : 'dark');
  }, [resolvedMode, setMode]);

  const setVisualStyle = useCallback((_style: VisualThemeStyle) => {
    applyDocumentTheme(resolvedMode);
    void saveItem<VisualThemeStyle>(StorageKey.THEME_STYLE, 'modern');
  }, [resolvedMode]);

  const setLivingWorldEnabled = useCallback((enabled: boolean) => {
    setLandscapeMode(enabled ? 'everywhere' : 'off');
  }, [setLandscapeMode]);

  const setThemePreset = useCallback(({ mode: nextMode }: ThemePreset) => {
    setMode(nextMode);
    void saveItem<VisualThemeStyle>(StorageKey.THEME_STYLE, 'modern');
  }, [setMode]);

  const theme = useMemo(() => getThemeOptions(resolvedMode), [resolvedMode]);
  const value = useMemo<ThemeContextProps>(() => ({
    mode,
    resolvedMode,
    isDarkMode: resolvedMode === 'dark',
    visualStyle: 'modern',
    landscapeMode,
    livingWorldEnabled: landscapeMode !== 'off',
    themeHydrated,
    toggleTheme,
    setMode,
    setVisualStyle,
    setLandscapeMode,
    setLivingWorldEnabled,
    setThemePreset,
  }), [
    landscapeMode,
    mode,
    resolvedMode,
    setLandscapeMode,
    setLivingWorldEnabled,
    setMode,
    setThemePreset,
    setVisualStyle,
    themeHydrated,
    toggleTheme,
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
