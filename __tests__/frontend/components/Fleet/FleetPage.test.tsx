/**
 * The Fleet page (#1888) against recorded answers of every fleet route: the list that mirrors the map, the panels,
 * the three ways to add a machine and provider accounts.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }) }));
const mockLoadTeamView = jest.fn(async () => function MockTeamDialog({ open, teamId }: { open: boolean; teamId: string }) {
  return open ? require('react').createElement('div', { role: 'dialog', 'aria-label': `Team ${teamId}` }) : null;
});
jest.mock('@/frontend/components/Fleet/teamView', () => ({ loadTeamView: () => mockLoadTeamView() }));

import FleetPage from '@/frontend/components/Fleet';
import { CONTROL_KEYS } from '@/frontend/components/Fleet/fleetText';
import { FLEET_EVENT_NAME } from '@/frontend/components/Fleet/useFleetOverview';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate, type Translator } from '@/frontend/i18n/core';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { FleetEvent } from '@/shared/types/fleet';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import {
  FIXTURE_INVITE_LINK, FIXTURE_INVITE_LINK_NETWORK, FIXTURE_INVITE_LINK_NO_ADDRESS, FIXTURE_NETWORK_ADDRESS, IDS, fleetFixture, type FleetFixture,
} from '../../../fixtures/fleet/fleetFixture';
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

  emit(name: string, data: unknown) {
    for (const listener of this.listeners.get(name) ?? []) listener({ data: JSON.stringify(data) });
  }

  static push(event: FleetEvent) {
    act(() => {
      for (const source of FakeEventSource.instances.filter((entry) => !entry.closed)) source.emit(FLEET_EVENT_NAME, event);
    });
  }

  static fleetChanged() {
    act(() => {
      for (const source of FakeEventSource.instances.filter((entry) => !entry.closed)) source.emit('changed', { topics: ['fleet'] });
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

beforeEach(() => {
  window.open = jest.fn(() => null) as typeof window.open;
});

afterEach(() => {
  global.fetch = realFetch;
  FakeEventSource.instances = [];
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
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
    const message = fixture.overview.machines.find((machine) => machine.machineId === IDS.runpod)?.problem?.message ?? '';
    expect(await screen.findAllByText(message)).not.toHaveLength(0);
    const open = screen.getByRole('button', { name: t('fleet.control.openNamed', { name: 'RunPod GPU' }) });
    expect(open).toBeDisabled();
    expect(open).toHaveAccessibleDescription('It isn’t running. Fix the problem above, then wake it up.');

    fireEvent.click(screen.getByRole('button', { name: t('fleet.control.wake') }));
    await waitFor(() => expect(writes(`/api/fleet/machines/${IDS.runpod}/actions`)).toHaveLength(1));
    expect(writes(`/api/fleet/machines/${IDS.runpod}/actions`)[0]).toMatchObject({ body: { action: 'wake' }, ownerHeader: true });
    expect(await screen.findAllByText(t('fleet.problem.showDetails'))).not.toHaveLength(0);
  });
});

describe('the machine panel', () => {
  async function openMachinePanel(name: string, options: FleetMockOptions = {}) {
    showPage(options);
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name })));
    return screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name }) });
  }

  it('changes what a linked machine may do here, in plain words', async () => {
    const panel = await openMachinePanel('Home server');
    const editor = within(panel).getByTestId('fleet-scope-editor');
    fireEvent.click(within(editor).getByRole('button', { name: t('fleet.scopes.change') }));
    expect(within(editor).getByText(t('fleet.scope.help.impersonate'))).toBeInTheDocument();
    const open = within(editor).getByRole('checkbox', { name: new RegExp(`^${t('fleet.scope.impersonate')}`) });
    expect(open).not.toBeChecked();
    fireEvent.click(open);
    fireEvent.click(within(editor).getByRole('checkbox', { name: new RegExp(`^${t('fleet.scope.chat')}`) }));
    fireEvent.click(within(editor).getByRole('button', { name: t('fleet.common.save') }));
    const route = `/api/fleet/links/${IDS.home}`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0]).toMatchObject({ method: 'PATCH', body: { scopesGranted: ['read', 'models', 'tools', 'operate', 'impersonate'] }, ownerHeader: true });
    expect(await screen.findByText(t('fleet.scopes.saved', { name: 'Home server' }))).toBeInTheDocument();
  });

  it('lists each address with whether it worked and which one was used last', async () => {
    const panel = await openMachinePanel('Home server');
    const addresses = within(panel).getByTestId('fleet-machine-addresses');
    const rows = within(addresses).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText(t('fleet.address.verified'))).toBeInTheDocument();
    expect(within(rows[0]).getByText(t('fleet.address.usedLast'))).toBeInTheDocument();
    expect(within(rows[1]).getByText(t('fleet.address.mismatch'))).toBeInTheDocument();
    expect(within(rows[1]).getByText('Another machine answers at http://192.168.1.20:4210.')).toBeInTheDocument();
    expect(within(rows[2]).getByText(t('fleet.address.unchecked'))).toBeInTheDocument();
  });

  it('starts a team on another machine and shows it', async () => {
    const panel = await openMachinePanel('Home server');
    fireEvent.click(within(panel).getByRole('button', { name: t('fleet.team.button') }));
    const dialog = await screen.findByRole('dialog', { name: t('fleet.team.title', { name: 'Home server' }) });
    const start = within(dialog).getByRole('button', { name: t('fleet.team.start') });
    expect(start).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(t('fleet.team.goal')), { target: { value: 'Tidy the docs folder' } });
    expect(start).toBeEnabled();

    fireEvent.change(within(dialog).getByLabelText(t('fleet.team.nameOf', { number: 2 })), { target: { value: 'lead' } });
    expect(within(dialog).getByText(t('fleet.team.boardName', { name: 'lead' }))).toBeInTheDocument();
    expect(start).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(t('fleet.team.nameOf', { number: 2 })), { target: { value: 'Linus' } });

    await waitFor(() => expect(mock.calls.some((call) => call.path === '/api/ultrateam/models')).toBe(true));
    fireEvent.mouseDown(within(dialog).getAllByRole('combobox', { name: new RegExp(t('fleet.team.model')) })[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Claude Opus' }));
    fireEvent.click(start);
    const route = `/api/fleet/machines/${IDS.home}/teams`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0]).toMatchObject({
      ownerHeader: true,
      body: { goal: 'Tidy the docs folder', members: [{ name: 'Ada', role: 'lead', model: 'mdl-opus' }, { name: 'Linus', role: 'builder' }, { name: 'Grace', role: 'reviewer' }] },
    });
    expect(await screen.findByRole('region', { name: t('fleet.swarm.panelLabel', { name: 'Tidy the docs folder' }) })).toBeInTheDocument();
    expect(mock.calls.some((call) => call.path === '/api/fleet' && call.search === '?refresh=1')).toBe(true);
  });

  it('says why a team cannot start where this FLUJO may not run one', async () => {
    const panel = await openMachinePanel('Fly backup', { withoutOperate: IDS.flyBackup });
    const button = within(panel).getByRole('button', { name: t('fleet.team.button') });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(t('fleet.team.needOperate', { name: 'Fly backup' }));
  });

  it('offers a machine this FLUJO made the version running here, and says it restarts', async () => {
    const panel = await openMachinePanel('Fly backup');
    expect(within(panel).getByRole('button', { name: t(CONTROL_KEYS.restart) })).toBeDisabled();
    expect(within(panel).getAllByRole('button', { name: new RegExp(`^${t(CONTROL_KEYS.update)}`) })).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('button', { name: t('fleet.update.button', { version: '3.51.0' }) }));
    const dialog = await screen.findByRole('dialog', { name: t('fleet.update.title', { name: 'Fly backup', version: '3.51.0' }) });
    expect(within(dialog).getByText(t('fleet.update.restarts'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.update.confirm') }));
    const route = `/api/fleet/machines/${IDS.flyBackup}/actions`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0]).toMatchObject({ body: { action: 'update' }, ownerHeader: true });
    expect(await screen.findByText(t('fleet.update.done', { name: 'Fly backup', version: '3.51.0' }))).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(await openMachinePanelAgain('Fly edge')).queryByRole('button', { name: t('fleet.update.button', { version: '3.51.0' }) })).toBeNull();
  });

  it('says why a machine cannot be updated from here, with the reason the server gives', async () => {
    const panel = await openMachinePanel('Fly backup', { controlsOff: { [IDS.flyBackup]: { update: { available: false, why: 'Fleet did not create this machine.', reason: 'not-managed' } } } });
    const button = within(panel).getByRole('button', { name: t('fleet.update.button', { version: '3.51.0' }) });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(t('fleet.control.why.notManaged'));
  });

  async function openMachinePanelAgain(name: string) {
    fireEvent.click(within(tree()).getByRole('button', { name }));
    return screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name }) });
  }
});

describe('swarms', () => {
  it('pauses a team here through its own route and opens it in the team view', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Website relaunch' })));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.swarm.pause') }));
    await waitFor(() => expect(writes('/api/ultrateam/team-relaunch')).toHaveLength(1));
    expect(writes('/api/ultrateam/team-relaunch')[0]).toMatchObject({ body: { action: 'pause' }, ownerHeader: true });
    fireEvent.click(screen.getByRole('button', { name: t('fleet.swarm.openTeam') }));
    expect(await screen.findByRole('dialog', { name: 'Team team-relaunch' })).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('says when the team view did not load, and offers the team\'s chat instead', async () => {
    mockPush.mockClear();
    mockLoadTeamView.mockRejectedValueOnce(new Error('Loading chunk 77 failed.'));
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Website relaunch' })));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.swarm.openTeam') }));
    expect(await screen.findAllByText(t('fleet.swarm.teamViewFailed'))).not.toHaveLength(0);
    expect(screen.queryByRole('dialog', { name: 'Team team-relaunch' })).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: t('fleet.swarm.openChat') }));
    expect(mockPush).toHaveBeenCalledWith('/chat?conversation=conv-relaunch');
  });

  it('names each member\'s role in the person\'s language and reads out what the member is doing', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const de: Translator = (key, values) => translate('de', key, values);
    showPage();
    fireEvent.click(await waitFor(() => within(screen.getByRole('navigation', { name: de('fleet.tree.label') })).getByRole('button', { name: 'Website relaunch' })));
    const panel = await screen.findByRole('region', { name: de('fleet.swarm.panelLabel', { name: 'Website relaunch' }) });
    const grace = within(panel).getByRole('button', { name: 'Grace' });
    expect(grace).toHaveAccessibleDescription(expect.stringContaining(de('ultrateam.role.builder')));
    expect(grace).toHaveAccessibleDescription(expect.stringContaining('Build the pricing table'));
    expect(within(panel).queryByText('builder')).toBeNull();
  });

  it('controls a team on another machine through that machine, and opens its chat there', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Docs translation' })));
    const panel = await screen.findByRole('region', { name: t('fleet.swarm.panelLabel', { name: 'Docs translation' }) });
    fireEvent.click(within(panel).getByRole('button', { name: t('fleet.swarm.resume') }));
    const route = `/api/fleet/machines/${IDS.laptop}/teams/team-docs`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0]).toMatchObject({ method: 'PATCH', body: { action: 'resume' }, ownerHeader: true });
    fireEvent.click(within(panel).getByRole('button', { name: t('fleet.swarm.openOn', { name: 'Travel laptop' }) }));
    const open = `/api/fleet/machines/${IDS.laptop}/open`;
    await waitFor(() => expect(writes(open)).toHaveLength(1));
    expect(writes(open)[0].body).toEqual({ path: '/chat?conversation=conv-docs' });
    await waitFor(() => expect(window.open).toHaveBeenCalledWith(`http://127.0.0.1:1/fleet-open/${IDS.laptop}`, '_blank', 'noopener'));
  });

  it('names the team\'s workspace when it controls a team outside the other machine\'s default workspace', async () => {
    showPage({ teamWorkspaces: { 'team-docs': 'research' } });
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Docs translation' })));
    const panel = await screen.findByRole('region', { name: t('fleet.swarm.panelLabel', { name: 'Docs translation' }) });
    fireEvent.click(within(panel).getByRole('button', { name: t('fleet.swarm.resume') }));
    const route = `/api/fleet/machines/${IDS.laptop}/teams/team-docs`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0]).toMatchObject({ method: 'PATCH', search: '?teamWorkspace=research', body: { action: 'resume' } });
  });

  it('leaves a FACTORY fleet on another machine to that machine', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Nightly checks' })));
    const panel = await screen.findByRole('region', { name: t('fleet.swarm.panelLabel', { name: 'Nightly checks' }) });
    expect(within(panel).getByRole('button', { name: 'Builder 3' })).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: t('fleet.swarm.pause') })).toBeNull();
    expect(within(panel).getByText(t('fleet.swarm.controlsThere', { name: 'Home server' }))).toBeInTheDocument();
  });
});

describe('copying to another machine', () => {
  it('asks the machines again after a copy, so their counts are current', async () => {
    showPage();
    await waitFor(() => tree());
    const fresh = () => mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet' && call.search === '?refresh=1');
    expect(fresh()).toHaveLength(0);
    FakeEventSource.push({ id: 'copy-1', at: new Date().toISOString(), kind: 'copy', toMachineId: IDS.laptop, text: 'Copied 1 item to Travel laptop.' });
    await waitFor(() => expect(fresh()).toHaveLength(1), { timeout: 3_000 });
  });

  async function openCopy() {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Travel laptop' })));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.control.copy') }));
    const dialog = await screen.findByRole('dialog', { name: t('fleet.copy.title', { name: 'Travel laptop' }) });
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /GPT 6\.1/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Codex \(ChatGPT\)/ }));
    return dialog;
  }

  it('asks before keys and sign-ins travel, then shows each item\'s result', async () => {
    const dialog = await openCopy();
    expect(within(dialog).getByRole('switch', { name: new RegExp(t('fleet.copy.withSecrets')) })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy 2 items' }));
    const ask = await screen.findByTestId('fleet-secrets-confirm');
    expect(ask).toHaveTextContent('GPT 6.1');
    expect(ask).toHaveTextContent('Codex (ChatGPT)');
    expect(writes(`/api/fleet/machines/${IDS.laptop}/copy`)).toHaveLength(0);
    fireEvent.click(within(ask).getByRole('button', { name: t('fleet.copy.secretsSend') }));

    const route = `/api/fleet/machines/${IDS.laptop}/copy`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0]).toMatchObject({ body: { withSecrets: true, items: [{ kind: 'model', id: 'mdl-gpt' }, { kind: 'login', id: 'codex' }] }, ownerHeader: true });
    expect(await within(dialog).findByText('1 of 2 items could not be copied.')).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.copy.itemDone'))).toBeInTheDocument();
    fireEvent.click((await within(dialog).findAllByRole('button', { name: t('fleet.copy.signInThere', { name: 'Travel laptop' }) })).at(-1) as HTMLElement);
    const open = `/api/fleet/machines/${IDS.laptop}/open`;
    await waitFor(() => expect(writes(open)).toHaveLength(1));
    expect(writes(open)[0].body).toEqual({ path: '/models' });
  });

  it('copies without keys when asked, and says the sign-ins stayed here', async () => {
    const dialog = await openCopy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy 2 items' }));
    fireEvent.click(within(await screen.findByTestId('fleet-secrets-confirm')).getByRole('button', { name: t('fleet.copy.secretsWithout') }));
    const route = `/api/fleet/machines/${IDS.laptop}/copy`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0].body).toEqual({ withSecrets: false, items: [{ kind: 'model', id: 'mdl-gpt' }] });
    expect(await within(dialog).findByText(t('fleet.copy.loginsStayed'))).toBeInTheDocument();
    expect(within(dialog).getByText('GPT 6.1')).toBeInTheDocument();
    expect(within(dialog).queryByText('mdl-gpt')).not.toBeInTheDocument();
  });

  it('copies settings that have a value here, named in plain words', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Travel laptop' })));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.control.copy') }));
    const dialog = await screen.findByRole('dialog', { name: t('fleet.copy.title', { name: 'Travel laptop' }) });
    const settings = await within(dialog).findByRole('group', { name: t('fleet.copy.settings') });
    expect(within(settings).getAllByRole('checkbox').map((box) => box.closest('label')?.textContent)).toEqual([
      t('fleet.copy.setting.theme'), t('fleet.copy.setting.speech_settings'),
    ]);
    fireEvent.click(within(settings).getByRole('checkbox', { name: t('fleet.copy.setting.theme') }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy 1 item' }));
    const route = `/api/fleet/machines/${IDS.laptop}/copy`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0].body).toEqual({ withSecrets: false, items: [{ kind: 'setting', id: 'theme' }] });
    const results = await within(dialog).findByRole('list', { name: t('fleet.copy.results') });
    expect(within(results).getByText(t('fleet.copy.setting.theme'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.copy.someListsFailed'))).not.toBeInTheDocument();
  });

  it('offers to sign in to Antigravity on that machine, since its sign-in never travels', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Travel laptop' })));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.control.copy') }));
    const row = await screen.findByTestId('fleet-copy-antigravity');
    expect(within(row).getByRole('checkbox', { name: t('fleet.copy.antigravityLogin') })).toBeDisabled();
    fireEvent.click(within(row).getByRole('button', { name: t('fleet.copy.signInThere', { name: 'Travel laptop' }) }));
    await waitFor(() => expect(writes(`/api/fleet/machines/${IDS.laptop}/open`)[0]?.body).toEqual({ path: '/models' }));
  });
});

describe('using another machine\'s things here', () => {
  it('lists what that machine shares and adds a model here', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Travel laptop' })));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.use.open') }));
    const dialog = await screen.findByTestId('fleet-use-dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.resources.useHereNamed', { name: 'Claude Opus' }) }));
    const route = `/api/fleet/machines/${IDS.laptop}/use`;
    await waitFor(() => expect(writes(route)).toHaveLength(1));
    expect(writes(route)[0]).toMatchObject({ body: { kind: 'model', id: 'mdl-opus' }, ownerHeader: true });
    expect(await within(dialog).findByText(/Added here as/)).toBeInTheDocument();
    expect(within(dialog).getByText('browser')).toBeInTheDocument();
  });
});

describe('what another machine has', () => {
  async function showResources() {
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Travel laptop' })));
    return screen.findByRole('tablist', { name: t('fleet.resources.title') });
  }
  const opened = () => writes(`/api/fleet/machines/${IDS.laptop}/open`).map((call) => call.body);

  it.each([
    ['chat', /^Chats/, 'Pricing table for the new site', '/chat?conversation=c1'],
    ['agent', /^Agents/, 'Research assistant', '/flows?flow=flow-research'],
    ['Persona', /^Personas/, 'Travel planner', '/personas/p1'],
    ['meeting', /^Meetings \(1\)/, 'Weekly planning', '/meetings?meeting=mt-1'],
  ] as const)('opens a %s on that machine at its own page', async (_kind, tab, name, path) => {
    showPage();
    const tabs = await showResources();
    fireEvent.click(await within(tabs).findByRole('tab', { name: tab }));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.resources.openThere', { name, machine: 'Travel laptop' }) }));
    await waitFor(() => expect(opened().at(-1)).toEqual({ path }));
    await waitFor(() => expect(window.open).toHaveBeenCalledWith(expect.stringContaining('/fleet-open/'), '_blank', 'noopener'));
  });

  it('offers no "open there" for its AI models, which are used here instead', async () => {
    showPage();
    const tabs = await showResources();
    fireEvent.click(await within(tabs).findByRole('tab', { name: /^AI models/ }));
    expect(screen.queryByRole('button', { name: t('fleet.resources.openThere', { name: 'Claude Opus', machine: 'Travel laptop' }) })).not.toBeInTheDocument();
  });

  it('shows no Meetings tab for a machine on a FLUJO from before meetings were listed', async () => {
    showPage();
    delete fixture.resources.meetings;
    const tabs = await showResources();
    await within(tabs).findByRole('tab', { name: /^Chats \(2\)/ });
    expect(within(tabs).queryByRole('tab', { name: /^Meetings/ })).not.toBeInTheDocument();
  });
});

describe('machines being built', () => {
  it('shows a cloud machine being built on the list, with its steps, and follows live steps', async () => {
    showPage({ building: true });
    const entry = await waitFor(() => within(tree()).getByRole('button', { name: 'Modal helper' }));
    expect(entry).toHaveAccessibleDescription(expect.stringContaining(t('fleet.map.buildingStep', { step: t('fleet.cloud.step.boot') })));
    fireEvent.click(entry);
    const panel = await screen.findByTestId('fleet-building-panel');
    expect(within(panel).getByText(t('fleet.panel.building', { provider: 'Modal' }))).toBeInTheDocument();
    expect(within(panel).getByText(t('fleet.cloud.stepHelp.boot'))).toBeInTheDocument();
    FakeEventSource.push({ ...fixture.createSteps(fixture.building.creationId, 'link')[3], id: 'live-link', at: new Date().toISOString() });
    expect(await within(panel).findByText(t('fleet.cloud.stepHelp.link'))).toBeInTheDocument();
  });
});

describe('a machine that failed to be built', () => {
  it('can be taken off the list and the map from its panel', async () => {
    showPage({ buildingFailed: true });
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Modal helper' })));
    const panel = await screen.findByTestId('fleet-building-panel');
    expect(within(panel).getByText(t('fleet.panel.buildFailed', { provider: 'Modal' }))).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: t('fleet.panel.removeFailedBuild') }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toEqual([expect.objectContaining({ method: 'DELETE', body: { creationId: fixture.building.creationId }, ownerHeader: true })]));
    await waitFor(() => expect(screen.queryByTestId('fleet-building-panel')).toBeNull());
    expect(within(tree()).queryByRole('button', { name: 'Modal helper' })).toBeNull();
    expect(await screen.findByText(t('fleet.panel.failedBuildRemoved', { name: 'Modal helper' }))).toBeInTheDocument();
  });

  it('offers no removal while the machine is still being built', async () => {
    showPage({ building: true });
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Modal helper' })));
    const panel = await screen.findByTestId('fleet-building-panel');
    expect(within(panel).queryByRole('button', { name: t('fleet.panel.removeFailedBuild') })).toBeNull();
  });
});

describe('in another language', () => {
  it('shows problems and activity in Spanish, with the server\'s own words behind "Show details"', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    const es: Translator = (key, values) => translate('es', key, values);
    showPage();
    const list = await screen.findByRole('navigation', { name: es('fleet.tree.label') });
    fireEvent.click(within(list).getByRole('button', { name: 'RunPod GPU' }));
    expect(await screen.findAllByText(es('fleet.problemCode.PROVIDER_BALANCE_LOW'))).not.toHaveLength(0);
    const runpod = fixture.overview.machines.find((machine) => machine.machineId === IDS.runpod);
    expect(screen.queryByText(runpod?.problem?.message ?? '')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: es('fleet.problem.showDetails') })[0]);
    expect(await screen.findAllByText(runpod?.problem?.message ?? '', { exact: false })).not.toHaveLength(0);
    const feed = screen.getByTestId('fleet-activity');
    expect(feed).toHaveTextContent(es('fleet.activity.swarm', { name: 'Travel laptop' }));
  });
});

describe('why a control is off, in the person\'s language', () => {
  it('words the server\'s reason in German', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const de: Translator = (key, values) => translate('de', key, values);
    showPage();
    fireEvent.click(await waitFor(() => within(screen.getByRole('navigation', { name: de('fleet.tree.label') })).getByRole('button', { name: 'Travel laptop' })));
    const resize = await screen.findByRole('button', { name: de('fleet.control.resize') });
    expect(resize).toBeDisabled();
    expect(resize).toHaveAccessibleDescription(de('fleet.control.why.notManaged'));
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

  it('says when an invite has no address, and gives it one by letting FLUJOs on the network reach this one', async () => {
    showPage({ empty: true, noAddress: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK_NO_ADDRESS));
    expect(within(dialog).getByText(t('fleet.invite.noAddressTitle'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.invite.waiting'))).toBeNull();
    expect(within(dialog).getByText(t('fleet.reach.network.help'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.reach.network.label') }));
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK_NETWORK));
    expect(writes('/api/fleet/reach')).toEqual([expect.objectContaining({ method: 'PATCH', body: { network: true }, ownerHeader: true })]);
    expect(within(dialog).queryByText(t('fleet.invite.noAddressTitle'))).toBeNull();
    expect(within(dialog).getByText(t('fleet.invite.waiting'))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.invite.address', { address: FIXTURE_NETWORK_ADDRESS }))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.invite.firewallHint'))).toBeInTheDocument();
  });

  it('says so when the home network is on but this computer has no address there, and points to the other ways', async () => {
    showPage({ empty: true, noAddress: true, noNetworkAddress: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK_NO_ADDRESS));
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.reach.network.label') }));
    expect(await within(dialog).findByText(t('fleet.invite.noNetworkAddress'))).toBeInTheDocument();
    await waitFor(() => expect(writes('/api/fleet/invites')).toHaveLength(2));
    expect(within(dialog).queryByRole('button', { name: t('fleet.reach.network.label') })).toBeNull();
    expect(within(dialog).getByRole('button', { name: t('fleet.invite.otherWays') })).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.invite.waiting'))).toBeNull();
  });

  it('keeps the three ways to add a machine beside This FLUJO\'s panel when "Other ways" opens it on an empty fleet', async () => {
    showPage({ empty: true, noAddress: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.invite.otherWays') }));
    await screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name: 'Studio PC' }) });
    const empty = screen.getByTestId('fleet-empty');
    expect(empty).toHaveAttribute('data-layout', 'narrow');
    for (const title of ['fleet.empty.inviteTitle', 'fleet.empty.linkTitle', 'fleet.empty.cloudTitle'] as const) {
      expect(within(empty).getByRole('button', { name: t(title) })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: t('fleet.panel.close') }));
    await waitFor(() => expect(screen.getByTestId('fleet-empty')).toHaveAttribute('data-layout', 'wide'));
  });

  it('points from an invite without an address to the other ways in on this FLUJO', async () => {
    showPage({ noAddress: true });
    await waitFor(() => tree());
    fireEvent.click(screen.getByRole('button', { name: t('fleet.page.addMachine') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.invite.otherWays') }));
    const panel = await screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name: 'Studio PC' }) });
    expect(await within(panel).findByRole('switch', { name: t('fleet.reach.tailscale.label') })).toBeInTheDocument();
  });

  it('names the machine that joined through an invite, never the activity line', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK));
    FakeEventSource.push({ id: 'joined-1', at: new Date().toISOString(), kind: 'machine.linked', machineId: 'fm_brand_new', text: 'Linked with Garage box' });
    expect(await within(dialog).findByText(t('fleet.joined.title', { name: t('fleet.link.anotherFlujo') }))).toBeInTheDocument();
    expect(within(dialog).queryByText(/Linked with/)).toBeNull();
  });

  it('explains a pasted invite without an address and checks a failed invite again on request', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.linkTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: FIXTURE_INVITE_LINK_NO_ADDRESS } });
    expect(await within(dialog).findByText(t('fleet.link.noAddress'), {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: t('fleet.link.linkIt') })).toBeDisabled();
    expect(writes('/api/fleet/links/preview')).toHaveLength(0);

    mock.failPreviewOnce();
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: FIXTURE_INVITE_LINK } });
    const retry = await within(dialog).findByRole('button', { name: t('fleet.problem.retry') }, { timeout: 5_000 });
    expect(within(dialog).getByRole('button', { name: t('fleet.link.linkIt') })).toBeDisabled();
    fireEvent.click(retry);
    expect(await within(dialog).findByRole('group', { name: WORDS }, { timeout: 5_000 })).toHaveTextContent(/cedar.*lantern/);
    expect(writes('/api/fleet/links/preview')).toHaveLength(2);
    expect(within(dialog).getByRole('button', { name: t('fleet.link.wordsMatch') })).toBeEnabled();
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
    expect(await within(dialog).findByText(t('fleet.account.modalWorkspace', { workspace: 'studio-lab' }))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.account.useModalLogin') }));

    const start = await within(dialog).findByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) });
    fireEvent.change(within(dialog).getByLabelText(t('fleet.cloud.name')), { target: { value: 'Modal helper' } });
    fireEvent.click(start);
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ provider: 'modal', accountId: 'acc-modal-profile', name: 'Modal helper', size: { cpus: 4 } });

    const steps = await within(dialog).findByRole('list', { name: t('fleet.cloud.steps') });
    const events = fixture.createSteps('cr-1', 'done');
    for (const step of events.slice(0, 3)) FakeEventSource.push(step);
    await waitFor(() => expect(within(steps).getByText(t('fleet.cloud.stepHelp.boot'))).toBeInTheDocument());
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.problem.showDetails') }));
    expect(await within(dialog).findByText(events[2].text)).toBeInTheDocument();
    for (const step of events.slice(3)) FakeEventSource.push(step);
    expect(await within(dialog).findByText(t('fleet.joined.title', { name: 'Modal helper' }))).toBeInTheDocument();
  });
});

describe('the cloud form', () => {
  async function openCloudForm(options: FleetMockOptions, provider: string) {
    showPage(options);
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.page.addMachine') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: t('fleet.add.cloud') }));
    fireEvent.click(await within(dialog).findByRole('radio', { name: provider }));
    return dialog;
  }

  it('says a RunPod machine keeps its data on a network volume when RunPod offers CPU sizes only, and sends that', async () => {
    const dialog = await openCloudForm({ runpodLinked: true, runpodCpuOnly: true }, 'RunPod');
    expect(within(dialog).getByRole('radio', { name: 'RunPod' })).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cloud.accountReady')));
    const storage = await within(dialog).findByTestId('fleet-cloud-storage');
    expect(within(storage).queryByRole('radiogroup')).toBeNull();
    expect(within(storage).getByText(t('fleet.storage.volume'))).toBeInTheDocument();
    expect(within(storage).getByText(t('fleet.storage.volumeHelp'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.storage.disk'))).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.cloud.start', { provider: 'RunPod' }) }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ provider: 'runpod', storage: 'network-volume', size: { cpus: 2, memoryGb: 8, diskGb: 20 } });
  });

  it('offers RunPod "With a GPU", lets it keep its data on its own disk, and prices each size for the storage chosen', async () => {
    const dialog = await openCloudForm({ runpodLinked: true }, 'RunPod');
    const storage = await within(dialog).findByRole('radiogroup', { name: t('fleet.storage.title') });
    const disk = () => within(storage).getByRole('radio', { name: new RegExp(`^${t('fleet.storage.disk')}`) });
    const volume = () => within(storage).getByRole('radio', { name: new RegExp(`^${t('fleet.storage.volume')}`) });
    const sizes = within(dialog).getByRole('radiogroup', { name: t('fleet.cloud.size') });
    const gpuRadio = () => within(sizes).getByRole('radio', { name: new RegExp(`^${t('fleet.size.withGpu')}`) });
    const gpuCard = () => gpuRadio().closest('label') as HTMLElement;

    fireEvent.click(within(sizes).getAllByRole('radio')[0]);
    expect(disk()).toBeDisabled();
    expect(volume()).toBeChecked();
    expect(within(storage).getByText(t('fleet.storage.diskNeedsGpu'), { exact: false })).toBeInTheDocument();

    fireEvent.click(gpuRadio());
    await waitFor(() => expect(disk()).toBeChecked());
    expect(within(gpuCard()).getByText(t('fleet.cost.sleepingPerMonth', { amount: '$2.00' }))).toBeInTheDocument();
    expect(within(gpuCard()).getByText(t('fleet.cost.note.asleepDiskDouble', { gb: 10 }), { exact: false })).toBeInTheDocument();

    fireEvent.click(volume());
    expect(within(gpuCard()).queryByText(t('fleet.cost.sleepingPerMonth', { amount: '$2.00' }))).toBeNull();
    expect(within(gpuCard()).getByText(t('fleet.cost.note.asleepVolume', { gb: 10 }), { exact: false })).toBeInTheDocument();
    expect(within(gpuCard()).queryByText(t('fleet.cost.note.asleepDiskDouble', { gb: 10 }), { exact: false })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.cloud.start', { provider: 'RunPod' }) }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ provider: 'runpod', storage: 'network-volume', size: { gpu: 'NVIDIA RTX 2000 Ada Generation' } });
  });

  it('says what each power choice means at the provider picked, also while this computer is off', async () => {
    const dialog = await openCloudForm({ runpodLinked: true }, 'RunPod');
    expect(await within(dialog).findByText(t('fleet.power.help.sleep.runpod'))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.power.help.always.paid'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    expect(await within(dialog).findByText(t('fleet.power.help.sleep.modal'))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.power.help.always.modal'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.power.help.always.paid'))).toBeNull();
  });

  it('words the power choice of a machine for its own provider', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Fly backup' })));
    const panel = await screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name: 'Fly backup' }) });
    fireEvent.click(within(panel).getByRole('button', { name: t(CONTROL_KEYS['set-power']) }));
    const power = await screen.findByRole('dialog', { name: t('fleet.power.dialogTitle', { name: 'Fly backup' }) });
    expect(within(power).getByText(t('fleet.power.help.sleep.fly'))).toBeInTheDocument();
    expect(within(power).getByText(t('fleet.power.help.always.paid'))).toBeInTheDocument();
  });

  it('stops saying it keeps going once reading the steps shows the machine failed', async () => {
    showPage({ empty: true, failCreation: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.account.useModalLogin') }));
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) }));
    expect(await within(dialog).findByText(t('fleet.cloud.canClose'))).toBeInTheDocument();
    const reads = () => mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet/machines').length;
    const before = reads();
    FakeEventSource.fleetChanged();
    await waitFor(() => expect(reads()).toBe(before + 1), { timeout: 5_000 });
    FakeEventSource.fleetChanged();
    expect(await within(dialog).findByText('The machine did not answer within 6 minutes.', {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.cloud.canClose'))).toBeNull();
  }, 20_000);

  it('reads out what each way to add a machine does, and which provider accounts work', async () => {
    showPage({ empty: true });
    const cloud = await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') });
    expect(cloud).toHaveAccessibleDescription(t('fleet.empty.cloudBody'));
    fireEvent.click(cloud);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: 'Fly.io' })).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cloud.noAccount')));
  });

  it('says when the sizes and the machines being made cannot be read, and reads again on request', async () => {
    showPage({ failMachinesInfo: true });
    expect(await screen.findByText(t('fleet.page.buildingUnreadable'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('fleet.page.addMachine') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: t('fleet.add.cloud') }));
    fireEvent.click(await within(dialog).findByRole('radio', { name: 'Modal' }));
    expect(await within(dialog).findByText(t('fleet.cloud.sizesUnreadable'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.cloud.noPrices'))).toBeNull();
    const before = mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet/machines').length;
    fireEvent.click(within(dialog).getAllByRole('button', { name: t('fleet.problem.retry') })[0]);
    await waitFor(() => expect(mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet/machines').length).toBeGreaterThan(before));
  });

  it('keeps the idle minutes as typed until the field is left', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.account.useModalLogin') }));
    const minutes = await within(dialog).findByLabelText(t('fleet.power.idleMinutes'));
    fireEvent.change(minutes, { target: { value: '' } });
    expect(minutes).toHaveValue(null);
    fireEvent.change(minutes, { target: { value: '30' } });
    expect(minutes).toHaveValue(30);
    fireEvent.change(minutes, { target: { value: '' } });
    fireEvent.blur(minutes);
    expect(minutes).toHaveValue(30);
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ power: 'sleep-when-idle', idleMinutes: 30 });
  });
});

describe('a cloud FLUJO with copies', () => {
  it('asks before a key travels to the new machine, and can leave the keys here', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.account.useModalLogin') }));
    const start = await within(dialog).findByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) });
    fireEvent.click(within(dialog).getByText(t('fleet.cloud.copyTitle')));
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /GPT 6\.1/ }));
    const secrets = within(dialog).getByRole('switch', { name: new RegExp(t('fleet.copy.withSecrets')) });
    expect(secrets).not.toBeChecked();
    fireEvent.click(secrets);
    fireEvent.click(start);
    const ask = await screen.findByTestId('fleet-secrets-confirm');
    expect(ask).toHaveTextContent('GPT 6.1');
    expect(writes('/api/fleet/machines')).toHaveLength(0);
    fireEvent.click(within(ask).getByRole('button', { name: t('fleet.copy.secretsWithout') }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ copy: { items: [{ kind: 'model', id: 'mdl-gpt' }], withSecrets: false } });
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

  it('says before removing an account that its machines go first, and says it plainly when some are left', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const de: Translator = (key, values) => translate('de', key, values);
    showPage();
    fireEvent.click(await screen.findByRole('button', { name: de('fleet.page.accounts') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: de('fleet.account.removeNamed', { label: 'Fly.io personal' }) }));
    const confirm = await screen.findByRole('dialog', { name: de('fleet.account.removeTitle', { label: 'Fly.io personal' }) });
    expect(confirm).toHaveTextContent(de('fleet.account.removeBody'));
    fireEvent.click(within(confirm).getByRole('button', { name: de('fleet.account.remove') }));
    expect(await screen.findAllByText(de('fleet.problemCode.ACCOUNT_IN_USE'))).not.toHaveLength(0);
    expect(screen.getAllByText(de('fleet.problemCode.ACCOUNT_IN_USE.action')).length).toBeGreaterThan(0);
    expect(screen.queryByText(de('fleet.problemCode.MACHINE_BUSY'))).toBeNull();
  });
});

describe('when the fleet cannot be read again', () => {
  it('keeps the last picture and says so', async () => {
    showPage({ failRefresh: true });
    await waitFor(() => within(tree()).getByRole('button', { name: 'Home server' }));
    FakeEventSource.push({ id: 'live-1', at: new Date().toISOString(), kind: 'machine.state', machineId: IDS.home, text: 'Home server is busy.' });
    expect(await screen.findByText(/Couldn’t refresh the fleet/, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(within(tree()).getByRole('button', { name: 'Home server' })).toBeInTheDocument();
  });
});

describe('a computer without a key store (#1936, #1937)', () => {
  it('opens on the empty start, says plainly that Fleet\'s keys have basic protection, and still makes an invite', async () => {
    showPage({ empty: true, secrets: { protection: 'basic' } });
    expect(await screen.findByText(t('fleet.empty.title'))).toBeInTheDocument();
    const notice = screen.getByTestId('fleet-secrets-basic');
    expect(notice).toHaveTextContent(t('fleet.secrets.basicTitle'));
    expect(notice).toHaveTextContent(t('fleet.secrets.basicText'));
    expect(screen.queryByText(t('fleet.page.loadFailed'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK));
  });

  it('says it in the person\'s language', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const de: Translator = (key, values) => translate('de', key, values);
    showPage({ empty: true, secrets: { protection: 'basic' } });
    const notice = await screen.findByTestId('fleet-secrets-basic');
    expect(notice).toHaveTextContent(de('fleet.secrets.basicTitle'));
    expect(notice).toHaveTextContent(de('fleet.secrets.basicText'));
    expect(de('fleet.secrets.basicText')).not.toBe(t('fleet.secrets.basicText'));
  });

  it('names a workspace password as no help, and a locked keyring instead of a missing key store', async () => {
    expect(t('fleet.secrets.basicText')).toMatch(/even if your workspace has a password/);
    expect(t('fleet.secrets.basicText')).not.toMatch(/like your other saved keys/);
    showPage({ empty: true, secrets: { protection: 'basic', keyStore: 'not-answering' } });
    const notice = await screen.findByTestId('fleet-secrets-basic');
    expect(notice).toHaveTextContent(t('fleet.secrets.basicTextNotAnswering'));
    expect(notice).not.toHaveTextContent(/offers no key store/);
    expect(t('fleet.secrets.basicTextNotAnswering')).toMatch(/Unlock the keyring/);
  });

  it('says nothing when a key store or the operator protects the keys', async () => {
    for (const protection of ['system-key', 'operator-file', 'environment'] as const) {
      const { unmount } = showPage({ empty: true, secrets: { protection } });
      expect(await screen.findByText(t('fleet.empty.title'))).toBeInTheDocument();
      expect(screen.queryByTestId('fleet-secrets-basic')).toBeNull();
      expect(screen.queryByText(t('fleet.secrets.problemTitle'))).toBeNull();
      unmount();
    }
  });

  const locked = {
    code: 'KEY_STORE_LOCKED' as const,
    message: 'Fleet\'s keys are kept by the system key store, which did not answer just now.',
    action: 'Unlock the keyring of this computer, or unlock FLUJO with your recovery key (Settings → Encryption). FLUJO tries again on its own and nothing is lost.',
    at: new Date().toISOString(),
  };

  it('shows a key store that does not answer as a warning while the identity is already open', async () => {
    showPage({ empty: true, secrets: { protection: 'system-key', problem: locked } });
    expect(await screen.findByText(t('fleet.empty.title'))).toBeInTheDocument();
    expect(screen.getByText(t('fleet.secrets.problemTitle'))).toBeInTheDocument();
    expect(screen.getByText(locked.message)).toBeInTheDocument();
    expect(screen.queryByTestId('fleet-secrets-basic')).toBeNull();
  });

  it('gives the real advice for locked keys in every language, also when the page cannot open', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const de: Translator = (key, values) => translate('de', key, values);
    showPage({ failOverview: locked });
    expect(await screen.findByText(de('fleet.page.loadFailed'))).toBeInTheDocument();
    expect(screen.getAllByText(de('fleet.problemCode.KEY_STORE_LOCKED')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(de('fleet.problemCode.KEY_STORE_LOCKED.action')).length).toBeGreaterThan(0);
    expect(de('fleet.problemCode.KEY_STORE_LOCKED.action')).toMatch(/Wiederherstellungsschlüssel/);
    expect(screen.queryByText(de('fleet.problemCode.INTERNAL'))).toBeNull();
  });

  it('says in the person\'s language that FLUJO was started without the secret that protects the keys', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'fr');
    const fr: Translator = (key, values) => translate('fr', key, values);
    const missing = { code: 'KEY_SECRET_MISSING' as const, message: 'Fleet\'s keys are protected by the sealing secret this machine was given, and FLUJO was started without it.', at: new Date().toISOString() };
    showPage({ empty: true, secrets: { protection: 'environment', problem: missing } });
    expect(await screen.findByText(fr('fleet.empty.title'))).toBeInTheDocument();
    expect(screen.getAllByText(fr('fleet.problemCode.KEY_SECRET_MISSING')).length).toBeGreaterThan(0);
    expect(screen.queryByText(fr('fleet.problemCode.INTERNAL'))).toBeNull();
  });
});
