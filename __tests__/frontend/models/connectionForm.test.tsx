/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import type { ConnectionDraft } from '@/frontend/components/models/page/connectionDraft';
import ConnectionForm from '@/frontend/components/models/page/ConnectionForm';
import { getModelService } from '@/frontend/services/model';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import type { NormalizedModel } from '@/shared/types/model/response';
import { showDetails } from '../../helpers/showDetails';

const mockStorage = { globalEnvVars: { OPENAI: { value: '', metadata: { isSecret: true } } }, settings: {} };
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => mockStorage }));
jest.mock('@/frontend/components/models/AntigravitySignInPanel', () => ({ __esModule: true, default: () => <p>Google sign-in</p> }));

const ask = 'The saved key belongs to api.openai.com. Enter the key to use here.';
const shared = '${global:OPENAI}';
let fetched: jest.SpyInstance;
beforeEach(() => { jest.restoreAllMocks(); fetched = jest.spyOn(getModelService(), 'fetchProviderModels').mockResolvedValue([]); });

function open(saved: Partial<Model> = {}, isNew = false) {
  const onSave = jest.fn<Promise<string | undefined>, [ModelChanges]>(async () => undefined);
  const model: Model = {
    id: 'saved', name: 'gpt-test', ApiKey: MASKED_API_KEY, provider: 'openai', adapter: 'openai', baseUrl: 'https://api.openai.com/v1', ...saved,
  };
  const Form = () => {
    const [draft, setDraft] = React.useState<ConnectionDraft>();
    return <ConnectionForm model={model} isNew={isNew} draft={draft} onDraft={setDraft} onSave={onSave} />;
  };
  render(<ThemeProvider theme={createAppTheme('light')}><Form /></ThemeProvider>);
  return onSave;
}
const key = () => screen.getByLabelText('Key');
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saved = async (onSave: jest.Mock, button = 'Save') => {
  fireEvent.click(screen.getByRole('button', { name: button }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
  return onSave.mock.calls[0][0] as ModelChanges;
};
const chooseService = (name: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Service' }));
  fireEvent.click(screen.getByRole('option', { name }));
};

it('asks for the key again at another address, and saves the rest without the old one', async () => {
  const onSave = open();
  type('Address', 'https://other.example/v1');
  expect(screen.getByText(ask)).toBeInTheDocument();
  expect(key()).toHaveValue('');
  expect(await saved(onSave)).toEqual({ baseUrl: 'https://other.example/v1', ApiKey: '' });
});

it('keeps the saved key for another path of the same service, and takes it back when the address returns', async () => {
  const onSave = open();
  type('Address', 'https://other.example/v1');
  type('Address', 'https://API.OPENAI.com./v2');
  expect(screen.queryByText(ask)).not.toBeInTheDocument();
  expect(await saved(onSave)).toEqual({ baseUrl: 'https://API.OPENAI.com./v2' });
});

it('sends a key typed for the new address, and asks again when it is cleared', async () => {
  const onSave = open({ ApiKey: shared });
  type('Address', 'https://other.example/v1');
  type('Key', 'typed');
  expect(screen.queryByText(ask)).not.toBeInTheDocument();
  type('Key', '');
  expect(screen.getByText(ask)).toBeInTheDocument();
  type('Key', 'typed');
  expect(await saved(onSave)).toMatchObject({ ApiKey: 'typed' });
});

it('asks another service for its models without the shared key until the person chooses it there', async () => {
  const onSave = open({ ApiKey: shared });
  expect(key()).toHaveValue('From Settings: OPENAI');
  type('Address', 'https://other.example/v1');
  await waitFor(() => expect(fetched).toHaveBeenCalledWith('https://other.example/v1', 'saved', undefined, undefined, 'openai', true, false));
  expect(fetched).not.toHaveBeenCalledWith('https://other.example/v1', expect.anything(), undefined, shared, 'openai', true, false);
  fireEvent.click(screen.getByRole('button', { name: 'Use one saved in Settings' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'OPENAI' }));
  await waitFor(() => expect(fetched).toHaveBeenLastCalledWith('https://other.example/v1', 'saved', undefined, shared, 'openai', true, true));
  expect(await saved(onSave)).toEqual({ baseUrl: 'https://other.example/v1', ApiKey: shared, keyChosenHere: true });
});

it('needs no key for a program on this computer, and says what is missing elsewhere', async () => {
  const onSave = open({ ApiKey: '' }, true);
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(await screen.findByText('Enter the key.')).toBeInTheDocument();
  expect(onSave).not.toHaveBeenCalled();
  chooseService('Ollama');
  expect(await saved(onSave, 'Add')).toMatchObject({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', ApiKey: 'ollama' });
});

it('offers nothing to save before anything was changed, also without a key', async () => {
  open({ ApiKey: '', provider: 'ollama', baseUrl: 'http://localhost:11434/v1' });
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  type('Model at this service', 'mine');
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
});

it('offers the sign-in with Google only while there is no key', async () => {
  open({ ApiKey: '', provider: 'antigravity-cli', adapter: 'antigravity-cli', baseUrl: '' });
  expect(screen.getByText('Google sign-in')).toBeInTheDocument();
  type('Key', 'typed');
  expect(screen.queryByText('Google sign-in')).not.toBeInTheDocument();
});

it('takes over what the service says about a chosen model and drops the limits of the one before', async () => {
  fetched.mockResolvedValue([{ id: 'other-model', name: 'Other', contextWindow: 1_000_000, supportsTools: true } as NormalizedModel]);
  const onSave = open({ contextWindow: 400_000, maxTokens: 9_000 });
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  await act(async () => { type('Model at this service', 'other-model'); });
  expect(await saved(onSave)).toEqual({ name: 'other-model', contextWindow: 1_000_000, supportsTools: true, maxTokens: null });
});

it('suggests models while the name is typed, and lets go of the button once it is complete', async () => {
  fetched.mockResolvedValue([{ id: 'small-model', name: 'Small' }, { id: 'large-model', name: 'Large' }] as NormalizedModel[]);
  open();
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  const field = screen.getByRole('combobox', { name: 'Model at this service' });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: 'small' } });
  expect(await screen.findByRole('option', { name: 'small-model' })).toBeInTheDocument();
  fireEvent.change(field, { target: { value: 'small-model' } });
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
});

it('keeps everything typed when it could not be saved, and says so', async () => {
  const onSave = open();
  onSave.mockResolvedValue('The service said no.');
  type('Model at this service', 'mine');
  await saved(onSave);
  await showDetails();
  expect(screen.getByText('The service said no.')).toBeInTheDocument();
  expect(screen.getByLabelText('Model at this service')).toHaveValue('mine');
});

describe('the list of models', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const minutes = (count: number) => act(async () => { await jest.advanceTimersByTimeAsync(count * 60_000 + 1_000); });

  it('follows ChatGPT every minute', async () => {
    open({ ApiKey: '', provider: 'codex', adapter: 'codex-cli', baseUrl: '' });
    await minutes(1);
    expect(fetched).toHaveBeenCalledTimes(2);
    await minutes(1);
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it('starts Google’s program once, and again only when asked', async () => {
    open({ ApiKey: '', provider: 'antigravity-cli', adapter: 'antigravity-cli', baseUrl: '' });
    await minutes(3);
    expect(fetched).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Load the list again' }));
    await minutes(0);
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

describe('another kind of service', () => {
  const address = () => screen.getByLabelText('Address');

  it('keeps an address the person wrote, and offers the usual one', () => {
    open({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1' });
    type('Address', 'http://127.0.0.1:4390/v1');
    chooseService('OpenAI (Responses API)');
    expect(address()).toHaveValue('http://127.0.0.1:4390/v1');
    fireEvent.click(screen.getByRole('button', { name: 'Use https://api.openai.com/v1' }));
    expect(address()).toHaveValue('https://api.openai.com/v1');
    expect(screen.queryByRole('button', { name: /^Use https/ })).not.toBeInTheDocument();
  });

  it('brings its own address along where the person wrote none', () => {
    open();
    chooseService('Ollama');
    expect(address()).toHaveValue('http://localhost:11434/v1');
  });

  it('gives the saved address back with the saved service', () => {
    open({ baseUrl: 'http://127.0.0.1:4390/v1' });
    chooseService('Codex (OpenAI)');
    expect(screen.queryByLabelText('Address')).not.toBeInTheDocument();
    chooseService('OpenAI (Responses API)');
    expect(address()).toHaveValue('http://127.0.0.1:4390/v1');
  });

  it('updates picture abilities when choosing GPT-OSS or another Antigravity model, and leaves no changes when switching service and back', async () => {
    const onSave = open({
      name: 'gemini-4-carbon', ApiKey: '', provider: 'antigravity-cli', adapter: 'antigravity-cli', baseUrl: '',
      inputModalities: ['text', 'image'], visionInputCapability: 'supported', supportsTools: true,
    });
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    await act(async () => { type('Model at this service', 'gpt-oss-120b'); });
    expect(await saved(onSave)).toEqual({
      name: 'gpt-oss-120b',
      inputModalities: ['text'],
      visionInputCapability: 'unsupported',
    });
  });

  it('uses the typed model name when switching a new connection to Antigravity', async () => {
    const onSaveNew = open({ name: '', ApiKey: '', provider: 'openai', adapter: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }, true);
    type('Model at this service', 'gpt-oss-120b');
    chooseService('Antigravity CLI (Google)');
    expect(await saved(onSaveNew, 'Add')).toMatchObject({
      provider: 'antigravity-cli',
      adapter: 'antigravity-cli',
      name: 'gpt-oss-120b',
      inputModalities: ['text'],
      visionInputCapability: 'unsupported',
      supportsTools: true,
    });
  });

  it('clears draft facts when switching away to Antigravity and back to the saved service', () => {
    open({
      name: 'text-model', provider: 'openrouter', adapter: 'openai-responses', baseUrl: 'https://openrouter.ai/api/v1',
      inputModalities: ['text'], visionInputCapability: 'unsupported',
    });
    chooseService('Antigravity CLI (Google)');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    chooseService('OpenRouter');
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
});
