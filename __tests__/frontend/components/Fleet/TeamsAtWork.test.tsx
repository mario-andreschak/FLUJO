/** The teams at work on the page Machines: chat teams and FACTORY's, here and on other machines. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { FleetSwarmSummary } from '@/shared/types/fleet';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { answerAlways, answerOnce, choose, closeToast, details, hold, mock, openedAt, row, showPage, speak, startsWith, t, writes } from '../../../fixtures/fleet/fleetPage';

const HERE = '/api/ultrateam/team-relaunch';
const THERE = `/api/fleet/machines/${IDS.laptop}/teams/team-docs`;
const OPEN_LAPTOP = `/api/fleet/machines/${IDS.laptop}/open`;
const bodies = (path: string) => writes(path).map((call) => call.body);

describe('a team of this computer', () => {
  it('is opened from the list, shows its board and is paused with one click', async () => {
    showPage();
    fireEvent.click(await row('Website relaunch'));
    const team = await details('Website relaunch');
    expect(openedAt()).toBe('?team=team-relaunch');
    expect(await within(team).findByRole('group', { name: t('ultrateam.column.doing') })).toHaveTextContent('Write the prices');
    fireEvent.click(within(team).getByRole('button', { name: t('chat.card.pause') }));
    await waitFor(() => expect(writes(HERE)).toEqual([expect.objectContaining({ method: 'PATCH', body: { action: 'pause' } })]));
    expect(await within(team).findByRole('button', { name: t('chat.card.goOn') })).toBeInTheDocument();
  });

  it('leads to its chat', async () => {
    showPage({ at: '?team=team-relaunch' });
    const team = await details('Website relaunch');
    fireEvent.click(within(team).getByRole('button', { name: t('ui.moreOptions') }));
    expect(await screen.findByRole('menuitem', { name: t('fleet.swarm.openChat') })).toHaveAttribute('href', '/chat?conversation=conv-relaunch');
  });

  it('is stopped at once; Undo, and later the button at the team, let it go on', async () => {
    showPage({ at: '?team=team-relaunch' });
    const team = () => within(screen.getByRole('region', { name: 'Website relaunch' }));
    const goOn = () => team().findByRole('button', { name: t('chat.card.goOn') });
    const stop = async () => {
      await details('Website relaunch');
      fireEvent.click(team().getByRole('button', { name: t('ui.moreOptions') }));
      fireEvent.click(await screen.findByRole('menuitem', { name: t('chat.card.stop') }));
      return screen.findByText(t('fleet.swarm.stoppedNotice', { name: 'Website relaunch' }));
    };
    fireEvent.click(within((await stop()).parentElement!.parentElement!).getByRole('button', { name: t('ui.undo') }));
    await waitFor(() => expect(bodies(HERE)).toEqual([{ action: 'stop' }, { action: 'resume' }]));
    await team().findByRole('button', { name: t('chat.card.pause') });
    await stop();
    await closeToast();
    fireEvent.click(await goOn());
    await waitFor(() => expect(bodies(HERE)).toEqual([{ action: 'stop' }, { action: 'resume' }, { action: 'stop' }, { action: 'resume' }]));
  });

  it('names the role of each member in German', async () => {
    const de = speak('de');
    showPage({ at: '?team=team-relaunch' });
    const team = await details('Website relaunch');
    fireEvent.click(await within(team).findByRole('button', { name: startsWith(de('ultrateam.members')) }));
    expect(await within(team).findByRole('listitem', { name: 'Grace' })).toHaveTextContent(de('ultrateam.role.builder'));
  });

  it('that finished long ago is found and opened', async () => {
    const older = { teamId: 'team-old', conversationId: 'chat-1', goal: 'Write a guide for bakers', status: 'finished', createdAt: 1, members: [], tasks: [] } as unknown as UltrateamView;
    showPage({ olderTeams: [older], at: '?team=team-old' });
    expect(await details('Write a guide for bakers')).toBeInTheDocument();
  });
});

describe('a team on another machine', () => {
  it('is controlled through that machine, and its chat opens there', async () => {
    showPage();
    fireEvent.click(await row('Docs translation'));
    const team = await details('Docs translation');
    fireEvent.click(await within(team).findByRole('button', { name: t('chat.card.goOn') }));
    await waitFor(() => expect(writes(THERE)).toEqual([expect.objectContaining({ method: 'PATCH', search: '', body: { action: 'resume' }, ownerHeader: true })]));
    fireEvent.click(within(team).getByRole('button', { name: t('ui.moreOptions') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: t('fleet.swarm.openChat') }));
    await waitFor(() => expect(bodies(OPEN_LAPTOP)).toEqual([{ path: '/chat?conversation=conv-docs' }]));
  });

  it('is named with its own workspace', async () => {
    showPage({ teamWorkspaces: { 'team-docs': 'research' }, at: `?team=team-docs&on=${IDS.laptop}` });
    fireEvent.click(await within(await details('Docs translation')).findByRole('button', { name: t('chat.card.goOn') }));
    await waitFor(() => expect(writes(THERE)[0]).toMatchObject({ search: '?teamWorkspace=research', body: { action: 'resume' } }));
  });

  it('can include more than sixteen members', async () => {
    showPage({ at: `?machine=${IDS.home}` });
    await choose(await details('Home server'), 'Home server', t('fleet.team.button'));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.team.title', { name: 'Home server' }) });
    for (let number = 4; number <= 17; number += 1) {
      fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.team.addMember') }));
    }
    expect(within(sheet).getByRole('textbox', { name: t('fleet.team.nameOf', { number: 17 }) })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: t('fleet.team.addMember') })).toBeEnabled();
  });

  it('is started from the machine, and opens', async () => {
    showPage({ at: `?machine=${IDS.home}` });
    await choose(await details('Home server'), 'Home server', t('fleet.team.button'));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.team.title', { name: 'Home server' }) });
    const start = within(sheet).getByRole('button', { name: t('fleet.team.start') });
    const second = within(sheet).getByRole('textbox', { name: t('fleet.team.nameOf', { number: 2 }) });
    expect(start).toBeDisabled();
    fireEvent.change(within(sheet).getByLabelText(t('fleet.team.goal')), { target: { value: 'Tidy the docs folder' } });
    expect(start).toBeEnabled();
    fireEvent.change(second, { target: { value: 'lead' } });
    expect(within(sheet).getByText(t('fleet.team.boardName', { name: 'lead' }))).toBeInTheDocument();
    expect(start).toBeDisabled();
    fireEvent.change(second, { target: { value: 'Linus' } });
    await waitFor(() => expect(mock.calls.some((call) => call.path === '/api/ultrateam/models')).toBe(true));
    fireEvent.mouseDown(within(sheet).getAllByRole('combobox', { name: startsWith(t('fleet.team.model')) })[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Claude Opus' }));
    fireEvent.mouseDown(within(sheet).getByRole('combobox', { name: startsWith(t('fleet.team.folder', { name: 'Home server' })) }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([t('chat.box.noFolder'), 'docs']);
    fireEvent.click(screen.getByRole('option', { name: 'docs' }));
    fireEvent.click(start);
    expect(await details('Tidy the docs folder')).toBeInTheDocument();
    expect(writes(`/api/fleet/machines/${IDS.home}/teams`)).toEqual([expect.objectContaining({
      ownerHeader: true,
      body: { goal: 'Tidy the docs folder', members: [{ name: 'Ada', role: 'lead', model: 'mdl-opus' }, { name: 'Linus', role: 'builder' }, { name: 'Grace', role: 'reviewer' }], folder: '/home/me/docs' },
    })]);
    expect(mock.calls.some((call) => call.path === '/api/fleet' && call.search === '?refresh=1')).toBe(true);
  });
});

it('says of a machine that is too old for it where its teams work', async () => {
  showPage({ at: `?machine=${IDS.home}`, tooOldForFolders: true });
  await choose(await details('Home server'), 'Home server', t('fleet.team.button'));
  const sheet = await screen.findByRole('dialog', { name: t('fleet.team.title', { name: 'Home server' }) });
  expect(await within(sheet).findByText(t('fleet.team.folderTooOld', { name: 'Home server' }))).toBeInTheDocument();
  expect(within(sheet).queryByRole('combobox', { name: startsWith(t('fleet.team.folder', { name: 'Home server' })) })).toBeNull();
});

describe('a team that starts while its window is closed', () => {
  const START = `/api/fleet/machines/${IDS.home}/teams`;
  async function startAndClose() {
    showPage({ at: `?machine=${IDS.home}` });
    await choose(await details('Home server'), 'Home server', t('fleet.team.button'));
    const sheet = await screen.findByRole('dialog', { name: t('fleet.team.title', { name: 'Home server' }) });
    fireEvent.change(within(sheet).getByLabelText(t('fleet.team.goal')), { target: { value: 'Tidy the docs folder' } });
    const answer = hold(`POST ${START}`);
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.team.start') }));
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(sheet).not.toBeInTheDocument());
    return answer;
  }

  it('is in the list and named in one line, and what the person looks at stays open', async () => {
    const answer = await startAndClose();
    await act(async () => answer());
    expect(await screen.findByText(t('machines.team.started', { name: 'Home server' }))).toBeInTheDocument();
    expect(await row('Tidy the docs folder')).toBeInTheDocument();
    expect(openedAt()).toBe(`?machine=${IDS.home}`);
  });

  it('says why when it could not start', async () => {
    const answer = await startAndClose();
    answerOnce(`POST ${START}`, { status: 500, body: { problem: { code: 'INTERNAL', message: 'The disk is full.', at: new Date().toISOString() } } });
    await act(async () => answer());
    expect(await screen.findByText('Home server: The disk is full.')).toBeInTheDocument();
  });
});

const FLEETS = 'GET /api/factory-observatory?fleets';
const factorySummary: FleetSwarmSummary = {
  swarmId: 'shop-a', kind: 'factory-fleet', machineId: IDS.studio, title: 'Fix the shop', status: 'running',
  tasks: { open: 0, working: 1, review: 0, done: 552 }, members: [{ name: 'm0-a0', role: 'lead', state: 'working' }, { name: 'm0-a1', role: 'builder', state: 'waiting' }],
};
const factoryTeam = (isPaused: boolean, change = {}) => ({
  fleetId: 'shop-a', observedAt: '2026-12-14T07:30:00.000Z', state: isPaused ? 'paused' : 'working',
  paused: isPaused ? { since: '2026-12-14T13:12:00.000Z', why: 'credit below 20 %', by: 'money guard', stopped: true, resuming: false } : null,
  fleet: { app: 'shop-swarm', machines: 2, agentsPerMachine: 1, model: 'qwen4-35b', reasoningEffort: 'xhigh', goal: 'Fix the shop' },
  operator: { reporting: true, lastRoundAt: '2026-12-14T07:29:30.000Z', problems: [] },
  intake: { queue: 2, active: 1, byStatus: {} }, boardSeenAt: '2026-12-14T06:18:07.992Z',
  machines: [{ name: 'm0', state: 'started' }, { name: 'm1', state: 'stopped', failing: true }],
  members: [
    { name: 'm0-a0', machine: 'm0', role: 'lead', state: 'working', task: null, note: 'Leading' },
    { name: 'm0-a1', machine: 'm0', role: 'builder', state: 'waiting', task: 'shop-412', note: null },
  ],
  working: 1,
  board: { counts: { todo: 0, doing: 1, review: 0, done: 552 }, total: 553, tasks: [
    { taskId: 'shop-412', title: 'Fix the captions', assignee: 'm0-a1', reviewer: null, status: 'running', column: 'doing', issue: 412, checklist: '2 of 5 done', round: 2, piece: 'working' },
    { taskId: 'shop-1', title: 'Older work', assignee: 'm0-a1', reviewer: null, status: 'accepted', column: 'done' },
  ] },
  messages: [{ messageId: 'msg-1', from: 'm0-a1', to: 'm0-a0', text: 'shop-412: tests pass, handing in', at: '2026-12-14T07:20:00.000Z' }],
  feed: [{ at: '2026-12-14T07:00:00.000Z', text: 'Started m0 again.' }],
  repo: 'example/shop',
  modelPolicy: { name: 'policy/shop', modelId: 'p1', members: ['Qwen4 pool', 'GLM'] },
  controls: {
    pause: isPaused ? { available: false, why: 'Already paused' } : { available: true },
    resume: isPaused ? { available: true } : { available: false, why: 'Not paused' },
    resize: { available: true, machines: 2 }, clear: { available: true, failing: ['m1'] },
    rollout: { available: true, efforts: ['high', 'xhigh'], reasoningEffort: 'xhigh' }, 'set-goal': { available: true },
    'set-priority': { available: true, issues: [7] }, 'pause-intake': { available: true }, 'resume-intake': { available: false },
    'cancel-task': { available: true, taskIds: ['shop-412'] }, 'retry-task': { available: true, taskIds: ['shop-412'] },
    addWork: { label: 'swarm', how: 'Label it' },
  },
  ...change,
});

describe('a team of FACTORY', () => {
  const CONTROL = '/api/factory-observatory/fleets';
  function showFactory(read: () => object) {
    answerAlways(FLEETS, () => ({ status: 200, body: read() }));
    showPage({ at: '?team=shop-a', prepare: ({ overview }) => { overview.swarms.push(factorySummary); } });
    return details('Fix the shop');
  }
  const openFold = (team: HTMLElement, name: string) => fireEvent.click(within(team).getByRole('button', { name: startsWith(name) }));

  it('shows its board first, then its members by machine, its messages and what happened', async () => {
    const team = await showFactory(() => ({ observedAt: 'now', control: true, by: 'owner', fleets: [factoryTeam(false)] }));
    const doing = within(team).getByRole('group', { name: t('ultrateam.column.doing') });
    expect(doing).toHaveTextContent('Fix the captions');
    expect(doing).toHaveTextContent('2 of 5 done');
    expect(within(doing).getByRole('link', { name: t('ultrateam.fleet.openIssue', { issue: 412 }) })).toHaveAttribute('href', 'https://github.com/example/shop/issues/412');
    expect(within(team).getByRole('group', { name: t('ultrateam.column.done') })).toHaveTextContent('Older work');
    openFold(team, t('ultrateam.members'));
    expect(within(team).getByText(t('ultrateam.fleet.machineOn', { name: 'm0', state: 'started' }))).toBeInTheDocument();
    expect(within(team).getByText('Leading', { exact: false })).toBeInTheDocument();
    fireEvent.click(within(team).getByRole('button', { name: t('ultrateam.fleet.clear', { name: 'm1' }) }));
    await waitFor(() => expect(bodies(CONTROL)[0]).toMatchObject({ fleet: 'shop-a', kind: 'clear', machine: 'm1' }));
    openFold(team, t('ultrateam.messages'));
    expect(within(team).getByText('shop-412: tests pass, handing in')).toBeInTheDocument();
    openFold(team, t('machines.happened.title'));
    expect(within(team).getByText('Started m0 again.', { exact: false })).toBeInTheDocument();
  });

  it('is paused at once, says that FACTORY takes it up, then that it is done', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    let isPaused = false;
    const team = await showFactory(() => ({ observedAt: 'now', control: true, by: 'owner', fleets: [factoryTeam(isPaused)] }));
    answerAlways(`GET ${CONTROL}?fleet=shop-a&request=req-1`, () => {
      isPaused = true;
      return { status: 200, body: { request: { id: 'req-1', kind: 'pause', status: 'done', text: 'Every machine is stopped.' } } };
    });
    fireEvent.click(within(team).getByRole('button', { name: t('ultrateam.fleet.pause') }));
    const what = t('ultrateam.fleet.kind.pause');
    expect(await within(team).findByText(t('ultrateam.fleet.request.waiting', { what }))).toBeInTheDocument();
    expect(writes(CONTROL)).toEqual([expect.objectContaining({ ownerHeader: true, body: expect.objectContaining({ fleet: 'shop-a', kind: 'pause', why: t('fleet.swarm.pauseReason') }) })]);
    expect(await within(team).findByText(t('ultrateam.fleet.request.done', { what }), undefined, { timeout: 8_000 })).toBeInTheDocument();
    expect(await within(team).findByText('money guard', { exact: false })).toBeInTheDocument();
    expect(within(team).getByRole('button', { name: t('ultrateam.fleet.resume') })).toBeEnabled();
  }, 15_000);

  it('takes issues in another order, gets more machines, and leads to its list of AI models', async () => {
    const team = await showFactory(() => ({ observedAt: 'now', control: true, by: 'owner', fleets: [factoryTeam(false)] }));
    openFold(team, t('ultrateam.fleet.queue'));
    await choose(team, '#412', t('ultrateam.fleet.queuePut'));
    await waitFor(() => expect(bodies(CONTROL)[0]).toMatchObject({ kind: 'set-priority', issues: [412, 7] }));
    openFold(team, t('machines.factory.settings'));
    expect(within(team).getByRole('link', { name: t('ultrateam.fleet.policyEdit') })).toHaveAttribute('href', '/models?edit=p1');
    fireEvent.change(within(team).getByLabelText(t('ultrateam.fleet.size')), { target: { value: '4' } });
    fireEvent.click(within(team).getByRole('button', { name: t('ultrateam.fleet.save') }));
    await waitFor(() => expect(bodies(CONTROL).at(-1)).toMatchObject({ kind: 'resize', machines: 4 }));
  });

  it('shows the order asked for while it is on its way, and FACTORY’s own once it answered', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    let issues = [7, 412];
    const team = await showFactory(() => ({ observedAt: 'now', control: true, by: 'owner', fleets: [factoryTeam(false, { controls: { ...factoryTeam(false).controls, 'set-priority': { available: true, issues } } })] }));
    const orderShown = () => within(team).getAllByRole('link', { name: /^#\d+$/ }).map((link) => link.textContent);
    openFold(team, t('ultrateam.fleet.queue'));
    expect(orderShown()).toEqual(['#7', '#412']);
    answerAlways(`GET ${CONTROL}?fleet=shop-a&request=req-1`, () => {
      issues = [412, 9, 7];
      return { status: 200, body: { request: { id: 'req-1', kind: 'set-priority', status: 'done', text: '' } } };
    });
    await choose(team, '#412', t('ultrateam.fleet.queuePut'));
    await waitFor(() => expect(orderShown()).toEqual(['#412', '#7']));
    await waitFor(() => expect(orderShown()).toEqual(['#412', '#9', '#7']), { timeout: 8_000 });
  }, 15_000);

  it('has its connection changed only once what is saved could be read', async () => {
    const saved = { source: 'setting', url: 'http://127.0.0.1:4344/v1/fleets', hasViewerToken: true, hasControlToken: false, by: 'owner', fleets: { 'shop-a': { repo: 'example/shop' } } };
    answerOnce(`GET ${CONTROL}?settings`, { status: 500, body: {} }, { status: 200, body: saved });
    showPage();
    await row('This computer');
    fireEvent.click(screen.getByRole('button', { name: t('ui.list.more') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: t('ultrateam.fleet.connection') }));
    const sheet = within(await screen.findByRole('dialog', { name: t('ultrateam.fleet.connection') }));
    expect(await sheet.findByText(t('ultrateam.fleet.connection.unread'))).toBeInTheDocument();
    expect(sheet.getByRole('button', { name: t('ultrateam.fleet.save') })).toBeDisabled();
    fireEvent.click(sheet.getByRole('button', { name: t('ui.tryAgain') }));
    expect(await sheet.findByDisplayValue(saved.url)).toBeInTheDocument();
    expect(sheet.queryByText(t('ultrateam.fleet.connection.unread'))).toBeNull();
    expect(sheet.getByRole('button', { name: t('ultrateam.fleet.save') })).toBeEnabled();
  });

  it('is only looked at where this FLUJO may not change it', async () => {
    const team = await showFactory(() => ({ observedAt: 'now', control: false, by: null, fleets: [factoryTeam(false, { controls: undefined })] }));
    expect(within(team).getByText(t('ultrateam.fleet.readOnly'))).toBeInTheDocument();
    expect(within(team).queryByRole('button', { name: t('ultrateam.fleet.pause') })).toBeNull();
    expect(within(team).queryByRole('button', { name: t('ultrateam.fleet.taskRetry') })).toBeNull();
  });

  it.each([[403, 'ultrateam.fleet.localOnly'], [503, 'ultrateam.fleet.unavailable']] as const)('says why it cannot be read (%s)', async (status, key) => {
    answerAlways(FLEETS, () => ({ status, body: { error: 'FACTORY_UNAVAILABLE' } }));
    showPage({ at: '?team=shop-a', prepare: ({ overview }) => { overview.swarms.push(factorySummary); } });
    expect(await screen.findByText(t(key))).toBeInTheDocument();
  });

  it('on another machine is left to that machine', async () => {
    showPage({ at: `?team=fleet-nightly&on=${IDS.home}` });
    const team = await details('Nightly checks');
    expect(within(team).getByText('Builder 3')).toBeInTheDocument();
    expect(within(team).getByText(t('fleet.swarm.controlsThere', { name: 'Home server' }))).toBeInTheDocument();
    fireEvent.click(within(team).getByRole('button', { name: t('fleet.swarm.openOn', { name: 'Home server' }) }));
    await waitFor(() => expect(bodies(`/api/fleet/machines/${IDS.home}/open`)).toEqual([{ path: '/fleet?team=fleet-nightly' }]));
  });
});

describe('the team FACTORY runs by itself', () => {
  const TREE = 'GET /api/factory-observatory';
  const tree = {
    factoryId: 'world-swarm', observedAt: '2026-10-08T00:00:00.000Z', revision: 42, mission: 'Run the bakery', status: 'active', unresolvedEffects: 0,
    cells: [
      { id: 'lead', parentId: 'root', depth: 1, role: 'coordinator', status: 'ready', purpose: 'Bread' },
      { id: 'packer', parentId: 'root', depth: 1, role: 'developer', status: 'retired', purpose: 'Boxes' },
      { id: 'root', parentId: null, depth: 0, role: 'coordinator', status: 'ready', purpose: 'Everything' },
    ],
    tasks: [{ id: 'case-1', owner: 'lead', status: 'running', projectId: 'bakery' }],
  };

  it('stands among the teams and shows who works for whom', async () => {
    answerAlways(TREE, () => ({ status: 200, body: tree }));
    showPage();
    fireEvent.click(await row('Run the bakery'));
    const team = await details('Run the bakery');
    const names = within(within(team).getByRole('region', { name: t('ultrateam.members') })).getAllByRole('listitem').map((item) => item.textContent);
    expect(names).toEqual([expect.stringContaining('Everything'), expect.stringMatching(/Bread.*1 task/), expect.stringMatching(/Boxes.*Retired/)]);
  });

  it('keeps what it knew when it cannot be read again, and says so', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    answerOnce(TREE, { status: 200, body: tree });
    showPage({ at: '?team=factory' });
    const team = await details('Run the bakery');
    await act(async () => { await jest.advanceTimersByTimeAsync(31_000); });
    expect(await within(team).findByText(t('ultrateam.fleet.stale'), { exact: false })).toBeInTheDocument();
    expect(within(team).getByText('lead')).toBeInTheDocument();
    jest.useRealTimers();
  });
});
