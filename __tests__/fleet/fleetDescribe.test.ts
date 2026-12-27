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
  return { ...jest.requireActual('@/utils/logger'), createLogger: () => log };
});
const mockLog = (globalThis as typeof globalThis & { __fleetDescribeTestLog: Record<string, jest.Mock> }).__fleetDescribeTestLog;

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

const mockSwarms = jest.fn();
const mockTeamWorks = jest.fn();
const mockSummaries = jest.fn();
const mockSummaryRead = jest.fn();
const mockMeetings = jest.fn();
jest.mock('@/backend/services/fleet/swarms', () => ({
  listFleetSwarms: (...args: unknown[]) => mockSwarms(...args),
  isAnyUltrateamWorking: () => mockTeamWorks(),
}));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: async () => ({ models: [{ id: 'gpt', name: 'gpt', displayName: 'GPT' }] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [], getAllServerStatuses: async () => ({}) } }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: async () => [] }));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  openConversationIndex: async () => {
    const chats = new Map<string, { id: string; parentConversationId?: string }>((await mockSummaries()).map((chat: { id: string }) => [chat.id, chat]));
    return {
      version: 1, get: (id: string) => { mockSummaryRead(); return chats.get(id); }, ids: () => chats.keys(),
      helpersOf: (id: string) => [...chats.values()].filter(({ parentConversationId }) => parentConversationId === id).map((chat) => chat.id),
      versionsOf: (id: string) => [id],
    };
  },
  firstVersionOf: (id: string) => id,
  touchConversationsInIndex: () => 1,
  conversationActivity: () => undefined,
}));
jest.mock('@/backend/services/meetings/store', () => ({ listMeetingSummaries: () => mockMeetings() }));

import os from 'node:os';
import type { FleetLocalDescription, FleetSwarmSummary } from '@/shared/types/fleet';
import { isFleetMachineBusy } from '@/shared/types/fleet';
import { GET as describeRouteOfThisMachine } from '@/app/api/fleet/local/describe/route';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { changeConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { workingChildren } from '@/backend/execution/flow/runsHere';
import type { SharedState } from '@/backend/execution/flow/types';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { isDescriptionCurrent, noteDescriptionChanged, startDescribeRead } from '@/backend/services/fleet/describeFreshness';
import { describeThisMachine, forgetFleetDescriptions, getFleetOverview } from '@/backend/services/fleet/overview';
import { savingInto } from '@/utils/diskRoom';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';
import { waitUntil } from '../helpers/waitFor';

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

/** The chats run or stand still here with this status. */
const runHere = (statuses: Record<string, SharedState['status']>) => machine.run(async () => {
  for (const [id, status] of Object.entries(statuses)) {
    getConversationStates().set(id, { status, sharedState: {}, messages: [] } as unknown as SharedState);
    workingChildren.set(id, '');
  }
  noteDescriptionChanged();
});

const holdTime = () => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });

/** Describes this machine while one of its parts is held up, and passes the time it waits for it. */
async function describeWhileHeldUp(isAsked: () => boolean) {
  const reading = machine.run(describeThisMachine);
  await waitUntil(isAsked);
  jest.advanceTimersByTime(6_001);
  return reading;
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  machine = await makeMachine('describe');
  machineId = (await machine.run(getThisMachine)).card.machineId;
});

afterAll(async () => {
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  delete process.env.FLUJO_EXPOSURE_MODE;
  global.__flujo_conversation_states = undefined;
  global.__flujo_conversation_states_by_workspace = undefined;
  await removeMachines();
});

beforeEach(() => {
  machine.run(() => forgetFleetDescriptions());
  global.__flujo_conversation_states = undefined;
  global.__flujo_conversation_states_by_workspace = undefined;
  mockSummaries.mockReset().mockResolvedValue([{ id: 'c1', title: 'Old chat', updatedAt: 1, status: 'completed' }]);
  mockSummaryRead.mockReset();
  mockSwarms.mockReset().mockResolvedValue([team('finished'), team('working', 'factory-fleet')]);
  mockMeetings.mockReset().mockResolvedValue([]);
  mockTeamWorks.mockReset().mockResolvedValue(false);
  for (const method of Object.values(mockLog)) method.mockClear();
});

afterEach(() => {
  workingChildren.clear();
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

it('leaves out second opinions, which belong to their chat, until one is opened as a meeting', async () => {
  mockMeetings.mockResolvedValue([
    { id: 'm-asked', title: 'Second opinion', mode: 'consult', status: 'completed', updatedAt: 9 },
    { id: 'm-opened', title: 'Is this plan safe?', mode: 'meeting', status: 'completed', updatedAt: 5 },
  ]);
  const { resources } = await machine.run(describeThisMachine);
  expect(resources.meetings?.map((meeting) => meeting.id)).toEqual(['m-opened']);
  expect(resources.older).toEqual({ chats: 0, meetings: 0 });
});

it('says how many chats and meetings there are besides the newest ones it lists', async () => {
  const many = (count: number, more: object) => Array.from({ length: count }, (_, index) => ({ id: `x${index}`, title: `No. ${index}`, status: 'completed', updatedAt: index + 1, ...more }));
  mockSummaries.mockResolvedValue(many(2_500, {}));
  mockMeetings.mockResolvedValue([...many(2_000, { mode: 'meeting' }), { id: 'm-asked', title: 'Second opinion', mode: 'consult', status: 'completed', updatedAt: 1 }]);
  const { resources } = await machine.run(describeThisMachine);
  expect(resources.meetings?.[0]).toMatchObject({ title: 'No. 1999' });
  expect(resources.meetings!.length + resources.older!.meetings).toBe(2_000);
  expect(resources.chats.length + resources.older!.chats).toBe(2_500);
});

it('keeps responding while it finds the newest chats in a large collection', async () => {
  let clock = performance.now();
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
  mockSummaryRead.mockImplementation(() => { clock += 0.02; });
  mockSummaries.mockResolvedValue(Array.from({ length: 5_000 }, (_item, index) => ({
    id: `many-${index}`, title: `Chat ${index}`, status: 'completed', updatedAt: (index * 7919) % 5_000,
  })));
  let [longest, last] = [0, performance.now()];
  const look = () => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
    next = setImmediate(look);
  };
  let next = setImmediate(look);
  const described = await machine.run(describeThisMachine);
  await new Promise<void>(resolve => setImmediate(resolve));
  clearImmediate(next);
  expect(described.resources.chats).toHaveLength(200);
  expect(described.resources.chats[0].updatedAt).toBe(new Date(4_999).toISOString());
  expect(longest).toBeLessThan(20);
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

it('tells the others whether its chats go on by themselves after a restart, as its owner chose', async () => {
  expect((await machine.run(describeThisMachine)).goesOnAfterRestart).toBe(true);
  const chosen = await machine.run(async () => {
    await saveItem(StorageKey.SPEECH_SETTINGS, { goOnAfterRestart: false });
    noteDescriptionChanged();
    return describeThisMachine();
  });
  expect(chosen.goesOnAfterRestart).toBe(false);
});

it('is busy while one of its Ultrateams works', async () => {
  mockSwarms.mockResolvedValue([team('working')]);
  mockTeamWorks.mockResolvedValue(true);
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

it('answers a caller that asks for a fresh description with what the machine has now, and keeps that one', async () => {
  const meeting = { id: 'm-launch', title: 'Launch plan', mode: 'meeting', updatedAt: 5 };
  mockMeetings.mockResolvedValue([{ ...meeting, status: 'running' }]);
  expect((await machine.run(describeThisMachine)).resources.meetings).toEqual([expect.objectContaining({ id: 'm-launch', running: true })]);
  mockMeetings.mockResolvedValue([{ ...meeting, status: 'completed' }]);
  const describeRoute = (search: string) => machine.run(async () => {
    const answer = await describeRouteOfThisMachine(new Request(`http://127.0.0.1:4200/api/fleet/local/describe${search}`, { headers: { host: '127.0.0.1:4200' } }));
    return ((await answer.json()) as FleetLocalDescription).resources.meetings;
  });
  expect(await describeRoute('')).toEqual([expect.objectContaining({ running: true })]);
  expect(await describeRoute('?refresh=1')).toEqual([{ id: 'm-launch', title: 'Launch plan', updatedAt: new Date(5).toISOString() }]);
  mockMeetings.mockResolvedValue([]);
  expect(await describeRoute('')).toHaveLength(1);
  expect(await describeRoute('?refresh=1')).toEqual([]);
});

it('keeps a description for 15 seconds from when its read ended', async () => {
  const started = Date.parse('2026-12-23T12:00:00Z');
  let now = started;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const slow = deferred<FleetSwarmSummary[]>();
  mockSwarms.mockReset().mockImplementationOnce(() => slow.promise).mockResolvedValue([]);
  const first = machine.run(describeThisMachine);
  await waitUntil(() => mockSwarms.mock.calls.length === 1);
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
  await waitUntil(() => mockSwarms.mock.calls.length === 1);
  now = started + 16_000;
  const second = machine.run(describeThisMachine);
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(mockSwarms).toHaveBeenCalledTimes(1);
  slow.resolve([team('finished')]);
  await Promise.all([first, second]);
});

it('answers after six seconds with the last value while a slow part keeps reading', async () => {
  holdTime();
  const old = team('finished');
  mockSwarms.mockResolvedValue([old]);
  await machine.run(describeThisMachine);
  machine.run(() => noteDescriptionChanged());
  const slow = deferred<FleetSwarmSummary[]>();
  mockSwarms.mockImplementation(() => slow.promise);
  let answer: Awaited<ReturnType<typeof describeThisMachine>> | undefined;
  const reading = machine.run(describeThisMachine);
  void reading.then((value) => { answer = value; });
  await waitUntil(() => mockSwarms.mock.calls.length === 2);
  try {
    jest.advanceTimersByTime(6_001);
    await waitUntil(() => answer !== undefined);
    expect(answer?.swarms).toEqual([old]);
    expect(answer?.stillReading).toEqual(['swarms']);
    expect(answer?.problems).toBeUndefined();
  } finally {
    slow.resolve([team('working')]);
    await reading;
  }
});

it.each([
  ['with an idle answer from before', true],
  ['with no answer from before', false],
])('says it is working while it is not known whether a team works, %s', async (_name, hasOldAnswer) => {
  holdTime();
  if (hasOldAnswer) {
    expect((await machine.run(describeThisMachine)).busy).toBe(false);
    machine.run(() => noteDescriptionChanged());
  }
  mockTeamWorks.mockClear();
  mockTeamWorks.mockReturnValue(new Promise(() => undefined));
  const described = await describeWhileHeldUp(() => mockTeamWorks.mock.calls.length === 1);
  expect(described.busy).toBe(true);
  expect(isFleetMachineBusy(described)).toBe(true);
});

it('counts as working when the team records cannot be read', async () => {
  mockTeamWorks.mockRejectedValue(new Error('disk is busy'));
  expect((await machine.run(describeThisMachine)).busy).toBe(true);
});

it('does not count a chat that waits for a person as working', async () => {
  mockSummaries.mockResolvedValue([
    { id: 'c1', title: 'Works', updatedAt: 1, status: 'running' },
    { id: 'c2', title: 'Asks', updatedAt: 2, status: 'awaiting_tool_approval', waitingFor: 'question' },
    { id: 'c3', title: 'Wants', updatedAt: 3, status: 'awaiting_tool_approval' },
  ]);
  await runHere({ c1: 'running', c2: 'awaiting_tool_approval', c3: 'awaiting_tool_approval' });
  const described = await machine.run(describeThisMachine);
  expect(described.counts.runningChats).toBe(1);
});

it('counts the chats that work as the chat list does', async () => {
  mockSummaries.mockResolvedValue([
    { id: 'c1', title: 'Works', updatedAt: 1, status: 'running' },
    { id: 'c2', title: 'Helper', updatedAt: 2, status: 'running', parentConversationId: 'c1' },
    { id: 'c3', title: 'Remembers', updatedAt: 3, status: 'running', personaOwned: true },
    { id: 'c4', title: 'Tidies its memory', updatedAt: 4, status: 'running', personaOwned: true, isMemoryUpkeep: true },
    { id: 'c5', title: 'Paused', updatedAt: 5, status: 'paused_debug' },
    { id: 'c6', title: 'Put away', updatedAt: 6, status: 'running' },
  ]);
  await runHere({ c1: 'running', c2: 'running', c3: 'running', c4: 'running', c5: 'paused_debug', c6: 'running' });
  await machine.run(() => changeConversationMarks([{ id: 'c6', marks: { archivedAt: 6 } }]));
  const { counts, resources } = await machine.run(describeThisMachine);
  expect(counts.runningChats).toBe(2);
  expect(resources.chats.flatMap(({ title, running }) => running ? [title] : [])).toEqual(['Works']);
});

it('sees a running chat although the chat list is held up', async () => {
  holdTime();
  expect((await machine.run(describeThisMachine)).busy).toBe(false);
  machine.run(() => noteDescriptionChanged());
  await machine.run(async () => { getConversationStates().set('c1', { status: 'running' } as SharedState); });
  mockSummaries.mockClear();
  mockSummaries.mockReturnValue(new Promise(() => undefined));
  const described = await describeWhileHeldUp(() => mockSummaries.mock.calls.length === 1);
  expect(described).toMatchObject({ busy: true, stillReading: ['chats'] });
});

it('may sleep while its map of teams is held up and no team works', async () => {
  holdTime();
  mockSwarms.mockReturnValue(new Promise(() => undefined));
  const described = await describeWhileHeldUp(() => mockSwarms.mock.calls.length === 1);
  expect(described).toMatchObject({ busy: false, swarms: [], stillReading: ['swarms'] });
});

it('starts a fresh read of a part whose read never ends', async () => {
  holdTime();
  mockSwarms.mockReset().mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValue([team('finished')]);
  await describeWhileHeldUp(() => mockSwarms.mock.calls.length === 1);
  jest.advanceTimersByTime(20_000);
  const joined = machine.run(describeThisMachine);
  let answered = false;
  void joined.then(() => { answered = true; });
  await waitUntil(() => {
    if (!answered) jest.advanceTimersByTime(1);
    return answered;
  });
  expect((await joined).stillReading).toEqual(['swarms']);
  expect(mockSwarms).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(40_000);
  const described = await machine.run(describeThisMachine);
  expect(mockSwarms).toHaveBeenCalledTimes(2);
  expect(described).toMatchObject({ swarms: [team('finished')] });
  expect(described.stillReading).toBeUndefined();
});

it('names every description part that takes more than three seconds', async () => {
  const started = Date.parse('2026-12-23T12:00:00Z');
  let now = started;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const slow = deferred<FleetSwarmSummary[]>();
  mockSwarms.mockReset().mockImplementation(() => slow.promise);
  const reading = machine.run(describeThisMachine);
  await waitUntil(() => mockSwarms.mock.calls.length === 1);
  now = started + 3_001;
  slow.resolve([team('finished')]);
  await reading;
  expect(mockLog.info).toHaveBeenCalledWith('Fleet: a machine description part was slow', { part: 'swarms', ms: 3_001 });
});

it('says how much memory the machine has and how much of it is free', async () => {
  const { memory } = (await machine.run(describeThisMachine)).resources;
  expect(memory!.total).toBeGreaterThan(0);
  expect(memory!.free).toBeGreaterThan(0);
  expect(memory!.free).toBeLessThanOrEqual(memory!.total);
});

it('says that its disk is full while it cannot save something for lack of room', async () => {
  await expect(savingInto(os.tmpdir(), async () => { throw Object.assign(new Error('quota'), { code: 'EDQUOT' }); })).rejects.toThrow('quota');
  machine.run(() => forgetFleetDescriptions());
  expect((await machine.run(describeThisMachine)).diskFull).toBe(true);
  expect((await machine.run(getFleetOverview)).thisMachine.problem).toMatchObject({ code: 'DISK_FULL' });

  await savingInto(os.tmpdir(), async () => undefined);
  machine.run(() => forgetFleetDescriptions());
  expect((await machine.run(describeThisMachine)).diskFull).toBeUndefined();
  expect((await machine.run(getFleetOverview)).thisMachine.problem).toBeUndefined();
});

it('never keeps a read that started before the machine changed', async () => {
  const before = machine.run(startDescribeRead);
  machine.run(() => noteDescriptionChanged('m_aaaaaaaaaaaaaaaaaaaaaaaaaa'));
  expect(machine.run(() => isDescriptionCurrent(before, 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa'))).toBe(false);
  expect(machine.run(() => isDescriptionCurrent(before, 'm_bbbbbbbbbbbbbbbbbbbbbbbbbb'))).toBe(true);
  expect(machine.run(() => isDescriptionCurrent(machine.run(startDescribeRead), 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa'))).toBe(true);
});
