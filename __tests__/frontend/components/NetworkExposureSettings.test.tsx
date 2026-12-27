import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sandboxEndpointCache } from '@/frontend/components/Chat/appViewEndpoints';
import HeldBackNotice from '@/frontend/components/HeldBackNotice';
import NetworkExposureSettings from '@/frontend/components/Settings/NetworkExposureSettings';
import { installChangeStream } from '../../helpers/changeStream';
import { chooseOption } from '../../helpers/chooseOption';

const NAME = 'FLUJO can be opened from';
const originalFetch = global.fetch;
let stream: ReturnType<typeof installChangeStream>;
let running: Record<string, unknown>;
let versions: Record<string, unknown>;
let sent: Array<{ url: string; body: unknown }>;

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  stream = installChangeStream();
  running = {
    active: 'localhost', chosen: 'localhost', acceptsAllPages: false, isHeldBack: false, isSignInSetUp: true,
    installMode: 'git', appViewPort: 4201, appViewAddressSet: false,
  };
  versions = { currentVersion: '3.52.0', canStartAgain: true, working: 0, stopping: 0 };
  sent = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (init?.method && init.method !== 'GET') sent.push({ url, body });
    if (url === '/api/network-exposure') {
      if (init?.method === 'PATCH') running = { ...running, ...body };
      return answer(running);
    }
    if (url === '/api/update') return answer(versions);
    if (url === '/api/accounts/mode') running = { ...running, isSignInSetUp: true };
    return answer(url === '/api/runtime-environment' ? { active: {}, configured: {} } : {});
  }) as never;
});

afterAll(() => {
  global.fetch = originalFetch;
});

describe('NetworkExposureSettings', () => {
  it('starts with this computer only and names the two wider choices', async () => {
    render(<NetworkExposureSettings />);
    const choice = await screen.findByRole('combobox', { name: NAME });
    expect(choice).toHaveTextContent('This computer only');
    fireEvent.mouseDown(choice);
    expect(screen.getAllByRole('option').map((option) => option.textContent))
      .toEqual(['This computer only', 'Devices in this network', 'The internet']);
  });

  it('saves the choice at once and says that it counts after the next start', async () => {
    render(<NetworkExposureSettings />);
    await screen.findByRole('combobox', { name: NAME });
    await chooseOption(NAME, 'Devices in this network');
    expect(await screen.findByText('This counts after FLUJO starts again.')).toBeInTheDocument();
    expect(sent).toEqual([{ url: '/api/network-exposure', body: { chosen: 'network' } }]);
    expect(screen.getByRole('combobox', { name: NAME })).toHaveTextContent('Devices in this network');
  });

  it('starts FLUJO again in the same place, says what becomes of the work, and is quiet once the choice counts', async () => {
    running.chosen = 'network';
    versions.working = 1;
    render(<NetworkExposureSettings />);
    expect(await screen.findByText('This counts after FLUJO starts again. The chat that is working goes on afterwards.')).toBeInTheDocument();
    versions = { ...versions, renewal: { version: '3.52.0', isBack: false, step: 'restarting' } };
    fireEvent.click(screen.getByRole('button', { name: 'Start FLUJO again now' }));
    expect(await screen.findByText('FLUJO starts again, as 3.52.0. This page comes back by itself.')).toBeInTheDocument();
    expect(sent).toEqual([{ url: '/api/update', body: { action: 'startAgain' } }]);

    running = { ...running, active: 'network' };
    act(() => {
      stream.open()[0].hello();
      stream.changed('versions');
    });
    await waitFor(() => expect(screen.queryByText(/FLUJO starts again/)).not.toBeInTheDocument());
    expect(screen.getByRole('combobox', { name: NAME })).toHaveTextContent('Devices in this network');
  });

  it('says how to start FLUJO again where nothing does that', async () => {
    running.chosen = 'network';
    versions.canStartAgain = false;
    render(<NetworkExposureSettings />);
    expect(await screen.findByText(/Closing this page is not enough/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start FLUJO again now' })).not.toBeInTheDocument();
  });

  it('asks for a sign-in first, in the same place, and saves the choice with it', async () => {
    running.isSignInSetUp = false;
    const reloadPage = jest.fn();
    render(<NetworkExposureSettings reloadPage={reloadPage} />);
    await screen.findByRole('combobox', { name: NAME });
    await chooseOption(NAME, 'Devices in this network');
    expect(await screen.findByText(/This needs a sign-in first/)).toBeInTheDocument();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(screen.queryByText('This counts after FLUJO starts again.')).not.toBeInTheDocument();
    expect(sent).toEqual([]);

    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'four plain words here' } });
    fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: 'four plain words here' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on sign-in' }));
    await waitFor(() => expect(reloadPage).toHaveBeenCalled());
    expect(sent.map(({ url }) => url)).toEqual(['/api/accounts/mode', '/api/network-exposure']);
    expect(sent[1].body).toEqual({ chosen: 'network' });
  });

  it('says when the choice was not saved after sign-in was turned on, and takes it again', async () => {
    running.isSignInSetUp = false;
    const reloadPage = jest.fn();
    const answers = global.fetch as jest.Mock;
    const usual = answers.getMockImplementation()!;
    let isDown = true;
    answers.mockImplementation(async (url: string, init?: RequestInit) => (
      init?.method === 'PATCH' && isDown ? answer({ error: 'The disk is full.' }, 500) : usual(url, init)));
    render(<NetworkExposureSettings reloadPage={reloadPage} />);
    await screen.findByRole('combobox', { name: NAME });
    await chooseOption(NAME, 'Devices in this network');
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'four plain words here' } });
    fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: 'four plain words here' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on sign-in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not saved/i);
    expect(reloadPage).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('combobox', { name: NAME })).toHaveTextContent('This computer only'));

    isDown = false;
    await chooseOption(NAME, 'Devices in this network');
    await waitFor(() => expect(reloadPage).toHaveBeenCalled());
    expect(sent.at(-1)).toEqual({ url: '/api/network-exposure', body: { chosen: 'network' } });
  });

  it('lets the person go back without a sign-in', async () => {
    running.isSignInSetUp = false;
    render(<NetworkExposureSettings />);
    await screen.findByRole('combobox', { name: NAME });
    await chooseOption(NAME, 'The internet');
    await screen.findByText(/This needs a sign-in first/);
    await chooseOption(NAME, 'This computer only');
    await waitFor(() => expect(screen.queryByText(/This needs a sign-in first/)).not.toBeInTheDocument());
    expect(sent).toEqual([{ url: '/api/network-exposure', body: { chosen: 'localhost' } }]);
  });

  it('says for the internet that https is needed', async () => {
    running = { ...running, active: 'public', chosen: 'public' };
    render(<NetworkExposureSettings />);
    expect(await screen.findByText(/Put FLUJO behind a server with https/)).toBeInTheDocument();
  });

  it('saves the address for app views at once, forgets the old one and changes no access', async () => {
    running = { ...running, active: 'public', chosen: 'public' };
    sandboxEndpointCache.set('old', Promise.resolve({}));
    render(<NetworkExposureSettings />);
    const field = await screen.findByRole('textbox', { name: 'Address for app views' });
    fireEvent.change(field, { target: { value: 'https://apps.example.com' } });
    fireEvent.blur(field);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(sent).toEqual([{ url: '/api/runtime-environment', body: {
      name: 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL', value: 'https://apps.example.com', page: window.location.origin,
    } }]);
    expect(sandboxEndpointCache.size).toBe(0);
  });

  it('shows the address on this computer alone only when one is set, and says when app views cannot use it', async () => {
    const { unmount } = render(<NetworkExposureSettings />);
    await screen.findByRole('combobox', { name: NAME });
    expect(screen.queryByLabelText('Address for app views')).not.toBeInTheDocument();
    unmount();
    running.appViewAddressSet = true;
    const answers = global.fetch as jest.Mock;
    const usual = answers.getMockImplementation()!;
    answers.mockImplementation(async (url: string, init?: RequestInit) => (
      init?.method === 'PATCH' ? answer({ error: 'App views cannot use this address.', code: 'address-unusable' }, 400) : usual(url, init)));
    render(<NetworkExposureSettings />);
    const field = await screen.findByRole('textbox', { name: 'Address for app views' });
    fireEvent.change(field, { target: { value: 'https://flujo.example.com' } });
    fireEvent.blur(field);
    expect(await screen.findByText(/App views cannot use this address/)).toBeInTheDocument();
  });
});

describe('HeldBackNotice', () => {
  it('says why other computers cannot open FLUJO, and what helps now', async () => {
    running = { ...running, chosen: 'network', isHeldBack: true, isSignInSetUp: false };
    const { unmount } = render(<HeldBackNotice />);
    expect(await screen.findByRole('note')).toHaveTextContent(/Nobody had to sign in when it started/);
    expect(screen.getByRole('link', { name: 'Who can open FLUJO' })).toHaveAttribute('href', '/settings?section=network');
    unmount();
    running.isSignInSetUp = true;
    render(<HeldBackNotice />);
    expect(await screen.findByRole('note')).toHaveTextContent(/once FLUJO has started again/);
  });

  it('goes at once when the person wants this computer only, chosen in Settings or here', async () => {
    running = { ...running, chosen: 'network', isHeldBack: true, isSignInSetUp: false };
    const { unmount } = render(<HeldBackNotice />);
    await screen.findByRole('note');
    running = { ...running, chosen: 'localhost' };
    act(() => {
      stream.open()[0].hello();
      stream.changed('versions');
    });
    await waitFor(() => expect(screen.queryByRole('note')).not.toBeInTheDocument());
    unmount();

    running.chosen = 'network';
    render(<HeldBackNotice />);
    fireEvent.click(await screen.findByRole('button', { name: 'Leave it closed' }));
    await waitFor(() => expect(screen.queryByRole('note')).not.toBeInTheDocument());
    expect(sent).toEqual([{ url: '/api/network-exposure', body: { chosen: 'localhost' } }]);
  });

  it('is quiet once the person wants this computer only', async () => {
    render(<HeldBackNotice />);
    await act(async () => undefined);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
