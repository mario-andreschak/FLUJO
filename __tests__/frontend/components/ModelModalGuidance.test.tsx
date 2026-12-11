import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { mockUseAskFlujo, mockUseAskFlujoPage } from '@/frontend/__tests__/mocks/askFlujoContext';
import type { Model } from '@/shared/types';
jest.mock('@/frontend/services/model', () => ({ modelService: { fetchProviderModels: jest.fn(async () => []) } }));

const mockRouter = { refresh: jest.fn(), push: jest.fn() };
const mockStorage = { globalEnvVars: {}, settings: {} };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => mockStorage }));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: mockUseAskFlujo, useAskFlujoPage: mockUseAskFlujoPage,
}));
jest.mock('@/frontend/components/shared/PromptBuilder', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => null }));

import ModelModal from '@/frontend/components/models/modal';
import FallbackPolicyDialog from '@/frontend/components/models/FallbackPolicyDialog';

const opus: Model = {
  id: 'opus-fixture', provider: 'anthropic', adapter: 'anthropic', name: 'claude-opus-5-5',
  displayName: 'Opus fixture', ApiKey: 'sk-fixture', baseUrl: '', promptTemplate: '',
};

function showModel(metadata: Partial<Model> = {}) {
  const onSave = jest.fn(async (saved: Model) => ({ success: true, model: saved }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={{ ...opus, ...metadata }} onSave={onSave} onClose={jest.fn()} /></ThemeProvider>);
  const showAdvanced = screen.queryByRole('button', { name: 'Show advanced options' });
  if (showAdvanced) fireEvent.click(showAdvanced);
  return onSave;
}

async function save(onSave: jest.Mock) {
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  return onSave.mock.calls[0][0] as Model;
}

describe('guidance level in model settings (#1701)', () => {
  it('shows what Automatic gives the model and why, and saves Automatic by default', async () => {
    const onSave = showModel();
    expect(screen.getByText('Automatic: Full, not measured for this model yet')).toBeInTheDocument();
    expect((await save(onSave)).guidance).toBe('automatic');
  });

  it('saves Full when the person chooses it', async () => {
    const onSave = showModel();
    fireEvent.mouseDown(screen.getByLabelText('FLUJO guidance'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Full' }));
    expect((await save(onSave)).guidance).toBe('full');
  });

  it('names a small model as the reason for Full', () => {
    showModel({ name: 'claude-haiku-5-5' });
    expect(screen.getByText('Automatic: Full, a small or fast model')).toBeInTheDocument();
  });

  it('shows a saved reasoning pattern read-only with a warning, and Remove clears it on save', async () => {
    const onSave = showModel({ reasoningSchema: '<think>…</think>' });
    expect(screen.getByText('<think>…</think>')).toBeInTheDocument();
    expect(screen.getByText(/may refuse requests that ask them to write out their reasoning/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.queryByText('<think>…</think>')).not.toBeInTheDocument();
    expect((await save(onSave)).reasoningSchema).toBe('');
  });

  it('shows no reasoning pattern when none was saved', () => {
    showModel();
    expect(screen.queryByText('Saved reasoning pattern')).not.toBeInTheDocument();
  });
});

describe('guidance level of a fallback policy (#1701)', () => {
  it('follows its most careful model and keeps the policy\'s own choice', async () => {
    const local: Model = { id: 'local', name: 'qwen3:30b', provider: 'ollama', ApiKey: '', displayName: 'Local Qwen' };
    const policy: Model = { id: 'policy', name: 'policy/main', displayName: 'Main', ApiKey: '', fallbackPolicy: { modelIds: [opus.id, local.id] } };
    const onSave = jest.fn(async (saved: Model) => ({ success: true, model: saved }));
    render(<ThemeProvider theme={createTheme()}>
      <FallbackPolicyDialog model={policy} models={[opus, local, policy]} onSave={onSave} onClose={jest.fn()} />
    </ThemeProvider>);
    expect(screen.getByText('Automatic: Full, Opus fixture in this policy gets Full')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ guidance: 'automatic', fallbackPolicy: { modelIds: [opus.id, local.id] } });
  });
});
