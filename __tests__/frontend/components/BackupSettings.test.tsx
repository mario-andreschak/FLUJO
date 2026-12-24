import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BackupSettings from '@/frontend/components/Settings/BackupSettings';
import type { BackupJob } from '@/shared/types/backup';
import { answer, job, serve } from '../../helpers/backupServer';

jest.mock('@/frontend/components/Settings/PersonaRecoverySettings', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Settings/StorageUsageSettings', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Settings/CredentialTransferSettings', () => ({ __esModule: true, default: () => null }));

const originalFetch = global.fetch;
const GB = 1_000_000_000;
const PART = 16 * 1024 * 1024;

const chooseAndRestore = (file: File) => {
  fireEvent.change(screen.getByLabelText('Select backup file'), { target: { files: [file] } });
  confirmRestore();
};
const confirmRestore = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Restore from backup' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
};
const later = () => act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
const shown = () => act(async () => { await jest.advanceTimersByTimeAsync(500); });

let saved: string[];
beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  saved = [];
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function save(this: HTMLAnchorElement) { saved.push(this.href); });
});
afterEach(() => { jest.useRealTimers(); global.fetch = originalFetch; jest.restoreAllMocks(); });

it('shows how far a backup is and saves its file by itself when it is ready', async () => {
  const server = serve([]);
  render(<BackupSettings />);
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Create backup' }));
  await shown();
  server.backups[0] = { ...server.backups[0], bytesDone: 50 * GB, bytesTotal: 200 * GB };
  await later();
  expect(screen.getByText('50 GB of 200 GB')).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  expect(saved).toEqual([]);

  server.backups[0] = { ...server.backups[0], state: 'finished', size: 180 * GB, path: '/data/archive.zip', backup: { status: 'complete', selectionResults: {} } };
  await later();
  expect(screen.getByText('180 GB · The file is here: /data/archive.zip')).toBeInTheDocument();
  expect(saved).toEqual([expect.stringContaining('/api/backups/started-0/file?workspace=')]);
  await later();
  expect(saved).toHaveLength(1);
});

it('says what is not in a backup and why', async () => {
  serve([job({ size: GB, backup: { status: 'partial', selectionResults: {} }, leftOut: [
    { selection: 'chatHistory', name: 'plan.pdf', chat: 'Holidays', reason: 'missing' },
    { selection: 'models', name: '', reason: 'unreadable' },
    { selection: 'chatHistory', name: '', reason: 'agent-memory', count: 1200 },
  ] })]);
  render(<BackupSettings />);
  await shown();
  expect(screen.getByText(/could not be saved\. The list below/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Not in this backup' }));
  expect(screen.getByText('plan.pdf (chat “Holidays”): the file is no longer there.')).toBeInTheDocument();
  expect(screen.getByText('Models: could not be read or written.')).toBeInTheDocument();
  expect(screen.getByText(/^Chats of agents with memory: 1,200\./)).toBeInTheDocument();
});

it.each([
  [{ state: 'disk-full', missingBytes: 3 * GB }, 'The disk is full. It goes on by itself as soon as 3 GB more are free.'],
  [{ state: 'waiting' }, 'Starts when the one before it is finished.'],
  [{ kind: 'restore', state: 'failed', error: 'newer' }, 'A newer FLUJO made this backup. Update FLUJO on this computer, then try again.'],
  [{ kind: 'restore', state: 'failed', error: 'invalid' }, 'This file is damaged or is not a FLUJO backup.'],
  [{ kind: 'restore', restore: { success: false, status: 'empty' } }, /has no data for the selected items/],
  [{ kind: 'restore', restore: { success: false, status: 'partial', code: 'HOST_ACCESS_REQUIRED' } }, /^Apps that run as programs .* were left as they are now\./],
] as Array<[Partial<BackupJob>, string | RegExp]>)('tells what happened: %j', async (change, text) => {
  serve([job(change)]);
  render(<BackupSettings />);
  await shown();
  expect(screen.getByText(text)).toBeInTheDocument();
  const again = screen.queryByRole('button', { name: 'Try again' });
  if (change.error === 'invalid' || change.kind !== 'restore') expect(again).toBeNull();
  else expect(again).toBeEnabled();
});

it('sends a large file in parts, goes on where it stopped, and then restores it', async () => {
  const server = serve([]);
  render(<BackupSettings />);
  await shown();
  const file = new File([new Uint8Array(3 * PART)], 'my-backup.zip', { lastModified: 7 });
  server.put = url => (url.searchParams.get('offset') === String(2 * PART) ? answer({}, 400) : undefined);
  chooseAndRestore(file);
  await shown();
  expect(screen.getByText('The file did not arrive completely. Try again: it goes on where it stopped.')).toBeInTheDocument();
  expect(server.calls.some(({ method }) => method === 'DELETE')).toBe(false);

  server.put = () => undefined;
  const before = server.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await shown();
  const parts = server.calls.slice(before).filter(({ method }) => method === 'PUT');
  expect(parts.map(({ url }) => Number(url.searchParams.get('offset')))).toEqual([0, 2 * PART]);
  const uploadId = parts[0].url.pathname.split('/').at(-1);
  expect(server.calls.filter(({ method }) => method === 'POST')).toEqual([expect.objectContaining({
    body: { selections: expect.arrayContaining(['flows', 'chatHistory']), from: { uploadId, fileName: 'my-backup.zip' } },
  })]);
  expect(server.received.size).toBe(1);
  expect(screen.queryByText('Sending my-backup.zip to FLUJO')).toBeNull();
});

it('restores a backup that is kept here without sending it, once (#1509)', async () => {
  const server = serve([job()]);
  render(<BackupSettings />);
  await shown();
  fireEvent.click(screen.getAllByRole('button', { name: 'Restore' })[0]);
  expect(screen.getByText('Selected file: flujo-backup-2026-12-24.zip')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Restore from backup' }));
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await shown();
  const started = server.calls.filter(({ method }) => method === 'POST');
  expect(started).toHaveLength(1);
  expect(started[0].body).toMatchObject({ from: { backupId: 'b1' } });
  expect(screen.queryByText(/^Selected file/)).toBeNull();
});

it('asks before it removes a backup', async () => {
  const server = serve([job()]);
  render(<BackupSettings />);
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(server.backups).toHaveLength(1);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
  await shown();
  expect(server.backups).toEqual([]);
});

it('keeps the chosen file when a restore cannot start', async () => {
  const server = serve([job()]);
  render(<BackupSettings />);
  await shown();
  server.start = () => answer({}, 500);
  fireEvent.click(screen.getAllByRole('button', { name: 'Restore' })[0]);
  confirmRestore();
  await shown();
  await waitFor(() => expect(screen.getByText(/^Restore failed\. Check your backup/).closest('[role="alert"]')).toHaveFocus());
  expect(screen.getByText('Selected file: flujo-backup-2026-12-24.zip')).toBeInTheDocument();
});
