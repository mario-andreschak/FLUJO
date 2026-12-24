/** Numbers somebody set before FLUJO decided them by itself keep counting and can be given back, but none can be set. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EarlierAppValues, EarlierFileStateValues } from '@/frontend/components/Settings/EarlierValues';
import LimitSettings from '@/frontend/components/Settings/LimitSettings';
import { chooseOption } from '../../helpers/chooseOption';

let mockSettings: Record<string, unknown>;
const mockUpdateSettings = jest.fn(async (_settings: unknown) => undefined);
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: mockSettings, settingsHydrated: true, updateSettings: async (change: (now: unknown) => unknown) => mockUpdateSettings(change(mockSettings)) }),
}));

const originalFetch = global.fetch;
let limit: Record<string, unknown>;
let policy: Record<string, unknown> | null;
let patches: Array<[string, unknown]>;

beforeEach(() => {
  mockSettings = { speech: { enabled: true } };
  mockUpdateSettings.mockClear();
  limit = { toolResultTruncationEnabled: false, toolResultLimitMode: 'auto', toolResultMaxBytes: 256 * 1024, toolResultMaxLines: 0 };
  policy = null;
  patches = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body));
      patches.push([url, body]);
      if (url === '/api/tool-result-limit') limit = { ...limit, ...body };
    }
    return { ok: true, json: async () => (url === '/api/tool-result-limit' ? { settings: limit } : { policy }) };
  }) as never;
});
afterAll(() => { global.fetch = originalFetch; });

async function giveBack(text: RegExp) {
  const button = await screen.findByRole('button', { name: 'Let FLUJO decide', description: text });
  await act(async () => { fireEvent.click(button); });
}

it('offers one choice and no numbers when nothing was set by hand', async () => {
  render(<LimitSettings />);
  expect(await screen.findByRole('combobox', { name: 'Shorten long results of tools' })).toHaveTextContent('Never');
  expect(screen.queryByRole('button', { name: 'Let FLUJO decide' })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it('saves the size from which on results are shortened', async () => {
  render(<LimitSettings />);
  await screen.findByRole('combobox');
  await chooseOption('Shorten long results of tools', '256 KB');
  expect(patches).toEqual([['/api/tool-result-limit', {
    toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 256 * 1024,
  }]]);
  expect(screen.getByRole('combobox')).toHaveTextContent('256 KB');
});

it('keeps a saved size that is none of the usual ones', async () => {
  limit = { ...limit, toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 50 * 1024 };
  render(<LimitSettings />);
  expect(await screen.findByRole('combobox')).toHaveTextContent('50 KB');
});

it('shows each value of the settings and gives back only the chosen one', async () => {
  mockSettings = {
    context: { compactionThresholdPercent: 60, toolDescriptionMaxChars: 1200 },
    chatAttachments: { maxTextCharacters: 4000 },
  };
  render(<LimitSettings />);
  expect(screen.getByText('Descriptions of tools are cut after 1,200 characters.')).toBeInTheDocument();
  await giveBack(/chat fills 60 %/);
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({
    ...mockSettings, context: { compactionThresholdPercent: undefined, toolDescriptionMaxChars: 1200 },
  });
  await giveBack(/up to 4,000 characters/);
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({ ...mockSettings, chatAttachments: undefined });
});

it('shows when apps close and start where the apps are, and gives back only the chosen one', async () => {
  mockSettings = { mcp: { lazyStart: true, idleCloseMinutes: 0 } };
  render(<EarlierAppValues />);
  await giveBack(/Apps never close by themselves/);
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({ ...mockSettings, mcp: { lazyStart: true, idleCloseMinutes: undefined } });
  await giveBack(/only when they are used for the first time/);
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({ ...mockSettings, mcp: { lazyStart: undefined, idleCloseMinutes: 0 } });
});

it.each([0, 1, 2])('shows a saved %i for the newest messages as the two it means, and gives it back', async (historyKeepRecentMessages) => {
  mockSettings = { context: { historyKeepRecentMessages } };
  render(<LimitSettings />);
  await giveBack(/Only the newest 2 messages/);
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({ context: { historyKeepRecentMessages: undefined } });
});

it('gives back a line limit, and the numbers for earlier states of files where those are', async () => {
  limit = { ...limit, toolResultMaxLines: 5_000 };
  policy = { enabled: true, automaticCleanup: true, maxBytes: 2_000_000_000, maxAgeMs: 7 * 86_400_000, maxCapturesPerRoot: 50 };
  render(<LimitSettings />);
  await giveBack(/more than 5,000 lines/);
  render(<EarlierFileStateValues />);
  await giveBack(/kept up to 2 GB, for 7 days, 50 for each folder/);
  expect(patches).toEqual([['/api/tool-result-limit', { toolResultMaxLines: 0 }], ['/api/snapshots', { automatic: true }]]);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Let FLUJO decide' })).not.toBeInTheDocument());
});

it('says so when a value could not be given back', async () => {
  mockSettings = { mcp: { lazyStart: true } };
  mockUpdateSettings.mockRejectedValueOnce(new Error('offline'));
  render(<EarlierAppValues />);
  await giveBack(/first time/);
  expect(screen.getByText('Your change was not saved. Please try again.')).toBeInTheDocument();
});
