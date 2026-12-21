/**
 * The Fleet page (#1888) against recorded answers of every fleet route: the list that mirrors the map, the panels,
 * the three ways to add a machine and provider accounts.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }) }));

import FleetPage from '@/frontend/components/Fleet';
import { FLEET_EVENT_NAME } from '@/frontend/components/Fleet/useFleetOverview';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate, type Translator } from '@/frontend/i18n/core';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { FleetEvent } from '@/shared/types/fleet';
import { FIXTURE_INVITE_LINK, fleetFixture, type FleetFixture } from '../../../fixtures/fleet/fleetFixture';
import { createFleetMock, type FleetMock, type FleetMockOptions } from '../../../fixtures/fleet/fleetRoutes';

const t: Translator = (key, values) => translate('en', key, values);

type Listener = (message: { data: string }) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: Listener | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Listener[]>();
  closed = false;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
    void Promise.resolve().then(() => this.onopen?.());
  }

  addEventListener(name: string, listener: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  close() { this.closed = true; }

  emit(event: FleetEvent) {
    for (const listener of this.listeners.get(FLEET_EVENT_NAME) ?? []) listener({ data: JSON.stringify(event) });
  }

  static push(event: FleetEvent) {
    act(() => {
      for (const source of FakeEventSource.instances.filter((entry) => !entry.closed)) source.emit(event);
    });
  }
}

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const realFetch = global.fetch;
let fixture: FleetFixture;
let mock: FleetMock;

function installFetch(options: FleetMockOptions = {}) {
  fixture = fleetFixture();
  mock = createFleetMock(fixture, options);
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const answer = mock.answer(method, String(input), body, headers['X-Flujo-Owner-Action'] === OWNER_ACTION_HEADERS['X-Flujo-Owner-Action'])
      ?? { status: 404, body: { error: 'Not found' } };
    const text = JSON.stringify(answer.body);
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, text: async () => text, json: async () => answer.body } as Response;
  }) as typeof fetch;
}

function showPage(options: FleetMockOptions = {}) {
  installFetch(options);
  return render(
    <ThemeProvider theme={createTheme({ palette: { mode: 'dark' } })}>
      <I18nProvider><FleetPage /></I18nProvider>
    </ThemeProvider>,
  );
}

const WORDS = /^Check words/;
const tree = () => screen.getByRole('navigation', { name: t('fleet.tree.label') });
const writes = (path: string) => mock.calls.filter((call) => call.path === path && call.method !== 'GET');

beforeAll(() => {
  Object.assign(window, { EventSource: FakeEventSource, ResizeObserver: Observer, IntersectionObserver: Observer });
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn(async () => undefined), readText: jest.fn(async () => FIXTURE_INVITE_LINK) } });
});

afterEach(() => {
  global.fetch = realFetch;
  FakeEventSource.instances = [];
});

describe('the list beside the map', () => {
  it('names every machine, swarm and agent with its plain name', async () => {
    showPage();
    const list = await waitFor(() => tree());
    for (const name of ['Studio PC', 'Travel laptop', 'Home server', 'Docker sandbox', 'Modal worker', 'RunPod GPU', 'Fly edge', 'Fly backup']) {
      expect(within(list).getByRole('button', { name })).toBeInTheDocument();
    }
    for (const title of ['Website relaunch', 'Nightly checks', 'Docs translation']) {
      expect(within(list).getByRole('button', { name: title })).toBeInTheDocument();
    }
    expect(within(list).getByRole('button', { name: 'Ada' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'RunPod GPU' })).toHaveAccessibleDescription(expect.stringContaining('balance is too low'));
  });

  it('opens a failed machine with its problem and says why a control is off', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'RunPod GPU' })));
    expect(within(tree()).getByRole('button', { name: 'RunPod GPU' })).toHaveAttribute('aria-current', 'true');
    const message = fixture.overview.machines.find((machine) => machine.machineId === 'm-runpod')?.problem?.message ?? '';
    expect(await screen.findAllByText(message)).not.toHaveLength(0);
    const open = screen.getByRole('button', { name: t('fleet.control.openNamed', { name: 'RunPod GPU' }) });
    expect(open).toBeDisabled();
    expect(open).toHaveAccessibleDescription('It isn’t running. Fix the problem above, then wake it up.');

    fireEvent.click(screen.getByRole('button', { name: t('fleet.control.wake') }));
    await waitFor(() => expect(writes('/api/fleet/machines/m-runpod/actions')).toHaveLength(1));
    expect(writes('/api/fleet/machines/m-runpod/actions')[0]).toMatchObject({ body: { action: 'wake' }, ownerHeader: true });
    expect(await screen.findAllByText(t('fleet.problem.showDetails'))).not.toHaveLength(0);
  });
});

describe('swarms', () => {
  it('pauses a team here through its own route and a fleet elsewhere through the fleet route', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Website relaunch' })));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.swarm.pause') }));
    await waitFor(() => expect(writes('/api/ultrateam/team-relaunch')).toHaveLength(1));
    expect(writes('/api/ultrateam/team-relaunch')[0].body).toEqual({ action: 'pause' });
    fireEvent.click(screen.getByRole('button', { name: t('fleet.swarm.openTeam') }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/chat?conversation=conv-relaunch'));

    fireEvent.click(within(tree()).getByRole('button', { name: 'Nightly checks' }));
    const panel = await screen.findByRole('region', { name: t('fleet.swarm.panelLabel', { name: 'Nightly checks' }) });
    expect(within(panel).getByRole('button', { name: 'Builder 3' })).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: t('fleet.swarm.pause') }));
    await waitFor(() => expect(writes('/api/fleet/swarms/fleet-nightly/action')).toHaveLength(1));
    expect(writes('/api/fleet/swarms/fleet-nightly/action')[0]).toMatchObject({ body: { machineId: 'm-home', action: 'pause' }, ownerHeader: true });
  });
});

describe('adding a machine', () => {
  it('starts empty with three ways, and an invite shows its link, words and countdown', async () => {
    showPage({ empty: true });
    expect(await screen.findByText(t('fleet.empty.title'))).toBeInTheDocument();
    for (const key of ['fleet.empty.inviteTitle', 'fleet.empty.linkTitle', 'fleet.empty.cloudTitle'] as const) {
      expect(screen.getByRole('button', { name: t(key) })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK));
    expect(within(dialog).getByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern.*quartz.*river/);
    expect(within(dialog).getByText(/\d+:\d\d/)).toBeInTheDocument();
    expect(writes('/api/fleet/invites')[0].ownerHeader).toBe(true);
  });

  it('links a pasted invite after showing its four words, then celebrates', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.linkTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: `  ${FIXTURE_INVITE_LINK}\n` } });
    expect(await within(dialog).findByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern/);
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.link.wordsMatch') }));
    expect(await within(dialog).findByText(t('fleet.joined.title', { name: 'Office desktop' }))).toBeInTheDocument();
    expect(writes('/api/fleet/links')[0].body).toEqual({ invite: FIXTURE_INVITE_LINK });
    expect(within(dialog).queryByText(t('fleet.joined.compare'))).toBeNull();
  });

  it('shows the words right after linking when they could not be checked before', async () => {
    showPage({ empty: true, noPreview: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.linkTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: FIXTURE_INVITE_LINK } });
    expect(await within(dialog).findByText(t('fleet.link.wordsAfter'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.link.linkIt') }));
    expect(await within(dialog).findByText(t('fleet.joined.compare'))).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern.*quartz.*river/);
  });

  it('starts a cloud FLUJO and follows its steps until it joins', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    expect(await within(dialog).findByLabelText(t('fleet.account.tokenId'), { exact: false })).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.account.modalWorkspace', { workspace: 'studio-lab' }))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.account.useModalLogin') }));

    const start = await within(dialog).findByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) });
    fireEvent.change(within(dialog).getByLabelText(t('fleet.cloud.name')), { target: { value: 'Modal helper' } });
    fireEvent.click(start);
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ provider: 'modal', accountId: 'acc-modal-profile', name: 'Modal helper', size: { cpus: 4 } });

    const steps = await within(dialog).findByRole('list', { name: t('fleet.cloud.steps') });
    const events = fixture.createSteps('cr-1', 'done');
    for (const step of events.slice(0, 3)) FakeEventSource.push(step);
    await waitFor(() => expect(within(steps).getByText(fixture.createSteps('cr-1', 'boot')[2].text)).toBeInTheDocument());
    for (const step of events.slice(3)) FakeEventSource.push(step);
    expect(await within(dialog).findByText(t('fleet.joined.title', { name: 'Modal helper' }))).toBeInTheDocument();
  });
});

describe('provider accounts', () => {
  it('shows the provider’s own words when it refuses a key', async () => {
    showPage();
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.page.accounts') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.accounts.add') }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'RunPod' }));
    fireEvent.change(within(dialog).getByLabelText(t('fleet.account.apiKey'), { exact: false }), { target: { value: 'rpa_bad' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.account.checkAndSave') }));
    expect(await within(dialog).findAllByText(fixture.runpodRefusal.message)).not.toHaveLength(0);
    fireEvent.click(within(dialog).getAllByRole('button', { name: t('fleet.problem.showDetails') }).at(-1) as HTMLElement);
    expect(within(dialog).getAllByText(fixture.runpodRefusal.detail ?? '').length).toBeGreaterThan(0);
    expect(writes('/api/fleet/accounts')[0]).toMatchObject({ body: { provider: 'runpod', secret: { apiKey: 'rpa_bad' } }, ownerHeader: true });
  });
});

describe('when the fleet cannot be read again', () => {
  it('keeps the last picture and says so', async () => {
    showPage({ failRefresh: true });
    await waitFor(() => within(tree()).getByRole('button', { name: 'Home server' }));
    FakeEventSource.push({ id: 'live-1', at: new Date().toISOString(), kind: 'machine.state', machineId: 'm-home', text: 'Home server is busy.' });
    expect(await screen.findByText(/Couldn’t refresh the fleet/, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(within(tree()).getByRole('button', { name: 'Home server' })).toBeInTheDocument();
  });
});
