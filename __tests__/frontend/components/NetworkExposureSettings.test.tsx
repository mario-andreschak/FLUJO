import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sandboxEndpointCache } from '@/frontend/components/Chat/appViewEndpoints';
import NetworkExposureSettings from '@/frontend/components/Settings/NetworkExposureSettings';

const updateSettings = jest.fn();
let settingsValue: any = { speech: { enabled: true } };

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({
    settings: settingsValue,
    updateSettings,
  }),
}));

describe('NetworkExposureSettings', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    settingsValue = { speech: { enabled: true } };
    updateSettings.mockReset();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ active: 'localhost', installMode: 'git' }),
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('presents exactly the three exposure choices', async () => {
    render(<NetworkExposureSettings />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/network-exposure',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));

    expect(screen.getByRole('button', { name: 'Localhost' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Local Network' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Public' })).toBeInTheDocument();
  });

  it('persists one setting when Local Network is selected', () => {
    render(<NetworkExposureSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Local Network' }));

    expect(updateSettings).toHaveBeenCalledWith({
      speech: { enabled: true },
      network: { exposure: 'network' },
    });
  });

  it('can persist a legacy-inferred mode without changing it', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ active: 'public', installMode: 'git' }),
    });
    render(<NetworkExposureSettings />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Public' })).toHaveAttribute('aria-pressed', 'true'));

    fireEvent.click(screen.getByRole('button', { name: 'Public' }));
    expect(updateSettings).toHaveBeenCalledWith({
      speech: { enabled: true },
      network: { exposure: 'public' },
    });
  });

  it('warns that Public needs a proxy and sign-in, and says where to turn sign-in on', () => {
    settingsValue = {
      speech: { enabled: true },
      network: { exposure: 'public' },
    };
    render(<NetworkExposureSettings />);

    expect(screen.getByText(/turn on sign-in under Users and sign-in first/)).toBeInTheDocument();
  });

  it('saves the address for app views at once, forgets the old one and keeps the chosen access', async () => {
    sandboxEndpointCache.set('old', Promise.resolve({}));
    const calls: Array<[string, RequestInit | undefined]> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return { ok: true, json: async () => url === '/api/network-exposure'
        ? { active: 'public', installMode: 'git', appViewPort: 4201 } : { active: {}, configured: {} } };
    }) as never;
    render(<NetworkExposureSettings />);
    const field = await screen.findByLabelText('Address for app views');
    fireEvent.change(field, { target: { value: 'https://apps.example.com' } });
    fireEvent.blur(field);
    expect(await screen.findByText('Saved. FLUJO uses it now.')).toBeInTheDocument();
    const patch = calls.find(([, init]) => init?.method === 'PATCH')!;
    expect(JSON.parse(String(patch[1]!.body))).toEqual({
      name: 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL', value: 'https://apps.example.com', page: window.location.origin,
    });
    expect(sandboxEndpointCache.size).toBe(0);
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ network: { exposure: 'public' } }));
  });

  it('shows the address on this computer alone only when one is set, and says when app views cannot use it', async () => {
    let appViewAddressSet = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => ({
      ok: init?.method !== 'PATCH', status: 400,
      json: async () => init?.method === 'PATCH' ? { error: 'unusableForAppViews' } : url === '/api/network-exposure'
        ? { active: 'localhost', installMode: 'git', appViewPort: 4201, appViewAddressSet } : { active: {}, configured: {} },
    })) as never;
    const { unmount } = render(<NetworkExposureSettings />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.queryByLabelText('Address for app views')).not.toBeInTheDocument();
    unmount();
    appViewAddressSet = true;
    render(<NetworkExposureSettings />);
    const field = await screen.findByLabelText('Address for app views');
    fireEvent.change(field, { target: { value: 'https://flujo.example.com' } });
    fireEvent.blur(field);
    expect(await screen.findByText(/App views cannot use this address/)).toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();
  });
});
