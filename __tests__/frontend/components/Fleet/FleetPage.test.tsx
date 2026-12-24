/**
 * The Fleet page (#1888) against recorded answers of every fleet route: the list that mirrors the map and the panels.
 * Adding a machine and provider accounts are in FleetPageAddMachine.test.tsx.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }) }));
const mockLoadTeamView = jest.fn(async () => function MockTeamDialog({ open, teamId }: { open: boolean; teamId: string }) {
  return open ? require('react').createElement('div', { role: 'dialog', 'aria-label': `Team ${teamId}` }) : null;
});
jest.mock('@/frontend/components/Fleet/teamView', () => ({ loadTeamView: () => mockLoadTeamView() }));

import { CONTROL_KEYS } from '@/frontend/components/Fleet/fleetText';
import { translate, type Translator } from '@/frontend/i18n/core';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import { FIXTURE_INVITE_LINK, IDS } from '../../../fixtures/fleet/fleetFixture';
import { FakeEventSource, fixture, mock, showPage, t, tree, writes } from '../../../fixtures/fleet/fleetPage';
import type { FleetMockOptions } from '../../../fixtures/fleet/fleetRoutes';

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

it('zooms the map with the wheel and never scrolls the page with it', async () => {
  const { container } = showPage();
  await waitFor(() => expect(container.querySelector('canvas')).toBeInTheDocument());
  expect(fireEvent.wheel(container.querySelector('canvas')!, { deltaY: 120 })).toBe(false);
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

  it('starts a meeting there: "New meeting" opens that machine with the setup of a meeting', async () => {
    showPage();
    fireEvent.click(await within(await showResources()).findByRole('tab', { name: /^Meetings/ }));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.resources.opensMachine', { name: t('meetings.new'), machine: 'Travel laptop' }) }));
    await waitFor(() => expect(opened()).toEqual([{ path: '/meetings?new=1' }]));
    await waitFor(() => expect(window.open).toHaveBeenCalledWith(expect.stringContaining('/fleet-open/'), '_blank', 'noopener'));
  });

  it('shows what the person did there when they come back, without waking a machine that went to sleep', async () => {
    showPage();
    const tabs = await showResources();
    fireEvent.click(await within(tabs).findByRole('tab', { name: 'Meetings (1)' }));
    const reads = () => mock.calls.filter((call) => call.path === `/api/fleet/machines/${IDS.laptop}/resources`).map((call) => call.search);
    fireEvent.focus(window);
    expect(reads()).toEqual(['']);
    fireEvent.click(screen.getByRole('button', { name: t('fleet.resources.opensMachine', { name: t('meetings.new'), machine: 'Travel laptop' }) }));
    await waitFor(() => expect(opened()).toHaveLength(1));
    fixture.resources.meetings!.unshift({ id: 'mt-2', title: 'Launch plan', running: true });
    await waitFor(() => {
      fireEvent.focus(window);
      expect(reads().at(-1)).toBe('?wake=0');
    });
    expect(await screen.findByRole('button', { name: /Launch plan/ })).toBeInTheDocument();
    expect(within(tabs).getByRole('tab', { name: 'Meetings (2)' })).toBeInTheDocument();
  });

  it.each([['Chats', 'chats', '/chat'], ['Meetings', 'meetings', '/meetings']] as const)('counts all %s and leads to the older ones there', async (label, kind, path) => {
    showPage();
    fixture.resources.older = { chats: 0, meetings: 0, [kind]: 1_800 };
    const tabs = await showResources();
    const total = (fixture.resources[kind]!.length + 1_800).toLocaleString('en-US');
    fireEvent.click(await within(tabs).findByRole('tab', { name: `${label} (${total})` }));
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.resources.opensMachine', { name: t('fleet.resources.older', { count: '1,800' }), machine: 'Travel laptop' }) }));
    await waitFor(() => expect(opened()).toEqual([{ path }]));
  });

  it('names a second opinion that became a meeting in the language of this page', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const de: Translator = (key, values) => translate('de', key, values);
    showPage();
    fixture.resources.meetings = [{ id: 'mt-9', title: 'Second opinion' }];
    fireEvent.click(await waitFor(() => within(screen.getByRole('navigation', { name: de('fleet.tree.label') })).getByRole('button', { name: 'Travel laptop' })));
    fireEvent.click(await screen.findByRole('tab', { name: `${de('fleet.resources.meetings')} (1)` }));
    expect(await screen.findByText(de('chat.consult.cardTitle'))).toBeInTheDocument();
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
