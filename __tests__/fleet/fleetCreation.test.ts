/**
 * A whole cloud machine creation, end to end (#1894): the provider is a fake adapter, and the "machine" it makes is a
 * second FLUJO in this process with its own data folder and identity. Creating gives the new machine its join code
 * (`FLUJO_FLEET_JOIN` + `FLUJO_FLEET_JOIN_EXPIRES_AT`) the way a provider passes environment variables; the new
 * FLUJO opens it on start, this FLUJO waits for its signed card, links with the shared invite link format, and copies
 * the chosen model there through the real copy and receive code.
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

const mockStores = new Map<string, { models: Array<Record<string, unknown>> }>();
function mockStore(): { models: Array<Record<string, unknown>> } {
  const dir = (jest.requireActual('./fleetMachines') as typeof import('./fleetMachines')).currentDataDir();
  let store = mockStores.get(dir);
  if (!store) { store = { models: [] }; mockStores.set(dir, store); }
  return store;
}

jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: async () => structuredClone(mockStore().models),
    addModel: async (model: Record<string, unknown>) => { mockStore().models.push(structuredClone(model)); return { success: true, model }; },
    updateModel: async (model: Record<string, unknown>) => {
      const store = mockStore();
      store.models = store.models.map(item => item.id === model.id ? structuredClone(model) : item);
      return { success: true, model };
    },
  },
}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [], updateServerConfig: async () => ({}) } }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [], getFlow: async () => null, saveFlow: async () => ({ success: true }) } }));

const mockMade: Array<{ env: Record<string, string>; secrets: Record<string, string> }> = [];
const CLOUD = 'https://pod-1-4200.proxy.runpod.test';
const mockCloud: { boot: (env: Record<string, string>) => Promise<unknown>; address: string } = { boot: async () => undefined, address: CLOUD };

jest.mock('@/backend/services/fleet/providers', () => {
  const ref = () => ({
    provider: 'runpod', accountId: 'acct_1', providerMachineId: 'pod-1', resources: { pod: 'pod-1' },
    size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle', idleMinutes: 30, url: mockCloud.address, image: 'img', createdAt: 'x',
  });
  const adapter = {
    provider: 'runpod', bootTimeoutMs: 20_000,
    sizes: () => [], costHint: () => ({ perHourUsd: 0.06 }),
    create: async (_account: unknown, spec: { env: Record<string, string>; secrets: Record<string, string> }) => {
      mockMade.push({ env: spec.env, secrets: spec.secrets });
      await mockCloud.boot(spec.env);
      return { ref: ref(), address: mockCloud.address };
    },
    status: async () => ({ state: 'online' }),
    logs: async () => ['FLUJO started'],
    cleanup: async () => undefined,
    find: async () => null,
  };
  return { adapterFor: () => adapter, allSizes: () => ({ docker: [], modal: [], runpod: [], fly: [] }) };
});
jest.mock('@/backend/services/fleet/providers/image', () => ({ officialImage: async () => 'ghcr.io/mario-andreschak/flujo:3.50.3' }));
jest.mock('@/backend/services/fleet/accounts', () => ({
  openAccount: async (accountId: string) => ({ accountId, provider: 'runpod', secret: { apiKey: 'k' } }),
  readAccountSoon: () => undefined,
}));

import { buildFleetInviteLink, type FleetEvent } from '@/shared/types/fleet';
import { setFleetTransportForTests } from '@/backend/services/fleet/client';
import { subscribeFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { registerJoinInvite } from '@/backend/services/fleet/invites';
import { getLink, linkWithInvite, setPairingTransportForTests } from '@/backend/services/fleet/links';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { createCloudMachine, listCreations } from '@/backend/services/fleet/machines';
import { handleCard, handlePair, handleRpc } from '@/backend/services/fleet/protocol';
import { receiveItems } from '@/backend/services/fleet/receive';
import { setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { CARD_PATH, PAIR_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const LOOPBACK = 'http://127.0.0.1:4998';

let home: TestMachine;
let cloud: TestMachine;
let cloudId: string;
let cloudOnline = false;
/** Like RunPod's proxy right after a start: the machine answers the link, then nobody for this long. */
let unreachableAfterLinkMs = 0;
let unreachableUntil = 0;
const receivedBy: string[] = [];

async function protocolRoute(request: Request): Promise<Response> {
  switch (new URL(request.url).pathname) {
    case CARD_PATH: return handleCard(request);
    case PAIR_PATH: return handlePair(request);
    case RPC_PATH: return handleRpc(request);
    default: return new Response('<html>not FLUJO</html>', { status: 404 });
  }
}

/** This FLUJO's own routes over loopback, on whichever machine's dispatcher runs the call. */
async function ownRoutes(incoming: Request): Promise<Response> {
  const url = new URL(incoming.url);
  const headers = new Headers(incoming.headers);
  headers.set('host', url.host);
  const body = incoming.method === 'GET' || incoming.method === 'HEAD' ? undefined : await incoming.text();
  const request = new Request(incoming.url, { method: incoming.method, headers, body });
  if (url.pathname === CARD_PATH) return handleCard(request);
  if (url.pathname === '/api/fleet/receive' && request.method === 'POST') {
    const principal = await readFleetPrincipal(request);
    if (!principal) return Response.json({ error: 'no fleet principal' }, { status: 401 });
    receivedBy.push((await getThisMachine()).card.machineId);
    return Response.json(await receiveItems(principal, await request.json()));
  }
  return Response.json({ error: 'no such route' }, { status: 404 });
}

const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const origin = new URL(request.url).origin;
  if (origin === LOOPBACK) return ownRoutes(request);
  if (origin === mockCloud.address && cloudOnline && Date.now() >= unreachableUntil) {
    const answer = await cloud.run(() => protocolRoute(request));
    if (new URL(request.url).pathname === PAIR_PATH && answer.ok && unreachableAfterLinkMs) {
      unreachableUntil = Date.now() + unreachableAfterLinkMs;
      unreachableAfterLinkMs = 0;
    }
    return answer;
  }
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`connect ECONNREFUSED ${origin}`), { code: 'ECONNREFUSED' }) });
}) as typeof fetch;

function settled(creationId: string): Promise<FleetEvent[]> {
  const seen: FleetEvent[] = [];
  return new Promise((resolve) => {
    const check = async () => {
      const record = (await home.run(listCreations)).find(value => value.creationId === creationId);
      if (record && record.state !== 'running' && record.state !== 'cleaning-up') { stop(); resolve(seen); }
    };
    const stop = subscribeFleetEvents((event) => { if (event.creationId === creationId) { seen.push(event); void check(); } });
    void check();
  });
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  [home, cloud] = await Promise.all([makeMachine('home'), makeMachine('cloud')]);
  await home.run(getThisMachine);
  cloudId = (await cloud.run(getThisMachine)).card.machineId;
  mockCloud.boot = async (env) => {
    expect(await cloud.run(() => registerJoinInvite(env))).toBe('registered');
    cloudOnline = true;
  };
  await home.run(async () => {
    mockStore().models.push({ id: 'gpt', name: 'gpt-4o-mini', displayName: 'GPT mini', provider: 'openai', baseUrl: 'https://api.openai.com/v1', ApiKey: '' });
  });
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setRuntimeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
});

afterAll(async () => {
  await stopFleetRuntime();
  setFleetTransportForTests(undefined);
  setPairingTransportForTests(undefined);
  setRuntimeTransportForTests(undefined);
  jest.restoreAllMocks();
  forgetVerifiedLocalOrigin();
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  delete process.env.__NEXT_PRIVATE_ORIGIN;
  await fleetSavesSettled();
  await removeMachines();
});

it('makes a machine, waits for it, links it with its join code and copies the chosen model there', async () => {
  const { creationId } = await home.run(() => createCloudMachine({
    provider: 'runpod', accountId: 'acct_1', name: 'Night shift', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle',
    copy: { items: [{ kind: 'model', id: 'gpt' }], withSecrets: false },
  }));
  const events = await settled(creationId);

  expect(events.filter(event => event.kind === 'machine.step').map(event => event.step)).toEqual(['create', 'boot', 'link', 'copy', 'done']);
  const [creation] = await home.run(listCreations);
  expect(creation).toMatchObject({ state: 'done', step: 'done', machineId: cloudId, address: CLOUD });
  expect(creation.problem).toBeUndefined();

  const [made] = mockMade;
  expect(made.env.FLUJO_FLEET_JOIN).toMatch(/^[a-z2-7]{26}$/);
  expect(Date.parse(made.env.FLUJO_FLEET_JOIN_EXPIRES_AT)).toBeGreaterThan(Date.now());

  const onHome = await home.run(() => getLink(cloudId));
  expect(onHome).toMatchObject({
    machineId: cloudId, localName: 'Night shift', address: CLOUD, managed: { provider: 'runpod', providerMachineId: 'pod-1', url: CLOUD },
  });
  expect(onHome?.scopesHeld).toEqual(expect.arrayContaining(['manage', 'logins']));
  const homeId = (await home.run(getThisMachine)).card.machineId;
  expect(await cloud.run(() => getLink(homeId))).toMatchObject({ machineId: homeId });

  expect(receivedBy).toEqual([cloudId]);
  const copied = await cloud.run(async () => mockStore().models);
  expect(copied).toEqual([expect.objectContaining({ id: 'gpt', name: 'gpt-4o-mini' })]);

  const again = await home.run(async () => {
    try {
      await linkWithInvite({ invite: buildFleetInviteLink({ address: CLOUD, machineId: cloudId, code: made.env.FLUJO_FLEET_JOIN }) });
      return 'linked twice';
    } catch (error) {
      return (error as { problem?: { code?: string } }).problem?.code;
    }
  });
  expect(again).toBe('INVITE_USED');
}, 60_000);

it('links a new machine whose Fleet start has not opened its join code yet', async () => {
  cloud = await makeMachine('late-cloud');
  const lateId = (await cloud.run(getThisMachine)).card.machineId;
  mockCloud.address = 'https://pod-2-4200.proxy.runpod.test';
  cloudOnline = false;
  mockCloud.boot = async (env) => {
    process.env.FLUJO_FLEET_JOIN = env.FLUJO_FLEET_JOIN;
    process.env.FLUJO_FLEET_JOIN_EXPIRES_AT = env.FLUJO_FLEET_JOIN_EXPIRES_AT;
    cloudOnline = true;
  };
  try {
    const { creationId } = await home.run(() => createCloudMachine({
      provider: 'runpod', accountId: 'acct_1', name: 'Late start', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle',
    }));
    await settled(creationId);
    const creation = (await home.run(listCreations)).find(value => value.creationId === creationId);
    expect(creation).toMatchObject({ state: 'done', machineId: lateId });
    expect(creation?.problem).toBeUndefined();
    expect(await home.run(() => getLink(lateId))).toMatchObject({ machineId: lateId, localName: 'Late start' });
  } finally {
    delete process.env.FLUJO_FLEET_JOIN;
    delete process.env.FLUJO_FLEET_JOIN_EXPIRES_AT;
  }
}, 60_000);

it('copies the chosen model once a machine that stopped answering right after its link answers again', async () => {
  cloud = await makeMachine('flaky-cloud');
  const flakyId = (await cloud.run(getThisMachine)).card.machineId;
  mockCloud.address = 'https://pod-3-4200.proxy.runpod.test';
  cloudOnline = false;
  mockCloud.boot = async (env) => {
    expect(await cloud.run(() => registerJoinInvite(env))).toBe('registered');
    cloudOnline = true;
  };
  unreachableAfterLinkMs = 3_000;
  try {
    const { creationId } = await home.run(() => createCloudMachine({
      provider: 'runpod', accountId: 'acct_1', name: 'Flaky start', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle',
      copy: { items: [{ kind: 'model', id: 'gpt' }], withSecrets: false },
    }));
    await settled(creationId);
    const creation = (await home.run(listCreations)).find(value => value.creationId === creationId);
    expect(creation).toMatchObject({ state: 'done', machineId: flakyId });
    expect(creation?.problem).toBeUndefined();
    expect(unreachableUntil).toBeGreaterThan(0);
    expect(receivedBy).toContain(flakyId);
    expect(await cloud.run(async () => mockStore().models)).toEqual([expect.objectContaining({ id: 'gpt' })]);
  } finally {
    unreachableAfterLinkMs = 0;
    unreachableUntil = 0;
  }
}, 60_000);
