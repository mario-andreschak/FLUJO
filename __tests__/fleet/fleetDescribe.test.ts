/**
 * What a machine says about itself on `GET /api/fleet/local/describe` (#1894): the swarms are listed under this
 * machine's own id, and `busy` is answered in the shape the sleeping-when-idle sweep of the machine that made it
 * reads (`FleetLocalBusyState`, one reading for both sides: `isFleetMachineBusy`).
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

jest.mock('@/utils/logger', () => {
  const log = { debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  Object.assign(globalThis, { __fleetDescribeTestLog: log });
  return { createLogger: () => log };
});
const mockLog = (globalThis as typeof globalThis & { __fleetDescribeTestLog: Record<string, jest.Mock> }).__fleetDescribeTestLog;

const mockSwarms = jest.fn();
const mockSummaries = jest.fn();
const mockMeetings = jest.fn();
jest.mock('@/backend/services/fleet/swarms', () => ({ listFleetSwarms: (...args: unknown[]) => mockSwarms(...args) }));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: async () => ({ models: [{ id: 'gpt', name: 'gpt', displayName: 'GPT' }] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [] } }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: async () => [] }));
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({ listConversationSummaries: () => mockSummaries() }));
jest.mock('@/backend/services/meetings/store', () => ({ listMeetingSummaries: () => mockMeetings() }));

import type { FleetSwarmSummary } from '@/shared/types/fleet';
import { isFleetMachineBusy } from '@/shared/types/fleet';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { isDescriptionCurrent, noteDescriptionChanged, startDescribeRead } from '@/backend/services/fleet/describeFreshness';
import { describeThisMachine, forgetFleetDescriptions } from '@/backend/services/fleet/overview';
import { runWithWorkspace } from '@/utils/workspace';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

let machine: TestMachine;
let machineId: string;

function team(status: string, kind: FleetSwarmSummary['kind'] = 'ultrateam'): FleetSwarmSummary {
  return { swarmId: `${kind}-${status}`, kind, machineId, title: status, status, members: [], tasks: { open: 0, working: 0, review: 0, done: 0 } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function flushUntil(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50 && !done(); attempt += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(done()).toBe(true);
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  machine = await makeMachine('describe');
  machineId = (await machine.run(getThisMachine)).card.machineId;
});

afterAll(async () => {
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  global.__flujo_conversation_states = undefined;
  global.__flujo_conversation_states_by_workspace = undefined;
  await removeMachines();
});

beforeEach(() => {
  machine.run(() => forgetFleetDescriptions());
  global.__flujo_conversation_states = undefined;
  global.__flujo_conversation_states_by_workspace = undefined;
  mockSummaries.mockReset().mockResolvedValue([{ id: 'c1', title: 'Old chat', updatedAt: 1, status: 'completed' }]);
  mockSwarms.mockReset().mockResolvedValue([team('finished'), team('working', 'factory-fleet')]);
  mockMeetings.mockReset().mockResolvedValue([]);
  for (const method of Object.values(mockLog)) method.mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('lists its meetings, newest first, with the one that runs marked', async () => {
  mockMeetings.mockResolvedValue([
    { id: 'm-old', title: 'Planning', status: 'completed', updatedAt: 1 },
    { id: 'm-new', title: 'Design review', status: 'running', updatedAt: 5 },
  ]);
  const described = await machine.run(describeThisMachine);
  expect(described.resources.meetings).toEqual([
    { id: 'm-new', title: 'Design review', updatedAt: new Date(5).toISOString(), running: true },
    { id: 'm-old', title: 'Planning', updatedAt: new Date(1).toISOString() },
  ]);
});

it('still describes itself when its meetings cannot be read, and says so', async () => {
  mockMeetings.mockRejectedValue(new Error('disk is busy'));
  const described = await machine.run(describeThisMachine);
  expect(described.resources.meetings).toEqual([]);
  expect(described.problems?.some(problem => /meetings/.test(problem.message))).toBe(true);
});

it('lists the swarms under this machine\'s own id and is not busy when nothing works here', async () => {
  const described = await machine.run(describeThisMachine);
  expect(mockSwarms).toHaveBeenCalledWith({ machineId });
  expect(described).toMatchObject({ busy: false, counts: { runningChats: 0, swarms: 2 } });
  expect(isFleetMachineBusy(described)).toBe(false);
});

it('is busy while one of its Ultrateams works', async () => {
  mockSwarms.mockResolvedValue([team('working')]);
  const described = await machine.run(describeThisMachine);
  expect(described.busy).toBe(true);
  expect(isFleetMachineBusy(JSON.parse(JSON.stringify(described)))).toBe(true);
});

it('is busy while a conversation runs in any workspace, also one the chat list leaves out', async () => {
  await runWithWorkspace('team-b', async () => {
    getConversationStates().set('persona-run', { status: 'running' } as SharedState);
  });
  const described = await machine.run(describeThisMachine);
  expect(described.counts.runningChats).toBe(0);
  expect(described.busy).toBe(true);
});

it('describes itself again once a copy changed what it has, instead of answering from its 15-second memory', async () => {
  mockSummaries.mockResolvedValue([{ id: 'c1', title: 'Old chat', updatedAt: 1, status: 'completed' }]);
  expect((await machine.run(describeThisMachine)).resources.chats).toHaveLength(1);
  mockSummaries.mockResolvedValue([
    { id: 'c1', title: 'Old chat', updatedAt: 1, status: 'completed' },
    { id: 'c2', title: 'Copied chat', updatedAt: 2, status: 'completed' },
  ]);
  expect((await machine.run(describeThisMachine)).resources.chats).toHaveLength(1);
  machine.run(() => noteDescriptionChanged());
  expect((await machine.run(describeThisMachine)).resources.chats).toHaveLength(2);
});

it('keeps a description for 15 seconds from when its read ended', async () => {
  const started = Date.parse('2026-12-23T12:00:00Z');
  let now = started;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const slow = deferred<FleetSwarmSummary[]>();
  mockSwarms.mockReset().mockImplementationOnce(() => slow.promise).mockResolvedValue([]);
  const first = machine.run(describeThisMachine);
  await flushUntil(() => mockSwarms.mock.calls.length === 1);
  now = started + 5_000;
  slow.resolve([team('finished')]);
  await first;
  now = started + 16_000;
  await machine.run(describeThisMachine);
  expect(mockSwarms).toHaveBeenCalledTimes(1);
});

it('lets another caller join a description read that has run for more than 15 seconds', async () => {
  const started = Date.parse('2026-12-23T12:00:00Z');
  let now = started;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const slow = deferred<FleetSwarmSummary[]>();
  mockSwarms.mockReset().mockImplementation(() => slow.promise);
  const first = machine.run(describeThisMachine);
  await flushUntil(() => mockSwarms.mock.calls.length === 1);
  now = started + 16_000;
  const second = machine.run(describeThisMachine);
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(mockSwarms).toHaveBeenCalledTimes(1);
  slow.resolve([team('finished')]);
  await Promise.all([first, second]);
});

it('answers after six seconds with the last value while a slow part keeps reading', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  const old = team('finished');
  mockSwarms.mockResolvedValue([old]);
  await machine.run(describeThisMachine);
  machine.run(() => noteDescriptionChanged());
  const slow = deferred<FleetSwarmSummary[]>();
  mockSwarms.mockImplementation(() => slow.promise);
  let answer: Awaited<ReturnType<typeof describeThisMachine>> | undefined;
  const reading = machine.run(describeThisMachine);
  void reading.then((value) => { answer = value; });
  await flushUntil(() => mockSwarms.mock.calls.length === 2);
  try {
    jest.advanceTimersByTime(6_001);
    await flushUntil(() => answer !== undefined);
    expect(answer?.swarms).toEqual([old]);
    expect(answer?.problems).toContainEqual(expect.objectContaining({ code: 'PEER_TIMEOUT', message: 'The swarms are still being read.' }));
  } finally {
    slow.resolve([team('working')]);
    await reading;
  }
});

it('names every description part that takes more than three seconds', async () => {
  const started = Date.parse('2026-12-23T12:00:00Z');
  let now = started;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const slow = deferred<FleetSwarmSummary[]>();
  mockSwarms.mockReset().mockImplementation(() => slow.promise);
  const reading = machine.run(describeThisMachine);
  await flushUntil(() => mockSwarms.mock.calls.length === 1);
  now = started + 3_001;
  slow.resolve([team('finished')]);
  await reading;
  expect(mockLog.info).toHaveBeenCalledWith('Fleet: a machine description part was slow', { part: 'swarms', ms: 3_001 });
});

it('never keeps a read that started before the machine changed', async () => {
  const before = machine.run(startDescribeRead);
  machine.run(() => noteDescriptionChanged('m_aaaaaaaaaaaaaaaaaaaaaaaaaa'));
  expect(machine.run(() => isDescriptionCurrent(before, 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa'))).toBe(false);
  expect(machine.run(() => isDescriptionCurrent(before, 'm_bbbbbbbbbbbbbbbbbbbbbbbbbb'))).toBe(true);
  expect(machine.run(() => isDescriptionCurrent(machine.run(startDescribeRead), 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa'))).toBe(true);
});
