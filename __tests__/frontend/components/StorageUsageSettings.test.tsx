/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StorageUsageSettings from '@/frontend/components/Settings/StorageUsageSettings';

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

const usage = (short = false) => ({
  kinds: [{ kind: 'chats', bytes: 1_500_000_000 }, { kind: 'results', bytes: 2_400_000 }],
  disk: { free: 3_000_000_000, total: 500_000_000_000, short },
});
const answers = (tidied: { removed: number; freedBytes: number } | null, short = false) => jest.fn(async (_url: string, init?: RequestInit) => ({
  ok: init?.method !== 'POST' || tidied !== null,
  json: async () => init?.method === 'POST' ? tidied : usage(short),
})) as unknown as typeof fetch;

it('shows how much each kind uses and what is free', async () => {
  global.fetch = answers(null, true);
  render(<StorageUsageSettings />);
  expect(await screen.findByText('1.5 GB')).toBeInTheDocument();
  expect(screen.getByText('Results and files of chats')).toBeInTheDocument();
  expect(screen.getByText('3 GB')).toBeInTheDocument();
  expect(screen.getByText('This disk is nearly full.')).toBeInTheDocument();
});

it('tidies up when asked, says what that freed and counts again', async () => {
  global.fetch = answers({ removed: 3, freedBytes: 2_000_000 });
  render(<StorageUsageSettings />);
  await screen.findByText('1.5 GB');
  fireEvent.click(screen.getByRole('button', { name: 'Tidy up now' }));
  expect(await screen.findByText('Done. 2 MB is free again.')).toBeInTheDocument();
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
});

it('says when everything still belongs to something, and when it failed', async () => {
  global.fetch = answers({ removed: 0, freedBytes: 0 });
  render(<StorageUsageSettings />);
  await screen.findByText('1.5 GB');
  fireEvent.click(screen.getByRole('button', { name: 'Tidy up now' }));
  expect(await screen.findByText(/Nothing to tidy up/)).toBeInTheDocument();
  global.fetch = answers(null);
  fireEvent.click(screen.getByRole('button', { name: 'Tidy up now' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('could not read the storage');
});
