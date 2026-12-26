import { act, fireEvent, render, screen, within } from '@testing-library/react';
import CreateBackupSettings from '@/frontend/components/Settings/CreateBackupSettings';
import RestoreBackupSettings from '@/frontend/components/Settings/RestoreBackupSettings';
import type { BackupJob } from '@/shared/types/backup';
import { answer, job, serve } from '../../helpers/backupServer';


const originalFetch = global.fetch;
const BackupSettings = () => <><CreateBackupSettings open={false} /><RestoreBackupSettings open={false} /></>;
const GB = 1_000_000_000;
const PART = 16 * 1024 * 1024;

const chooseAndRestore = (file: File) => {
  fireEvent.change(screen.getByLabelText('Choose the file'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Bring back a backup' }));
};
const confirmRestore = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' }));
const later = () => act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
const shown = async () => {
  await act(async () => { await jest.advanceTimersByTimeAsync(500); });
  for (const name of ['Your backups', 'Backups you brought back']) {
    const list = screen.queryByRole('button', { name, expanded: false });
    if (list) fireEvent.click(list);
  }
};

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
  fireEvent.click(screen.getByRole('button', { name: 'Make a backup' }));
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
  expect(screen.getByText('AI models: could not be read or written.')).toBeInTheDocument();
  expect(screen.getByText(/^Chats of agents with memory: 1,200\./)).toBeInTheDocument();
});

it.each([
  [{ state: 'disk-full', missingBytes: 3 * GB }, 'The disk is full. It goes on by itself as soon as 3 GB more are free.'],
  [{ state: 'waiting' }, 'Starts when the one before it is finished.'],
  [{ state: 'failed', selections: [] }, 'This backup cannot be used any more. Make a new one above.'],
  [{ kind: 'restore', state: 'failed', error: 'newer' }, 'A newer FLUJO made this backup. Update FLUJO on this computer, then try again.'],
  [{ kind: 'restore', state: 'failed', error: 'invalid' }, 'This file is damaged or is not a FLUJO backup.'],
  [{ kind: 'restore', restore: { success: false, status: 'empty' } }, /There is nothing of that in this file/],
  [{ kind: 'restore', restore: { success: false, status: 'partial', retryHelps: true, code: 'HOST_ACCESS_REQUIRED' } }, /^Apps that run as programs .* were left as they are now\./],
] as Array<[Partial<BackupJob>, string | RegExp]>)('tells what happened: %j', async (change, text) => {
  serve([job(change)]);
  render(<BackupSettings />);
  await shown();
  expect(screen.getByText(text)).toBeInTheDocument();
  const again = screen.queryByRole('button', { name: 'Try again' });
  if (change.error !== 'newer' && !change.restore?.retryHelps) expect(again).toBeNull();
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
    body: { selections: expect.arrayContaining(['flows', 'chatHistory']), from: { uploadId, fileName: 'my-backup.zip' }, look: true },
  })]);
  expect(server.received.size).toBe(1);
  expect(screen.queryByText('Sending my-backup.zip to FLUJO')).toBeNull();
});

it('says that automations came back switched off, and leads to them', async () => {
  serve([job({ kind: 'restore', restore: {
    success: true, status: 'complete', automations: { switchedOff: 2, newAddress: 1 }, selectionResults: { automations: { restored: 3, failed: 0 } },
  } })]);
  render(<BackupSettings />);
  await shown();
  expect(screen.getByText(/^2 automations are switched off, so that they do not run on two computers at once\./)).toBeInTheDocument();
  expect(screen.getByText(/^1 automation has a new web address/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open the automations' })).toHaveAttribute('href', expect.stringContaining('/automation/triggers'));
});

it('says "Everything is back" only when it is so, else what needs the person by name and where', async () => {
  const restore = { success: true, status: 'complete' as const, selectionResults: { models: { restored: 1, failed: 0 } } };
  serve([job({ id: 'a', kind: 'restore', restore })]);
  const { unmount } = render(<BackupSettings />);
  await shown();
  expect(screen.getByText(/^Everything is back\./)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Open the apps' })).toBeNull();
  unmount();

  serve([job({ id: 'a', kind: 'restore', restore: { ...restore, stillNeeded: [
    { selection: 'models', name: 'GPT', what: 'key' }, { selection: 'models', name: 'Mistral', what: 'key' },
    { selection: 'mcpServers', name: 'mail', what: 'files' }, { selection: 'mcpServers', name: 'github', what: 'key' }, { selection: 'mcpServers', name: 'notes', what: 'sign-in' },
  ] } })]);
  render(<BackupSettings />);
  await shown();
  expect(screen.queryByText(/^Everything is back\./)).toBeNull();
  for (const text of ['AI models that need their key again: GPT and Mistral', 'Apps to install again: mail', 'Apps that need their key again: github', 'Apps where you sign in again: notes']) {
    expect(screen.getByText(text)).toBeInTheDocument();
  }
  expect(screen.getByRole('link', { name: 'Open the AI models' })).toHaveAttribute('href', expect.stringContaining('/models'));
  expect(screen.getByRole('link', { name: 'Open the apps' })).toHaveAttribute('href', expect.stringContaining('/mcp'));
});

it('restores a backup that is kept here without sending it, once (#1509)', async () => {
  const server = serve([job()]);
  render(<BackupSettings />);
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
  await shown();
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await shown();
  expect(server.calls.filter(({ method }) => method === 'POST').map(({ url, body }) => [url.pathname, body])).toEqual([
    ['/api/backups', { selections: ['flows'], from: { backupId: 'b1' }, look: true }],
    ['/api/backups/started-1', { confirmed: true }],
  ]);
  expect(screen.getByText('Bringing back flujo-backup-2026-12-24.zip')).toBeInTheDocument();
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

it('says when a kept backup could not come back, and it stays', async () => {
  const server = serve([job()]);
  render(<BackupSettings />);
  await shown();
  server.start = () => answer({}, 500);
  fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
  await shown();
  expect(screen.getByRole('alert')).toHaveTextContent('That did not work. Check the file');
  expect(screen.getByRole('button', { name: 'Bring it back' })).toBeInTheDocument();
});

it('asks before a backup changes anything: where it is from, where it goes, what it replaces', async () => {
  const server = serve([job()]);
  server.preview = {
    madeAt: Date.UTC(2026, 11, 20, 9), from: { name: 'office', title: 'Office' }, isOfAnother: true,
    parts: [{ selection: 'chatHistory', inFile: 1120, replaced: 14 }, { selection: 'flows', inFile: 3, replaced: 0 }, { selection: 'settings', inFile: 1, replaced: 1 }],
  };
  render(<BackupSettings />);
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
  await shown();
  const question = screen.getByRole('dialog');
  for (const text of [/^This backup was made in “Office” on Dec 20, 2026/, /It goes into another workspace: “Main workspace”/, /1,120 · 14 take the place of yours/, /take the place of yours$/, /Everything else you have stays, and so do your keys\. You can undo this for 30 days\./]) {
    expect(within(question).getAllByText(text)).not.toHaveLength(0);
  }
  expect(server.calls.filter(({ url }) => url.pathname === '/api/backups/started-1')).toEqual([]);
  fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
  await shown();
  expect(server.backups.map(({ id }) => id)).toEqual(['b1']);
});

it('puts everything back as it was, and says how much stayed', async () => {
  const restore = { success: true, status: 'complete' as const, selectionResults: { flows: { restored: 3, failed: 0 } } };
  const server = serve([job({ kind: 'restore', restore, undoUntil: Date.UTC(2027, 0, 24) })]);
  render(<BackupSettings />);
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Undo' }));
  await shown();
  expect(server.calls.find(({ method }) => method === 'POST')).toMatchObject({ body: { undo: true } });
  server.backups = [{ ...server.backups[0], state: 'finished', undoUntil: undefined, undone: { kept: 2 } }];
  await later();
  expect(screen.getByText('Undone, except for 2 things you changed since.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});
