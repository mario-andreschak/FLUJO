import { act, fireEvent, render, screen, within } from '@testing-library/react';
import PersonaRecoverySettings from '@/frontend/components/Settings/PersonaRecoverySettings';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { formatDate } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { LOCALE_STORAGE_KEY, SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import type { PersonaRecoveryRestorePreview } from '@/shared/types/personaRecovery';
import { answer, job, serve } from '../../helpers/backupServer';

const preview: PersonaRecoveryRestorePreview = {
  sourceWorkspace: 'source-workspace', destinationWorkspace: 'new-home', captureId: 'capture', capturedAt: 1, archiveSha256: 'a', archiveBytes: 60_000_000_000,
  destinationExists: false, keptPersonas: [], sourceCounts: { personas: 1, 'persona-memories': 2, flows: 3 }, restoredCounts: {}, changes: {},
  requiredModelIds: ['model-a'], requiredAppNames: ['App A'],
};
const agentsJob = (change: Parameters<typeof job>[0]) => job({ id: 'agents', selections: ['agents'], fileName: 'flujo-agents-backup-2026-12-24.zip', ...change });
const inReview = () => agentsJob({ kind: 'restore', state: 'review', agents: { destination: 'new-home', preview } });

const shown = () => act(async () => { await jest.advanceTimersByTimeAsync(500); });
const named = (name: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Into which workspace?' }), { target: { value: name } });
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await shown(); };

const originalFetch = global.fetch;
let saved: string[];
beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  saved = [];
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function save(this: HTMLAnchorElement) { saved.push(this.href); });
});
afterEach(() => { jest.useRealTimers(); global.fetch = originalFetch; jest.restoreAllMocks(); });

test('a backup of the agents goes on by itself, tells how far it is and is saved when it is ready', async () => {
  const server = serve([job()]);
  render(<PersonaRecoverySettings />);
  await shown();
  expect(screen.getByText(/The file is private and not locked/)).toBeInTheDocument();
  expect(screen.queryByText(/^Backup of/)).not.toBeInTheDocument();
  server.start = body => {
    server.backups = [agentsJob({ state: 'running', bytesDone: 15_000_000_000, bytesTotal: 60_000_000_000 })];
    expect(body).toEqual({ selections: ['agents'] });
    return answer({ backup: server.backups[0] }, 202);
  };
  await press('Make the file');
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');

  server.backups = [agentsJob({ size: 60_000_000_000, leftOut: [
    { selection: 'agents', name: 'collector/aux.txt', reason: 'name' }, { selection: 'agents', name: 'collector/linked', reason: 'link' },
  ] })];
  await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
  expect(saved.map(url => new URL(url).pathname)).toEqual(['/api/backups/agents/file']);
  fireEvent.click(screen.getByRole('button', { name: 'Not in this backup' }));
  expect(screen.getByText(/^collector\/aux\.txt/)).toBeInTheDocument();
  expect(screen.getByText('collector/linked: only points to another place.')).toBeInTheDocument();
});

test('a file is sent in parts, and comes back only after a look at what is in it', async () => {
  const server = serve([]);
  render(<PersonaRecoverySettings />);
  await shown();
  expect(screen.getByRole('button', { name: 'Look inside' })).toBeDisabled();
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File([new Uint8Array(40 * 1024 ** 2)], 'agents.zip')] } });
  named('new-home');
  server.start = body => {
    expect(body).toMatchObject({ selections: ['agents'], destination: 'new-home', from: { fileName: 'agents.zip' } });
    server.backups = [inReview()];
    return answer({ backup: server.backups[0] }, 202);
  };
  await press('Look inside');
  expect(server.calls.filter(({ method }) => method === 'PUT').length).toBeGreaterThan(1);
  expect(screen.getByText('Look at what is in the file before it comes back.')).toBeInTheDocument();

  fireEvent.click(screen.getAllByRole('button', { name: 'Look inside' })[0]);
  await shown();
  const dialog = screen.getByRole('dialog', { name: 'Look inside' });
  expect(within(dialog).getByText(/1 agents with memory, 2 things they know/)).toBeInTheDocument();
  expect(within(dialog).getByText(/Nothing starts by itself/)).toBeInTheDocument();
  expect(server.calls.some(({ method, url }) => method === 'POST' && url.pathname === '/api/backups/agents')).toBe(false);
  server.backups = [agentsJob({ kind: 'restore', agents: { destination: 'new-home', preview }, restore: { success: true, status: 'complete' } })];
  fireEvent.click(within(dialog).getByRole('button', { name: 'Bring back' }));
  await shown();
  expect(server.calls.find(({ method, url }) => method === 'POST' && url.pathname === '/api/backups/agents')?.body).toEqual({ confirmed: true });
  expect(screen.getByText(/They are in new-home now/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open this workspace' })).toHaveAttribute('href', expect.stringContaining('workspace=new-home'));
});

test('agents come back into the open workspace unless another one is named, and those that are there stay as they are', async () => {
  const kept = { ...preview, destinationWorkspace: getSelectedWorkspace(), destinationExists: true, keptPersonas: ['Ada', 'Grace'] };
  const server = serve([agentsJob({ kind: 'restore', state: 'review', agents: { destination: getSelectedWorkspace(), preview: kept } })]);
  render(<PersonaRecoverySettings />);
  await shown();
  expect(screen.getByRole('textbox', { name: 'Into which workspace?' })).toHaveValue(getSelectedWorkspace());
  fireEvent.click(screen.getAllByRole('button', { name: 'Look inside' })[0]);
  await shown();
  const dialog = screen.getByRole('dialog', { name: 'Look inside' });
  const stay = translate('en', 'settings.personaRecovery.kept', { names: 'Ada and Grace' });
  expect(within(dialog).getByText(translate('en', 'settings.personaRecovery.addsMissing'))).toBeInTheDocument();
  expect(within(dialog).getByText(stay)).toBeInTheDocument();
  server.backups = [agentsJob({ kind: 'restore', agents: { destination: getSelectedWorkspace(), preview: kept }, restore: { success: true, status: 'complete' } })];
  fireEvent.click(within(dialog).getByRole('button', { name: 'Bring back' }));
  await shown();
  expect(screen.getByText(stay)).toBeInTheDocument();
});

test.each([
  [403, 'settings.personaRecovery.localOnly'], [423, 'settings.personaRecovery.locked'],
  [507, 'settings.backup.sendingDiskFull'], [500, 'settings.personaRecovery.notStarted'],
] as const)('says what to do when FLUJO answers with %s', async (status, key) => {
  const server = serve([]);
  render(<PersonaRecoverySettings />);
  await shown();
  server.start = () => answer({ error: 'Raw backend diagnostic' }, status);
  await press('Make the file');
  expect(screen.getByText(translate('en', key)).closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByText('Raw backend diagnostic')).not.toBeInTheDocument();
});

test.each(SUPPORTED_LOCALES)('shows what is in the file in $code', async ({ code }) => {
  localStorage.setItem(LOCALE_STORAGE_KEY, code);
  serve([inReview()]);
  render(<I18nProvider><PersonaRecoverySettings /></I18nProvider>);
  await shown();
  fireEvent.click(screen.getAllByRole('button', { name: translate(code, 'settings.personaRecovery.inspect') })[0]);
  await shown();
  const date = formatDate(code, 1, { dateStyle: 'medium', timeStyle: 'medium' });
  expect(within(screen.getByRole('dialog')).getByText(translate(code, 'settings.personaRecovery.source', { workspace: 'source-workspace', date }))).toBeInTheDocument();
});
