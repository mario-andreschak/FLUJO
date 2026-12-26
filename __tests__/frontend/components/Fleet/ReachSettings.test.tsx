/**
 * "How other FLUJOs reach this one" on the Fleet page's this-machine panel (#1894): the three switches, the live
 * state of each part and the addresses linked machines use.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import ReachSettings from '@/frontend/components/Fleet/ReachSettings';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { FleetProblem, FleetReachPatch, FleetReachView } from '@/shared/types/fleet';

const t: Translator = (key, values) => translate('en', key, values);
const realFetch = global.fetch;

function baseView(): FleetReachView {
  return {
    settings: { network: false, tailscale: false, cloudflare: { enabled: true, mode: 'quick', tokenSaved: false } },
    listener: { state: 'on', port: 4210, reach: 'loopback' },
    tailscale: { state: 'off' },
    cloudflare: { state: 'on', mode: 'quick', address: 'https://calm-river.trycloudflare.com', buffered: true, restarts: 0 },
    addresses: [{ address: 'https://calm-river.trycloudflare.com', kind: 'public', source: 'cloudflare' }],
    pendingNotices: 1,
  };
}

let view: FleetReachView;
const patches: Array<{ body: FleetReachPatch; owner: boolean }> = [];
let reads = 0;
let refuseSave: FleetProblem | null = null;
let holdReads = false;
const held: Array<() => void> = [];

beforeEach(() => {
  view = baseView();
  patches.length = 0;
  reads = 0;
  refuseSave = null;
  holdReads = false;
  held.length = 0;
  global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'PATCH') {
      reads += 1;
      if (holdReads) await new Promise<void>((resolve) => { held.push(resolve); });
    }
    if (init?.method === 'PATCH' && refuseSave) {
      const refusal = JSON.stringify({ error: refuseSave.message, problem: refuseSave });
      return { ok: false, status: 400, text: async () => refusal, json: async () => JSON.parse(refusal) } as Response;
    }
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as FleetReachPatch;
      const headers = init.headers as Record<string, string>;
      patches.push({ body, owner: headers['X-Flujo-Owner-Action'] === OWNER_ACTION_HEADERS['X-Flujo-Owner-Action'] });
      if (body.network !== undefined) {
        view = {
          ...view,
          settings: { ...view.settings, network: body.network },
          listener: { state: 'on', port: 4210, reach: 'network' },
          addresses: [...view.addresses, { address: 'http://192.168.1.20:4210', kind: 'network', source: 'network' }],
        };
      }
    }
    const text = JSON.stringify(view);
    return { ok: true, status: 200, text: async () => text, json: async () => view } as Response;
  }) as typeof fetch;
});

afterEach(() => {
  global.fetch = realFetch;
  jest.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

function hideTab() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
}

function show() {
  return render(
    <ThemeProvider theme={createTheme()}>
      <I18nProvider>
        <ReachSettings />
      </I18nProvider>
    </ThemeProvider>,
  );
}

const openTunnel = async () => fireEvent.click(await screen.findByRole('button', { name: t('machines.reach.tunnel') }));

describe('ReachSettings', () => {
  it('says in Docker that the address has to be given, with the lines to copy', async () => {
    view = { ...baseView(), isInsideContainer: true, addresses: [] };
    render(<ThemeProvider theme={createTheme()}><I18nProvider><ReachSettings /></I18nProvider></ThemeProvider>);
    const note = await screen.findByTestId('fleet-reach-container');
    expect(note).toHaveTextContent(t('fleet.reach.container'));
    expect(note).toHaveTextContent('- "4210:4210" environment: FLUJO_FLEET_PUBLIC_URL: "http://192.168.1.20:4210"');
  });

  it('shows each way in, its state and the addresses linked machines use', async () => {
    show();
    expect(await screen.findByText('https://calm-river.trycloudflare.com')).toBeInTheDocument();
    await openTunnel();
    expect(screen.getByText(t('fleet.reach.cloudflare.quickNote'))).toBeInTheDocument();
    expect(screen.getByText(t('fleet.reach.pending.one'))).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: t('fleet.reach.cloudflare.label') })).toBeChecked();
    expect(screen.getByRole('switch', { name: t('fleet.reach.network.label') })).not.toBeChecked();
  });

  it('turns on the home network with an owner change and shows the new address', async () => {
    show();
    fireEvent.click(await screen.findByRole('switch', { name: t('fleet.reach.network.label') }));
    await waitFor(() => expect(patches).toEqual([{ body: { network: true }, owner: true }]));
    expect(await screen.findByText('http://192.168.1.20:4210')).toBeInTheDocument();
    expect(screen.getByText(t('fleet.reach.network.help'))).toBeInTheDocument();
  });

  it('says what to do when the only address of the home network is not encrypted, and nothing once it is', async () => {
    const setTo = (address: string): FleetReachView => ({ ...baseView(), addresses: [{ address, kind: 'network', source: 'setting' }] });
    view = setTo('http://192.168.1.20:4200');
    const { unmount } = show();
    expect(await screen.findByText(t('fleet.reach.withoutKeys'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: t('fleet.reach.network.label') }));
    await waitFor(() => expect(screen.queryByText(t('fleet.reach.withoutKeys'))).toBeNull());
    unmount();
    view = setTo('https://192.168.1.20:4200');
    show();
    expect(await screen.findByText('https://192.168.1.20:4200')).toBeInTheDocument();
    expect(screen.queryByText(t('fleet.reach.withoutKeys'))).toBeNull();
  });

  it('keeps a refused save on screen while the settings are read again', async () => {
    jest.useFakeTimers();
    view = { ...baseView(), settings: { ...baseView().settings, cloudflare: { enabled: true, mode: 'named', tokenSaved: true } } };
    refuseSave = { code: 'INVALID_REQUEST', message: 'The public host name is a name like flujo.example.com.', at: new Date().toISOString() };
    show();
    await openTunnel();
    fireEvent.change(screen.getByLabelText(t('fleet.reach.cloudflare.hostname')), { target: { value: 'my tunnel' } });
    fireEvent.click(screen.getByRole('button', { name: t('fleet.reach.save') }));
    expect(await screen.findByText(t('fleet.reach.notSaved'))).toBeInTheDocument();
    const before = reads;
    await act(async () => { jest.advanceTimersByTime(11_000); });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(screen.getByText(t('fleet.reach.notSaved'))).toBeInTheDocument();
    expect(screen.getByText(refuseSave.message)).toBeInTheDocument();
  });

  it('shows the settings at once under React Strict Mode, which mounts the panel twice', async () => {
    render(
      <React.StrictMode>
        <ThemeProvider theme={createTheme()}>
          <I18nProvider>
            <ReachSettings />
          </I18nProvider>
        </ThemeProvider>
      </React.StrictMode>,
    );
    expect(await screen.findByText('https://calm-river.trycloudflare.com', undefined, { timeout: 2_000 })).toBeInTheDocument();
  });

  it('reads again only while the tab is shown, and never twice at once', async () => {
    jest.useFakeTimers();
    show();
    expect(await screen.findByText('https://calm-river.trycloudflare.com')).toBeInTheDocument();
    hideTab();
    const hidden = reads;
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(reads).toBe(hidden);
    Reflect.deleteProperty(document, 'visibilityState');
    holdReads = true;
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(reads).toBe(hidden + 1);
    await act(async () => { held.splice(0).forEach((resolve) => resolve()); });
    await act(async () => { jest.advanceTimersByTime(5_100); });
    expect(reads).toBe(hidden + 2);
  });

  it('asks for the host name and token of a named tunnel and sends the token only once', async () => {
    view = { ...baseView(), settings: { ...baseView().settings, cloudflare: { enabled: true, mode: 'named', tokenSaved: false } } };
    show();
    await openTunnel();
    fireEvent.change(screen.getByLabelText(t('fleet.reach.cloudflare.hostname')), { target: { value: 'flujo.example.com' } });
    fireEvent.change(screen.getByLabelText(t('fleet.reach.cloudflare.token')), { target: { value: 'token-abc' } });
    fireEvent.click(screen.getByRole('button', { name: t('fleet.reach.save') }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].body).toEqual({ cloudflare: { hostname: 'flujo.example.com', program: '', token: 'token-abc' } });
    await waitFor(() => expect(screen.getByLabelText(t('fleet.reach.cloudflare.token'))).toHaveValue(''));
  });
});
