import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PackageInstallWizard from '@/frontend/components/Packages/PackageInstallWizard';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { showDetails } from '../../helpers/showDetails';
import type { InstallPreview, InstallSummary, PackageValueUse } from '@/shared/types/package/install';

const install = jest.fn();
const takeChange = jest.fn();
jest.mock('@/frontend/services/packages', () => ({
  packageService: { install: (...args: unknown[]) => install(...args), takeChange: (...args: unknown[]) => takeChange(...args) },
}));

const NOTHING = { created: [], updated: [], skipped: [], disabled: [], errors: [], servers: [], missingGlobals: [] };
const EMPTY: InstallPreview = { servers: [], models: [], installedModels: [], flows: [], plannedExecutions: [], secrets: [], globals: [], missingGlobals: [] };
const looked = (preview: Partial<InstallPreview> = {}, rest: Partial<InstallSummary> = {}) =>
  ({ ...NOTHING, ok: true, dryRun: true, package: { name: 'Example', version: '1.4.2' }, preview: { ...EMPTY, ...preview }, ...rest });
const installed = (rest: Partial<InstallSummary> = {}) => ({ ...NOTHING, ok: true, dryRun: false, ...rest });

const show = () => {
  const on = { onClose: jest.fn(), onInstalled: jest.fn(), onShow: jest.fn() };
  render(<I18nProvider><PackageInstallWizard from={{ packageId: '@anna/example' }} packageName="Example" {...on} /></I18nProvider>);
  return on;
};
const press = async () => fireEvent.click(await screen.findByRole('button', { name: 'Install' }));

describe('PackageInstallWizard', () => {
  beforeEach(() => { install.mockReset(); });

  it('changes nothing here before the button is pressed, and then installs exactly what was shown', async () => {
    const reviewDigest = 'a'.repeat(64);
    install.mockResolvedValueOnce(looked({}, { reviewDigest })).mockResolvedValueOnce(installed({ created: [{ type: 'flow', name: 'Writer', id: 'writer' }] }));
    const { onInstalled, onShow } = show();
    await screen.findByRole('button', { name: 'Install' });
    expect(install.mock.calls).toEqual([[{ from: { packageId: '@anna/example' }, version: undefined, consentGranted: false }]]);

    await press();
    fireEvent.click(await screen.findByRole('button', { name: 'Show it' }));
    expect(install).toHaveBeenLastCalledWith(expect.objectContaining({ version: '1.4.2', reviewDigest, consentGranted: true }));
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(onShow).toHaveBeenCalledWith('writer');
  });

  it('says in the words of the person what still needs them, with the way to the app', async () => {
    install.mockResolvedValueOnce(looked()).mockResolvedValueOnce(installed({ steps: [
      { order: 1, phase: 'server', entityType: 'server', name: 'files', id: 'files-2', status: 'disabled', note: 'app-is-off', detail: 'Switched off, as in the package' },
      { order: 2, phase: 'server', entityType: 'server', name: 'mail', id: 'mail', status: 'needs-key', needs: ['KEY'], detail: 'Asks for KEY.' },
    ] }));
    show();
    await press();
    expect(await screen.findByText(/^This app is switched off, as it was where the agent comes from/)).toBeInTheDocument();
    expect(screen.queryByText('Switched off, as in the package')).toBeNull();
    expect(screen.getByRole('link', { name: 'Show the app files' })).toHaveAttribute('href', expect.stringContaining('files-2'));
    expect(screen.getByRole('link', { name: 'Show the app mail' })).toBeInTheDocument();
  });

  it('says what stayed as the person had it, and takes the one of the package or gives it back', async () => {
    install.mockResolvedValueOnce(looked()).mockResolvedValueOnce(installed({
      package: { name: 'example', version: '2.0.0' },
      kept: [
        { type: 'plannedExecution', id: 'nightly', name: 'Nightly', changed: [['trigger', 'cron'], ['prompt']], unknown: [], canTake: true },
        { type: 'server', id: 'notes', name: 'Notes', changed: [], unknown: [['env', 'REGION'], ['args', '1'], ['source', 'version']], canTake: true },
        { type: 'model', id: 'ai', name: 'Author AI', changed: [['name'], ['provider']], unknown: [], address: 'claude.example', canTake: true },
      ],
    }));
    show();
    await press();
    const [nightly, notes, ai] = within(await screen.findByRole('region', { name: 'Yours stays' })).getAllByRole('listitem');
    expect(nightly).toHaveTextContent('You and the package both changed this: when it starts and what it says to the agent. What you set stays.');
    expect(notes).toHaveTextContent('REGION and the version and how it starts. FLUJO does not know whether you changed it');

    takeChange.mockRejectedValueOnce(Object.assign(new Error('no'), { code: 'HOST_ACCESS_REQUIRED' })).mockResolvedValue({ needsKey: false });
    fireEvent.click(within(nightly).getByRole('button', { name: 'Take the package’s' }));
    expect(await within(nightly).findByRole('alert')).toHaveTextContent('That could not be changed.');
    fireEvent.click(within(nightly).getByRole('button', { name: 'Take the package’s' }));
    fireEvent.click(await within(nightly).findByRole('button', { name: 'Undo' }));
    await within(nightly).findByRole('button', { name: 'Take the package’s' });
    expect(takeChange.mock.calls.map(([change]) => change)).toEqual(['package', 'package', 'mine'].map(whose => ({ packageName: 'example', type: 'plannedExecution', id: 'nightly', whose })));

    expect(ai).toHaveTextContent('You and the package both changed this: which AI it is. What you set stays. With the package’s, it goes to claude.example.');
    takeChange.mockResolvedValueOnce({ needsKey: true });
    fireEvent.click(within(ai).getByRole('button', { name: 'Take the package’s' }));
    await within(ai).findByRole('button', { name: 'Undo' });
    expect(ai).toHaveTextContent('This is now as the package has it. It needs a key for this address.');
  });

  it('says in which agents the person and the package changed the same, with the way to the version that does not count now', async () => {
    install.mockResolvedValueOnce(looked({ installedVersion: '1.4.1' })).mockResolvedValueOnce(installed({ agents: [
      { id: 'writer', name: 'Writer', isBoth: true, goneSteps: ['Check', 'Sign'] },
      { id: 'reader', name: 'Reader', isRebuilt: true },
    ] }));
    show();
    expect(await screen.findByText(/What you changed in its agents, automations, apps and AIs stays\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByText('You and the package changed the same here. Yours stays; the package’s is under “Versions”. The package took out what you had changed here: Check and Sign. You find it under “Versions”.')).toBeInTheDocument();
    expect(screen.getByText(/^You and the package both connected the steps in a new way\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Versions: Reader' })).toHaveAttribute('href', '/flows?flow=reader&mode=edit&tab=versions');
  });

  it('says why a file cannot be opened, and what it brings that this FLUJO does not know', async () => {
    install.mockResolvedValueOnce({ ...NOTHING, ok: false, dryRun: true, problem: 'newer' });
    const { onClose } = show();
    expect(await screen.findByText(/made with a newer FLUJO/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    cleanup();

    install.mockResolvedValueOnce(looked({ installedVersion: '1.0.0', leftOut: [{ of: 'Author AI', setting: 'telepathy' }, { of: 'Author AI', setting: 'clairvoyance' }, { of: '', setting: 'spells' }], missingApps: ['notes'], models: [{ id: 'm1', displayName: 'Author AI', onlyThere: true }], installedModels: [{ id: 'mine', displayName: 'My AI', name: 'my-ai' }] }));
    show();
    expect(await screen.findByText('Author AI: 2 settings')).toBeInTheDocument();
    expect(screen.getByText('The package itself: 1 setting')).toBeInTheDocument();
    expect(screen.getByText(/uses apps that are not here: notes/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update' })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Instead of Author AI' }));
    expect(screen.getAllByRole('option').map(({ textContent }) => textContent)).toEqual(['My AI']);
  });

  it('shows the commands a package runs before it is installed', async () => {
    const app = { localName: 'notes', source: 'github:anna/notes', requiredEnvMissing: [], transport: 'stdio', sourceType: 'github', disabled: false, argTemplates: [], env: [], headers: [], installCommand: 'npm install', buildCommand: 'npm run build' } as const;
    install.mockResolvedValueOnce(looked({ serverDetails: [{ ...app, requiredEnvMissing: [], argTemplates: [], env: [], headers: [] }] }));
    show();
    const warning = await screen.findByRole('alert');
    expect(within(warning).getByText('npm install')).toBeVisible();
    expect(within(warning).getByText('npm run build')).toBeVisible();
  });

  it('lets an AI that is here do the work, and asks for the key of the other one only when that is chosen', async () => {
    install.mockResolvedValueOnce(looked({
      models: [{ id: 'm1', displayName: 'Author AI' }],
      installedModels: [{ id: 'mine', displayName: 'My AI', name: 'my-ai' }],
      secretDetails: [{ key: 'SECRET_AUTHOR', description: 'Key of Author AI', required: true, provided: false, usedBy: [{ type: 'model', name: 'Author AI' }] }],
    })).mockResolvedValue(installed());
    show();
    const choice = await screen.findByRole('combobox', { name: 'Instead of Author AI' });
    expect(choice).toHaveTextContent('My AI');
    expect(screen.queryByLabelText('Key of Author AI')).toBeNull();

    fireEvent.mouseDown(choice);
    fireEvent.click(await screen.findByRole('option', { name: 'Add Author AI' }));
    fireEvent.change(await screen.findByLabelText('Key of Author AI'), { target: { value: 'k-1' } });
    await press();
    await waitFor(() => expect(install).toHaveBeenLastCalledWith(expect.objectContaining({ secrets: { SECRET_AUTHOR: 'k-1' }, modelMappings: {} })));
  });

  it('says where each value goes, also a saved one nobody types, and nothing about an AI that was replaced', async () => {
    const uses = (...usedBy: PackageValueUse[]) => ({ required: true, isSecret: true, usedBy });
    install.mockResolvedValueOnce(looked({
      models: [{ id: 'm1', displayName: 'Author AI' }, { id: 'm2', displayName: 'Critic AI' }],
      installedModels: [{ id: 'mine', displayName: 'My AI', name: 'my-ai' }],
      modelMappings: { m1: '', m2: 'mine' },
      globalDetails: [
        { name: 'SAVED', present: true, ...uses({ type: 'model', name: 'Author AI', addresses: ['api.example.com'] }, { type: 'server', name: 'notes', runsHere: true }) },
        { name: 'TYPED', present: false, ...uses({ type: 'server', name: 'web', addresses: ['mcp.example.com'] }) },
        { name: 'REPLACED', present: false, ...uses({ type: 'model', name: 'Critic AI', addresses: ['api.example.com'] }) },
      ],
    }));
    show();
    const saved = await screen.findByLabelText('SAVED');
    expect(saved).toHaveAccessibleDescription(expect.stringMatching(/Already saved.*Goes to api\.example\.com for the AI Author AI\..*Goes to the app notes on this computer\./));
    expect(screen.getByLabelText('TYPED')).toHaveAccessibleDescription('Goes to mcp.example.com for the app web.');
    expect(screen.queryByLabelText('REPLACED')).toBeNull();
  });

  it('saves the values a package asks for, a secret one as a secret, before anything is installed', async () => {
    const order: unknown[] = [];
    const previousFetch = global.fetch;
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      order.push([url, JSON.parse(String(init.body)).variables]);
      return { ok: true, json: async () => ({ success: true }) };
    }) as unknown as typeof fetch;
    try {
      const value = (name: string, isSecret: boolean) => ({ name, isSecret, present: false, required: true, usedBy: [] });
      install.mockResolvedValueOnce(looked({ globalDetails: [value('CITY', false), value('WEATHER_KEY', true)] }))
        .mockImplementation(async () => { order.push('install'); return installed(); });
      show();
      fireEvent.change(await screen.findByLabelText('CITY'), { target: { value: 'Berlin' } });
      fireEvent.change(screen.getByLabelText('WEATHER_KEY'), { target: { value: 'k-1' } });
      await press();
      await waitFor(() => expect(order).toEqual([
        ['/api/env', { CITY: { value: 'Berlin', metadata: { isSecret: false } }, WEATHER_KEY: { value: 'k-1', metadata: { isSecret: true } } }],
        'install',
      ]));
    } finally {
      global.fetch = previousFetch;
    }
  });

  it('says why a package cannot be read, and goes on from there when an installation failed', async () => {
    install
      .mockResolvedValueOnce(looked())
      .mockResolvedValueOnce(installed({ ok: false, errors: ['The disk is full'] }))
      .mockResolvedValueOnce({ ...NOTHING, ok: false, dryRun: true, errors: ['No such package'] });
    show();
    await press();
    await screen.findByRole('button', { name: 'Try again' });
    await showDetails();
    expect(screen.getByText('The disk is full')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('This package could not be read.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
  });
});
