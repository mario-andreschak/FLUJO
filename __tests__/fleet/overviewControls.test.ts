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
const mockCardAnswers = jest.fn();
jest.mock('@/backend/services/fleet/machines', () => ({
  describeManaged: async () => ({ state: mockManagedState }),
  recentState: () => mockManagedState,
  toldOf: () => undefined,
}));
jest.mock('@/backend/services/fleet/client', () => ({
  ...jest.requireActual('@/backend/services/fleet/client'),
  fleetJson: (...args: unknown[]) => mockFleetJson(...args),
  machineAnswers: () => mockCardAnswers(),
}));
jest.mock('@/backend/services/fleet/swarms', () => ({ listFleetSwarms: async () => [], isAnyUltrateamWorking: async () => false }));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: async () => ({ models: [] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [], getAllServerStatuses: async () => ({}) } }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: async () => [] }));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({ openConversationIndex: async () => ({ version: 1, get: () => undefined, helpersOf: () => [], ids: () => [] }) }));

import type { FleetLinkRecord, FleetLocalDescription, FleetScope, FleetSwarmSummary } from '@/shared/types/fleet';
import { noteDescriptionChanged } from '@/backend/services/fleet/describeFreshness';
import { FleetError } from '@/backend/services/fleet/errors';
import { forgetFleetDescriptions, machineView } from '@/backend/services/fleet/overview';
import { noteAddressFailed } from '@/backend/services/fleet/routes';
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
  mockCardAnswers.mockReset().mockResolvedValue(true);
  machine.run(() => forgetFleetDescriptions());
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('says that the disk of another machine is full for as long as that machine says so', async () => {
  mockManagedState = 'online';
  const link = runpodLink('volume', []);
  mockFleetJson.mockResolvedValue({ card: link.card, counts: {}, swarms: [], diskFull: true } as unknown as FleetLocalDescription);
  const full = await machine.run(() => machineView(link, 'me'));
  expect(full).toMatchObject({ state: 'online', problem: { code: 'DISK_FULL' } });
  mockFleetJson.mockResolvedValue({ card: link.card, counts: {}, swarms: [] } as unknown as FleetLocalDescription);
  expect((await machine.run(() => machineView(link, 'me', { force: true }))).problem).toBeUndefined();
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

it('has a machine read itself anew once something was changed there from here, and asks it cheaply otherwise', async () => {
  const laptop: FleetLinkRecord = { ...runpodLink('network-volume', ['read']), managed: undefined };
  const askedAt = async () => {
    mockFleetJson.mockClear().mockRejectedValue(FleetError.of('PEER_TIMEOUT', 'The other machine did not answer in time.'));
    await machine.run(() => machineView(laptop, 'my-key'));
    return mockFleetJson.mock.calls.map(([, address]) => address);
  };
  expect(await askedAt()).toEqual(['/api/fleet/local/describe']);
  expect(await askedAt()).toEqual([]);
  machine.run(() => noteDescriptionChanged(laptop.machineId));
  expect(await askedAt()).toEqual(['/api/fleet/local/describe?refresh=1']);
});

it('lists the addresses this FLUJO knows for the machine, none tried yet', async () => {
  const view = await machine.run(() => machineView(runpodLink('network-volume', ['read']), 'my-key'));
  expect(view.routes).toEqual([{ address: ADDRESS, kind: 'public', state: 'unchecked' }]);
});

describe('a machine whose description runs out of time', () => {
  const started = Date.parse('2026-12-23T12:00:00Z');

  async function viewAfterTimeout(link: FleetLinkRecord) {
    let now = started;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const description: FleetLocalDescription = {
      card: link.card, signature: 'not-needed-for-this-view', busy: false,
      counts: { models: 1, agents: 0, tools: 0, chats: 0, runningChats: 0, personas: 0, swarms: 0 },
      resources: { models: [{ id: 'gpt', name: 'GPT' }], agents: [], tools: [], chats: [], personas: [] },
      swarms: [{ swarmId: 't1', title: 'Shop', status: 'running' } as FleetSwarmSummary], goesOnAfterRestart: false,
    };
    mockFleetJson.mockResolvedValueOnce(description);
    const wasManaged = mockManagedState;
    mockManagedState = 'online';
    expect((await machine.run(() => machineView(link, 'my-key', { force: true }))).resources?.models).toBe(1);
    mockManagedState = wasManaged;
    now += 2 * 60_000;
    mockFleetJson.mockRejectedValueOnce(FleetError.of('PEER_TIMEOUT', 'The other machine did not answer in time.'));
    return machine.run(() => machineView(link, 'my-key', { force: true }));
  }
  const laptopLink = (): FleetLinkRecord => ({ ...runpodLink('network-volume', ['read']), managed: undefined });

  it('stays online and quiet with what it said before while the machine itself answers', async () => {
    const view = await viewAfterTimeout(laptopLink());
    expect(view).toMatchObject({ state: 'online', slowDescriptionAt: new Date(started).toISOString(), resources: { models: 1 }, goesOnAfterRestart: false });
    expect(view.swarms?.[0].asOf).toBeUndefined();
    expect(view.problem).toBeUndefined();
  });

  it('is online and slow, not offline, also when it never got to describe itself since FLUJO started', async () => {
    mockFleetJson.mockRejectedValueOnce(FleetError.of('PEER_TIMEOUT', 'The other machine did not answer in time.'));
    const view = await machine.run(() => machineView(laptopLink(), 'my-key', { force: true }));
    expect(view).toMatchObject({ state: 'online', slowDescriptionAt: expect.any(String) });
    expect(view.problem).toBeUndefined();
  });

  it('is offline when the machine does not answer either, like a closed laptop', async () => {
    mockCardAnswers.mockResolvedValue(false);
    const view = await viewAfterTimeout(laptopLink());
    expect(view).toMatchObject({ state: 'offline', problem: { code: 'PEER_TIMEOUT' }, controls: { open: { available: false } } });
    expect(view.swarms).toEqual([expect.objectContaining({ swarmId: 't1', asOf: new Date(started).toISOString() })]);
    expect(view.slowDescriptionAt).toBeUndefined();
  });

  it('keeps what its provider says about a cloud machine', async () => {
    mockManagedState = 'starting';
    expect((await viewAfterTimeout(runpodLink('network-volume', ['read']))).state).toBe('starting');
    mockManagedState = 'unknown';
    machine.run(() => forgetFleetDescriptions());
    expect((await viewAfterTimeout(runpodLink('network-volume', ['read']))).state).toBe('online');
  });
});

it.each([
  ['swarms', true],
  ['tools of the apps', undefined],
])('says that a machine still reads what works there, and not that it still counts its things: %s', async (part, stillReading) => {
  mockManagedState = 'online';
  const link = runpodLink('network-volume', ['read']);
  mockFleetJson.mockResolvedValue({
    card: link.card, signature: 's', busy: true, swarms: [], stillReading: [part],
    counts: { models: 0, agents: 0, tools: 0, chats: 0, runningChats: 0, personas: 0, swarms: 0 },
    resources: { models: [], agents: [], tools: [], chats: [], personas: [] },
  } satisfies FleetLocalDescription);
  const view = await machine.run(() => machineView(link, 'my-key', { force: true }));
  expect(view.state).toBe('online');
  expect(view.stillReading).toBe(stillReading);
  expect(view.problem).toBeUndefined();
});

it('says when calls to a machine on the home network are not encrypted, until its card offers an encrypted address', async () => {
  const link = runpodLink('machine-disk', ['read']);
  const atHome = (card: Partial<FleetLinkRecord['card']>): FleetLinkRecord => ({ ...link, managed: undefined, card: { ...link.card, ...card } });
  const plain = 'http://192.168.1.20:4210';
  const encrypted = 'https://192.168.1.20:4210';
  const older = await machine.run(() => machineView(atHome({ addresses: [plain] }), 'my-key'));
  expect(older.homeNetworkNotEncrypted).toBe('older-version');
  expect(older.routes?.map(route => route.address)).toEqual([plain]);
  const updated = await machine.run(() => machineView(atHome({ addresses: [plain], encryptedAddresses: [encrypted] }), 'my-key'));
  expect(updated.homeNetworkNotEncrypted).toBeUndefined();
  expect(updated.routes?.map(route => route.address)).toEqual([encrypted]);
  const setByHand = await machine.run(() => machineView(atHome({ addresses: [plain], encryptedAddresses: [] }), 'my-key'));
  expect(setByHand.homeNetworkNotEncrypted).toBe('its-address');
});

it('does not blame a machine that switched its home network off for the old address it no longer answers at', async () => {
  const link = runpodLink('machine-disk', ['read']);
  const gone = 'http://192.168.1.21:4210';
  const switchedOff: FleetLinkRecord = { ...link, managed: undefined, address: gone, card: { ...link.card, addresses: [], encryptedAddresses: [] } };
  const view = () => machine.run(() => machineView(switchedOff, 'my-key'));
  expect((await view()).homeNetworkNotEncrypted).toBe('its-address');
  machine.run(() => noteAddressFailed(link.machineId, gone, 'nobody there'));
  expect((await view()).homeNetworkNotEncrypted).toBeUndefined();
});
