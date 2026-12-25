import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PackageInstallWizard from '@/frontend/components/Packages/PackageInstallWizard';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { InstallPreview, InstallSummary, PackageValueUse } from '@/shared/types/package/install';

const installFromRegistry = jest.fn();
jest.mock('@/frontend/services/packages', () => ({
  packageService: { installFromRegistry: (...args: unknown[]) => installFromRegistry(...args) },
}));

const NOTHING = { created: [], updated: [], skipped: [], disabled: [], errors: [], servers: [], missingGlobals: [] };
const EMPTY: InstallPreview = { servers: [], models: [], installedModels: [], flows: [], plannedExecutions: [], secrets: [], globals: [], missingGlobals: [] };
const looked = (preview: Partial<InstallPreview> = {}, rest: Partial<InstallSummary> = {}) =>
  ({ ...NOTHING, ok: true, dryRun: true, package: { name: 'Example', version: '1.4.2' }, preview: { ...EMPTY, ...preview }, ...rest });
const installed = (rest: Partial<InstallSummary> = {}) => ({ ...NOTHING, ok: true, dryRun: false, ...rest });

const show = () => {
  const on = { onClose: jest.fn(), onInstalled: jest.fn(), onShow: jest.fn() };
  render(<I18nProvider><PackageInstallWizard packageId="@anna/example" packageName="Example" {...on} /></I18nProvider>);
  return on;
};
const press = async () => fireEvent.click(await screen.findByRole('button', { name: 'Install' }));

describe('PackageInstallWizard', () => {
  beforeEach(() => { installFromRegistry.mockReset(); });

  it('changes nothing here before the button is pressed, and then installs exactly what was shown', async () => {
    const reviewDigest = 'a'.repeat(64);
    installFromRegistry.mockResolvedValueOnce(looked({}, { reviewDigest })).mockResolvedValueOnce(installed({ created: [{ type: 'flow', name: 'Writer', id: 'writer' }] }));
    const { onInstalled, onShow } = show();
    await screen.findByRole('button', { name: 'Install' });
    expect(installFromRegistry.mock.calls).toEqual([[{ packageId: '@anna/example', version: undefined, consentGranted: false }]]);

    await press();
    fireEvent.click(await screen.findByRole('button', { name: 'Show it' }));
    expect(installFromRegistry).toHaveBeenLastCalledWith(expect.objectContaining({ version: '1.4.2', reviewDigest, consentGranted: true }));
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(onShow).toHaveBeenCalledWith('writer');
  });

  it('shows the commands a package runs before it is installed', async () => {
    const app = { localName: 'notes', source: 'github:anna/notes', requiredEnvMissing: [], transport: 'stdio', sourceType: 'github', disabled: false, argTemplates: [], env: [], headers: [], installCommand: 'npm install', buildCommand: 'npm run build' } as const;
    installFromRegistry.mockResolvedValueOnce(looked({ serverDetails: [{ ...app, requiredEnvMissing: [], argTemplates: [], env: [], headers: [] }] }));
    show();
    const warning = await screen.findByRole('alert');
    expect(within(warning).getByText('npm install')).toBeVisible();
    expect(within(warning).getByText('npm run build')).toBeVisible();
  });

  it('lets an AI that is here do the work, and asks for the key of the other one only when that is chosen', async () => {
    installFromRegistry.mockResolvedValueOnce(looked({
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
    await waitFor(() => expect(installFromRegistry).toHaveBeenLastCalledWith(expect.objectContaining({ secrets: { SECRET_AUTHOR: 'k-1' }, modelMappings: {} })));
  });

  it('says where each value goes, also a saved one nobody types, and nothing about an AI that was replaced', async () => {
    const uses = (...usedBy: PackageValueUse[]) => ({ required: true, isSecret: true, usedBy });
    installFromRegistry.mockResolvedValueOnce(looked({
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
      return { ok: true };
    }) as unknown as typeof fetch;
    try {
      const value = (name: string, isSecret: boolean) => ({ name, isSecret, present: false, required: true, usedBy: [] });
      installFromRegistry.mockResolvedValueOnce(looked({ globalDetails: [value('CITY', false), value('WEATHER_KEY', true)] }))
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
    installFromRegistry
      .mockResolvedValueOnce(looked())
      .mockResolvedValueOnce(installed({ ok: false, errors: ['The disk is full'] }))
      .mockResolvedValueOnce({ ...NOTHING, ok: false, dryRun: true, errors: ['No such package'] });
    show();
    await press();
    expect(await screen.findByText('The disk is full')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('This package could not be read.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
  });
});
