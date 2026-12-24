import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { mockUseAskFlujo, mockUseAskFlujoPage } from '@/frontend/__tests__/mocks/askFlujoContext';
import type { Model } from '@/shared/types';

const mockDiscover = jest.fn();
jest.mock('@/frontend/services/model', () => ({ modelService: { fetchProviderModels: (...args: unknown[]) => mockDiscover(...args) } }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {}, settings: {} }) }));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujo: mockUseAskFlujo, useAskFlujoPage: mockUseAskFlujoPage }));
jest.mock('@/frontend/components/shared/PromptBuilder', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => null }));
import ModelModal from '@/frontend/components/models/modal';

const model: Model = { id: 'subscription', provider: 'codex', adapter: 'codex-cli', name: 'saved-model', displayName: 'My Codex', ApiKey: '', baseUrl: '', promptTemplate: '' };

beforeEach(() => {
  mockDiscover.mockReset();
  // Effort and speed sit under the form's advanced options (#1567).
  window.localStorage.setItem('flujo-ui:advanced:model-form', 'true');
});

it('clears another model output ceiling when selecting Free whose catalogue ceiling is unknown', async () => {
  mockDiscover.mockResolvedValue([
    { id: 'recursive/flint-v1.0:free', name: 'Flint', contextWindow: 262_144, maxTokens: 235_929 },
    { id: 'openrouter/free', name: 'Free', contextWindow: 200_000 },
  ]);
  const save = jest.fn(async (_model: Model) => ({ success: true }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open
    model={{ ...model, provider: 'openrouter', adapter: 'openai-responses', name: 'recursive/flint-v1.0:free',
      baseUrl: 'https://openrouter.ai/api/v1', ApiKey: 'offline-fixture', contextWindow: 262_144, maxTokens: 235_929 }}
    onSave={save} onClose={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalled());
  const name = screen.getByRole('combobox', { name: 'Technical name' });
  fireEvent.change(name, { target: { value: 'openrouter/free' } });
  fireEvent.keyDown(name, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: 'openrouter/free' }));
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({ name: 'openrouter/free', contextWindow: 200_000 });
  expect(save.mock.calls[0][0].maxTokens).toBeUndefined();
});

it('shows a newly returned model and its reasoning options without a static suggestion or UI release', async () => {
  mockDiscover.mockResolvedValue([{ id: 'future-7.9', name: 'Future', reasoningEfforts: ['ultra'] }]);
  const save = jest.fn(async (_model: Model) => ({ success: true }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={model} onSave={save} onClose={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalledWith('', 'subscription', undefined, undefined, 'codex', false, false));
  const name = screen.getByRole('combobox', { name: 'Technical name' });
  fireEvent.change(name, { target: { value: 'future-7.9' } });
  fireEvent.keyDown(name, { key: 'ArrowDown' });
  expect(await screen.findByRole('option', { name: 'future-7.9' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'future-7.9' }));
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Effort' }));
  fireEvent.click(screen.getByRole('option', { name: 'Ultra' }));
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({ name: 'future-7.9', reasoningEffort: 'ultra', ApiKey: '' });
});

it.each([
  [['priority'], true],
  [[], false],
])('offers the Fast speed tier only when Codex lists it for the chosen model (%j)', async (tiers, offered) => {
  mockDiscover.mockResolvedValue([{ id: 'tiered-model', name: 'Tiered', serviceTiers: tiers }]);
  const save = jest.fn(async (_model: Model) => ({ success: true }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={{ ...model, name: 'tiered-model', serviceTier: 'priority' }}
    onSave={save} onClose={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalled());
  await waitFor(() => expect(Boolean(screen.queryByRole('combobox', { name: 'Priority' }))).toBe(offered));
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].serviceTier).toBe(offered ? 'priority' : undefined);
});

it('preserves the saved ID during discovery failure and does not replace it with an old hardcoded model', async () => {
  mockDiscover.mockRejectedValue(new Error('offline'));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={model} onSave={jest.fn()} onClose={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalled());
  expect(screen.getByRole('combobox', { name: 'Technical name' })).toHaveValue('saved-model');
});

it('discovers Antigravity account models without a key, retains a custom slug and exposes no unverified effort', async () => {
  mockDiscover.mockResolvedValue([{ id: 'future/custom-model', name: 'Custom model' }]);
  const save = jest.fn(async (_model: Model) => ({ success: true }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={{ ...model, provider: 'antigravity-cli', adapter: 'antigravity-cli', name: 'saved/custom' }} onSave={save} onClose={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalledWith('', 'subscription', undefined, '', 'antigravity-cli', false, false));
  const name = screen.getByRole('combobox', { name: 'Technical name' });
  fireEvent.change(name, { target: { value: 'future/custom-model' } });
  fireEvent.keyDown(name, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: /Custom model future\/custom-model/ }));
  expect(screen.queryByRole('combobox', { name: 'Effort' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({ name: 'future/custom-model', ApiKey: '' });
});

it('offers exactly the Antigravity effort levels the CLI lists for the chosen model and saves the choice', async () => {
  mockDiscover.mockResolvedValue([
    { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro', reasoningEfforts: ['low', 'high'] },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoningEfforts: ['low', 'medium', 'high'] },
  ]);
  const save = jest.fn(async (_model: Model) => ({ success: true }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={{ ...model, provider: 'antigravity-cli', adapter: 'antigravity-cli', name: 'default' }} onSave={save} onClose={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalled());
  expect(screen.queryByRole('combobox', { name: 'Effort' })).not.toBeInTheDocument();
  const name = screen.getByRole('combobox', { name: 'Technical name' });
  fireEvent.change(name, { target: { value: 'gemini-3.1-pro' } });
  fireEvent.keyDown(name, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: /Gemini 3\.1 Pro gemini-3\.1-pro/ }));
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Effort' }));
  expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Provider default', 'Low', 'High']);
  fireEvent.click(screen.getByRole('option', { name: 'High' }));
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({ name: 'gemini-3.1-pro', reasoningEffort: 'high' });
});

describe('reloading CLI model lists while the editor is open', () => {
  let timers: jest.SpyInstance;
  beforeEach(() => { timers = jest.spyOn(global, 'setInterval'); });
  afterEach(() => timers.mockRestore());
  const repeatingTimers = () => timers.mock.calls.filter(([, delay]) => typeof delay === 'number' && delay >= 1000).length;
  const openEditor = (saved: Model) => render(<ThemeProvider theme={createTheme()}>
    <ModelModal open model={saved} onSave={jest.fn()} onClose={jest.fn()} /></ThemeProvider>);

  it('loads the Antigravity list once on opening and again only from "Reload models", never on a timer (#1478)', async () => {
    mockDiscover.mockResolvedValue([{ id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' }]);
    openEditor({ ...model, provider: 'antigravity-cli', adapter: 'antigravity-cli', name: 'default' });
    await waitFor(() => expect(mockDiscover).toHaveBeenCalledTimes(1));
    const reload = screen.getByRole('button', { name: 'Reload models' });
    await waitFor(() => expect(reload).toBeEnabled());
    expect(repeatingTimers()).toBe(0);
    fireEvent.click(reload);
    await waitFor(() => expect(mockDiscover).toHaveBeenCalledTimes(2));
    expect(mockDiscover).toHaveBeenLastCalledWith('', 'subscription', undefined, '', 'antigravity-cli', false, false);
    expect(repeatingTimers()).toBe(0);
  });

  it('still refreshes the Codex list every minute', async () => {
    mockDiscover.mockResolvedValue([{ id: 'saved-model', name: 'Saved' }]);
    openEditor(model);
    await waitFor(() => expect(mockDiscover).toHaveBeenCalledTimes(1));
    expect(timers.mock.calls.filter(([, delay]) => delay === 60_000)).toHaveLength(1);
  });

  it('shows FLUJO\'s reason when it may not use the computer\'s Google sign-in for the list, and the usual hint otherwise (#1478)', async () => {
    const suspended = 'Google has suspended Antigravity for the Google account signed in on this computer. Google says: "…"';
    mockDiscover.mockRejectedValueOnce(Object.assign(new Error(suspended), { status: 403, data: { error: suspended, code: 'antigravity_sign_in_suspended' } }));
    openEditor({ ...model, provider: 'antigravity-cli', adapter: 'antigravity-cli', name: 'default' });
    expect(await screen.findByText(/Google has suspended Antigravity for the Google account signed in on this computer, for a violation of its terms/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://forms.gle/hGzM9MEUv2azZsrb9' })).toBeInTheDocument();
    expect(screen.queryByText(/Could not load Antigravity models/)).not.toBeInTheDocument();

    mockDiscover.mockRejectedValueOnce(new Error('Provider catalogue request failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Reload models' }));
    expect(await screen.findByText(/Could not load Antigravity models/)).toBeInTheDocument();
    expect(screen.queryByText(/Google has suspended Antigravity/)).not.toBeInTheDocument();
  });
});

it('keeps a saved Antigravity name that already carries its level without a separate effort', async () => {
  mockDiscover.mockResolvedValue([{ id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro', reasoningEfforts: ['low', 'high'] }]);
  const save = jest.fn(async (_model: Model) => ({ success: true }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={{ ...model, provider: 'antigravity-cli', adapter: 'antigravity-cli', name: 'gemini-3.1-pro-high', reasoningEffort: 'low' }} onSave={save} onClose={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalled());
  expect(screen.getByRole('combobox', { name: 'Technical name' })).toHaveValue('gemini-3.1-pro-high');
  expect(screen.queryByRole('combobox', { name: 'Effort' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({ name: 'gemini-3.1-pro-high' });
  expect(save.mock.calls[0][0].reasoningEffort).toBeUndefined();
});
