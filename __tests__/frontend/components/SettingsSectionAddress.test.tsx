/**
 * Settings keeps the open section in the address (`/settings?section=users`).
 * Turning sign-in on or off reloads the page; before, the reload dropped the
 * person back on the first section, away from what they had just changed.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import Settings from '@/frontend/components/Settings';
import StorageContext, { useStorage } from '@/frontend/contexts/StorageContext';

function mockSection(name: string) {
  return function Section() { return <p>{name} section body</p>; };
}
jest.mock('@/frontend/components/Settings/EncryptionSettings', () => mockSection('Encryption'));
jest.mock('@/frontend/components/Settings/ThemeSettings', () => mockSection('Theme'));
jest.mock('@/frontend/components/Settings/GlobalEnvSettings', () => mockSection('Global variables'));
jest.mock('@/frontend/components/Settings/BackupSettings', () => mockSection('Backup'));
jest.mock('@/frontend/components/Settings/SpeechRecognitionSettings', () => mockSection('Speech'));
jest.mock('@/frontend/components/Settings/UpdateSettings', () => mockSection('Updates'));
jest.mock('@/frontend/components/Settings/OnboardingSettings', () => mockSection('Onboarding'));
jest.mock('@/frontend/components/Settings/RunningAndLimitsSettings', () => mockSection('Limits'));
jest.mock('@/frontend/components/Settings/PrivacySettings', () => mockSection('Privacy'));
jest.mock('@/frontend/components/Settings/ModelAccessSettings', () => mockSection('Model access'));
jest.mock('@/frontend/components/Settings/LanguageSettings', () => mockSection('Language'));
jest.mock('@/frontend/components/Settings/NetworkExposureSettings', () => mockSection('Network'));
jest.mock('@/frontend/components/Settings/RuntimeEnvironmentSettings', () => mockSection('Process environment'));
jest.mock('@/frontend/components/Settings/McpStartupSettings', () => mockSection('Tool server startup'));
jest.mock('@/frontend/components/Settings/ChatFilesSettings', () => mockSection('Chat files'));
jest.mock('@/frontend/components/Settings/UserAccountsSettings', () => mockSection('Users'));
jest.mock('@/frontend/components/Settings/UltrateamSettings', () => mockSection('Ultrateam'));

function renderSettings(initialSection?: string) {
  return render(
    <ThemeProvider theme={createTheme()}>
      <I18nProvider>
        <Settings initialSection={initialSection} />
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe('a change that was not saved', () => {
  function SettingsWith({ problem }: { problem?: 'admin' | 'failed' }) {
    return (
      <StorageContext.Provider value={{ ...useStorage(), settingsSaveProblem: problem }}>
        <Settings />
      </StorageContext.Provider>
    );
  }
  it.each([
    [undefined, null],
    ['admin', /Only the owner or an admin of this workspace/],
    ['failed', /not saved\. Please try again/],
  ] as const)('says so on the page (%s)', (problem, text) => {
    render(<ThemeProvider theme={createTheme()}><I18nProvider><SettingsWith problem={problem} /></I18nProvider></ThemeProvider>);
    if (text) expect(screen.getByRole('alert')).toHaveTextContent(text);
    else expect(screen.queryByRole('alert')).toBeNull();
  });
});

it('forgets a change that was not saved when the person leaves the page', () => {
  const dismissSettingsSaveProblem = jest.fn();
  function Page() {
    return <StorageContext.Provider value={{ ...useStorage(), dismissSettingsSaveProblem }}><Settings /></StorageContext.Provider>;
  }
  const { unmount } = render(<ThemeProvider theme={createTheme()}><I18nProvider><Page /></I18nProvider></ThemeProvider>);
  expect(dismissSettingsSaveProblem).not.toHaveBeenCalled();
  unmount();
  expect(dismissSettingsSaveProblem).toHaveBeenCalledTimes(1);
});

describe('Settings section in the address', () => {
  beforeEach(() => window.history.replaceState(null, '', '/settings'));

  it('opens the section the address names, so a reload keeps the person where they were', () => {
    renderSettings('users');
    expect(screen.getByRole('heading', { level: 2, name: 'Users and sign-in' })).toBeInTheDocument();
    expect(screen.getByText('Users section body')).toBeInTheDocument();
  });

  it('opens "Running and limits" from the address it had until 3.51', () => {
    renderSettings('experimental');
    expect(screen.getByRole('heading', { level: 2, name: 'Running and limits' })).toBeInTheDocument();
    expect(screen.getByText('Limits section body')).toBeInTheDocument();
  });

  it('falls back to the first section for a missing or unknown name', () => {
    renderSettings('no-such-section');
    expect(screen.getByRole('heading', { level: 2, name: 'Language' })).toBeInTheDocument();
  });

  it('writes the chosen section into the address without leaving the page', () => {
    renderSettings();
    fireEvent.click(screen.getAllByRole('button', { name: 'Users and sign-in' })[0]);
    expect(screen.getByRole('heading', { level: 2, name: 'Users and sign-in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings');
    expect(new URLSearchParams(window.location.search).get('section')).toBe('users');
  });
});
