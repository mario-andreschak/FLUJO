/** The page Machines (#1888) against recorded answers of every fleet route: its list, its address and its notices. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { rowsElsewhere } from '@/shared/chat/rowsElsewhere';
import { FLEET_API } from '@/frontend/components/Fleet/api';
import type { Matter } from '@/shared/types/chatPage';
import { reach } from '@/frontend/services/reach';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { FakeEventSource, answerAlways, chatsBecome, choose, closeToast, details, fixture, mock, noRow, openRow, openedAt, row, showPage, speak, startsWith, t, writes } from '../../../fixtures/fleet/fleetPage';

const names = () => screen.getAllByRole('link', { hidden: true })
  .filter((link) => /^\/fleet\?/.test(link.getAttribute('href') ?? ''))
  .map((link) => link.querySelector('span')?.textContent);

const pick = async (part: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: t('ui.list.show') }));
  fireEvent.click(await screen.findByRole('option', { name: part }));
};

describe('the list', () => {
  it('names this computer first, then the machines that need a look, the others by name, the teams at work and the agents of other programs', async () => {
    showPage();
    await row('Paper reader');
    expect(names()).toEqual([
      'This computer', 'RunPod GPU', 'Docker sandbox', 'Fly backup', 'Fly edge', 'Home server', 'Modal worker', 'Travel laptop',
      'Website relaunch', 'Nightly checks', 'Docs translation', 'Paper reader',
    ]);
    expect(screen.getByRole('heading', { name: t('machines.section.teams') })).toBeInTheDocument();
  });

  it('offers a FACTORY connection only after this person has a FACTORY team', async () => {
    showPage({ prepare: ({ overview }) => { overview.swarms = overview.swarms.filter(({ kind }) => kind !== 'factory-fleet'); } });
    await row('This computer');
    fireEvent.click(screen.getByRole('button', { name: t('ui.list.more') }));
    expect(screen.queryByRole('menuitem', { name: t('ultrateam.fleet.connection') })).toBeNull();
  });

  it('says in each row what it is and what it does or why it does not answer', async () => {
    showPage({ chats: [{ id: 'busy', title: 'Busy', flowId: null, createdAt: 1, updatedAt: 1, status: 'running' }] });
    expect(await row('This computer')).toHaveTextContent('Studio PC · Windows · FLUJO 3.51.0');
    expect(await row('This computer')).toHaveTextContent('1 chat working');
    expect(await row('Home server')).toHaveTextContent('Linux · Server · FLUJO 3.50.3, a newer one is thereReady');
    expect(await row('Fly backup')).toHaveTextContent('Rented at Fly.io · sleeps when nothing is to do');
    expect(await row('Fly backup')).toHaveTextContent('Asleep, $0.75 a month');
    expect(await row('RunPod GPU')).toHaveTextContent('balance is too low');
    expect(await row('Website relaunch')).toHaveTextContent('Team of 5 on this computer, Travel laptop, Docker sandbox, and Fly edge');
    expect(await row('Website relaunch')).toHaveTextContent('11 of 22 tasks');
    expect(await row('Docs translation')).toHaveTextContent('Paused');
  });

  it('says on which machines something waits for the person, and leads to the chat where it is answered', async () => {
    const machine = { id: IDS.home, name: 'Home server' };
    const matter = (chat: string, text: string): Matter => ({
      id: `${chat}~asked`, chat: `${IDS.home}~${chat}`, kind: 'question', source: 'chat', title: 'Trip planner', chatTitle: 'Trip', text, actions: ['answer'], askedAt: 1, machine,
    });
    const matters: Matter[] = [
      matter('trip', 'Which day?'), { ...matter('mail', 'send_email'), kind: 'approval' }, { ...matter('done', 'Which place?'), answeredAt: 2 },
    ];
    const here = { flowId: null, createdAt: 1, updatedAt: 1, source: 'chat' as const };
    showPage({ chats: [
      ...rowsElsewhere(matters).values(),
      { ...here, id: 'shop', title: 'Shop', waitingFor: 'question', waitingText: 'Which shop?' },
      { ...here, id: 'broken', title: 'Broken', status: 'error', waitingFor: 'decision', lastError: { message: 'Something went wrong', code: 'UNKNOWN' }, waitingSince: 5 },
      { ...here, id: 'broken-and-seen', title: 'Seen', status: 'error', waitingFor: 'decision', lastError: { message: 'Something went wrong', code: 'UNKNOWN' }, waitingSince: 5, seenAt: 6 },
      { ...here, id: 'busy', title: 'Busy', status: 'running' },
      { ...here, id: 'busy-too', title: 'Busy too', status: 'running' },
      { ...here, id: 'its-helper', title: 'Helper', status: 'running', parentConversationId: 'busy' },
    ] });
    await waitFor(async () => expect(await row('Home server')).toHaveTextContent('Needs you: 2'));
    expect(await row('This computer')).toHaveTextContent(/Needs you: 2\D+2 chats working/);
    expect(await row('Fly backup')).not.toHaveTextContent('Needs you');
    const part = await openRow('Home server');
    expect(within(part).getByRole('heading', { name: 'Needs you' })).toBeInTheDocument();
    expect(within(part).getByRole('link', { name: /Trip.*Asks: Which day\?/ })).toHaveAttribute('href', chatAddress(`${IDS.home}~trip`));
    expect(within(part).getByRole('link', { name: /Trip.*Wants to use send email/ })).toBeInTheDocument();
    expect(within(part).queryByText(/Which place/)).not.toBeInTheDocument();
    const own = await openRow('This computer');
    expect(within(own).getByRole('link', { name: /Shop.*Asks: Which shop\?/ })).toBeInTheDocument();
    expect(within(own).getByRole('link', { name: /Broken/ })).not.toHaveTextContent('Asks');
    expect(within(own).queryByRole('link', { name: /Seen/ })).not.toBeInTheDocument();
  });

  it('shows five chats that wait, and all of them on demand', async () => {
    const waiting = Array.from({ length: 12 }, (_, index) => ({ id: `w${index}`, title: `Plan ${index}`, flowId: null, createdAt: index, updatedAt: index, source: 'chat' as const, waitingFor: 'question' as const, waitingText: 'Which shop?' }));
    showPage({ chats: waiting });
    const own = await openRow('This computer');
    expect(within(own).getAllByRole('link', { name: /^Plan/ })).toHaveLength(5);
    fireEvent.click(within(own).getByRole('button', { name: 'Show all 12' }));
    expect(within(own).getAllByRole('link', { name: /^Plan/ })).toHaveLength(12);
  });

  it('shows what stands below only when it is known what waits, so nothing is pushed away', async () => {
    showPage({ areChatsKnown: false });
    const own = await openRow('This computer');
    expect(within(own).queryByRole('heading', { name: t('machines.offers.title') })).toBeNull();
    cleanup();
    showPage();
    expect(within(await openRow('This computer')).getByRole('heading', { name: t('machines.offers.title') })).toBeInTheDocument();
  });

  it.each(['This computer', 'Home server'])('keeps what is open and typed at %s when the first chat asks and when the last one is answered', async (name) => {
    showPage();
    const part = await openRow(name);
    const title = name === 'This computer' ? t('fleet.reach.title') : t('machines.about.title');
    const fold = within(part).getByRole('button', { name: title });
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    const asking = { id: name === 'This computer' ? 'shop' : `${IDS.home}~shop`, title: 'Shop', flowId: null, createdAt: 1, updatedAt: 1, source: 'chat' as const, waitingFor: 'question' as const, waitingText: 'Which shop?', ...(name === 'This computer' ? {} : { elsewhere: { id: IDS.home, name } }) };
    chatsBecome([asking]);
    expect(within(part).getByRole('link', { name: /Shop/ })).toBeInTheDocument();
    chatsBecome([], false);
    expect(within(part).queryByRole('link', { name: /Shop/ })).toBeNull();
    expect(fold).toBeInTheDocument();
    expect(fold).toHaveAttribute('aria-expanded', 'true');
  });

  it('says that a disk is full, of this computer and of another one, also while a chat works there', async () => {
    const problem = { code: 'DISK_FULL' as const, message: 'The disk is full.', at: new Date().toISOString() };
    showPage({ prepare: ({ overview }) => { for (const machine of [overview.thisMachine, overview.machines.find(({ name }) => name === 'Travel laptop')!]) Object.assign(machine, { state: 'online', problem, resources: { ...machine.resources, runningChats: 1 } }); } });
    expect(await row('This computer')).toHaveTextContent(t('fleet.problemCode.DISK_FULL'));
    expect(await row('Travel laptop')).toHaveTextContent(t('fleet.problemCode.DISK_FULL'));
    openRow('This computer');
    expect(await details('This computer')).toHaveTextContent(t('fleet.problemCode.DISK_FULL.action'));
  });

  it('names only the day for a machine that has been away for longer', async () => {
    showPage({ prepare: ({ overview }) => { Object.assign(overview.machines[1], { state: 'offline', lastSeenAt: '2026-05-13T00:00:00.000Z', problem: undefined }); } });
    expect(await row('Home server')).toHaveTextContent(/since May 1[23]$/);
  });

  it('does not call a machine ready while it still reads what works there', async () => {
    showPage({ prepare: ({ overview }) => { overview.machines[1].stillReading = true; } });
    expect(await row('Home server')).toHaveTextContent(t('machines.state.asking'));
  });

  it('finds by name, by what it is and by a member of a team, and says when nothing fits', async () => {
    showPage();
    await row('Paper reader');
    const search = screen.getByRole('searchbox', { name: t('ui.list.search') });
    fireEvent.change(search, { target: { value: 'fly' } });
    expect(names()).toEqual(['Fly backup', 'Fly edge']);
    fireEvent.change(search, { target: { value: 'lingua' } });
    expect(names()).toEqual(['Docs translation']);
    fireEvent.change(search, { target: { value: 'nowhere' } });
    expect(screen.getByText(t('ui.list.nothingFound'))).toBeInTheDocument();
  });

  it('shows one kind when asked, the finished teams too, and remembers it', async () => {
    const page = showPage({ prepare: ({ overview }) => { overview.swarms[2].status = 'done'; } });
    await row('Paper reader');
    expect(noRow('Docs translation')).toBeNull();
    await pick(t('machines.show.teams'));
    expect(names()).toEqual(['Website relaunch', 'Nightly checks', 'Docs translation']);
    expect(screen.getByRole('heading', { name: t('machines.section.endedTeams') })).toBeInTheDocument();
    page.unmount();
    showPage();
    await row('Website relaunch');
    expect(names()).not.toContain('Home server');
  });

  it('asks for the teams that finished long ago only when somebody looks for them', async () => {
    showPage();
    await row('Paper reader');
    const asked = () => mock.calls.filter((call) => call.path === '/api/ultrateam' && call.method === 'GET').length;
    expect(asked()).toBe(0);
    await pick(t('machines.show.teams'));
    await waitFor(() => expect(asked()).toBe(1));
  });

  it('draws a part of 2,000 machines and finds the last one', async () => {
    showPage({
      prepare: ({ overview }) => {
        const [first] = overview.machines;
        overview.machines = Array.from({ length: 2_000 }, (_, index) => ({ ...first, machineId: `fm-${index}`, name: `Machine ${String(index).padStart(4, '0')}` }));
      },
    });
    await row('Machine 0000');
    expect(names().length).toBeLessThan(200);
    fireEvent.change(screen.getByRole('searchbox', { name: t('ui.list.search') }), { target: { value: '1999' } });
    expect(names()).toEqual(['Machine 1999']);
  });
});

describe('with nothing but this computer', () => {
  it('says one sentence and offers one button, which opens the three ways', async () => {
    showPage({ empty: true });
    expect(await screen.findByText(t('machines.page.alone'))).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: t('machines.page.add') })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: t('machines.page.add') }));
    const sheet = await screen.findByRole('dialog', { name: t('machines.page.add') });
    for (const key of ['machines.add.invite', 'machines.add.paste', 'machines.add.cloud'] as const) {
      expect(within(sheet).getByRole('button', { name: new RegExp(`^${t(key)}`) })).toBeInTheDocument();
    }
    expect(openedAt()).toBe('?add=choose');
  });

  it('offers the button on the map too', async () => {
    showPage({ empty: true, at: '?view=map' });
    fireEvent.click(await screen.findByRole('button', { name: t('machines.page.add') }));
    expect(await screen.findByRole('dialog', { name: t('machines.page.add') })).toBeInTheDocument();
  });
});

describe('the address', () => {
  it('names what is open, and Back closes it', async () => {
    showPage();
    await openRow('Travel laptop');
    expect(openedAt()).toBe(`?machine=${IDS.laptop}`);
    expect(await row('Travel laptop')).toHaveAttribute('aria-current', 'true');
    act(() => window.history.back());
    await waitFor(() => expect(openedAt()).toBe(''));
    expect(await row('Travel laptop')).not.toHaveAttribute('aria-current');
  });

  it('names the machine of a team that works elsewhere', async () => {
    showPage();
    await openRow('Docs translation');
    expect(openedAt()).toBe(`?team=team-docs&on=${IDS.laptop}`);
    await openRow('Website relaunch');
    expect(openedAt()).toBe('?team=team-relaunch');
  });

  it('opens what a link leads to', async () => {
    showPage({ at: `?machine=${IDS.home}` });
    expect(await details('Home server')).toBeVisible();
  });

  const map = () => screen.findByRole('region', { name: t('fleet.map.label') });
  const back = async () => { fireEvent.click(await screen.findByRole('button', { name: t('ui.back') })); };

  it.each([
    ['the map in its menu', () => choose(screen.getByRole('region', { name: 'Travel laptop' }), 'Travel laptop', t('machines.showOnMap'))],
    ['the tab with the map', async () => { fireEvent.click(screen.getByRole('tab', { name: t('machines.page.tab.map') })); }],
  ])('shows the map with the open machine marked, not its details, after a click on %s', async (_what, showMap) => {
    showPage();
    await openRow('Travel laptop');
    await showMap();
    const place = within(await map()).getByRole('link', { name: startsWith('Travel laptop') });
    expect(await map()).toBeVisible();
    expect(place).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('region', { name: 'Travel laptop' })).toBeNull();
    fireEvent.click(place);
    expect(await details('Travel laptop')).toBeVisible();
    await back();
    await waitFor(async () => expect(await map()).toBeVisible());
    fireEvent.click(screen.getByRole('tab', { name: t('machines.page.tab.list') }));
    expect(await row('Travel laptop')).toBeVisible();
  });

  it('closes the details after somebody left "Add a machine" with the Back of the browser', async () => {
    showPage();
    await openRow('Travel laptop');
    fireEvent.click(screen.getByRole('button', { name: t('machines.page.add') }));
    await screen.findByRole('dialog', { name: t('machines.page.add') });
    act(() => window.history.back());
    await waitFor(() => expect(openedAt()).toBe(`?machine=${IDS.laptop}`));
    await back();
    await waitFor(() => expect(openedAt()).toBe(''));
    expect(await row('Travel laptop')).toBeVisible();
  });

  it('stays on the map when the open machine is disconnected there', async () => {
    showPage();
    await openRow('Travel laptop');
    fireEvent.click(screen.getByRole('tab', { name: t('machines.page.tab.map') }));
    fireEvent.click(within(await map()).getByRole('link', { name: startsWith('Travel laptop') }));
    await choose(await details('Travel laptop'), 'Travel laptop', t('fleet.control.unlink'));
    expect(openedAt()).toBe('?view=map');
    expect(await map()).toBeVisible();
    expect(screen.queryByText(t('gone.noName.machine'))).toBeNull();
  });

  it('says when what a link leads to is gone, beside the list', async () => {
    showPage({ at: '?machine=fm-long-gone' });
    expect(await screen.findByRole('heading', { name: t('gone.noName.machine') })).toBeVisible();
    expect(await row('Home server')).toBeInTheDocument();
  });
});

describe('when the machines cannot be read again', () => {
  it('keeps what it knows and says from when it is', async () => {
    showPage({ failRefresh: true });
    await row('Home server');
    FakeEventSource.push({ id: 'live-1', at: new Date().toISOString(), kind: 'machine.state', machineId: IDS.home, text: 'Home server is busy.' });
    expect(await screen.findByText(/^What you see here is from \d/, undefined, { timeout: 4_000 })).toBeInTheDocument();
    expect(await row('Home server')).toBeInTheDocument();
  });

  it('says nothing about it while this FLUJO itself cannot be reached, which is said once for the whole window', async () => {
    showPage({ failRefresh: true });
    await row('Home server');
    const isReached = jest.spyOn(reach, 'is').mockReturnValue(false);
    const reads = () => mock.calls.filter(({ method, path }) => method === 'GET' && path === '/api/fleet').length;
    const before = reads();
    FakeEventSource.push({ id: 'live-1', at: new Date().toISOString(), kind: 'machine.state', machineId: IDS.home, text: 'Home server is busy.' });
    await waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 4_000 });
    await act(async () => {});
    expect(screen.queryByText(/^What you see here is from/)).toBeNull();
    isReached.mockRestore();
  });

  it.each([[true, 1], [false, 0]])('says that new machines and agents of other programs could not be read only while FLUJO can be reached (%s)', async (isReached, count) => {
    const spy = jest.spyOn(reach, 'is').mockReturnValue(isReached);
    const gone = () => ({ status: 503, body: { error: 'gone' } });
    answerAlways(`GET ${FLEET_API.machines}`, gone);
    answerAlways('GET /api/a2a/peers', gone);
    showPage();
    await row('Home server');
    await act(async () => {});
    expect(screen.queryAllByText(startsWith(t('fleet.page.buildingUnreadable')))).toHaveLength(count);
    expect(screen.queryAllByText(startsWith(t('machines.outside.notRead')))).toHaveLength(count);
    spy.mockRestore();
  });

  it('asks the machines again after a copy, so what it says is current', async () => {
    showPage();
    await row('Home server');
    const fresh = () => mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet' && call.search === '?refresh=1');
    expect(fresh()).toHaveLength(0);
    FakeEventSource.push({ id: 'copy-1', at: new Date().toISOString(), kind: 'copy', toMachineId: IDS.laptop, text: 'Copied 1 item to Travel laptop.' });
    await waitFor(() => expect(fresh()).toHaveLength(1), { timeout: 3_000 });
  });
});

describe('what this computer says', () => {
  const at = `?machine=${IDS.studio}`;

  it('shows its free memory, what works here and what others may use', async () => {
    showPage({ at });
    const here = await details('This computer');
    expect(await within(here).findByText(/9 of 32 GB memory free/)).toBeInTheDocument();
    const working = await within(here).findByRole('region', { name: t('machines.workingHere') });
    expect(within(working).getByRole('link', { name: /Pricing table for the new site/ })).toHaveAttribute('href', '/chat?conversation=c1');
    expect(within(working).getByRole('link', { name: /Weekly planning/ })).toHaveAttribute('href', '/meetings?meeting=mt-1');
    expect(within(working).getByRole('button', { name: /Website relaunch/ })).toBeInTheDocument();
    expect(within(here).getByText('9 AI models, 14 agents, and 11 apps')).toBeInTheDocument();
    expect(within(here).queryByRole('button', { name: t('machines.add.invite') })).toBeNull();
  });

  it('is renamed in place', async () => {
    showPage({ at });
    await details('This computer');
    fireEvent.click(screen.getByRole('button', { name: t('machines.more', { name: 'This computer' }) }));
    fireEvent.click(await screen.findByRole('menuitem', { name: t('fleet.control.rename') }));
    fireEvent.change(screen.getByRole('textbox', { name: t('fleet.panel.newName') }), { target: { value: 'Desk' } });
    fireEvent.click(screen.getByRole('button', { name: t('fleet.common.save') }));
    expect(await within(await details('This computer')).findByText(/^Desk · Windows/)).toBeInTheDocument();
    expect(writes('/api/fleet/this')[0]).toMatchObject({ method: 'PATCH', body: { name: 'Desk' }, ownerHeader: true });
  });

  it('counts what other machines changed here and takes one change back', async () => {
    showPage({ at });
    expect(await row('This computer')).toHaveTextContent('2 changes by other machines');
    fireEvent.click(await screen.findByRole('button', { name: /Trip planner/ }));
    const sheet = await screen.findByRole('dialog', { name: /Trip planner/ });
    fireEvent.click(await within(sheet).findByRole('button', { name: t('machineChange.undo') }));
    await waitFor(() => expect(writes('/api/fleet/changes/change-planner')).toEqual([expect.objectContaining({ body: { action: 'undo', revision: 'planner-revision' }, ownerHeader: true })]));
    await waitFor(async () => expect(await row('This computer')).toHaveTextContent('1 change by another machine'));
  });

  it('tells the newest five things that happened, more on request, and leads to the machine', async () => {
    showPage({ at });
    const happened = await within(await details('This computer')).findByRole('region', { name: t('machines.happened.title') });
    expect(within(happened).getAllByRole('listitem')).toHaveLength(5);
    fireEvent.click(within(happened).getByRole('button', { name: startsWith('Show more') }));
    expect(within(happened).getAllByRole('listitem')).toHaveLength(7);
    fireEvent.click(within(happened).getAllByRole('link', { name: 'Home server' })[0]);
    expect(await details('Home server')).toBeInTheDocument();
  });

  it('says how other machines reach it when a link leads there', async () => {
    showPage({ at: `${at}&show=reach` });
    expect(await screen.findByRole('switch', { name: t('fleet.reach.tailscale.label') })).toBeInTheDocument();
  });
});

describe('a machine that does not answer', () => {
  const SEEN = new Date(new Date().setHours(0, 5)).toISOString();
  const unwell = (state: 'offline' | 'unknown', code: 'PEER_UNREACHABLE' | 'CLOCK_SKEW' | 'LOCKED', message: string, action: string) => showPage({
    at: `?machine=${IDS.home}`,
    prepare: ({ overview }) => {
      const problem = { code, message, action, at: SEEN };
      answerAlways(`GET /api/fleet/machines/${IDS.home}/resources`, () => ({ status: 502, body: { error: message, problem } }));
      Object.assign(overview.machines.find(({ machineId }) => machineId === IDS.home)!, {
        state, problem, lastSeenAt: SEEN, controls: { ...overview.machines[0].controls, open: { available: false, reason: 'unreachable', why: 'That machine can’t be reached right now.' } },
      });
    },
  });

  it.each([
    ['away', () => unwell('offline', 'PEER_UNREACHABLE', 'Home server cannot be reached right now.', 'Check that it is switched on.'), /^Not reachable since/],
    ['has a wrong clock', () => unwell('unknown', 'CLOCK_SKEW', 'The clocks of the two machines differ.', 'Set the clock.'), /^The clocks of the two machines differ/],
    ['is locked', () => unwell('unknown', 'LOCKED', 'FLUJO is locked on that machine.', 'Unlock FLUJO on that machine.'), /^FLUJO is locked on that machine/],
  ])('says once why, with a way to try again, and what it had, when it %s', async (_, show, why) => {
    show();
    const part = await details('Home server');
    expect(within(part).getAllByRole('alert')).toHaveLength(1);
    expect(within(part).getAllByText(why)).toHaveLength(1);
    expect(part).not.toHaveTextContent(/can(’|no)t be reached right now/);
    const has = within(part).getByRole('region', { name: t('machines.has.title') });
    expect(has).toHaveTextContent(/\d+ AI models?, .*As of/);

    const asked = () => mock.calls.filter(({ path, search }) => path === '/api/fleet' && search === '?refresh=1').length;
    expect(asked()).toBe(0);
    fireEvent.click(within(part).getByRole('button', { name: t('ui.tryAgain') }));
    await waitFor(() => expect(asked()).toBe(1));
  });

  it('says one line for one outage, with its end', async () => {
    const at = (minute: number) => new Date(new Date().setHours(0, minute, 0, 0)).toISOString();
    const problem = (code: 'PEER_TIMEOUT' | 'PEER_UNREACHABLE', minute: number) => ({
      id: `p${minute}`, at: at(minute), kind: 'problem' as const, machineId: IDS.home, text: 'Home server: gone', problem: { code, message: 'gone', at: at(minute) },
    });
    showPage({
      at: `?machine=${IDS.home}`,
      prepare: ({ overview }) => {
        overview.events = [
          problem('PEER_TIMEOUT', 1), problem('PEER_UNREACHABLE', 2), { id: 'b', at: at(4), kind: 'machine.reachable', machineId: IDS.home, recoveredFrom: 'away', text: 'Home server can be reached again.' },
          problem('PEER_TIMEOUT', 6), { id: 'c', at: at(7), kind: 'machine.reachable', machineId: IDS.home, recoveredFrom: 'slow', text: 'Home server answers again.' },
          problem('PEER_UNREACHABLE', 9),
        ];
      },
    });
    const happened = await within(await details('Home server')).findByRole('region', { name: t('machines.happened.title') });
    expect(within(happened).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(/^Home server: gone/), expect.stringMatching(/^Answered slowly from .*06.* to .*07/), expect.stringMatching(/^Not reachable from .*01.* to .*04/),
    ]);
  });
});

describe('in another language', () => {
  it('says problems and what happened in Spanish, with the words of the server behind the details', async () => {
    const es = speak('es');
    showPage({ at: `?machine=${IDS.runpod}` });
    const runpod = await details('RunPod GPU');
    const { message = '' } = fixture.overview.machines.find((machine) => machine.machineId === IDS.runpod)?.problem ?? {};
    expect(within(runpod).getAllByText(es('fleet.problemCode.PROVIDER_BALANCE_LOW'))[0]).toBeInTheDocument();
    expect(screen.queryByText(message, { exact: false })).toBeNull();
    fireEvent.click(within(runpod).getByRole('button', { name: es('ui.details') }));
    expect(await within(runpod).findByText(message, { exact: false })).toBeInTheDocument();
    fireEvent.click(await row('Travel laptop'));
    const happened = await within(await details('Travel laptop')).findByRole('region', { name: es('machines.happened.title') });
    expect(happened).toHaveTextContent(es('fleet.activity.swarm', { name: 'Travel laptop' }));
  });

  it('says why a machine cannot be opened in German', async () => {
    const de = speak('de');
    showPage({ at: `?machine=${IDS.runpod}` });
    expect(await within(await details('RunPod GPU')).findByText(de('fleet.control.why.notRunning'))).toBeInTheDocument();
  });
});

describe('a computer without a key store (#1936, #1937)', () => {
  const locked = {
    code: 'KEY_STORE_LOCKED' as const,
    message: 'The keys are kept by the system key store, which did not answer just now.',
    action: 'Unlock the keyring of this computer, or unlock FLUJO with your recovery key.',
    at: new Date().toISOString(),
  };

  it('says nothing before a machine is linked, because there is no key to protect yet', async () => {
    showPage({ empty: true, secrets: { protection: 'basic' } });
    expect(await screen.findByText(t('machines.page.alone'))).toBeInTheDocument();
    expect(screen.queryByTestId('fleet-secrets-basic')).toBeNull();
  });

  it('explains basic protection once, keeps the explanation in Settings, and still makes an invitation', async () => {
    showPage({ secrets: { protection: 'basic' } });
    const notice = await screen.findByTestId('fleet-secrets-basic');
    expect(notice).toHaveTextContent(t('fleet.secrets.basicTitle'));
    expect(notice).toHaveTextContent(t('fleet.secrets.basicText'));
    expect(within(notice).getByRole('link', { name: t('settings.section.encryption') })).toHaveAttribute('href', '/settings?section=encryption');
    fireEvent.click(screen.getByRole('button', { name: t('machines.page.add') }));
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${t('machines.add.invite')}`) }));
    await waitFor(() => expect(writes('/api/fleet/invites')).toHaveLength(1));

    cleanup();
    showPage({ secrets: { protection: 'basic' } });
    await row('This computer');
    expect(screen.queryByTestId('fleet-secrets-basic')).toBeNull();
  });

  it('says it in the language of the person', async () => {
    const de = speak('de');
    showPage({ secrets: { protection: 'basic' } });
    expect(await screen.findByTestId('fleet-secrets-basic')).toHaveTextContent(de('fleet.secrets.basicText'));
  });

  it('names a locked keyring instead of a missing key store', async () => {
    showPage({ secrets: { protection: 'basic', keyStore: 'not-answering' } });
    expect(await screen.findByTestId('fleet-secrets-basic')).toHaveTextContent(t('fleet.secrets.basicTextNotAnswering'));
    expect(t('fleet.secrets.basicTextNotAnswering')).toMatch(/Unlock the keyring/);
  });

  it.each(['system-key', 'operator-file', 'environment'] as const)('says nothing when the keys are protected by %s', async (protection) => {
    showPage({ empty: true, secrets: { protection } });
    expect(await screen.findByText(t('machines.page.alone'))).toBeInTheDocument();
    expect(screen.queryByTestId('fleet-secrets-basic')).toBeNull();
    expect(screen.queryByText(t('fleet.secrets.problemTitle'))).toBeNull();
  });

  it('shows a key store that does not answer as a warning while everything goes on', async () => {
    showPage({ empty: true, secrets: { protection: 'system-key', problem: locked } });
    expect(await screen.findByText(t('fleet.secrets.problemTitle'))).toBeInTheDocument();
    expect(screen.getByText(locked.message)).toBeInTheDocument();
    expect(screen.getByText(t('machines.page.alone'))).toBeInTheDocument();
  });

  it('gives the real advice for locked keys also when the page cannot open', async () => {
    const de = speak('de');
    showPage({ failOverview: locked });
    expect(await screen.findByText(de('notRead.page'))).toBeInTheDocument();
    expect(screen.getByText(said => said.includes(de('fleet.problemCode.KEY_STORE_LOCKED.action')))).toBeInTheDocument();
    expect(de('fleet.problemCode.KEY_STORE_LOCKED.action')).toMatch(/Wiederherstellungsschlüssel/);
  });

  it('says that FLUJO was started without the secret that protects the keys', async () => {
    const fr = speak('fr');
    showPage({ empty: true, secrets: { protection: 'environment', problem: { code: 'KEY_SECRET_MISSING', message: 'FLUJO was started without its secret.', at: new Date().toISOString() } } });
    expect(await screen.findByText(fr('fleet.problemCode.KEY_SECRET_MISSING'))).toBeInTheDocument();
  });
});

describe('disconnecting', () => {
  it('happens at once, tells the other machine only when Undo is gone, and Undo brings it back', async () => {
    showPage({ at: `?machine=${IDS.laptop}` });
    const disconnect = async () => {
      await details('Travel laptop');
      fireEvent.click(screen.getByRole('button', { name: t('machines.more', { name: 'Travel laptop' }) }));
      fireEvent.click(await screen.findByRole('menuitem', { name: t('fleet.control.unlink') }));
      expect(await screen.findByText(t('machines.unlinked', { name: 'Travel laptop' }))).toBeInTheDocument();
    };
    await disconnect();
    expect(noRow('Travel laptop')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('ui.undo') }));
    await openRow('Travel laptop');
    expect(writes(`/api/fleet/links/${IDS.laptop}`)).toHaveLength(0);

    await disconnect();
    await closeToast();
    await waitFor(() => expect(writes(`/api/fleet/links/${IDS.laptop}`)).toEqual([expect.objectContaining({ method: 'DELETE', ownerHeader: true })]));
    expect(noRow('Travel laptop')).toBeNull();
  });
});
