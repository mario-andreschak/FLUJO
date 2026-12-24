import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mockUseAskFlujo, mockUseAskFlujoPage } from '@/frontend/__tests__/mocks/askFlujoContext';

jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: mockUseAskFlujo,
  useAskFlujoPage: mockUseAskFlujoPage,
}));

jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({
  __esModule: true,
  default: () => null,
}));

const searchRegistryMock = jest.fn();
const installFromRegistryMock = jest.fn();
const getRegistryStatusMock = jest.fn();
const deletePackageMock = jest.fn();

jest.mock('@/frontend/services/packages', () => ({
  packageService: {
    searchRegistry: (...args: unknown[]) => searchRegistryMock(...args),
    installFromRegistry: (...args: unknown[]) => installFromRegistryMock(...args),
  },
}));

jest.mock('@/frontend/services/registry', () => ({
  registryService: {
    getStatus: (...args: unknown[]) => getRegistryStatusMock(...args),
    deletePackage: (...args: unknown[]) => deletePackageMock(...args),
  },
}));

import InstallPackageCard from '@/frontend/components/Packages/InstallPackageCard';

describe('InstallPackageCard', () => {
  beforeEach(() => {
    searchRegistryMock.mockReset();
    installFromRegistryMock.mockReset();
    getRegistryStatusMock.mockReset();
    deletePackageMock.mockReset();

    searchRegistryMock.mockResolvedValue({
      items: [
        {
          id: 'example-package',
          name: 'Example package',
          handle: '@publisher/example-package',
          latestVersion: '1.0.0',
          description: 'A package with a secret',
          tags: [],
          downloads: 0,
        },
      ],
    });

    installFromRegistryMock.mockResolvedValue({
      ok: true,
      dryRun: true,
      package: { name: 'Example package', version: '1.0.0' },
      preview: {
        servers: [],
        models: [],
        flows: [],
        plannedExecutions: [],
        secrets: [
          {
            key: 'API_KEY',
            label: 'API key',
            required: true,
            provided: false,
          },
        ],
        globals: [],
        missingGlobals: [],
      },
      created: [],
      updated: [],
      skipped: [],
      disabled: [],
      servers: [],
      errors: [],
      missingGlobals: [],
    });
    getRegistryStatusMock.mockResolvedValue({
      signedIn: true,
      publisherHandle: 'publisher',
      isConfirmed: true,
      hasToken: true,
      token: '********',
      email: 'publisher@example.com',
    });
    deletePackageMock.mockResolvedValue({ ok: true });
  });


  it('shows repository-provided commands before installing a GitHub server', async () => {
    installFromRegistryMock.mockResolvedValueOnce({
      ok: true,
      dryRun: true,
      package: { name: 'Example package', version: '1.0.0' },
      preview: {
        servers: [
          {
            localName: 'github-server',
            source: 'https://github.com/example/server',
            requiredEnvMissing: [],
            installCommand: 'pnpm install --frozen-lockfile',
            buildCommand: 'pnpm run build',
          },
        ],
        models: [],
        installedModels: [],
        flows: [],
        plannedExecutions: [],
        secrets: [],
        globals: [],
        missingGlobals: [],
      },
      created: [],
      updated: [],
      skipped: [],
      disabled: [],
      servers: [],
      errors: [],
      missingGlobals: [],
    });

    render(<InstallPackageCard />);
    fireEvent.click(await screen.findByText('Example package'));

    expect(await screen.findByText(/repository-provided commands on your machine/i)).toBeInTheDocument();
    expect(
      screen.getByText(/repository-provided commands on your machine/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Install command')).toBeInTheDocument();
    expect(screen.getByText('pnpm install --frozen-lockfile')).toBeInTheDocument();
    expect(screen.getByText('Build command')).toBeInTheDocument();
    expect(screen.getByText('pnpm run build')).toBeInTheDocument();
  });
  it('shows and hides a package secret when its visibility button is toggled', async () => {
    render(<InstallPackageCard />);

    fireEvent.click(await screen.findByText('Example package'));

    const secretInput = await screen.findByLabelText('API key');
    expect(secretInput).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: 'Show secret' }));
    expect(secretInput).toHaveAttribute('type', 'text');

    fireEvent.click(screen.getByRole('button', { name: 'Hide secret' }));
    expect(secretInput).toHaveAttribute('type', 'password');
  });

  it('lets the signed-in publisher permanently delete their package after confirmation', async () => {
    render(<InstallPackageCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete Example package' }));
    expect(screen.getByText('Delete package?')).toBeInTheDocument();
    expect(screen.getByText(/all of its published versions/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete package' }));

    await waitFor(() => expect(deletePackageMock).toHaveBeenCalledWith('example-package'));
  });

  it('shows the results of the last search when an earlier one answers later (#1509)', async () => {
    render(<InstallPackageCard />);
    await screen.findByText('Example package');
    const answers = new Map<string, (value: unknown) => void>();
    searchRegistryMock.mockImplementation(({ q }: { q?: string }) => new Promise((resolve) => { answers.set(q ?? '', resolve); }));
    const box = screen.getByPlaceholderText(/search published packages/i);
    for (const q of ['alpha', 'zzz']) {
      fireEvent.change(box, { target: { value: q } });
      fireEvent.keyDown(box, { key: 'Enter' });
    }
    const pkg = (name: string) => ({ items: [{ id: name, name, handle: `@p/${name}`, latestVersion: '1.0.0', description: '', tags: [], downloads: 0 }] });
    await act(async () => answers.get('zzz')!({ items: [] }));
    await act(async () => answers.get('alpha')!(pkg('Alpha package')));
    expect(screen.queryByText('Alpha package')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'other' } });
    expect(screen.getByText(/zzz/)).toBeInTheDocument();
    expect(screen.queryByText(/other/)).not.toBeInTheDocument();
  });

  it('goes on while scrolling, and waits for the person after an error', async () => {
    let scrolledTo: () => void = () => {};
    class Observer {
      constructor(callback: IntersectionObserverCallback) {
        scrolledTo = () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }
      observe() {}
      disconnect() { scrolledTo = () => {}; }
    }
    const before = window.IntersectionObserver;
    window.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
    const all = ['One', 'Two', 'Three'].map((name) => ({ id: name, name, handle: `@p/${name}`, latestVersion: '1.0.0', description: '', tags: [], downloads: 0 }));
    let offline = false;
    searchRegistryMock.mockImplementation(async ({ page }: { page: number }) => {
      if (offline) throw new Error('Registry is down');
      return { items: [all[page - 1]], page, pageSize: 1, total: 3 };
    });
    try {
      render(<InstallPackageCard />);
      await screen.findByText('One');
      await act(async () => scrolledTo());
      expect(await screen.findByText('Two')).toBeInTheDocument();
      offline = true;
      await act(async () => scrolledTo());
      expect(await screen.findByText('Registry is down')).toBeInTheDocument();
      expect(screen.getByText('Two')).toBeInTheDocument();
      const asked = searchRegistryMock.mock.calls.length;
      await act(async () => scrolledTo());
      expect(searchRegistryMock.mock.calls).toHaveLength(asked);
      offline = false;
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
      expect(await screen.findByText('Three')).toBeInTheDocument();
      expect(screen.queryByText('Registry is down')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    } finally {
      window.IntersectionObserver = before;
    }
  });

  it('hides the empty-results line after a failed search and its error are closed (#1509)', async () => {
    render(<InstallPackageCard />);
    await screen.findByText('Example package');
    searchRegistryMock.mockRejectedValueOnce(new Error('Registry is down'));
    const box = screen.getByPlaceholderText(/search published packages/i);
    fireEvent.change(box, { target: { value: 'beta' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button'));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.queryByText(/No packages match/)).not.toBeInTheDocument();
  });

  it('does not show delete controls on another publisher’s package', async () => {
    getRegistryStatusMock.mockResolvedValue({
      signedIn: true,
      publisherHandle: 'someone-else',
      isConfirmed: true,
      hasToken: true,
      token: '********',
      email: 'other@example.com',
    });

    render(<InstallPackageCard />);

    await screen.findByText('Example package');
    await waitFor(() => expect(getRegistryStatusMock).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Delete Example package' })).not.toBeInTheDocument();
  });

  it('guides the user through substituting a package model with an installed model', async () => {
    installFromRegistryMock
      .mockResolvedValueOnce({
        ok: true,
        dryRun: true,
        package: { name: 'Example package', version: '1.0.0' },
        preview: {
          servers: [],
          models: [{ id: 'package-model', displayName: 'Package Claude' }],
          installedModels: [
            { id: 'installed-model', displayName: 'My Claude', name: 'claude-sonnet' },
          ],
          flows: [{ name: 'Example flow' }],
          plannedExecutions: [],
          secrets: [],
          globals: [],
          missingGlobals: [],
        },
        created: [],
        updated: [],
        skipped: [],
        disabled: [],
        servers: [],
        errors: [],
        missingGlobals: [],
      })
      .mockResolvedValueOnce({
        ok: true,
        dryRun: false,
        package: { name: 'Example package', version: '1.0.0' },
        created: [],
        updated: [],
        skipped: [],
        disabled: [],
        servers: [],
        errors: [],
        missingGlobals: [],
      });

    render(<InstallPackageCard />);
    fireEvent.click(await screen.findByText('Example package'));

    expect(await screen.findByText(/created with models that are not installed/i)).toBeInTheDocument();
    const continueButton = screen.getByRole('button', { name: /Continue to review/i });
    expect(continueButton).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Use one of yours' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use My Claude' }));
    expect(continueButton).toBeEnabled();

    fireEvent.click(continueButton);
    expect(screen.getByRole('heading', { name: 'Review and install' })).toBeInTheDocument();
    expect(screen.getByText('My Claude')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Install package' }));

    await waitFor(() => {
      expect(installFromRegistryMock).toHaveBeenLastCalledWith(expect.objectContaining({
        packageId: 'example-package',
        modelMappings: { 'package-model': 'installed-model' },
        consentGranted: true,
      }));
    });
  });

  it('saves declared globals with their secret metadata before install', async () => {
    installFromRegistryMock
      .mockResolvedValueOnce({
        ok: true,
        dryRun: true,
        package: { name: 'Example package', version: '1.0.0' },
        preview: {
          servers: [],
          models: [],
          installedModels: [],
          flows: [],
          plannedExecutions: [],
          secrets: [],
          globals: [
            { name: 'REPOSITORY_URL', description: 'Repository URL', required: true, isSecret: false },
            { name: 'API_TOKEN', description: 'API token', required: true, isSecret: true },
          ],
          missingGlobals: ['REPOSITORY_URL', 'API_TOKEN'],
        },
        created: [],
        updated: [],
        skipped: [],
        disabled: [],
        servers: [],
        errors: [],
        missingGlobals: [],
      })
      .mockResolvedValueOnce({
        ok: true,
        dryRun: false,
        package: { name: 'Example package', version: '1.0.0' },
        created: [],
        updated: [],
        skipped: [],
        disabled: [],
        servers: [],
        errors: [],
        missingGlobals: [],
      });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    Object.defineProperty(global, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    render(<InstallPackageCard />);
    fireEvent.click(await screen.findByText('Example package'));
    fireEvent.change(await screen.findByLabelText('REPOSITORY_URL'), {
      target: { value: 'https://github.com/example/repo' },
    });
    fireEvent.change(screen.getByLabelText('API_TOKEN'), {
      target: { value: 'secret-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to review' }));
    fireEvent.click(screen.getByRole('button', { name: 'Install package' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/env', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          action: 'setAll',
          variables: {
            REPOSITORY_URL: {
              value: 'https://github.com/example/repo',
              metadata: { isSecret: false },
            },
            API_TOKEN: {
              value: 'secret-token',
              metadata: { isSecret: true },
            },
          },
        }),
      })),
    );
    await waitFor(() => expect(installFromRegistryMock).toHaveBeenCalledTimes(2));
    delete (global as { fetch?: unknown }).fetch;
  });
});
