import { fireEvent, render, screen, within } from '@testing-library/react';
import FileStatesSettings from '@/frontend/components/Settings/FileStatesSettings';
import type { FileAsBefore, FileChange } from '@/shared/types/earlierFiles';
import { changedFile } from '../../helpers/changedFile';

const originalFetch = global.fetch;
let kept: number;
let isFull: boolean;
let apart: FileChange[];
let asBefore: FileAsBefore[];
let fails: boolean;
let calls: Array<[string, unknown]>;

beforeEach(() => {
  kept = 7;
  isFull = false;
  apart = [];
  asBefore = [];
  fails = false;
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') {
      const answers: Record<string, unknown> = {
        '/api/snapshots': { count: kept, size: 2_000_000, most: 5_000_000_000, isFull, canOpenFolder: true },
        '/api/snapshots?apart': { files: apart, asBefore, isElsewhere: false, goesOn: false },
        '/api/snapshots?saved': { limits: null },
      };
      return { ok: true, json: async () => answers[url] };
    }
    calls.push([url, init.body && JSON.parse(String(init.body))]);
    if (fails) return { ok: false, status: 500, json: async () => ({ error: 'C:\\private\\snapshots' }) };
    if (url.endsWith('/cleanup')) kept = 0;
    if (init.method === 'PATCH') apart = [];
    return { ok: true, json: async () => ({
      reclaimedBytes: 2_000_000, id: 1, files: [{ path: '/work/Brief.txt', shown: '/work/Brief.txt', outcome: 'beside', beside: '/work/Brief (2026-12-26 14.30).txt' }],
    }) };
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

it('says when the disk has no room for another earlier state', async () => {
  isFull = true;
  render(<FileStatesSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent(/^The disk is full/);
});

it('says so when the files other programs changed cannot be read', async () => {
  const answer = global.fetch;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => (
    url === '/api/snapshots?apart' ? { ok: false, status: 500, json: async () => ({ error: 'boom' }) } : answer(url, init)
  )) as never;
  render(<FileStatesSettings />);
  expect(await screen.findByRole('heading', { name: 'Changed without a chat' })).toBeInTheDocument();
  expect(await screen.findByRole('alert')).not.toHaveTextContent('boom');
});

it('lists what programs outside FLUJO changed, and brings a file back', async () => {
  apart = [changedFile('Brief.txt', { shown: '/work/Brief.txt', isChangedSince: true })];
  render(<FileStatesSettings />);
  expect(await screen.findByText('/work/Brief.txt')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Undo: /work/Brief.txt' }));
  expect(await screen.findByText(/lies next to it: \/work\/Brief \(2026-12-26 14\.30\)\.txt/)).toBeInTheDocument();
  expect(calls).toEqual([['/api/snapshots', { bringBack: ['/work/Brief.txt'] }]]);
});

it('takes the way back of a file back too, also after the page was opened again', async () => {
  asBefore = [{ path: '/work/a.txt', shown: '/work/a.txt', at: 1 }, { path: '/work/Brief.txt', shown: '/work/Brief.txt', at: 2, back: 7 }];
  render(<FileStatesSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Redo: /work/Brief.txt' }));
  expect(screen.getByText(/^Undone · /)).toBeInTheDocument();
  expect(screen.queryByText('/work/a.txt')).not.toBeInTheDocument();
  expect(await screen.findByText(/lies next to it/)).toBeInTheDocument();
  expect(calls).toEqual([['/api/snapshots', { redo: 7 }]]);
});
