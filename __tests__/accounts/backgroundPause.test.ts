/**
 * Multi-user mode, step 574-5: a turned-off owner's automatic runs pause and
 * resume by themselves, also after a restart.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ownFolders } from '@/backend/services/projects/ownFolders';
import { SchedulerService } from '@/backend/services/scheduler';
import { backgroundWorkPause } from '@/backend/services/accounts/background';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { peopleOfAutomations } from '@/backend/services/accounts/automationStarter';
import { takeOverAutomationsOf, waitingAutomationsOf } from '@/backend/services/accounts/waitingAutomations';
import { getSchedulerService } from '@/backend/services/scheduler';
import { loadEnabledAccounts, mutateAccounts, resetAccountsStoreCache } from '@/backend/services/accounts/store';
import type { AccountsFile, AccountUser } from '@/shared/types/accounts';
import { passwordHash } from './fixtures';
import { useTemporaryDataDir } from './helpers';
import { waitUntil } from '../helpers/waitFor';

const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
  loadItem: jest.fn(async (key: string, defaultValue: unknown) =>
    store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : defaultValue),
  saveItem: jest.fn(async (key: string, value: unknown) => { store.set(key, JSON.parse(JSON.stringify(value))); }),
  clearItem: jest.fn(async (key: string) => { store.delete(key); }),
}));
const runFlowMock = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: unknown[]) => runFlowMock(...args) }));
jest.mock('@/utils/encryption/secure', () => ({ isEncryptionLocked: jest.fn(async () => false) }));
jest.mock('@/backend/services/statistics', () => ({
  classifySchedulerSkip: jest.fn(() => 'other'),
  createStatisticsEvent: jest.fn((event: Record<string, unknown>) => event),
  recordStatisticsEvent: jest.fn(),
}));

const now = Date.now();
const person = (id: string, name: string, extra: Partial<AccountUser> = {}): AccountUser => ({
  id, name, displayName: name, passwordHash: passwordHash(), role: 'member', hostAccess: false, disabled: false,
  generation: 1, createdAt: now - 1000, ...extra,
});
const ids = { admin: 'u_admin00000000000000', anna: 'u_anna000000000000000', ben: 'u_ben0000000000000000' };

function accounts(change: Partial<AccountsFile> = {}): AccountsFile {
  return {
    schemaVersion: 1, enabled: true, revision: 0, teams: [], apiTokens: [],
    users: [person(ids.admin, 'admin', { role: 'admin' }), person(ids.anna, 'anna'), person(ids.ben, 'ben', { hostAccess: true })],
    workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: ids.anna, assignedAt: now },
      'admin-ws': { ownerType: 'user', ownerId: ids.admin, assignedAt: now },
      'ben-ws': { ownerType: 'user', ownerId: ids.ben, assignedAt: now },
    },
    ...change,
  };
}

const session = (userId: string) => ({ kind: 'session' as const, userId, sessionId: `s_${userId}`, generation: 1 });

const setAnnaDisabled = (disabled: boolean) => mutateAccounts(current => ({
  ...current!, users: current!.users.map(user => user.id === ids.anna ? { ...user, disabled } : user),
}));

describe('a turned-off owner\'s automatic runs', () => {
  let restore: () => Promise<void>;
  beforeEach(async () => {
    ({ restore } = await useTemporaryDataDir());
    store.clear();
    runFlowMock.mockReset().mockResolvedValue({
      status: 'completed', outputText: 'done', messages: [], conversationId: 'c', sharedState: {},
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0, byNode: {} },
    });
  });
  afterEach(async () => restore());

  const schedule = { name: 'Daily digest', enabled: true, flowId: 'flow-1', prompt: 'Summarise', trigger: { type: 'schedule' as const, cron: '0 9 * * *' } };

  it('never pause while multi-user mode is off', async () => {
    expect(await backgroundWorkPause('default-workspace')).toEqual({ paused: false });
    const scheduler = new SchedulerService();
    const { execution } = await scheduler.create(schedule);
    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).not.toBe('skipped');
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('pause while the owner is turned off and resume by themselves, also after a restart', async () => {
    await mutateAccounts(() => accounts());
    let scheduler = new SchedulerService();
    const { execution } = await scheduler.create(schedule);

    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).not.toBe('skipped');
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    await setAnnaDisabled(true);
    const paused = await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(paused).toMatchObject({ status: 'skipped', error: expect.stringMatching(/^Paused: the owner of this workspace/) });
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    // A restart forgets nothing that matters: the pause is not stored anywhere.
    resetAccountsStoreCache();
    scheduler = new SchedulerService();
    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).toBe('skipped');
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    await setAnnaDisabled(false);
    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).not.toBe('skipped');
    expect(runFlowMock).toHaveBeenCalledTimes(2);
  });

  it('are named when a person leaves the team, and go on for an owner who takes them over', async () => {
    const team = { id: 't_sales0000000000000', name: 'Sales', generation: 1, createdAt: now, members: [
      { userId: ids.anna, role: 'owner' as const, state: 'member' as const },
      { userId: ids.ben, role: 'member' as const, state: 'member' as const },
    ] };
    await mutateAccounts(() => accounts({ teams: [team], workspaces: { 'default-workspace': { ownerType: 'team', ownerId: team.id, assignedAt: now } } }));
    const scheduler = getSchedulerService();
    await runWithAccountPrincipal(session(ids.ben), async () => {
      await scheduler.create(schedule);
      await scheduler.create({ ...schedule, name: 'Off', enabled: false });
    });
    expect(await waitingAutomationsOf(session(ids.anna), ids.ben)).toEqual({ waiting: 0, canTakeOver: 0 });
    await mutateAccounts(current => ({ ...current!, teams: [{ ...team, members: team.members.slice(0, 1) }] }));
    expect(await waitingAutomationsOf(session(ids.anna), ids.ben)).toEqual({ waiting: 1, canTakeOver: 1 });
    expect(await takeOverAutomationsOf(session(ids.anna), ids.ben)).toBe(1);
    expect(await waitingAutomationsOf(session(ids.anna), ids.ben)).toEqual({ waiting: 0, canTakeOver: 0 });
    expect((await scheduler.list()).map(({ execution }) => [execution.name, execution.startedBy])).toEqual([['Daily digest', ids.anna], ['Off', ids.ben]]);
  });

  it('let an admin still run one by hand while the owner is turned off', async () => {
    await mutateAccounts(() => accounts());
    const scheduler = new SchedulerService();
    const { execution } = await scheduler.create(schedule);
    await setAnnaDisabled(true);
    const { record } = await scheduler.runNow(execution!.id);
    expect(record?.status).not.toBe('skipped');
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('pause while the person who set it up may not run things in a team workspace, and resume by themselves (#575)', async () => {
    const team = { id: 't_sales0000000000000', name: 'Sales', generation: 1, createdAt: now, members: [
      { userId: ids.anna, role: 'owner' as const, state: 'member' as const },
      { userId: ids.ben, role: 'member' as const, state: 'member' as const },
    ] };
    await mutateAccounts(() => accounts({
      teams: [team],
      workspaces: { 'default-workspace': { ownerType: 'team', ownerId: team.id, assignedAt: now } },
    }));
    const scheduler = new SchedulerService();
    // A body cannot name someone else; the signed-in person is recorded.
    const { execution } = await runWithAccountPrincipal(session(ids.ben), () => scheduler.create({ ...schedule, startedBy: ids.anna }));
    expect(execution?.startedBy).toBe(ids.ben);
    expect((await scheduler.create({ ...schedule, startedBy: ids.anna })).execution).not.toHaveProperty('startedBy');
    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).not.toBe('skipped');

    const setBenRole = (role: 'member' | 'viewer') => mutateAccounts(current => ({
      ...current!, teams: current!.teams.map(item => ({ ...item, members: item.members.map(member =>
        member.userId === ids.ben ? { ...member, role } : member) })),
    }));
    await setBenRole('viewer');
    const paused = await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(paused).toMatchObject({ status: 'skipped', error: expect.stringMatching(/^Paused: the person who set this up/) });
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    await setBenRole('member');
    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).not.toBe('skipped');
    expect(runFlowMock).toHaveBeenCalledTimes(2);
  });

  it('watch a folder of the computer only for somebody who may look at it, and go on once they may (files)', async () => {
    await mutateAccounts(() => accounts({ workspaces: { 'default-workspace': { ownerType: 'team', ownerId: 't_sales0000000000000', assignedAt: now } },
      teams: [{ id: 't_sales0000000000000', name: 'Sales', generation: 1, createdAt: now, members: [
        { userId: ids.anna, role: 'owner', state: 'member' }, { userId: ids.ben, role: 'member', state: 'member' }] }] }));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-watched-'));
    const scheduler = new SchedulerService();
    const watch = (folder: string) => ({ ...schedule, name: 'New files', trigger: { type: 'file-watch' as const, path: folder, events: ['add' as const], debounceMs: 20 } });
    const mayUseComputer = (hostAccess: boolean) => mutateAccounts(current => ({
      ...current!, users: current!.users.map(user => user.id === ids.ben ? { ...user, hostAccess } : user),
    }));
    try {
      const refusal = { code: 'watched-folder-not-allowed', error: expect.stringContaining('may not look at that folder') };
      await expect(runWithAccountPrincipal(session(ids.anna), () => scheduler.create(watch(outside)))).resolves.toMatchObject(refusal);
      const [own] = await ownFolders();
      const { execution: inWorkspace } = await runWithAccountPrincipal(session(ids.anna), () => scheduler.create(watch(own)));
      await expect(runWithAccountPrincipal(session(ids.anna), () => scheduler.update(inWorkspace!.id, { trigger: watch(outside).trigger })))
        .resolves.toMatchObject(refusal);
      const { execution } = await runWithAccountPrincipal(session(ids.ben), () => scheduler.create(watch(outside)));

      await mayUseComputer(false);
      await fs.writeFile(path.join(outside, 'secret.txt'), 'x');
      const shown = async () => (await scheduler.list()).find(entry => entry.execution.id === execution!.id)!;
      await waitUntil(async () => (await shown()).status.waitingStarts === 1, { waitingFor: 'the new file to be noticed' });
      expect((await shown()).status).toMatchObject({ startProblem: { kind: 'folder-not-allowed' } });
      expect(runFlowMock).not.toHaveBeenCalled();
      await expect(runWithAccountPrincipal(session(ids.anna), () => scheduler.update(execution!.id, { enabled: false }))).resolves.toHaveProperty('execution');
      await expect(runWithAccountPrincipal(session(ids.anna), () => scheduler.update(execution!.id, { enabled: true }))).resolves.toMatchObject(refusal);

      await mayUseComputer(true);
      await runWithAccountPrincipal(session(ids.ben), () => scheduler.update(execution!.id, { enabled: true }));
      expect((await shown()).status.startProblem).toBeUndefined();
      await fs.writeFile(path.join(outside, 'letter.txt'), 'x');
      await waitUntil(() => runFlowMock.mock.calls.length > 0, { waitingFor: 'the automation to go on' });
    } finally {
      await scheduler.setPaused(true);
      await fs.rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('pause in a workspace nobody owns', async () => {
    await mutateAccounts(() => accounts());
    expect(await backgroundWorkPause('loose-ws')).toMatchObject({ paused: true });
    expect(await backgroundWorkPause('ben-ws')).toEqual({ paused: false });
  });
});

describe('whose rights an automatic run has on the server computer (#1970)', () => {
  let restore: () => Promise<void>;
  const allowed: boolean[] = [];
  const completed = {
    status: 'completed', outputText: 'done', messages: [], conversationId: 'c', sharedState: {},
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0, byNode: {} },
  };
  const schedule = { name: 'Daily digest', enabled: true, flowId: 'flow-1', prompt: 'Summarise', trigger: { type: 'schedule' as const, cron: '0 9 * * *' } };
  const webhook = { ...schedule, name: 'On push', trigger: { type: 'webhook' as const, token: 'token-for-this-test' } };

  const team = (owner: string, member: string) => accounts({
    teams: [{ id: 't_sales0000000000000', name: 'Sales', generation: 1, createdAt: now, members: [
      { userId: owner, role: 'owner' as const, state: 'member' as const },
      { userId: member, role: 'member' as const, state: 'member' as const },
    ] }],
    workspaces: { 'default-workspace': { ownerType: 'team', ownerId: 't_sales0000000000000', assignedAt: now } },
  });

  beforeEach(async () => {
    ({ restore } = await useTemporaryDataDir());
    store.clear();
    allowed.length = 0;
    runFlowMock.mockReset().mockImplementation(async () => {
      allowed.push(await mayStartHostProgram());
      return completed;
    });
  });
  afterEach(async () => restore());

  it.each([
    ['schedule', schedule, { kind: 'schedule' as const, summary: 'Schedule' }],
    ['webhook', webhook, { kind: 'webhook' as const, summary: 'Webhook' }],
  ])('a %s runs with the rights of the person who set it up, not of the team owner', async (_kind, body, payload) => {
    // Ben owns the team and has host access; Anna has not. Then the other way round.
    await mutateAccounts(() => team(ids.ben, ids.anna));
    const scheduler = new SchedulerService();
    const { execution } = await runWithAccountPrincipal(session(ids.anna), () => scheduler.create(body));
    await scheduler.fire(execution!, payload);
    expect(allowed).toEqual([false]);

    // Whoever's request happens to start it does not lend it their rights.
    await runWithAccountPrincipal(session(ids.ben), () => scheduler.fire(execution!, payload));
    expect(allowed).toEqual([false, false]);

    await mutateAccounts(current => ({ ...current!, users: current!.users.map(user => (
      { ...user, hostAccess: user.id === ids.anna })) }));
    await scheduler.fire(execution!, payload);
    expect(allowed).toEqual([false, false, true]);
  });

  it('one set up before FLUJO recorded who did it goes on with the rights of the owners, until somebody takes it over', async () => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    const scheduler = new SchedulerService();
    const { execution } = await scheduler.create(schedule);
    expect(execution).not.toHaveProperty('startedBy');
    await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(allowed).toEqual([true]);

    const taken = await runWithAccountPrincipal(session(ids.anna), () => scheduler.update(execution!.id, { enabled: execution!.enabled }));
    expect(taken.execution).toMatchObject({ enabled: true, startedBy: ids.anna });
    await scheduler.fire(taken.execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(allowed).toEqual([true, false]);
  });

  const peopleOf = (reader: string, startedBy?: string) =>
    runWithAccountPrincipal(session(reader), async () => (await peopleOfAutomations())(startedBy));

  it('says for whom it runs only where there are several people', async () => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    expect(await peopleOf(ids.ben, ids.anna)).toEqual({ runsFor: 'anna' });
    await mutateAccounts(() => accounts());
    expect(await peopleOf(ids.anna)).toEqual({ runsFor: 'anna' });
    await mutateAccounts(() => accounts({
      users: [person(ids.admin, 'admin', { role: 'admin' })],
      workspaces: { 'default-workspace': { ownerType: 'user', ownerId: ids.admin, assignedAt: now } },
    }));
    expect(await peopleOf(ids.admin, ids.admin)).toEqual({});
  });

  it.each([
    ['taken out of the team', (current: AccountsFile) => ({ ...current, teams: current.teams.map(item => ({ ...item, members: item.members.filter(({ userId }) => userId !== ids.anna) })) })],
    ['made somebody who may only look', (current: AccountsFile) => ({ ...current, teams: current.teams.map(item => ({ ...item, members: item.members.map(member => member.userId === ids.anna ? { ...member, role: 'viewer' as const } : member) })) })],
    ['switched off', (current: AccountsFile) => ({ ...current, users: current.users.map(user => user.id === ids.anna ? { ...user, disabled: true } : user) })],
    ['left out of a new list of people', (current: AccountsFile) => ({
      ...current, users: current.users.filter(({ id }) => id !== ids.anna),
      teams: current.teams.map(item => ({ ...item, members: item.members.filter(({ userId }) => userId !== ids.anna) })),
    })],
  ])('one of a person who was %s says so, and what waited runs once after somebody took it over', async (_what, change) => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    const scheduler = new SchedulerService();
    await scheduler.start();
    const { execution } = await runWithAccountPrincipal(session(ids.anna), () =>
      scheduler.create({ ...schedule, trigger: { type: 'webhook', token: 'token' } }));
    await mutateAccounts(current => change(current!));
    const isStillKnown = (await loadEnabledAccounts())!.users.some(({ id }) => id === ids.anna);
    const { completion, waits } = await scheduler.queueFire(execution!, { kind: 'webhook', summary: 'Webhook' });
    await waits;
    expect(scheduler.getStatus(execution!)).toMatchObject({ running: false, waitingStarts: 1 });
    expect(await peopleOf(ids.ben, ids.anna)).toEqual({
      ...(isStillKnown ? { runsFor: 'anna' } : {}), mayNotRun: { who: 'starter', ...(isStillKnown ? { name: 'anna' } : {}), canTakeOver: true },
    });

    const { execution: taken } = await runWithAccountPrincipal(session(ids.ben), () => scheduler.update(execution!.id, { enabled: true }));
    expect(await completion).toMatchObject({ status: 'completed' });
    expect(allowed).toEqual([true]);
    expect(scheduler.getStatus(taken!)).toMatchObject({ waitingStarts: 0 });
    expect(await peopleOf(ids.ben, taken!.startedBy)).toEqual({ runsFor: 'ben' });
  });

  it('one of a workspace whose owner is switched off says so, and nobody can take it over', async () => {
    await mutateAccounts(() => accounts());
    await setAnnaDisabled(true);
    expect(await peopleOf(ids.admin, ids.admin)).toEqual({ runsFor: 'admin', mayNotRun: { who: 'owner', name: 'anna' } });
  });

  it('only somebody who may change a team\'s automations is asked to take one over', async () => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    const asked = async (userId: string) => (await peopleOf(userId)).needsStarter ?? false;
    expect([await asked(ids.anna), await asked(ids.ben)]).toEqual([true, true]);
    await mutateAccounts(current => ({ ...current!, teams: current!.teams.map(item => ({ ...item, members: item.members.map(member =>
      member.userId === ids.anna ? { ...member, role: 'viewer' as const } : member) })) }));
    expect([await asked(ids.anna), await asked(ids.ben)]).toEqual([false, true]);
  });

  it('"Run now" uses the rights of the person who presses it', async () => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    const scheduler = new SchedulerService();
    const { execution } = await runWithAccountPrincipal(session(ids.anna), () => scheduler.create(schedule));
    await runWithAccountPrincipal(session(ids.ben), () => scheduler.runNow(execution!.id));
    expect(allowed).toEqual([true]);
  });

  it('"Run now" that waited through a restart still uses the rights of the person who pressed it', async () => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    let scheduler = new SchedulerService();
    const { execution } = await runWithAccountPrincipal(session(ids.ben), () => scheduler.create(schedule));
    runFlowMock.mockImplementationOnce(() => new Promise(() => undefined));
    const press = () => runWithAccountPrincipal(session(ids.anna), () => scheduler.queueRunNow(execution!.id));
    await press();
    await waitUntil(() => runFlowMock.mock.calls.length === 1);
    await (await press()).waits;

    scheduler = new SchedulerService();
    await scheduler.start();
    await waitUntil(() => allowed.length === 1);
    expect(allowed).toEqual([false]);
  });

  it('moving one to another folder does not take it over, any other change does', async () => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    const scheduler = new SchedulerService();
    const { execution } = await runWithAccountPrincipal(session(ids.anna), () => scheduler.create(schedule));
    const moved = await runWithAccountPrincipal(session(ids.ben), () => scheduler.update(execution!.id, { folder: 'Reports' }));
    expect(moved.execution).toMatchObject({ folder: 'Reports', startedBy: ids.anna });
    const changed = await runWithAccountPrincipal(session(ids.ben), () => scheduler.update(execution!.id, { prompt: 'Shorter' }));
    expect(changed.execution?.startedBy).toBe(ids.ben);
  });

  it('one that an automation sets up belongs to the same person', async () => {
    await mutateAccounts(() => team(ids.ben, ids.anna));
    const scheduler = new SchedulerService();
    const { execution } = await runWithAccountPrincipal(session(ids.anna), () => scheduler.create(schedule));
    let made: Awaited<ReturnType<SchedulerService['create']>> | undefined;
    runFlowMock.mockImplementation(async () => {
      made = await scheduler.create({ ...schedule, name: 'Follow-up' });
      return completed;
    });
    await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(made?.execution?.startedBy).toBe(ids.anna);
  });
});
