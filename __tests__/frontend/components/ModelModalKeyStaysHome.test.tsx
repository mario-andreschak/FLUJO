import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { mockUseAskFlujo, mockUseAskFlujoPage } from '@/frontend/__tests__/mocks/askFlujoContext';
import type { Model } from '@/shared/types';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { modelService } from '@/frontend/services/model';
jest.mock('@/frontend/services/model', () => ({ modelService: { fetchProviderModels: jest.fn(async () => []) } }));

const mockRouter = { refresh: jest.fn(), push: jest.fn() };
const mockStorage = { globalEnvVars: { OPENAI: { value: MASKED_API_KEY, metadata: { isSecret: true } } }, settings: {} };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => mockStorage }));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: mockUseAskFlujo, useAskFlujoPage: mockUseAskFlujoPage,
}));
jest.mock('@/frontend/components/shared/PromptBuilder', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => null }));

import ModelModal from '@/frontend/components/models/modal';

const ask = 'The saved key belongs to api.openai.com. Enter the key to use here.';
const fetched = jest.mocked(modelService.fetchProviderModels);
beforeEach(() => fetched.mockClear());

function open(ApiKey: string) {
  const model: Model = { id: 'saved', name: 'gpt-test', displayName: 'My GPT', ApiKey,
    provider: 'openai', adapter: 'openai', baseUrl: 'https://api.openai.com/v1' };
  const onSave = jest.fn(async (saved: Model & { keyChosenHere?: boolean }) => ({ success: true, model: saved }));
  render(<ThemeProvider theme={createTheme()}><ModelModal open model={model} onSave={onSave} onClose={jest.fn()} /></ThemeProvider>);
  return onSave;
}
const keyField = () => screen.getByLabelText(/API key/);
const setAddress = (value: string) => fireEvent.change(screen.getByLabelText(/Base URL/), { target: { value } });
async function save(onSave: jest.Mock) {
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  return onSave.mock.calls[0][0];
}

it('asks for the key again at another address, and still saves the rest without one', async () => {
  const onSave = open(MASKED_API_KEY);
  setAddress('https://other.example/v1');
  expect(screen.getByText(ask)).toBeInTheDocument();
  expect(keyField()).toHaveValue('');
  expect(await save(onSave)).toMatchObject({ baseUrl: 'https://other.example/v1', ApiKey: '' });
});

it('keeps the saved key for another path, and takes it back when the address returns', async () => {
  const onSave = open(MASKED_API_KEY);
  setAddress('https://api.openai.com/v2');
  expect(keyField()).toHaveValue(MASKED_API_KEY);
  setAddress('https://other.example/v1');
  setAddress('https://API.OPENAI.com./v1');
  expect(screen.queryByText(ask)).not.toBeInTheDocument();
  expect((await save(onSave)).ApiKey).toBe(MASKED_API_KEY);
});

it('sends a key typed for the new address', async () => {
  const onSave = open(MASKED_API_KEY);
  setAddress('https://other.example/v1');
  fireEvent.change(keyField(), { target: { value: 'sk-other' } });
  expect(screen.queryByText(ask)).not.toBeInTheDocument();
  expect((await save(onSave)).ApiKey).toBe('sk-other');
});

it.each([MASKED_API_KEY, '${global:OPENAI}'])('asks again when a typed key is cleared, and still knows the saved key %s', async saved => {
  const onSave = open(saved);
  setAddress('https://other.example/v1');
  fireEvent.change(keyField(), { target: { value: 'sk-other' } });
  fireEvent.change(keyField(), { target: { value: '' } });
  expect(screen.getByText(ask)).toBeInTheDocument();
  expect(keyField()).toHaveValue('');
  setAddress('https://api.openai.com/v1');
  expect((await save(onSave)).ApiKey).toBe(saved);
});

it('asks again for a workspace variable, lists models without it, and says when the person chose it', async () => {
  const variable = '${global:OPENAI}';
  const onSave = open(variable);
  expect(keyField()).toHaveValue(variable);
  setAddress('https://other.example/v1');
  expect(screen.getByText(ask)).toBeInTheDocument();
  await waitFor(() => expect(fetched).toHaveBeenCalledWith('https://other.example/v1', 'saved', undefined, undefined, 'openai', false, false));
  fireEvent.click(screen.getByTitle(/global variable/i));
  fireEvent.click(await screen.findByText(/^OPENAI$/));
  expect(keyField()).toHaveValue(variable);
  await waitFor(() => expect(fetched).toHaveBeenLastCalledWith('https://other.example/v1', 'saved', undefined, variable, 'openai', false, true));
  expect(await save(onSave)).toMatchObject({ ApiKey: variable, keyChosenHere: true });
});

it('shows a saved model without a key as having none, and saves its other settings', async () => {
  const onSave = open('');
  expect(keyField()).toHaveValue('');
  expect((await save(onSave)).ApiKey).toBe('');
});
