import type { FleetLinkRecord, FleetLocalDescription, FleetProviderMachineRef } from '@/shared/types/fleet';

const mockLinks: FleetLinkRecord[] = [];
const mockMachineAction = jest.fn();
const mockFleetJson = jest.fn();
const mockStatus = jest.fn();
const mockKeepAlive = jest.fn();
const mockResume = jest.fn();
const mockRenew = jest.fn();
const mockRestore = jest.fn();
const mockCardAnswers = jest.fn();

jest.mock('@/backend/services/fleet/links', () => ({ listLinks: async () => mockLinks }));
jest.mock('@/backend/services/fleet/accounts', () => ({ openAccount: async (accountId: string) => ({ accountId, provider: 'runpod', secret: {} }) }));
jest.mock('@/backend/services/fleet/providers', () => ({
  adapterFor: () => ({ status: (...args: unknown[]) => mockStatus(...args), keepAlive: (...args: unknown[]) => mockKeepAlive(...args) }),
}));
jest.mock('@/backend/services/fleet/client', () => ({
  machineAnswers: (...args: unknown[]) => mockCardAnswers(...args),
  fleetJson: async (machineId: string, path: string, init: { background?: boolean } = {}) => {
    if (!init.background) {
      const { noteActivity } = jest.requireActual('@/backend/services/fleet/machines');
      noteActivity(machineId);
    }
    return mockFleetJson(machineId, path, init);
  },
}));
jest.mock('@/backend/services/fleet/machines', () => {
  const actual = jest.requireActual('@/backend/services/fleet/machines');
  return {
    ...actual,
    machineAction: (...args: unknown[]) => mockMachineAction(...args),
    renewMachine: (...args: unknown[]) => mockRenew(...args),
    restoreMachine: (...args: unknown[]) => mockRestore(...args),
    resumeCreations: () => mockResume(),
  };
});

import { isBusy, stopFleetPower, sweepFleetPower } from '@/backend/services/fleet/power';
import { noteActivity, powerEntry } from '@/backend/services/fleet/machines';
import { FleetError } from '@/backend/services/fleet/errors';
import { recentFleetEvents } from '@/backend/services/fleet/events';

const MINUTE = 60_000;

function link(machineId: string, change: Partial<FleetProviderMachineRef> = {}): FleetLinkRecord {
  return {
    machineId,
    card: { protocol: 1, machineId, publicKey: 'pk', name: `Machine ${machineId}`, kind: 'runpod', flujoVersion: '3.50.3', platform: 'linux', addresses: [], issuedAt: 'x' },
    scopesGranted: [], scopesHeld: [], pairedAt: 'x',
    managed: {
      provider: 'runpod', accountId: 'acct_1', providerMachineId: `pod-${machineId}`, resources: {}, size: { cpus: 2, memoryGb: 4, diskGb: 20 },
      power: 'sleep-when-idle', idleMinutes: 30, url: 'https://x', image: 'img', createdAt: new Date().toISOString(), ...change,
    },
  };
}

beforeEach(() => {
  mockLinks.length = 0;
  for (const mock of [mockMachineAction, mockFleetJson, mockStatus, mockKeepAlive]) mock.mockReset();
  mockResume.mockReset().mockResolvedValue(true);
  mockRenew.mockReset().mockResolvedValue(true);
  mockRestore.mockReset().mockResolvedValue(false);
  mockCardAnswers.mockReset().mockResolvedValue(false);
  mockStatus.mockResolvedValue({ state: 'online' });
  mockMachineAction.mockResolvedValue({ state: 'sleeping' });
});

function idleFor(machineId: string, minutes: number): void {
  const entry = powerEntry(machineId);
  entry.lastActivity = Date.now() - minutes * MINUTE;
  entry.state = undefined;
  entry.lastKeepAlive = undefined;
  entry.unreachable = 0;
}

test('an idle machine that says it is not busy is put to sleep', async () => {
  mockLinks.push(link('idle'));
  idleFor('idle', 45);
  mockFleetJson.mockResolvedValue({ busy: false, resources: { runningChats: 0 }, swarms: [{ status: 'done' }] });
  await sweepFleetPower();
  expect(mockFleetJson).toHaveBeenCalledWith('idle', '/api/fleet/local/describe', expect.objectContaining({ timeoutMs: expect.any(Number), background: true }));
  expect(mockMachineAction).toHaveBeenCalledWith('idle', { action: 'sleep' }, { byItself: true });
});

test('a busy machine stays awake, and being busy counts as use', async () => {
  mockLinks.push(link('busy'));
  idleFor('busy', 45);
  mockFleetJson.mockResolvedValue({ resources: { runningChats: 1 } });
  await sweepFleetPower();
  expect(mockMachineAction).not.toHaveBeenCalled();
  expect(Date.now() - powerEntry('busy').lastActivity).toBeLessThan(MINUTE);
});

test('a machine used within its idle minutes is kept alive at the provider instead', async () => {
  mockLinks.push(link('used'));
  idleFor('used', 5);
  await sweepFleetPower();
  expect(mockFleetJson).not.toHaveBeenCalled();
  expect(mockKeepAlive).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ providerMachineId: 'pod-used' }), expect.any(Number), expect.anything());
  const until = mockKeepAlive.mock.calls[0][2] as number;
  expect(until - Date.now()).toBeGreaterThan(55 * MINUTE);
});

test('the sweep\'s own question is not use, but another call meanwhile is', async () => {
  mockLinks.push(link('probe'));
  idleFor('probe', 45);
  const before = powerEntry('probe').lastActivity;
  mockFleetJson.mockImplementation(async (machineId: string) => { noteActivity(machineId); return { busy: false }; });
  await sweepFleetPower();
  expect(mockMachineAction).not.toHaveBeenCalled();
  idleFor('probe', 45);
  mockFleetJson.mockReset().mockResolvedValue({ busy: false });
  await sweepFleetPower();
  expect(mockMachineAction).toHaveBeenCalledWith('probe', { action: 'sleep' }, { byItself: true });
  expect(before).toBeLessThan(Date.now());
});

test('a machine the provider already stopped is left alone', async () => {
  mockLinks.push(link('stopped'));
  idleFor('stopped', 45);
  mockStatus.mockResolvedValue({ state: 'sleeping' });
  await sweepFleetPower();
  expect(mockFleetJson).not.toHaveBeenCalled();
  expect(mockMachineAction).not.toHaveBeenCalled();
});

test('a machine that does not answer for three sweeps while it is billed is put to sleep', async () => {
  mockLinks.push(link('silent'));
  idleFor('silent', 45);
  mockFleetJson.mockRejectedValue(new Error('PEER_UNREACHABLE'));
  await sweepFleetPower();
  powerEntry('silent').state = undefined;
  await sweepFleetPower();
  expect(mockMachineAction).not.toHaveBeenCalled();
  powerEntry('silent').state = undefined;
  await sweepFleetPower();
  expect(mockMachineAction).toHaveBeenCalledWith('silent', { action: 'sleep' }, { byItself: true });
});

async function sweeps(machineId: string, times: number): Promise<void> {
  for (let sweep = 0; sweep < times; sweep += 1) {
    powerEntry(machineId).state = undefined;
    await sweepFleetPower();
  }
}

test('a machine too slow to describe itself stays awake while its card answers, and the person is told once', async () => {
  mockLinks.push(link('slow-card'));
  idleFor('slow-card', 45);
  mockFleetJson.mockRejectedValue(FleetError.of('PEER_TIMEOUT', 'The other machine did not answer in time.'));
  mockCardAnswers.mockResolvedValue(true);
  await sweeps('slow-card', 9);
  expect(mockCardAnswers).toHaveBeenCalledTimes(3);
  expect(mockMachineAction).not.toHaveBeenCalled();
  expect(recentFleetEvents(100).filter((event) => event.machineId === 'slow-card').map((event) => event.text)).toEqual(['"Machine slow-card" is too slow to say whether it is working; it stays awake until it says it is not.']);
});

test('a machine that refuses the question is not kept awake because its card answers', async () => {
  mockLinks.push(link('refuses'));
  idleFor('refuses', 45);
  mockFleetJson.mockRejectedValue(FleetError.of('SCOPE_DENIED', 'That machine does not allow this.'));
  mockCardAnswers.mockResolvedValue(true);
  await sweeps('refuses', 3);
  expect(mockMachineAction).toHaveBeenCalledWith('refuses', { action: 'sleep' }, { byItself: true });
});

test('always-on machines are never put to sleep; always-on Modal sandboxes are renewed before 24 hours', async () => {
  const old = new Date(Date.now() - 23.5 * 60 * MINUTE).toISOString();
  mockLinks.push(link('always', { power: 'always-on' }));
  mockLinks.push(link('modal-old', { provider: 'modal', power: 'always-on', resources: { startedAt: old } }));
  mockLinks.push(link('modal-new', { provider: 'modal', power: 'always-on', resources: { startedAt: new Date(Date.now() - 2 * 60 * MINUTE).toISOString() } }));
  idleFor('always', 600);
  mockFleetJson.mockResolvedValue({ busy: false });
  await sweepFleetPower();
  expect(mockRenew.mock.calls).toEqual([['modal-old', old]]);
  expect(mockMachineAction).not.toHaveBeenCalled();
});

const HOUR = 60 * MINUTE;
const startedHoursAgo = (hours: number) => ({ startedAt: new Date(Date.now() - hours * HOUR).toISOString() });

test('a Modal machine the person put to sleep is not started again by the renewal', async () => {
  mockLinks.push(link('modal-asleep', { provider: 'modal', power: 'always-on', resources: startedHoursAgo(23.5) }));
  powerEntry('modal-asleep').state = undefined;
  mockStatus.mockResolvedValue({ state: 'sleeping' });
  await sweepFleetPower();
  await sweepFleetPower();
  expect(mockRenew).not.toHaveBeenCalled();
  expect(mockMachineAction).not.toHaveBeenCalled();
  expect(mockStatus).toHaveBeenCalledTimes(1);
});

test('a working Modal machine is renewed at a quiet moment, and near the limit even while it works', async () => {
  mockLinks.push(link('modal-busy', { provider: 'modal', power: 'always-on', resources: startedHoursAgo(22) }));
  mockFleetJson.mockResolvedValue({ busy: true });
  await sweepFleetPower();
  expect(mockRenew).not.toHaveBeenCalled();
  mockFleetJson.mockResolvedValue({ busy: false });
  await sweepFleetPower();
  expect(mockRenew.mock.calls).toEqual([['modal-busy', mockLinks[0].managed?.resources.startedAt]]);
  mockRenew.mockClear();
  mockLinks[0] = link('modal-busy', { provider: 'modal', power: 'always-on', resources: startedHoursAgo(23.5) });
  mockFleetJson.mockResolvedValue({ busy: true });
  await sweepFleetPower();
  expect(mockRenew.mock.calls).toEqual([['modal-busy', mockLinks[0].managed?.resources.startedAt]]);
});

test('a Modal machine that does not say whether it works is renewed only from 23 hours on', async () => {
  mockLinks.push(link('modal-slow', { provider: 'modal', power: 'always-on', resources: startedHoursAgo(21.5) }));
  mockFleetJson.mockRejectedValue(Object.assign(new Error('No answer within 20 seconds.'), { name: 'TimeoutError' }));
  await sweepFleetPower();
  await sweepFleetPower();
  expect(mockRenew).not.toHaveBeenCalled();
  expect(recentFleetEvents(500).filter((event) => event.machineId === 'modal-slow' && event.kind === 'problem')).toHaveLength(1);
  mockLinks[0] = link('modal-slow', { provider: 'modal', power: 'always-on', resources: startedHoursAgo(23.2) });
  await sweepFleetPower();
  expect(mockRenew).toHaveBeenCalledTimes(1);
});

test('an always-on Modal machine that is not known to run is checked, and started again when Modal ended it', async () => {
  mockLinks.push(link('modal-on', { provider: 'modal', power: 'always-on', resources: startedHoursAgo(3) }));
  mockLinks.push(link('modal-idle-mode', { provider: 'modal', power: 'sleep-when-idle', resources: startedHoursAgo(3) }));
  mockLinks.push(link('runpod-on', { power: 'always-on' }));
  powerEntry('modal-on').state = undefined;
  idleFor('modal-idle-mode', 5);
  mockRestore.mockResolvedValue(true);
  await sweepFleetPower();
  expect(mockRestore.mock.calls).toEqual([['modal-on']]);
  Object.assign(powerEntry('modal-on'), { state: 'online', stateAt: Date.now() });
  await sweepFleetPower();
  expect(mockRestore).toHaveBeenCalledTimes(1);
  powerEntry('modal-on').stateAt = Date.now() - 6 * MINUTE;
  await sweepFleetPower();
  expect(mockRestore).toHaveBeenCalledTimes(2);
});

test('a sleep-when-idle Modal machine nobody uses is put to sleep rather than renewed', async () => {
  mockLinks.push(link('modal-idle', { provider: 'modal', resources: startedHoursAgo(23.5) }));
  idleFor('modal-idle', 45);
  mockFleetJson.mockResolvedValue({ busy: false });
  await sweepFleetPower();
  expect(mockMachineAction.mock.calls).toEqual([['modal-idle', { action: 'sleep' }, { byItself: true }]]);
});

test('a machine that says it is working is kept alive at the next sweep', async () => {
  mockLinks.push(link('working', { provider: 'modal' }));
  idleFor('working', 45);
  powerEntry('working').lastKeepAlive = Date.now() - MINUTE;
  mockFleetJson.mockResolvedValue({ busy: true });
  await sweepFleetPower();
  expect(mockKeepAlive).not.toHaveBeenCalled();
  await sweepFleetPower();
  expect(mockKeepAlive).toHaveBeenCalledTimes(1);
  expect(mockMachineAction).not.toHaveBeenCalled();
});

test('unfinished creations and removals that are still waiting are checked on every sweep', async () => {
  stopFleetPower();
  mockResume.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('disk busy'));
  await sweepFleetPower();
  await sweepFleetPower();
  await sweepFleetPower();
  await sweepFleetPower();
  expect(mockResume).toHaveBeenCalledTimes(4);
  expect(recentFleetEvents(500).some((event) => event.kind === 'problem' && event.text.includes('being made or removed could not be checked'))).toBe(true);
});

test('sweep events name the machine as it was named here', async () => {
  mockLinks.push({ ...link('named'), localName: 'Night shift' });
  idleFor('named', 45);
  mockFleetJson.mockResolvedValue({ busy: false });
  await sweepFleetPower();
  expect(recentFleetEvents(500).filter((event) => event.machineId === 'named').map((event) => event.text)).toContain('"Night shift" went to sleep after 30 minutes without use.');
});

test('busy means chats, agent runs or swarms that are working', () => {
  expect(isBusy({})).toBe(false);
  expect(isBusy({ busy: true })).toBe(true);
  expect(isBusy({ busy: false, counts: { runningChats: 3 } })).toBe(false);
  expect(isBusy({ counts: { runningChats: 1 } })).toBe(true);
  expect(isBusy({ resources: { runningChats: 2 } })).toBe(true);
  expect(isBusy({ resources: { chats: [{ id: 'c', title: 'c' }, { id: 'd', title: 'd', running: true }] } })).toBe(true);
  expect(isBusy({ resources: { chats: [{ id: 'c', title: 'c' }], models: [] } })).toBe(false);
  expect(isBusy({ swarms: [{ status: 'paused' }, { status: 'done' }, { status: 'finished' }, { status: 'resting' }] })).toBe(false);
  expect(isBusy({ swarms: [{ status: 'running' }] })).toBe(true);
  expect(isBusy({ swarms: [{ status: 'working', kind: 'ultrateam' }] })).toBe(true);
  expect(isBusy({ swarms: [{ status: 'working', kind: 'factory-fleet' }] })).toBe(false);
});

test('the machine\'s own describe answer is read the same way', async () => {
  mockLinks.push(link('described'));
  idleFor('described', 45);
  const description: FleetLocalDescription = {
    card: link('described').card, signature: 'sig', busy: false,
    counts: { models: 1, agents: 0, tools: 0, chats: 1, runningChats: 0, personas: 0, swarms: 1 },
    resources: { models: [], agents: [], tools: [], chats: [{ id: 'c', title: 'Old chat' }], personas: [] },
    swarms: [{ swarmId: 't', kind: 'ultrateam', machineId: 'described', title: 'Team', status: 'finished', members: [], tasks: { open: 0, working: 0, review: 0, done: 1 } }],
  };
  mockFleetJson.mockResolvedValue({ ...description, busy: true });
  await sweepFleetPower();
  expect(mockMachineAction).not.toHaveBeenCalled();
  idleFor('described', 45);
  mockFleetJson.mockResolvedValue(description);
  await sweepFleetPower();
  expect(mockMachineAction).toHaveBeenCalledWith('described', { action: 'sleep' }, { byItself: true });
});
