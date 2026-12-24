"use client";

import { useOptionalTheme } from '@/frontend/contexts/ThemeContext';
import { createLogger } from '@/utils/logger';
import { themeColors } from './paletteTokens';

const log = createLogger('frontend/utils/theme');

export { themeColors } from './paletteTokens';
export type { ThemeColors } from './paletteTokens';

export function getCssVar(variableName: string): string {
  return `var(--${variableName})`;
}

export function useThemeUtils() {
  const { isDarkMode } = useOptionalTheme();
  const colors = isDarkMode ? themeColors.dark : themeColors.light;

  const getThemeValue = <T,>(lightValue: T, darkValue: T): T => (
    isDarkMode ? darkValue : lightValue
  );

  const getThemeColor = (colorPath: string): string => {
    const parts = colorPath.split('.');
    let value: unknown = colors;
    for (const part of parts) {
      if (value && typeof value === 'object' && part in value) {
        value = (value as Record<string, unknown>)[part];
      } else {
        log.warn(`Theme color path not found: ${colorPath}`);
        return '';
      }
    }
    return value as string;
  };

  return {
    getThemeValue,
    getThemeColor,
    colors,
    isDarkMode,
  };
}

export function applyThemeStyles(element: HTMLElement, isDarkMode: boolean): void {
  element.classList.toggle('dark-theme', isDarkMode);
}
