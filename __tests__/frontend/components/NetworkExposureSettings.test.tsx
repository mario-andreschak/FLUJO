import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sandboxEndpointCache } from '@/frontend/components/Chat/appViewEndpoints';
import NetworkExposureSettings from '@/frontend/components/Settings/NetworkExposureSettings';

import { chooseOption } from '../../helpers/chooseOption';

const updateSettings = jest.fn();
let settingsValue: any = { speech: { enabled: true } };

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({
    settings: settingsValue,
    updateSettings: async (change: (now: unknown) => unknown) => updateSettings(change(settingsValue)),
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

  const NAME = 'FLUJO can be opened from';

  it('starts with this computer only and names the two wider choices', async () => {
    render(<NetworkExposureSettings />);
    const choice = await screen.findByRole('combobox', { name: NAME });
    expect(choice).toHaveTextContent('This computer only');
    fireEvent.mouseDown(choice);
    expect(screen.getAllByRole('option').map((option) => option.textContent))
      .toEqual(['This computer only', 'Devices in this network', 'The internet']);
  });

  it('saves the choice at once and says that it counts after the next start', async () => {
    const { rerender } = render(<NetworkExposureSettings />);
    await act(async () => undefined);
    await chooseOption(NAME, 'Devices in this network');
    expect(updateSettings).toHaveBeenCalledWith({
      speech: { enabled: true },
      network: { exposure: 'network' },
    });
    settingsValue = { speech: { enabled: true }, network: { exposure: 'network' } };
    rerender(<NetworkExposureSettings />);
    expect(screen.getByText('This counts after FLUJO starts again.')).toBeInTheDocument();
  });

  it('shows what the running FLUJO does when nothing was saved', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ active: 'public', installMode: 'git' }),
    });
    render(<NetworkExposureSettings />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: NAME })).toHaveTextContent('The internet'));
  });

  it('says for the internet that sign-in and https come first, and where to turn sign-in on', () => {
    settingsValue = { speech: { enabled: true }, network: { exposure: 'public' } };
    render(<NetworkExposureSettings />);
    expect(screen.getByText(/Turn on sign-in under People first, and put FLUJO behind a server with https/)).toBeInTheDocument();
  });

  it('saves the address for app views at once, forgets the old one and changes no access', async () => {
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
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    const patch = calls.find(([, init]) => init?.method === 'PATCH')!;
    expect(JSON.parse(String(patch[1]!.body))).toEqual({
      name: 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL', value: 'https://apps.example.com', page: window.location.origin,
    });
    expect(sandboxEndpointCache.size).toBe(0);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('shows the address on this computer alone only when one is set, and says when app views cannot use it', async () => {
    let appViewAddressSet = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => ({
      ok: init?.method !== 'PATCH', status: 400,
      json: async () => init?.method === 'PATCH' ? { error: 'App views cannot use this address.', code: 'address-unusable' } : url === '/api/network-exposure'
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
