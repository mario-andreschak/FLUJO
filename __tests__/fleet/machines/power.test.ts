import type { FleetLinkRecord, FleetLocalDescription, FleetProviderMachineRef } from '@/shared/types/fleet';

const mockLinks: FleetLinkRecord[] = [];
const mockMachineAction = jest.fn();
const mockFleetJson = jest.fn();
const mockStatus = jest.fn();
const mockKeepAlive = jest.fn();

jest.mock('@/backend/services/fleet/links', () => ({ listLinks: async () => mockLinks }));
jest.mock('@/backend/services/fleet/accounts', () => ({ openAccount: async (accountId: string) => ({ accountId, provider: 'runpod', secret: {} }) }));
jest.mock('@/backend/services/fleet/providers', () => ({
  adapterFor: () => ({ status: (...args: unknown[]) => mockStatus(...args), keepAlive: (...args: unknown[]) => mockKeepAlive(...args) }),
}));
jest.mock('@/backend/services/fleet/client', () => ({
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
  return { ...actual, machineAction: (...args: unknown[]) => mockMachineAction(...args), resumeCreations: async () => undefined };
});

import { isBusy, sweepFleetPower } from '@/backend/services/fleet/power';
import { noteActivity, powerEntry } from '@/backend/services/fleet/machines';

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
  expect(mockMachineAction).toHaveBeenCalledWith('idle', { action: 'sleep' });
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
  expect(mockMachineAction).toHaveBeenCalledWith('probe', { action: 'sleep' });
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
  expect(mockMachineAction).toHaveBeenCalledWith('silent', { action: 'sleep' });
});

test('always-on machines are never put to sleep; always-on Modal sandboxes are renewed before 24 hours', async () => {
  mockLinks.push(link('always', { power: 'always-on' }));
  mockLinks.push(link('modal-old', { provider: 'modal', power: 'always-on', resources: { startedAt: new Date(Date.now() - 23.5 * 60 * MINUTE).toISOString() } }));
  mockLinks.push(link('modal-new', { provider: 'modal', power: 'always-on', resources: { startedAt: new Date(Date.now() - 2 * 60 * MINUTE).toISOString() } }));
  idleFor('always', 600);
  await sweepFleetPower();
  expect(mockMachineAction.mock.calls).toEqual([['modal-old', { action: 'restart' }]]);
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
  expect(mockMachineAction).toHaveBeenCalledWith('described', { action: 'sleep' });
});
