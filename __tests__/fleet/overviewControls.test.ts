/**
 * What the Fleet page gets for a linked machine (#1894): each control that is off names its reason as a code the
 * page words in the person's language, and the addresses this FLUJO knows come with what happened on each.
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

let mockManagedState = 'sleeping';
const mockFleetJson = jest.fn();
jest.mock('@/backend/services/fleet/machines', () => ({
  describeManaged: async () => ({ state: mockManagedState }),
}));
jest.mock('@/backend/services/fleet/client', () => ({
  ...jest.requireActual('@/backend/services/fleet/client'),
  fleetJson: (...args: unknown[]) => mockFleetJson(...args),
}));
jest.mock('@/backend/services/fleet/swarms', () => ({ listFleetSwarms: async () => [] }));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: async () => ({ models: [] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [] } }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: async () => [] }));
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({ listConversationSummaries: async () => [] }));

import type { FleetLinkRecord, FleetLocalDescription, FleetScope } from '@/shared/types/fleet';
import { FleetError } from '@/backend/services/fleet/errors';
import { forgetFleetDescriptions, machineView } from '@/backend/services/fleet/overview';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

const ADDRESS = 'https://pod-x81-4200.proxy.runpod.net';
let machine: TestMachine;

function runpodLink(storage: string, scopesHeld: FleetScope[]): FleetLinkRecord {
  return {
    machineId: 'fm_runpod',
    card: { protocol: 1, machineId: 'fm_runpod', publicKey: 'k', name: 'RunPod GPU', kind: 'runpod', flujoVersion: '3.50.3', platform: 'linux', addresses: [ADDRESS], issuedAt: 'x' },
    scopesGranted: [],
    scopesHeld,
    pairedAt: 'x',
    managed: {
      provider: 'runpod', accountId: 'acc', providerMachineId: 'pod-x81', resources: { storage }, size: { cpus: 8, memoryGb: 32, diskGb: 80, gpu: 'A5000' },
      power: 'sleep-when-idle', idleMinutes: 20, image: 'i', createdAt: 'x',
    },
  };
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  machine = await makeMachine('overview-controls');
});

afterAll(async () => {
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  await removeMachines();
});

beforeEach(() => {
  mockManagedState = 'sleeping';
  mockFleetJson.mockReset();
  machine.run(() => forgetFleetDescriptions());
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('names why each control is off with a code, also that a RunPod machine on its own disk cannot change size', async () => {
  const view = await machine.run(() => machineView(runpodLink('machine-disk', ['read']), 'my-key'));
  expect(view.state).toBe('sleeping');
  expect(view.controls?.resize).toMatchObject({ available: false, reason: 'fixed-disk' });
  expect(view.controls?.open).toMatchObject({ available: false, reason: 'no-impersonate' });
  expect(view.controls?.copy).toMatchObject({ available: false, reason: 'no-copy-scope' });
  expect(view.controls?.sleep).toMatchObject({ available: false, reason: 'not-running' });
  expect(view.controls?.wake).toEqual({ available: true });
  for (const control of Object.values(view.controls ?? {})) {
    if (!control.available) expect(control.why).toEqual(expect.any(String));
  }
});

it('lets a RunPod machine on a network volume change size', async () => {
  const view = await machine.run(() => machineView(runpodLink('network-volume', ['read', 'impersonate', 'manage']), 'my-key'));
  expect(view.controls?.resize).toEqual({ available: true });
  expect(view.controls?.open).toEqual({ available: true });
  expect(view.controls?.copy).toEqual({ available: true });
});

it('offers "Copy to it" only with "Change settings", because every copy needs it, also one that carries logins', async () => {
  const loginsOnly = await machine.run(() => machineView(runpodLink('network-volume', ['read', 'logins']), 'my-key'));
  expect(loginsOnly.controls?.copy).toMatchObject({ available: false, reason: 'no-copy-scope', why: expect.stringContaining('"Change settings"') });
  const manage = await machine.run(() => machineView(runpodLink('network-volume', ['read', 'manage']), 'my-key'));
  expect(manage.controls?.copy).toEqual({ available: true });
});

it('lists the addresses this FLUJO knows for the machine, none tried yet', async () => {
  const view = await machine.run(() => machineView(runpodLink('network-volume', ['read']), 'my-key'));
  expect(view.routes).toEqual([{ address: ADDRESS, kind: 'public', state: 'unchecked' }]);
});

it('keeps an earlier description quietly when a background refresh answers too slowly', async () => {
  const link = runpodLink('network-volume', ['read']);
  const started = Date.parse('2026-12-23T12:00:00Z');
  let now = started;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  mockManagedState = 'online';
  const description: FleetLocalDescription = {
    card: link.card, signature: 'not-needed-for-this-view', busy: false,
    counts: { models: 1, agents: 0, tools: 0, chats: 0, runningChats: 0, personas: 0, swarms: 0 },
    resources: { models: [{ id: 'gpt', name: 'GPT' }], agents: [], tools: [], chats: [], personas: [] },
    swarms: [],
  };
  mockFleetJson.mockResolvedValueOnce(description);
  expect((await machine.run(() => machineView(link, 'my-key', { force: true }))).resources?.models).toBe(1);
  now += 2 * 60_000;
  mockFleetJson.mockRejectedValueOnce(FleetError.of('PEER_TIMEOUT', 'The machine is still working on its answer.'));
  const slow = await machine.run(() => machineView(link, 'my-key', { force: true }));
  expect(slow).toMatchObject({ state: 'online', slowDescriptionAt: new Date(started).toISOString(), resources: { models: 1 } });
  expect(slow.problem).toBeUndefined();
});
