/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ConnectPage } from '@/frontend/chat/setup/ConnectPages';
import { ConnectSheet } from '@/frontend/chat/setup/ConnectSheet';
import type { SetupServices } from '@/frontend/chat/setup/services';
import type { Model } from '@/shared/types/model';
import type { LocalAiCapability } from '@/shared/types/model/localAis';
import { showDetails } from '../../../helpers/showDetails';
import { heldAnswer, showPart } from './setupPage';
import { localAisNow, thisComputer } from './standInServices';

const small: Model = { id: 'small', name: 'qwen3.5:4b-flujo', displayName: 'qwen3.5:4b', ApiKey: '' };

const button = (name: string | RegExp) => screen.findByRole('button', { name });

/** A computer whose Ollama changes while the page is open. */
async function open(first: Partial<LocalAiCapability>, services: Partial<SetupServices> = {}) {
  let now = localAisNow(first);
  const onConnected = jest.fn();
  const onOpen = jest.fn();
  await showPart(<ConnectPage connection="local" onOpen={onOpen} onConnected={onConnected} />, {
    services: { localAis: async () => now, connectLocal: async () => small, ...services },
  });
  return { onConnected, onOpen, become: (next: Partial<LocalAiCapability>) => { now = localAisNow(next); } };
}

test('from no Ollama to an AI: FLUJO notices the program, loads the AI and connects it', async () => {
  const loading = heldAnswer<void>();
  let say: Parameters<SetupServices['loadLocal']>[1] = () => undefined;
  const { onConnected, become } = await open({ ollamaReachable: false }, {
    computer: async () => ({ ...thisComputer, canInstall: false }),
    loadLocal: (_name, onNow) => { say = onNow; return loading.answer; },
  });
  expect(await screen.findByRole('link', { name: 'Get Ollama' })).toHaveAttribute('href', 'https://ollama.com/download');
  expect(screen.getByText('Qwen3.5 4B')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Qwen3.5 4B: Load' })).not.toBeInTheDocument();

  become({});
  fireEvent.click(await screen.findByRole('button', { name: 'Qwen3.5 4B: Load' }, { timeout: 5000 }));
  act(() => say({ loadedBytes: 1.65e9, totalBytes: 3.3e9 }));
  expect(screen.getByRole('progressbar', { name: 'Qwen3.5 4B' })).toHaveAttribute('aria-valuenow', '50');
  expect(screen.getByText(/^1.7 of 3.3 GB loaded/)).toBeInTheDocument();
  await loading.give(undefined);
  await waitFor(() => expect(onConnected).toHaveBeenCalledWith({ kind: 'ai', id: 'small', name: 'qwen3.5:4b' }));
});

test('where FLUJO can install Ollama one click is enough, and when that fails its page is there', async () => {
  const installOllama = jest.fn(async () => { throw new Error('WinGet was not found.'); });
  await open({ ollamaReachable: false }, { installOllama });
  fireEvent.click(await button('Install Ollama'));
  expect(await screen.findByRole('link', { name: 'Get Ollama' })).toBeInTheDocument();
  await showDetails(screen.getByRole('alert'));
  expect(screen.getByRole('alert')).toHaveTextContent('WinGet was not found.');
});

test('a loading that was under way is shown again, and one that broke off can go on', async () => {
  const loadLocal = jest.fn(async (): Promise<void> => { throw new Error('no route to host'); });
  await open({ loading: [{ model: 'qwen3.5:2b', loadedBytes: 1e9, totalBytes: 2.7e9 }] }, { loadLocal });
  expect(await screen.findByRole('alert')).toHaveTextContent('The loading broke off.');
  expect(loadLocal).toHaveBeenCalledWith('qwen3.5:2b', expect.any(Function), expect.any(AbortSignal));
  loadLocal.mockResolvedValue(undefined);
  fireEvent.click(await button('Qwen3.5 2B: Load'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('loading can be stopped, which is no error', async () => {
  let end: (reason: Error) => void = () => undefined;
  const stopLocal = jest.fn(async () => end(new Error('stopped')));
  await open({}, { loadLocal: () => new Promise((_resolve, reject) => { end = reject; }), stopLocal });
  fireEvent.click(await button('Qwen3.5 4B: Load'));
  fireEvent.click(await button('Stop loading'));
  expect(await button('Qwen3.5 4B: Load')).toBeInTheDocument();
  expect(stopLocal).toHaveBeenCalledWith('qwen3.5:4b');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a disk that looks too full is a hint, and the AI can be loaded all the same', async () => {
  const loadLocal = jest.fn(() => new Promise<void>(() => undefined));
  await open({ freeDiskBytes: 3e9 }, { loadLocal });
  expect(await screen.findByText('Loads 3.3 GB. Only 3 GB of the disk is free, so it may not fit.')).toBeInTheDocument();
  expect(await button('Qwen3.5 2B: Load')).toHaveClass('MuiButton-contained');
  fireEvent.click(await button('Qwen3.5 4B: Load'));
  expect(loadLocal).toHaveBeenCalledWith('qwen3.5:4b', expect.any(Function), expect.any(AbortSignal));
});

test('a loading that was joined ends with its AI connected, also when Ollama has it first', async () => {
  jest.useFakeTimers({ advanceTimers: true });
  try {
    const loading = heldAnswer<void>();
    const { onConnected, become } = await open({ loading: [{ model: 'qwen3.5:4b', loadedBytes: 3e9, totalBytes: 3.3e9 }] }, { loadLocal: () => loading.answer });
    expect(await screen.findByRole('progressbar', { name: 'Qwen3.5 4B' })).toBeInTheDocument();
    become({ wholeContext: ['qwen3.5:4b'] });
    await act(() => jest.advanceTimersByTimeAsync(5000));
    await loading.give(undefined);
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith({ kind: 'ai', id: 'small', name: 'qwen3.5:4b' }));
  } finally {
    jest.useRealTimers();
  }
});

test('a FLUJO in a container says where it looks for Ollama, with the place for another address open', async () => {
  await open({ ollamaReachable: false, ollamaUrl: 'http://host.docker.internal:11434' }, {
    computer: async () => ({ ...thisComputer, canInstall: false, isContainer: true }),
  });
  expect(await screen.findByText(/on the computer around it, at http:\/\/host\.docker\.internal:11434\./)).toBeInTheDocument();
  expect(screen.queryByText(/notices that by itself/)).not.toBeInTheDocument();
  expect(await button('Ollama runs on another computer')).toHaveAttribute('aria-expanded', 'true');
});

test('a computer that is too small is told so, with a way that works', async () => {
  const { onOpen } = await open({ ollamaReachable: false, offers: [], totalRamBytes: 4e9 });
  expect(await screen.findByText(/needs a computer with 7 GB of memory, and this one has 4 GB/)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Get Ollama' })).not.toBeInTheDocument();
  fireEvent.click(await button('Start for free'));
  expect(onOpen).toHaveBeenCalledWith('free');
});

test('an AI that holds too little is named with the reason, beside those that hold enough', async () => {
  await open({ installedModels: ['llama3.2:3b', 'phi4:14b'] });
  expect(await screen.findByText('Already here, but too forgetful for FLUJO (it takes 200,000 tokens): llama3.2:3b and phi4:14b.')).toBeInTheDocument();
  expect(await button('Qwen3.5 4B: Load')).toBeInTheDocument();
});

test('Look again after a loading that broke off does not load by itself', async () => {
  const loadLocal = jest.fn(async (): Promise<void> => { throw new Error('no route to host'); });
  const { become } = await open({ loading: [{ model: 'qwen3.5:2b', loadedBytes: 1e9, totalBytes: 2.7e9 }] }, { loadLocal });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  become({});
  fireEvent.click(await button('Look again'));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(await button('Qwen3.5 2B: Load')).toBeInTheDocument();
  expect(loadLocal).toHaveBeenCalledTimes(1);
});

test('Look again takes the old error away', async () => {
  await open({ wholeContext: ['qwen3.5:4b'] }, { connectLocal: async () => { throw new Error('out of memory'); } });
  fireEvent.click(await button('qwen3.5:4b: Use'));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  fireEvent.click(await button('Look again'));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(await button('qwen3.5:4b: Use')).toBeInTheDocument();
});

test('an Ollama on another computer is named by its address, and nothing is loaded there', async () => {
  await open({ isOllamaHere: false, ollamaUrl: 'http://box:11434' });
  expect(await screen.findByText(/^Ollama runs at http:\/\/box:11434, but none of its AIs/)).toBeInTheDocument();
  expect(screen.getByText(/^This AI works in Ollama on another computer, at http:\/\/box:11434\./)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /: Load$/ })).not.toBeInTheDocument();
  expect(await button('Ollama runs on another computer')).toHaveAttribute('aria-expanded', 'true');
});

test('the address of a computer that does not answer can be changed while FLUJO still looks there', async () => {
  const off = heldAnswer<LocalAiCapability>();
  await open({}, { computer: async () => ({ ...thisComputer, ollamaElsewhere: 'http://box:11434' }), localAis: () => off.answer });
  expect(await screen.findByText('Looking for Ollama at http://box:11434…')).toBeInTheDocument();
  expect(await button('Ollama runs on another computer')).toHaveAttribute('aria-expanded', 'true');
  const field = await screen.findByRole('textbox', { hidden: true });
  await off.give(localAisNow({ ollamaReachable: false, isOllamaHere: false, ollamaUrl: 'http://box:11434' }));
  expect(await screen.findByText(/^Ollama does not answer at http:\/\/box:11434\./)).toBeInTheDocument();
  expect(screen.getByRole('textbox', { hidden: true })).toBe(field);
});

test('somebody who pays for no AI is led to a key step by step, and the free AIs are chosen', async () => {
  const connectWithKey = jest.fn(async () => small);
  await showPart(<ConnectSheet at="free" isSending={false} onClose={jest.fn()} onConnected={jest.fn()} />, { services: { connectWithKey } });
  expect(await screen.findByRole('link', { name: 'Open OpenRouter' })).toHaveAttribute('href', 'https://openrouter.ai/settings/keys');
  expect(screen.getByText(/^Create a key there and copy it\. A key is a long password/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('OpenRouter API key'), { target: { value: 'sk-or-made-up' } });
  fireEvent.click(await button('Connect'));
  await waitFor(() => expect(connectWithKey).toHaveBeenCalledWith('openrouter-free', { apiKey: 'sk-or-made-up' }));
});

test('nothing is called free or private when Ollama only passes on', async () => {
  const passedOn = [{ name: 'gemma4:cloud', host: 'ollama.com' }];
  const { become } = await open({ passedOn, isOllamaHere: false, ollamaUrl: 'http://box:11434' });
  expect(await screen.findByRole('region', { name: 'On the internet, through Ollama' })).toBeInTheDocument();
  expect(screen.queryByText(/It is free/)).not.toBeInTheDocument();
  become({ passedOn, offers: [] });
  await waitFor(() => expect(screen.getByText(/needs a computer with 7 GB of memory/)).toBeInTheDocument(), { timeout: 5000 });
  expect(screen.queryByText(/nothing you write leaves this computer/)).not.toBeInTheDocument();
  become({ passedOn });
  expect(await screen.findByText(/nothing you write leaves this computer/, undefined, { timeout: 5000 })).toBeInTheDocument();
});

test('an AI that Ollama passes on stands apart and says where the chat goes', async () => {
  const { onConnected } = await open({ wholeContext: ['qwen3.5:9b'], passedOn: [{ name: 'gemma4:cloud', host: 'ollama.com' }] });
  const inCloud = within(await screen.findByRole('region', { name: 'On the internet, through Ollama' }));
  expect(inCloud.getByText('Answers on the internet: what you write goes to ollama.com. It uses your Ollama account.')).toBeInTheDocument();
  expect(inCloud.queryByText('qwen3.5:9b')).not.toBeInTheDocument();
  fireEvent.click(inCloud.getByRole('button', { name: 'gemma4:cloud: Use' }));
  await waitFor(() => expect(onConnected).toHaveBeenCalled());
});
