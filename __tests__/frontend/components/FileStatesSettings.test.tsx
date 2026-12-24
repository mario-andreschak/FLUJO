import { fireEvent, render, screen, within } from '@testing-library/react';
import FileStatesSettings from '@/frontend/components/Settings/FileStatesSettings';

const originalFetch = global.fetch;
let states: Array<{ commitCount: number }>;
let fails: boolean;
let calls: Array<[string, unknown]>;

beforeEach(() => {
  states = [{ commitCount: 2 }, { commitCount: 5 }];
  fails = false;
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') {
      return { ok: true, json: async () => ({
        usage: { onDiskBytes: 2_000_000, repositories: states }, localFolderAccessSupported: true, overBudget: false,
      }) };
    }
    calls.push([url, init.body && JSON.parse(String(init.body))]);
    if (fails) return { ok: false, status: 500, json: async () => ({ error: 'C:\\private\\snapshots' }) };
    if (url.endsWith('/cleanup')) states = [];
    return { ok: true, json: async () => ({ reclaimedBytes: 2_000_000 }) };
  }) as never;
});
afterAll(() => { global.fetch = originalFetch; });

it('says how much is kept and deletes it all after one question', async () => {
  render(<FileStatesSettings />);
  expect(await screen.findByText('Kept: 7 · 2 MB')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Delete all' }));
  expect(calls).toEqual([]);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete all' }));
  expect(await screen.findByText('Done. 2 MB is free again.')).toBeInTheDocument();
  expect(calls).toEqual([['/api/snapshots/cleanup', { action: 'delete-all', confirmation: 'DELETE SNAPSHOTS' }]]);
  expect(await screen.findByText('Nothing is kept right now.')).toBeInTheDocument();
});

it('opens the folder without sending a path', async () => {
  render(<FileStatesSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open the folder' }));
  expect(await screen.findByText(/The folder is open on the computer/)).toBeInTheDocument();
  expect(calls).toEqual([['/api/snapshots/open-folder', undefined]]);
});

it('says plainly that something failed, without paths of the computer', async () => {
  fails = true;
  render(<FileStatesSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open the folder' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The folder did not open. Try again.');
  expect(document.body.textContent).not.toContain('private');
});
