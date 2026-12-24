/**
 * Using a machine wakes it and counts as use; looking at it does not (#1885, #1894). `fleetFetch` asks
 * `ensureAwake` and `noteActivity` before every call that is not `background`, and the reads that only show the
 * fleet (directory, the Fleet page's descriptions, the sleep sweep's own question) are background reads. A machine
 * its provider says is asleep gets no such read at all: a Fly machine starts when a request reaches its address.
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

let mockManagedState = 'online';
const mockEnsureAwake = jest.fn(async (_machineId: string) => undefined);
const mockNoteActivity = jest.fn((_machineId: string) => undefined);
jest.mock('@/backend/services/fleet/machines', () => ({
  ensureAwake: (machineId: string) => mockEnsureAwake(machineId),
  noteActivity: (machineId: string) => mockNoteActivity(machineId),
  describeManaged: async () => ({ state: mockManagedState }),
}));

import { GET as resourcesRoute } from '@/app/api/fleet/machines/[machineId]/resources/route';
import { fleetJson, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { createInvite, linkWithInvite, setPairingTransportForTests, updateLink } from '@/backend/services/fleet/links';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { fleetDirectory, machineOffers } from '@/backend/services/fleet/offers';
import { remoteResources } from '@/backend/services/fleet/overview';
import { handleCard, handlePair, handleRpc } from '@/backend/services/fleet/protocol';
import { setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { CARD_PATH, PAIR_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const LOOPBACK = 'http://127.0.0.1:4997';
const B_ADDRESS = 'https://b.wake.test';
const RESOURCES = { models: [], agents: [], tools: [], chats: [], personas: [], meetings: [{ id: 'mt-1', title: 'Weekly planning' }] };
const OFFERS = { models: [{ id: 'gpt', name: 'GPT', callAs: 'model-GPT' }], agents: [], tools: [] };

let a: TestMachine;
let b: TestMachine;
let bId: string;
const calls: string[] = [];

async function ownRoutes(incoming: Request): Promise<Response> {
  const url = new URL(incoming.url);
  const headers = new Headers(incoming.headers);
  headers.set('host', url.host);
  const request = new Request(incoming.url, { method: incoming.method, headers });
  if (url.pathname === CARD_PATH) return handleCard(request);
  if (!(await readFleetPrincipal(request))) return Response.json({ error: 'no fleet principal' }, { status: 401 });
  calls.push(url.pathname + url.search);
  if (url.pathname === '/api/fleet/offers') return Response.json(OFFERS);
  if (url.pathname === '/api/fleet/local/describe') return Response.json({ busy: false, resources: RESOURCES });
  return Response.json({ error: 'no such route' }, { status: 404 });
}

const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const url = new URL(request.url);
  if (url.origin === LOOPBACK) return ownRoutes(request);
  if (url.origin === B_ADDRESS) {
    return b.run(() => url.pathname === PAIR_PATH ? handlePair(request) : url.pathname === RPC_PATH ? handleRpc(request) : handleCard(request));
  }
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`connect ECONNREFUSED ${url.origin}`), { code: 'ECONNREFUSED' }) });
}) as typeof fetch;

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  [a, b] = await Promise.all([makeMachine('wake-a'), makeMachine('wake-b')]);
  await a.run(getThisMachine);
  bId = (await b.run(getThisMachine)).card.machineId;
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setRuntimeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
  const invite = await b.run(() => createInvite({ address: B_ADDRESS }));
  await a.run(() => linkWithInvite({ invite: invite.inviteLink }));
});

afterAll(async () => {
  stopFleetRuntime();
  setFleetTransportForTests(undefined);
  setPairingTransportForTests(undefined);
  setRuntimeTransportForTests(undefined);
  jest.restoreAllMocks();
  forgetVerifiedLocalOrigin();
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  delete process.env.FLUJO_EXPOSURE_MODE;
  delete process.env.__NEXT_PRIVATE_ORIGIN;
  await fleetSavesSettled();
  await removeMachines();
});

beforeEach(() => {
  mockManagedState = 'online';
  calls.length = 0;
  mockEnsureAwake.mockClear();
  mockNoteActivity.mockClear();
});

it('wakes the machine and counts the call as use before every call that is not background', async () => {
  let awakeBeforeCall = false;
  mockEnsureAwake.mockImplementationOnce(async () => { awakeBeforeCall = calls.length === 0; return undefined; });
  expect(await a.run(() => machineOffers(bId))).toMatchObject({ machineId: bId, models: OFFERS.models });
  expect(mockEnsureAwake).toHaveBeenCalledWith(bId);
  expect(mockNoteActivity).toHaveBeenCalledWith(bId);
  expect(awakeBeforeCall).toBe(true);
  expect(calls).toEqual(['/api/fleet/offers']);
});

it('a background read neither wakes the machine nor counts as use', async () => {
  expect(await a.run(() => fleetJson(bId, '/api/fleet/local/describe', { background: true }))).toEqual({ busy: false, resources: RESOURCES });
  expect(await a.run(() => machineOffers(bId, { background: true }))).toMatchObject({ machineId: bId });
  expect(calls).toEqual(['/api/fleet/local/describe', '/api/fleet/offers']);
  expect(mockEnsureAwake).not.toHaveBeenCalled();
  expect(mockNoteActivity).not.toHaveBeenCalled();
});

it('looking inside a machine wakes it; looking again after a visit there does not', async () => {
  expect(await a.run(() => remoteResources(bId))).toEqual(RESOURCES);
  expect(mockEnsureAwake).toHaveBeenCalledTimes(1);
  expect(await a.run(() => remoteResources(bId, { background: true }))).toEqual(RESOURCES);
  expect(mockEnsureAwake).toHaveBeenCalledTimes(1);
  expect(mockNoteActivity).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(['/api/fleet/local/describe?refresh=1', '/api/fleet/local/describe?refresh=1']);
});

describe('GET /api/fleet/machines/[machineId]/resources', () => {
  const read = (search: string) => a.run(() => resourcesRoute(
    new Request(`http://127.0.0.1:4200/api/fleet/machines/${bId}/resources${search}`, { headers: { host: '127.0.0.1:4200' } }), { params: Promise.resolve({ machineId: bId }) },
  ));

  it.each(['sleeping', 'stopping', 'offline'])('sends a machine that is %s nothing when the page only looks again', async (state) => {
    mockManagedState = state;
    expect(await (await read('?wake=0')).json()).toMatchObject({ problem: { message: expect.stringContaining('asleep') } });
    expect(calls).toEqual([]);
    expect(mockEnsureAwake).not.toHaveBeenCalled();
  });

  it('looks again at a machine that is awake without counting it as use', async () => {
    expect(await (await read('?wake=0')).json()).toEqual(RESOURCES);
    expect(mockEnsureAwake).not.toHaveBeenCalled();
    expect(mockNoteActivity).not.toHaveBeenCalled();
  });

  it('wakes a sleeping machine when the person asks what it has', async () => {
    mockManagedState = 'sleeping';
    expect(await (await read('')).json()).toEqual(RESOURCES);
    expect(mockEnsureAwake).toHaveBeenCalledWith(bId);
  });
});

it('listing the fleet names each machine the way the Fleet page does: the name given here, else its own', async () => {
  const nameOfB = async () => (await a.run(fleetDirectory)).find((machine) => machine.machineId === bId)?.name;
  const own = await nameOfB();
  await a.run(() => updateLink(bId, (link) => ({ ...link, localName: 'modal-codex' })));
  try {
    expect(await nameOfB()).toBe('modal-codex');
  } finally {
    await a.run(() => updateLink(bId, ({ localName: _given, ...link }) => link));
  }
  expect(await nameOfB()).toBe(own);
});

it('listing the fleet (fleet tools, the "use here" picker) is a background read', async () => {
  const machines = await a.run(fleetDirectory);
  expect(machines).toEqual(expect.arrayContaining([expect.objectContaining({ machineId: bId, state: 'online', offers: expect.objectContaining({ models: OFFERS.models }) })]));
  expect(mockEnsureAwake).not.toHaveBeenCalled();
  expect(mockNoteActivity).not.toHaveBeenCalled();
});
