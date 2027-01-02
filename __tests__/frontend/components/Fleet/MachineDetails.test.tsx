/** One machine of the page Machines: what it can be told, what it may do here, what it has and how it is reached. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FLEET_API } from '@/frontend/components/Fleet/api';
import { mcpService } from '@/frontend/services/mcp';
import { trashService } from '@/frontend/services/trash';
import { fleetActionLimitMs, type FleetMachineView } from '@/shared/types/fleet';
import type { DeletedSummary } from '@/shared/types/trash';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { FakeEventSource, answerOnce, choose, closeToast, details, fixture, hold, mock, noRow, openedAt, row, showPage, speak, startsWith, t, writes } from '../../../fixtures/fleet/fleetPage';

const NEWER_VERSION = '9.0.0';
type Options = NonNullable<Parameters<typeof showPage>[0]>;

const NAMES: Record<string, string> = {
  [IDS.laptop]: 'Travel laptop', [IDS.home]: 'Home server', [IDS.docker]: 'Docker sandbox', [IDS.modal]: 'Modal worker', [IDS.runpod]: 'RunPod GPU', [IDS.flyEdge]: 'Fly edge', [IDS.flyBackup]: 'Fly backup',
};

async function showMachine(id: string, options: Options = {}, change: Partial<FleetMachineView> = {}) {
  showPage({
    ...options,
    at: `?machine=${id}`,
    prepare: (all) => {
      Object.assign(all.overview.machines.find(({ machineId }) => machineId === id)!, change);
      options.prepare?.(all);
    },
  });
  return details(NAMES[id]);
}

const actionsOn = (id: string) => writes(FLEET_API.machineAction(id));
const opened = (id: string) => writes(FLEET_API.machineOpen(id)).map((call) => call.body);
const offeredFor = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: t('machines.more', { name }) }));
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
};

describe('what a machine can be told', () => {
  it('shows a problem once with what to do, why it cannot be opened, and wakes it', async () => {
    const runpod = await showMachine(IDS.runpod);
    const { message = '' } = fixture.overview.machines.find(({ machineId }) => machineId === IDS.runpod)!.problem!;
    expect(within(runpod).getAllByText(message)).toHaveLength(1);
    expect(within(runpod).getByRole('button', { name: t('fleet.control.open') })).toBeDisabled();
    expect(within(runpod).getByText(t('fleet.control.why.notRunning'))).toBeInTheDocument();
    fireEvent.click(within(runpod).getByRole('button', { name: t('fleet.control.wake') }));
    await waitFor(() => expect(actionsOn(IDS.runpod)).toEqual([expect.objectContaining({ body: { action: 'wake' }, ownerHeader: true })]));
  });

  it('says beside the version of a machine that a newer one is there, and how to get it where that is not done from here', async () => {
    const laptop = await showMachine(IDS.laptop, {}, { flujoVersion: '3.51.0', newerVersion: '3.52.0' });
    expect(within(laptop).getByText(/ · FLUJO 3\.51\.0, a newer one is there$/)).toBeInTheDocument();
    expect(within(laptop).getByText(/^It is updated on Travel laptop itself/)).toBeInTheDocument();
    expect(within(laptop).getByRole('link', { name: t('machines.updateHow') })).toHaveAttribute('href', expect.stringContaining('new-versions.md'));
  });

  it('has all settings in one window: its name, what it may do here, its size, and what is only known about it', async () => {
    const docker = await showMachine(IDS.docker);
    fireEvent.click(within(docker).getByRole('button', { name: t('ui.list.allSettings') }));
    const shown = within(await screen.findByRole('dialog', { name: 'Docker sandbox' }));
    const name = shown.getByRole('textbox', { name: 'Its name' });
    fireEvent.change(name, { target: { value: 'x'.repeat(65) } });
    expect(shown.getByText('This name is too long. Use at most 64 characters.')).toBeInTheDocument();
    fireEvent.change(name, { target: { value: 'Sandbox two' } });
    fireEvent.click(shown.getAllByRole('button', { name: t('fleet.common.save') })[0]);
    await waitFor(() => expect(writes(FLEET_API.link(IDS.docker))).toEqual([expect.objectContaining({ method: 'PATCH', body: { name: 'Sandbox two' } })]));
    expect(shown.getByText('managed.providerMachineId')).toBeInTheDocument();
    expect(shown.queryByText('managed.idleMinutes')).toBeNull();
    expect(shown.getAllByRole('switch').length).toBeGreaterThanOrEqual(8);
  });

  it('says nothing about an update of a machine that has the newest version', async () => {
    const laptop = await showMachine(IDS.laptop, {}, { flujoVersion: '3.51.0', newerVersion: undefined });
    expect(within(laptop).queryByText(/is updated on/)).toBeNull();
  });

  it('says of a machine whose FLUJO is too old that the others do not know it', async () => {
    const laptop = await showMachine(IDS.laptop, {}, { notIntroduced: true });
    expect(within(laptop).getByText('Not introduced to your other machines: its FLUJO is too old.')).toBeInTheDocument();
  });

  it('offers only what is possible: no size or delete for a machine that was not rented here', async () => {
    await showMachine(IDS.laptop);
    const offered = await offeredFor('Travel laptop');
    expect(offered).toEqual([
      'fleet.control.sleep', 'fleet.control.restart', 'fleet.team.button', 'fleet.control.copy', 'machines.showOnMap', 'fleet.control.rename', 'fleet.control.unlink',
    ].map((key) => t(key as Parameters<typeof t>[0])));
  });

  it.each([
    ['fleet.team.button', 'fleet.control.why.noOperate', { withoutOperate: IDS.flyBackup }],
    ['fleet.control.copy', 'fleet.control.why.noCopyScope', { controlsOff: { [IDS.flyBackup]: { copy: { available: false, reason: 'no-copy-scope', why: 'Not allowed.' } } } }],
    ['fleet.control.resize', 'fleet.control.why.fixedDisk', { controlsOff: { [IDS.flyBackup]: { resize: { available: false, reason: 'fixed-disk', why: 'Its disk.' } } } }],
  ] as const)('says at %s why it is off, and nothing happens on a click', async (choice, why, options: Options) => {
    await showMachine(IDS.flyBackup, options);
    fireEvent.click(screen.getByRole('button', { name: t('machines.more', { name: 'Fly backup' }) }));
    const item = await screen.findByRole('menuitem', { name: startsWith(t(choice)) });
    expect(item).toHaveTextContent(`${t(choice)}${t(why)}`);
    expect(item).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(item);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(item).toBeInTheDocument();
  });

  it('says when it has restarted', async () => {
    const edge = await showMachine(IDS.flyEdge);
    await choose(edge, 'Fly edge', t('fleet.control.restart'));
    expect(await screen.findByText(t('machines.did.restart', { name: 'Fly edge' }))).toBeInTheDocument();
  });

  it('updates a rented machine that has an older FLUJO', async () => {
    const backup = await showMachine(IDS.flyBackup);
    expect(within(backup).getByText(t('machines.updateHelp', { version: '3.50.3' }))).toBeInTheDocument();
    fireEvent.click(within(backup).getByRole('button', { name: t('fleet.update.button', { version: '3.51.0' }) }));
    await waitFor(() => expect(actionsOn(IDS.flyBackup)).toEqual([expect.objectContaining({ body: { action: 'update' }, ownerHeader: true })]));
  });

  it.each([
    ['3.51.4', undefined, 'machines.updateHelp'],
    ['3.52.0', true, 'machines.updateGoesOn'],
    ['3.52.0', false, 'machines.updateHelp'],
    ['3.52.0', undefined, 'machines.updateTakes'],
  ] as const)('says what an update of FLUJO %s does to the chats at work there when its owner chose %s', async (version, goesOnAfterRestart, words) => {
    const backup = await showMachine(IDS.flyBackup, { prepare: ({ overview }) => {
      overview.thisMachine.flujoVersion = '3.53.0';
      Object.assign(overview.machines.find(({ machineId }) => machineId === IDS.flyBackup)!, { flujoVersion: version, goesOnAfterRestart });
    } });
    expect(within(backup).getByText(t(words, { version }))).toBeInTheDocument();
  });

  it('offers no update to a machine that has the same FLUJO', async () => {
    const edge = await showMachine(IDS.flyEdge);
    expect(within(edge).queryByRole('button', { name: t('fleet.update.button', { version: '3.51.0' }) })).toBeNull();
  });

  it.each(['update', 'restart'] as const)('waits for %s as long as FLUJO may work on it, and says so meanwhile', async (action) => {
    const limits = jest.spyOn(AbortSignal, 'timeout');
    const docker = await showMachine(IDS.docker, { prepare: ({ overview }) => { overview.thisMachine.flujoVersion = NEWER_VERSION; } });
    const finish = hold(`POST ${FLEET_API.machineAction(IDS.docker)}`);
    if (action === 'update') fireEvent.click(within(docker).getByRole('button', { name: t('fleet.update.button', { version: NEWER_VERSION }) }));
    else await choose(docker, 'Docker sandbox', t('fleet.control.restart'));
    expect(await within(docker).findByText(t(`machines.doing.${action}`))).toBeInTheDocument();
    expect(limits.mock.lastCall![0]).toBeGreaterThan(fleetActionLimitMs(action));
    await act(async () => finish());
    await waitFor(() => expect(within(docker).queryByText(t(`machines.doing.${action}`))).toBeNull());
    limits.mockRestore();
  });

  it('is renamed in place, and the list says the new name', async () => {
    const home = await showMachine(IDS.home);
    await choose(home, 'Home server', t('fleet.control.rename'));
    fireEvent.change(await screen.findByRole('textbox', { name: t('fleet.panel.newName') }), { target: { value: 'Attic' } });
    fireEvent.click(screen.getByRole('button', { name: t('fleet.common.save') }));
    expect(await row('Attic')).toBeInTheDocument();
    expect(writes(FLEET_API.link(IDS.home))[0]).toMatchObject({ method: 'PATCH', body: { name: 'Attic' }, ownerHeader: true });
  });

  it('asks once before it deletes a rented machine, which cannot be brought back', async () => {
    const edge = await showMachine(IDS.flyEdge);
    await choose(edge, 'Fly edge', t('fleet.control.delete'));
    const question = await screen.findByRole('dialog', { name: t('machines.delete.title', { name: 'Fly edge' }) });
    expect(question).toHaveTextContent(t('machines.delete.text'));
    expect(actionsOn(IDS.flyEdge)).toHaveLength(0);
    fireEvent.click(within(question).getByRole('button', { name: t('fleet.control.delete') }));
    await waitFor(() => expect(actionsOn(IDS.flyEdge)).toEqual([expect.objectContaining({ body: { action: 'delete' } })]));
    expect(await screen.findByText(t('trash.deletedName', { name: 'Fly edge' }))).toBeInTheDocument();
    expect(openedAt()).toBe('');
  });

  it('gets another size', async () => {
    const edge = await showMachine(IDS.flyEdge);
    await choose(edge, 'Fly edge', t('fleet.control.resize'));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.resize.title', { name: 'Fly edge' }) });
    fireEvent.click(await within(sheet).findByRole('radio', { name: startsWith(t('fleet.size.large')) }));
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.resize.confirm') }));
    await waitFor(() => expect(actionsOn(IDS.flyEdge)[0]?.body).toEqual({ action: 'resize', size: { cpus: 4, memoryGb: 8, diskGb: 20 } }));
  });

  it('is told when to sleep, in the words of its own provider', async () => {
    const backup = await showMachine(IDS.flyBackup);
    await choose(backup, 'Fly backup', t('fleet.control.power'));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.power.dialogTitle', { name: 'Fly backup' }) });
    expect(within(sheet).getByText(t('fleet.power.help.sleep.fly'))).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('radio', { name: startsWith(t('fleet.power.alwaysOn')) }));
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.common.save') }));
    await waitFor(() => expect(actionsOn(IDS.flyBackup)[0]?.body).toEqual({ action: 'set-power', power: 'always-on', idleMinutes: 10 }));
  });
});

describe('how it is', () => {
  it('calls a slow answer slow, not a mistake', async () => {
    const docker = await showMachine(IDS.docker, {}, { slowDescriptionAt: new Date(Date.now() - 2 * 60_000).toISOString(), resources: undefined });
    expect(within(docker).getByText(t('machines.state.slow'))).toBeInTheDocument();
    expect(within(docker).getByText(/^As of /)).toBeInTheDocument();
    expect(within(docker).queryByRole('alert')).toBeNull();
  });

  it('says of when it is what a page shows that opened from memory', async () => {
    showPage({ prepare: ({ overview }) => { overview.machines[1].asOf = new Date(Date.now() - 60_000).toISOString(); } });
    expect(await row('Home server')).toHaveTextContent(/ReadyAs of /);
  });
});

describe('what it may do here', () => {
  const openScopes = async (id: string) => {
    const machine = await showMachine(id);
    const part = within(machine).getByRole('region', { name: t('machines.mayDo.title') });
    fireEvent.click(within(part).getByRole('button', { name: t('machines.change') }));
    return screen.findByRole('dialog', { name: t('fleet.scopes.title', { name: NAMES[id] }) });
  };

  it('is one switch for each permission, which saves by itself', async () => {
    const sheet = await openScopes(IDS.home);
    const open = within(sheet).getByRole('switch', { name: t('fleet.scope.impersonate') });
    expect(open).not.toBeChecked();
    expect(open).toHaveAccessibleDescription(t('fleet.scope.help.impersonate'));
    fireEvent.click(open);
    expect(open).toBeChecked();
    await waitFor(() => expect(writes(FLEET_API.link(IDS.home))).toEqual([
      expect.objectContaining({ method: 'PATCH', body: { scopesGranted: ['read', 'chat', 'models', 'tools', 'operate', 'impersonate'] }, ownerHeader: true }),
    ]));
  });

  it('stays open for the next permission after one is saved', async () => {
    const sheet = await openScopes(IDS.home);
    const toggle = async (scope: Parameters<typeof t>[0]) => {
      await waitFor(() => expect(within(sheet).getByRole('switch', { name: t(scope) })).toBeEnabled());
      fireEvent.click(within(sheet).getByRole('switch', { name: t(scope) }));
    };
    await toggle('fleet.scope.impersonate');
    await waitFor(() => expect(mock.overview().machines.find(({ machineId }) => machineId === IDS.home)!.scopesGranted).toContain('impersonate'));
    await toggle('fleet.scope.chat');
    await waitFor(() => expect(writes(FLEET_API.link(IDS.home)).map(({ body }) => body)).toEqual([
      { scopesGranted: ['read', 'chat', 'models', 'tools', 'operate', 'impersonate'] },
      { scopesGranted: ['read', 'models', 'tools', 'operate', 'impersonate'] },
    ]));
    await waitFor(() => expect(within(sheet).getByRole('switch', { name: t('fleet.scope.chat') })).toBeEnabled());
    expect(sheet).toBeVisible();
    expect(within(sheet).getByRole('switch', { name: t('fleet.scope.impersonate') })).toBeChecked();
    expect(within(sheet).getByRole('switch', { name: t('fleet.scope.chat') })).not.toBeChecked();
  });

  it('keeps the keyboard where it is while one is saved, and saves the next one after it', async () => {
    const sheet = await openScopes(IDS.home);
    const answer = hold(`PATCH ${FLEET_API.link(IDS.home)}`);
    const open = within(sheet).getByRole('switch', { name: t('fleet.scope.impersonate') });
    await act(async () => {
      open.focus();
      fireEvent.click(open);
    });
    await act(async () => { fireEvent.click(within(sheet).getByRole('switch', { name: t('fleet.scope.chat') })); });
    expect(open).toHaveFocus();
    expect(open).toBeEnabled();
    expect(global.fetch).not.toHaveBeenCalledWith(FLEET_API.link(IDS.home), expect.objectContaining({ body: JSON.stringify({ scopesGranted: ['read', 'models', 'tools', 'operate', 'impersonate'] }) }));
    await act(async () => answer());
    await waitFor(() => expect(writes(FLEET_API.link(IDS.home)).map(({ body }) => body)).toEqual([
      { scopesGranted: ['read', 'chat', 'models', 'tools', 'operate', 'impersonate'] },
      { scopesGranted: ['read', 'models', 'tools', 'operate', 'impersonate'] },
    ]));
    expect(within(sheet).getByRole('switch', { name: t('fleet.scope.chat') })).not.toBeChecked();
  });

  it('goes back and says why when it could not be saved', async () => {
    const sheet = await openScopes(IDS.home);
    fixture.overview.machines.length = 0;
    const realFetch = global.fetch;
    global.fetch = jest.fn(async (...args: Parameters<typeof fetch>) => {
      if (args[1]?.method !== 'PATCH') return realFetch(...args);
      const body = { problem: { code: 'INTERNAL', message: 'The disk is full.', at: new Date().toISOString() } };
      return { ok: false, status: 500, text: async () => JSON.stringify(body), json: async () => body } as Response;
    }) as typeof fetch;
    fireEvent.click(within(sheet).getByRole('switch', { name: t('fleet.scope.chat') }));
    expect(await within(sheet).findByText('The disk is full.')).toBeInTheDocument();
    expect(within(sheet).getByRole('switch', { name: t('fleet.scope.chat') })).toBeChecked();
  });

  it('names only what there is on this computer', async () => {
    showPage({ at: `?machine=${IDS.studio}`, prepare: ({ overview }) => { Object.assign(overview.thisMachine.resources!, { models: 0, agents: 1, tools: 0 }); } });
    const offers = await within(await details('This computer')).findByRole('region', { name: t('machines.offers.title') });
    expect(within(offers).getByText('1 agent')).toBeInTheDocument();
  });

  it('stands beside what this computer offers', async () => {
    showPage({ at: `?machine=${IDS.studio}` });
    const offers = await within(await details('This computer')).findByRole('region', { name: t('machines.offers.title') });
    fireEvent.click(within(offers).getByRole('button', { name: t('machines.change') }));
    const sheet = await screen.findByRole('dialog', { name: t('machines.offers.title') });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Fly backup' }));
    fireEvent.click(await within(sheet).findByRole('switch', { name: t('fleet.scope.models') }));
    await waitFor(() => expect(writes(FLEET_API.link(IDS.flyBackup))[0]?.body).toEqual({ scopesGranted: ['read', 'chat', 'models'] }));
    expect(within(sheet).getByRole('link', { name: t('machines.offers.modelsWhere') })).toHaveAttribute('href', '/settings?section=modelAccess');
  });
});

describe('how it is reached', () => {
  const openAddresses = async (change: Partial<FleetMachineView> = {}) => {
    const home = await showMachine(IDS.home, {}, change);
    fireEvent.click(within(home).getByRole('button', { name: t('fleet.address.title') }));
    return within(home).findByTestId('fleet-machine-addresses');
  };

  it('lists each address with whether it worked and which one was used last', async () => {
    const rows = within(await openAddresses()).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(t('fleet.address.verified'));
    expect(rows[0]).toHaveTextContent(t('fleet.address.usedLast'));
    expect(rows[1]).toHaveTextContent(t('fleet.address.mismatch'));
    expect(rows[1]).toHaveTextContent('Another machine answers at http://192.168.1.20:4210.');
    expect(rows[2]).toHaveTextContent(t('fleet.address.unchecked'));
  });

  it.each([
    ['older-version', 'fleet.address.olderVersion'],
    ['its-address', 'fleet.address.noEncryptedAddress'],
    ['our-address', 'fleet.address.reachesUsPlain'],
  ] as const)('says that the home network is not encrypted and why: %s', async (homeNetworkNotEncrypted, key) => {
    const addresses = await openAddresses({ homeNetworkNotEncrypted, routes: [{ address: 'http://192.168.1.20:4210', kind: 'network', state: 'verified' }] });
    expect(within(addresses).getByText(t(key, { name: 'Home server' }))).toBeInTheDocument();
    expect(addresses).toHaveTextContent(t('fleet.address.notEncrypted'));
  });

  it('names an encrypted home-network address as encrypted, without a notice', async () => {
    const addresses = await openAddresses({ homeNetworkNotEncrypted: undefined, routes: [{ address: 'https://192.168.1.20:4210', kind: 'network', state: 'verified' }] });
    expect(addresses).toHaveTextContent(t('fleet.address.encrypted'));
    expect(within(addresses).queryByRole('alert')).toBeNull();
  });

  it('keeps the four words, the version and the price for who looks for them', async () => {
    const edge = await showMachine(IDS.flyEdge);
    fireEvent.click(within(edge).getByRole('button', { name: t('machines.about.title') }));
    expect(await within(edge).findByText('mosaic juniper harvest lagoon')).toBeInTheDocument();
    expect(within(edge).getByText('3.51.0')).toBeInTheDocument();
    expect(within(edge).getByText('fra')).toBeInTheDocument();
  });
});

describe('what it has', () => {
  const openKind = async (kind: Parameters<typeof t>[0], count: number | string) => {
    const has = await screen.findByRole('region', { name: t('machines.has.title') });
    fireEvent.click(await within(has).findByRole('button', { name: `${t(kind)} (${count})` }));
    return has;
  };

  it.each([
    ['chat', 'machines.has.chats', 2, 'Trip planning', '/chat?conversation=c2'],
    ['agent', 'machines.has.agents', 2, 'Research assistant', '/flows?flow=flow-research'],
    ['agent with memory', 'machines.has.memories', 1, 'Travel planner', '/personas/p1'],
    ['meeting', 'machines.has.meetings', 1, 'Weekly planning', '/meetings?meeting=mt-1'],
  ] as const)('opens a %s on that machine at its own page', async (_what, kind, count, name, path) => {
    await showMachine(IDS.laptop);
    fireEvent.click(await within(await openKind(kind, count)).findByRole('button', { name: startsWith(name) }));
    await waitFor(() => expect(opened(IDS.laptop)).toEqual([{ path }]));
    await waitFor(() => expect(window.open).toHaveBeenCalledWith(expect.stringContaining('/fleet-open/'), '_blank', 'noopener'));
  });

  it('shows the AI models as text: they are used here instead', async () => {
    await showMachine(IDS.laptop);
    const has = await openKind('machines.has.models', 3);
    expect(await within(has).findByText('Claude Opus')).toBeInTheDocument();
    expect(within(has).queryByRole('button', { name: startsWith('Claude Opus') })).toBeNull();
  });

  it('says for each app whether it runs', async () => {
    await showMachine(IDS.laptop);
    const has = await openKind('machines.has.apps', 3);
    expect((await within(has).findByText('github')).closest('li')).toHaveTextContent(t('machines.app.running'));
    expect(within(has).getByText(t('apps.shipped.browser')).closest('li')).toHaveTextContent(t('machines.app.stopped'));
  });

  it('shows what the person did there when they come back, without waking a machine that went to sleep', async () => {
    await showMachine(IDS.laptop);
    const has = await openKind('machines.has.meetings', 1);
    fireEvent.click(await within(has).findByRole('button', { name: startsWith(t('chat.meeting.new')) }));
    await waitFor(() => expect(opened(IDS.laptop)).toEqual([{ path: '/meetings?new=1' }]));
    fixture.resources.meetings!.unshift({ id: 'mt-2', title: 'Launch plan', running: true });
    fireEvent.focus(window);
    expect(await within(has).findByRole('button', { name: startsWith('Launch plan') })).toBeInTheDocument();
    expect(within(has).getByRole('button', { name: `${t('machines.has.meetings')} (2)` })).toBeInTheDocument();
    const reads = mock.calls.filter((call) => call.path === '/api/fleet/machines/' + IDS.laptop + '/resources').map((call) => call.search);
    expect(new Set(reads)).toEqual(new Set(['?wake=0']));
  });

  it('keeps an old list but says when the machine could not be checked again', async () => {
    await showMachine(IDS.laptop);
    const has = await openKind('machines.has.models', 3);
    await within(has).findByText('Claude Opus');
    answerOnce(`GET ${FLEET_API.machineResources(IDS.laptop, { wake: false })}`, {
      status: 503,
      body: { problem: { code: 'PEER_UNREACHABLE', message: 'Travel laptop did not answer.', at: new Date().toISOString() } },
    });
    fireEvent.focus(window);
    const warning = await within(has).findByText(/This list may be out of date\. Last checked .+\. FLUJO will try again by itself\./);
    expect(warning).toBeInTheDocument();
    expect(within(has).getByText('Claude Opus')).toBeInTheDocument();
    fixture.resources.models.unshift({ id: 'm-new', name: 'New model', provider: 'openai' });
    expect(await within(has).findByText('New model')).toBeInTheDocument();
    await waitFor(() => expect(warning).not.toBeInTheDocument());
  });

  it.each([['machines.has.chats', 'chats', 2, '/chat'], ['machines.has.meetings', 'meetings', 1, '/meetings']] as const)('counts all of %s and leads to the older ones there', async (title, kind, recent, path) => {
    await showMachine(IDS.laptop, { prepare: ({ resources }) => { resources.older = { chats: 0, meetings: 0, [kind]: 1_800 }; } });
    const has = await openKind(title, (recent + 1_800).toLocaleString('en-US'));
    fireEvent.click(await within(has).findByRole('button', { name: startsWith(t('machines.has.older', { count: '1,800' })) }));
    await waitFor(() => expect(opened(IDS.laptop)).toEqual([{ path }]));
  });

  it('names a second opinion that became a meeting in the language of this page', async () => {
    const de = speak('de');
    await showMachine(IDS.laptop, { prepare: ({ resources }) => { resources.meetings = [{ id: 'mt-9', title: 'Second opinion', running: true }]; } });
    const working = await screen.findByRole('region', { name: de('machines.workingThere') });
    expect(within(working).getByRole('button', { name: startsWith(de('chat.consult.cardTitle')) })).toBeInTheDocument();
  });

  it('says nothing about meetings for a FLUJO from before meetings were listed', async () => {
    await showMachine(IDS.laptop, { prepare: ({ resources }) => { delete resources.meetings; } });
    const has = await openKind('machines.has.chats', 2);
    expect(within(has).queryByRole('button', { name: startsWith(t('machines.has.meetings')) })).toBeNull();
  });

  it('lists the meetings and chats of a machine it may not open, and says how to allow opening them', async () => {
    const docker = await showMachine(IDS.docker, { controlsOff: { [IDS.docker]: { open: { available: false, reason: 'no-impersonate', why: 'Not allowed.' } } } });
    const has = await openKind('machines.has.meetings', 1);
    expect(await within(has).findByText('Weekly planning')).toBeInTheDocument();
    expect(within(has).queryByRole('button', { name: startsWith('Weekly planning') })).toBeNull();
    expect(within(has).queryByText(t('chat.meeting.new'))).toBeNull();
    expect(within(docker).getAllByText(t('fleet.control.why.noImpersonate')).length).toBeGreaterThan(0);
  });

  it('leaves a sleeping machine alone until the person wants to look', async () => {
    const modal = await showMachine(IDS.modal);
    const asked = () => mock.calls.filter((call) => call.path.endsWith('/resources') && call.path.includes(IDS.modal)).map((call) => call.search);
    expect(within(modal).getByText(t('machines.has.asleep'))).toBeInTheDocument();
    expect(asked()).toEqual([]);
    fireEvent.click(within(modal).getByRole('button', { name: t('machines.has.wake') }));
    expect(await within(modal).findByRole('button', { name: `${t('machines.has.models')} (3)` })).toBeInTheDocument();
    expect(asked()).toEqual(['']);
  });

  it('never offers to wake a computer that is switched off, only to look again', async () => {
    const isOff = ({ overview }: typeof fixture) => {
      const home = overview.machines.find(({ machineId }) => machineId === IDS.home)!;
      Object.assign(home, { state: 'offline', problem: undefined });
      home.controls.wake = { available: false, reason: 'not-managed', why: 'Not made here.' };
    };
    const home = await showMachine(IDS.home, { prepare: isOff });
    expect(within(home).getByText(t('machines.has.away'))).toBeInTheDocument();
    expect(within(home).queryByRole('button', { name: t('machines.has.wake') })).toBeNull();
    fireEvent.click(within(home).getByRole('button', { name: t('ui.tryAgain') }));
    expect(await within(home).findByRole('button', { name: `${t('machines.has.models')} (3)` })).toBeInTheDocument();
  });

  it('is used here with one click, and says under which name', async () => {
    const laptop = await showMachine(IDS.laptop);
    fireEvent.click(within(laptop).getByRole('button', { name: t('fleet.use.open') }));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.use.title', { name: 'Travel laptop' }) });
    fireEvent.click(await within(sheet).findByRole('button', { name: t('fleet.resources.useHereNamed', { name: 'Claude Opus' }) }));
    expect(await within(sheet).findByText(t('fleet.use.usedAs', { name: 'Claude Opus on Travel laptop' }))).toBeInTheDocument();
    expect(writes(FLEET_API.machineUse(IDS.laptop))).toEqual([expect.objectContaining({ body: { kind: 'model', id: 'mdl-opus' }, ownerHeader: true })]);
    expect(within(sheet).getByText(t('apps.shipped.browser'))).toBeInTheDocument();
  });

  it('says of each AI who pays for it there', async () => {
    const laptop = await showMachine(IDS.laptop);
    fireEvent.click(within(laptop).getByRole('button', { name: t('fleet.use.open') }));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.use.title', { name: 'Travel laptop' }) });
    expect(await within(sheet).findByText(t('aiModels.line.there.perUse', { name: 'Travel laptop' }))).toBeInTheDocument();
  });

  it('shows on every opening what is used here already, and stops using it, with a way back', async () => {
    const deleted = jest.spyOn(mcpService, 'deleteServerConfig').mockResolvedValue({ status: 'deleted', deleted: { trashId: 'trash-github' } as DeletedSummary });
    const restored = jest.spyOn(trashService, 'restore').mockResolvedValue(undefined);
    const laptop = await showMachine(IDS.laptop);
    fireEvent.click(within(laptop).getByRole('button', { name: t('fleet.use.open') }));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.use.title', { name: 'Travel laptop' }) });
    const used = t('fleet.use.usedAs', { name: 'github · Travel laptop' });
    expect(await within(sheet).findByText(used)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.use.stopNamed', { name: 'github' }) }));
    expect(await within(sheet).findByRole('button', { name: t('fleet.resources.useHereNamed', { name: 'github' }) })).toBeInTheDocument();
    expect(deleted).toHaveBeenCalledWith('github-travel-laptop');
    fireEvent.click(await screen.findByRole('button', { name: t('ui.undo') }));
    expect(await within(sheet).findByText(used)).toBeInTheDocument();
    expect(restored).toHaveBeenCalledWith('trash-github');
  });

  it('still shows what is used of a machine that is asleep', async () => {
    const isAsleep = ({ directory }: typeof fixture) => {
      const entry = directory.find(({ machineId }) => machineId === IDS.laptop)!;
      Object.assign(entry, { state: 'sleeping', offers: undefined });
    };
    const laptop = await showMachine(IDS.laptop, { prepare: isAsleep });
    fireEvent.click(within(laptop).getByRole('button', { name: t('fleet.use.open') }));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.use.title', { name: 'Travel laptop' }) });
    expect(await within(sheet).findByRole('button', { name: t('fleet.use.stopNamed', { name: 'github' }) })).toBeInTheDocument();
    expect(within(sheet).getByText(t('fleet.use.asleep', { name: 'Travel laptop' }))).toBeInTheDocument();
  });
});

describe('a machine that is being made', () => {
  const build = 'creation:cr-modal-helper';

  it('says in the list which step it is on, and follows the steps while they happen', async () => {
    showPage({ at: `?machine=${build}`, building: true });
    const helper = await details('Modal helper');
    expect(await row('Modal helper')).toHaveTextContent(t('fleet.cloud.step.boot'));
    expect(within(helper).getByText(t('fleet.cloud.stepHelp.boot'))).toBeInTheDocument();
    expect(within(helper).queryByRole('button', { name: t('fleet.panel.removeFailedBuild') })).toBeNull();
    FakeEventSource.push({ ...fixture.createSteps(fixture.building.creationId, 'link')[3], id: 'live-link', at: new Date().toISOString() });
    expect(await within(helper).findByText(t('fleet.cloud.stepHelp.link'))).toBeInTheDocument();
  });

  it('says why it could not be made, and is taken off the list', async () => {
    showPage({ at: `?machine=${build}`, buildingFailed: true });
    const helper = await details('Modal helper');
    expect(await row('Modal helper')).toHaveTextContent(t('machines.state.notMade'));
    expect(within(helper).getByText('The new machine never accepted the join code it was started with.')).toBeInTheDocument();
    fireEvent.click(within(helper).getByRole('button', { name: t('fleet.panel.removeFailedBuild') }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toEqual([expect.objectContaining({ method: 'DELETE', body: { creationId: fixture.building.creationId }, ownerHeader: true })]));
    await waitFor(() => expect(noRow('Modal helper')).toBeNull());
    expect(await screen.findByText(t('fleet.panel.failedBuildRemoved', { name: 'Modal helper' }))).toBeInTheDocument();
  });
});

it('a machine that could not be disconnected comes back with why', async () => {
  const laptop = await showMachine(IDS.laptop);
  await choose(laptop, 'Travel laptop', t('fleet.control.unlink'));
  const realFetch = global.fetch;
  global.fetch = jest.fn(async (...args: Parameters<typeof fetch>) => {
    if (args[1]?.method !== 'DELETE') return realFetch(...args);
    const body = { problem: { code: 'INTERNAL', message: 'The disk is full.', at: new Date().toISOString() } };
    return { ok: false, status: 500, text: async () => JSON.stringify(body), json: async () => body } as Response;
  }) as typeof fetch;
  await closeToast();
  expect(await screen.findByText('The disk is full.')).toBeInTheDocument();
  expect(await row('Travel laptop')).toBeInTheDocument();
});
