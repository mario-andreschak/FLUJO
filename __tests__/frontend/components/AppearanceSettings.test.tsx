import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import AppearanceSettings from '@/frontend/components/Settings/AppearanceSettings';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { chooseOption } from '../../helpers/chooseOption';

const setMode = jest.fn();
const setLandscapeMode = jest.fn();

jest.mock('@/frontend/contexts/ThemeContext', () => ({
  useTheme: () => ({
    mode: 'system',
    resolvedMode: 'light',
    isDarkMode: false,
    landscapeMode: 'start',
    themeHydrated: true,
    toggleTheme: jest.fn(),
    setMode,
    setLandscapeMode,
  }),
}));

const show = () => render(
  <ThemeProvider theme={createTheme()}><I18nProvider><AppearanceSettings /></I18nProvider></ThemeProvider>,
);

it('shows what counts now and takes over another choice at once', async () => {
  show();
  expect(screen.getByRole('combobox', { name: 'Colours' })).toHaveTextContent('Same as my computer');
  expect(screen.getByRole('combobox', { name: 'Landscape' })).toHaveTextContent('On the start page');
  await act(async () => chooseOption('Colours', 'Dark'));
  expect(setMode).toHaveBeenCalledWith('dark');
  await act(async () => chooseOption('Landscape', 'Everywhere around the page'));
  expect(setLandscapeMode).toHaveBeenCalledWith('everywhere');
});

it('changes the language of the whole page', async () => {
  show();
  await act(async () => chooseOption('Language', 'Deutsch'));
  expect(await screen.findByRole('combobox', { name: 'Farben' })).toBeInTheDocument();
});
