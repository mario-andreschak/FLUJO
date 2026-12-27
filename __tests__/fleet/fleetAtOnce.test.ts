/** The Fleet page gets what is known at once; the machines are asked meanwhile, and the page hears what is different. */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

const mockProvider = jest.fn();
const mockFleetJson = jest.fn();
let mockLinks: unknown[] = [];
let mockRecent: string | undefined;
jest.mock('@/backend/services/fleet/links', () => ({ ...jest.requireActual('@/backend/services/fleet/links'), listLinks: async () => mockLinks }));
jest.mock('@/backend/services/fleet/machines', () => ({
  describeManaged: () => mockProvider(),
  recentState: () => mockRecent,
  toldOf: () => undefined,
}));
jest.mock('@/backend/services/fleet/client', () => ({
  ...jest.requireActual('@/backend/services/fleet/client'),
  fleetJson: (...args: unknown[]) => mockFleetJson(...args),
}));
jest.mock('@/backend/services/fleet/swarms', () => ({ listFleetSwarms: async () => [], isAnyUltrateamWorking: async () => false }));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: async () => ({ models: [] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
const mockApps = jest.fn(async () => ({}));
const mockListTools = jest.fn();
let mockConfigs: unknown[] = [];
jest.mock('@/backend/services/mcp', () => ({
  mcpService: { loadServerConfigs: async () => mockConfigs, getAllServerStatuses: () => mockApps(), listServerTools: () => mockListTools() },
}));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: async () => [] }));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({ openConversationIndex: async () => ({ version: 1, get: () => undefined, helpersOf: () => [], ids: () => [] }) }));

import type { FleetLinkRecord } from '@/shared/types/fleet';
import { FleetError } from '@/backend/services/fleet/errors';
import { describeThisMachine, forgetFleetDescriptions, getFleetOverview } from '@/backend/services/fleet/overview';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import packageJson from '../../package.json';
import { nextTurn, waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

let machine: TestMachine;
let heard: string[] = [];
let stopHearing: () => void;

const link = (index: number, managed = false): FleetLinkRecord => ({
  machineId: `fm_${index}`,
  card: { protocol: 1, machineId: `fm_${index}`, publicKey: 'k', name: `Machine ${index}`, kind: 'desktop', flujoVersion: '3.51.0', platform: 'linux', addresses: ['https://box.example.test'], issuedAt: 'x' },
  scopesGranted: [], scopesHeld: ['read'], pairedAt: 'x',
  ...(managed ? { managed: { provider: 'fly', accountId: 'a', providerMachineId: 'p', resources: {}, size: { cpus: 1, memoryGb: 2, diskGb: 5 }, power: 'always-on', idleMinutes: 0, image: 'i', createdAt: 'x' } } : {}),
} as FleetLinkRecord);
const says = (models: number) => ({ counts: { models, agents: 0, tools: 0, chats: 0, runningChats: 0, personas: 0, swarms: 0 }, swarms: [], card: {} });
const overview = () => machine.run(() => getFleetOverview());
const quiet = async () => { for (let turn = 0; turn < 50; turn += 1) await nextTurn(); };

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  machine = await makeMachine('at-once');
  stopHearing = followWorkspaceChanges((topic) => heard.push(topic));
});

afterAll(async () => {
  stopHearing();
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  await removeMachines();
});

beforeEach(() => {
  heard = [];
  mockLinks = [];
  mockConfigs = [];
  mockRecent = undefined;
  for (const mock of [mockProvider, mockFleetJson, mockApps, mockListTools]) mock.mockReset();
  mockApps.mockResolvedValue({});
  machine.run(() => forgetFleetDescriptions());
});

afterEach(() => { jest.restoreAllMocks(); });

it('answers before any of 40 machines has, asks each of them once, and tells the pages when they answer', async () => {
  mockLinks = Array.from({ length: 40 }, (_, index) => link(index));
  const answers: Array<(value: unknown) => void> = [];
  mockFleetJson.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));

  const first = await overview();
  await overview();
  expect(first.machines).toHaveLength(40);
  expect(first.machines[0]).toMatchObject({ name: 'Machine 0', state: 'unknown', stillReading: true });
  await waitUntil(() => answers.length === 40, { waitingFor: 'all machines to be asked' });
  expect(heard).not.toContain('fleet');

  for (const answer of answers) answer(says(3));
  await waitUntil(() => heard.includes('fleet'), { waitingFor: 'the pages to be told' });
  await waitUntil(async () => (await overview()).machines
    .every(({ state, resources, stillReading }) => state === 'online' && resources?.models === 3 && !stillReading), { waitingFor: 'all answers' });
  await quiet();
  expect(mockFleetJson).toHaveBeenCalledTimes(40);
});

it('says which machines run an older FLUJO than the newest one this FLUJO knows of', async () => {
  const [older, current] = [link(1), link(2)];
  current.card.flujoVersion = packageJson.version;
  mockLinks = [older, current];
  const { machines, thisMachine } = await overview();
  expect(machines.map(({ newerVersion }) => newerVersion)).toEqual([packageJson.version, undefined]);
  expect(thisMachine.newerVersion).toBeUndefined();
});

async function asksAgainAfter(ms: number) {
  mockLinks = [link(1)];
  mockFleetJson.mockResolvedValue(says(3));
  await overview();
  await waitUntil(() => heard.includes('fleet'), { waitingFor: 'the first answer' });
  heard = [];
  const askedAt = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => askedAt + ms);
  const shown = (await overview()).machines[0];
  await waitUntil(() => mockFleetJson.mock.calls.length === 2, { waitingFor: 'the machine to be asked again' });
  await quiet();
  return { shown, askedAt };
}

it('shows an answer of a moment ago while it asks again, and tells nothing when the new one is the same', async () => {
  const { shown } = await asksAgainAfter(45_000);
  expect(shown).toMatchObject({ state: 'online', resources: { models: 3 } });
  expect(shown).not.toHaveProperty('asOf');
  expect(heard).not.toContain('fleet');
});

it('shows an old answer with its time while it asks again, and tells the pages once the time is no longer needed', async () => {
  const { shown, askedAt } = await asksAgainAfter(5 * 60_000);
  expect(shown).toMatchObject({ state: 'online', resources: { models: 3 } });
  expect(Math.abs(Date.parse(shown.asOf!) - askedAt)).toBeLessThan(5_000);
  expect(heard.filter((topic) => topic === 'fleet')).toHaveLength(1);
  expect((await overview()).machines[0]).not.toHaveProperty('asOf');
});

it('keeps the teams of a machine that is away in the list over a restart, with the time they are from', async () => {
  const team = { swarmId: 't', kind: 'ultrateam', machineId: 'fm_1', title: 'Website', status: 'working', members: [], tasks: { open: 1, working: 1, review: 0, done: 2 } };
  mockLinks = [link(1)];
  mockFleetJson.mockResolvedValue({ ...says(3), swarms: [team] });
  await overview();
  await waitUntil(async () => (await overview()).swarms.length === 1, { waitingFor: 'the team of the machine' });
  expect((await overview()).swarms).toEqual([team]);
  mockFleetJson.mockResolvedValue({ ...says(4), problems: [{ code: 'INTERNAL', message: 'The swarms could not be read.' }] });
  machine.run(() => forgetFleetDescriptions('fm_1'));
  await waitUntil(async () => (await overview()).machines[0].resources?.models === 4, { waitingFor: 'the answer without its teams' });
  await machine.run(fleetSavesSettled);

  (globalThis as { __flujoFleetStore?: unknown }).__flujoFleetStore = undefined;
  mockFleetJson.mockRejectedValue(FleetError.of('PEER_UNREACHABLE', 'Away.'));
  const wasThere = [{ ...team, asOf: expect.any(String) }];
  expect((await overview()).swarms).toEqual(wasThere);
  await waitUntil(async () => (await overview()).machines[0].state === 'offline', { waitingFor: 'the machine to be known as away' });
  expect((await overview()).swarms).toEqual(wasThere);

  mockLinks = [];
  expect((await overview()).swarms).toEqual([]);
  mockLinks = [link(1)];
  expect((await overview()).swarms).toEqual([]);
});

it('never sends a cloud machine anything before its provider said that it runs', async () => {
  mockLinks = [link(1, true)];
  mockProvider.mockResolvedValue({ state: 'sleeping' });
  await overview();
  await waitUntil(() => heard.includes('fleet'), { waitingFor: 'the provider to answer' });
  expect((await overview()).machines[0]).toMatchObject({ state: 'sleeping' });
  await quiet();
  expect(mockProvider).toHaveBeenCalledTimes(1);
  expect(mockFleetJson).not.toHaveBeenCalled();

  mockRecent = 'waking';
  mockFleetJson.mockRejectedValue(FleetError.of('PEER_TIMEOUT', 'Not yet.'));
  expect((await overview()).machines[0].state).toBe('waking');
});

it('does not ask a provider that cannot be reached again and again', async () => {
  mockLinks = [link(1, true)];
  mockProvider.mockResolvedValue({ state: 'unknown' });
  mockFleetJson.mockRejectedValue(FleetError.of('PEER_UNREACHABLE', 'Nobody there.'));
  await overview();
  await waitUntil(() => heard.includes('fleet'), { waitingFor: 'the first answers' });
  for (let read = 0; read < 5; read += 1) {
    await overview();
    await quiet();
  }
  expect(mockProvider).toHaveBeenCalledTimes(1);
});

it('takes the number of tools from what was counted and asks no app for them', async () => {
  mockConfigs = [{ name: 'runs' }, { name: 'counts' }, { name: 'silent' }, { name: 'off', disabled: true }, { name: 'idle' }];
  mockApps.mockResolvedValue({
    runs: { status: 'connected', toolCount: 12 }, counts: { status: 'connected', countingTools: true }, silent: { status: 'connected' },
    off: { status: 'disconnected' }, idle: { status: 'disconnected', toolCount: 4 },
  });
  const { resources, problems, stillReading } = await machine.run(() => describeThisMachine());
  expect(resources.tools).toEqual([
    { name: 'runs', tools: 12, status: 'connected' }, { name: 'counts', tools: 0, status: 'connected' }, { name: 'silent', tools: 0, status: 'connected' },
    { name: 'off', tools: 0, status: 'disabled' }, { name: 'idle', tools: 0, status: 'disconnected' },
  ]);
  expect(problems).toEqual([expect.objectContaining({ message: 'The tool list of silent could not be read.' })]);
  expect(stillReading).toEqual(['tools of the apps']);
  expect(mockListTools).not.toHaveBeenCalled();
});
