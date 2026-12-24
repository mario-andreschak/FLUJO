import { act, fireEvent, render, screen } from '@testing-library/react';
import UsageSignalSettings from '@/frontend/components/Settings/UsageSignalSettings';
import UsageSignalNotice from '@/frontend/components/UsageSignalNotice';

let mockTelemetry: { enabled?: boolean } | undefined;
let mockHydrated = true;
const mockUpdateSettings = jest.fn(async (_settings: unknown) => undefined);
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => {
    const settings = { speech: { enabled: true }, telemetry: mockTelemetry };
    return { settings, settingsHydrated: mockHydrated, updateSettings: (change: (now: unknown) => unknown) => mockUpdateSettings(change(settings)) };
  },
}));

const originalFetch = global.fetch;
let told: boolean;
let posts: string[];

beforeEach(() => {
  mockTelemetry = undefined;
  mockUpdateSettings.mockClear();
  told = false;
  posts = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push(url);
    return { ok: true, json: async () => (url.endsWith('/notice') ? { told } : { date: '2026-07-29', count: 42 }) };
  }) as never;
});
afterAll(() => { global.fetch = originalFetch; });

const settle = () => act(async () => undefined);

it('counts by default, says how many were counted today and can be turned off', async () => {
  render(<UsageSignalSettings />);
  expect(await screen.findByText(/42 counted today/)).toBeInTheDocument();
  const share = screen.getByRole('switch', { name: 'Be counted once a day' });
  expect(share).toBeChecked();
  await act(async () => { fireEvent.click(share); });
  expect(mockUpdateSettings).toHaveBeenCalledWith({ speech: { enabled: true }, telemetry: { enabled: false } });
});

it('tells once that FLUJO counts, remembers that it did, and takes no for an answer', async () => {
  const { rerender } = render(<UsageSignalNotice />);
  expect(await screen.findByRole('region', { name: 'Counting how many use FLUJO' })).toHaveTextContent('Nothing has been sent yet.');
  expect(posts).toEqual(['/api/telemetry/daily-active/notice']);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Do not count me' })); });
  expect(mockUpdateSettings).toHaveBeenCalledWith({ speech: { enabled: true }, telemetry: { enabled: false } });
  mockTelemetry = { enabled: false };
  rerender(<UsageSignalNotice />);
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

it('says so while a no is not saved, and tries again until it is', async () => {
  jest.useFakeTimers();
  mockUpdateSettings.mockRejectedValueOnce(new TypeError('offline'));
  render(<UsageSignalNotice />);
  await settle();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Do not count me' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved yet. FLUJO keeps trying.');
  await act(async () => { await jest.advanceTimersByTimeAsync(6_000); });
  expect(mockUpdateSettings).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  jest.useRealTimers();
});

it('waits until it knows what the person chose before', async () => {
  mockHydrated = false;
  const { rerender } = render(<UsageSignalNotice />);
  await settle();
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
  expect(posts).toEqual([]);
  mockHydrated = true;
  rerender(<UsageSignalNotice />);
  expect(await screen.findByRole('region')).toBeInTheDocument();
});

it.each([['who were told already', true, undefined], ['who do not want to be counted', false, false]])('stays silent for people %s', async (_who, wasTold, enabled) => {
  told = wasTold;
  mockTelemetry = { enabled };
  render(<UsageSignalNotice />);
  await settle();
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
  expect(posts).toEqual([]);
});
