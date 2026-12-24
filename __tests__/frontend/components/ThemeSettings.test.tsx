import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import ThemeSettings from '@/frontend/components/Settings/ThemeSettings';

const setMode = jest.fn();
const setLandscapeMode = jest.fn();

jest.mock('@/frontend/contexts/ThemeContext', () => ({
  useTheme: () => ({
    mode: 'system',
    resolvedMode: 'light',
    isDarkMode: false,
    landscapeMode: 'start',
    livingWorldEnabled: true,
    themeHydrated: true,
    visualStyle: 'modern',
    toggleTheme: jest.fn(),
    setMode,
    setVisualStyle: jest.fn(),
    setLandscapeMode,
    setLivingWorldEnabled: jest.fn(),
    setThemePreset: jest.fn(),
  }),
}));

describe('ThemeSettings', () => {
  beforeEach(() => {
    setMode.mockClear();
    setLandscapeMode.mockClear();
  });

  it('offers Light, Dark, and Same as my computer without a legacy switch', () => {
    render(
      <ThemeProvider theme={createTheme()}>
        <ThemeSettings />
      </ThemeProvider>,
    );

    expect(screen.getByRole('radio', { name: 'Same as my computer' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Light' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeInTheDocument();
    expect(screen.queryByText(/legacy/i)).not.toBeInTheDocument();
  });

  it('changes the color choice directly', () => {
    render(
      <ThemeProvider theme={createTheme()}>
        <ThemeSettings />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(setMode).toHaveBeenCalledWith('dark');
  });

  it('offers Off, On the start page, and Everywhere around the page for the landscape', () => {
    render(
      <ThemeProvider theme={createTheme()}>
        <ThemeSettings />
      </ThemeProvider>,
    );

    expect(screen.getByRole('radio', { name: 'On the start page' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Off' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Everywhere around the page' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Everywhere around the page' }));
    expect(setLandscapeMode).toHaveBeenCalledWith('everywhere');
  });
});
