/**
 * What a machine says about itself on `GET /api/fleet/local/describe` (#1894): the swarms are listed under this
 * machine's own id, and `busy` is answered in the shape the sleeping-when-idle sweep of the machine that made it
 * reads (`FleetLocalBusyState`, one reading for both sides: `isFleetMachineBusy`).
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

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

it('never keeps a read that started before the machine changed', async () => {
  const before = machine.run(startDescribeRead);
  machine.run(() => noteDescriptionChanged('m_aaaaaaaaaaaaaaaaaaaaaaaaaa'));
  expect(machine.run(() => isDescriptionCurrent(before, 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa'))).toBe(false);
  expect(machine.run(() => isDescriptionCurrent(before, 'm_bbbbbbbbbbbbbbbbbbbbbbbbbb'))).toBe(true);
  expect(machine.run(() => isDescriptionCurrent(machine.run(startDescribeRead), 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa'))).toBe(true);
});
