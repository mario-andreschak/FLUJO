jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { FleetError } from '@/backend/services/fleet/errors';
import { fleetJson, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { createInvite, getLink, linkWithInvite, setPairingTransportForTests } from '@/backend/services/fleet/links';
import { handleCard, handlePair, handleRpc } from '@/backend/services/fleet/protocol';
import { setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { forgetFleetNonces } from '@/backend/services/fleet/signing';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { CARD_PATH, PAIR_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

/**
 * Issue #1947: a desktop that is switched off is said once on the activity list of the machine that reads it, and
 * once more when it answers again, however often the Fleet page reads it and also after a restart. A cloud machine
 * that has no link with that desktop is not asked to pass every read on to it.
 */

const LOOPBACK = 'http://127.0.0.1:4998';
const ADDRESS = { desktop: 'https://desktop.quiet.test', cloud: 'https://cloud.quiet.test' };

let home: TestMachine, desktop: TestMachine, cloud: TestMachine;
let ids: Record<'home' | 'desktop' | 'cloud', string>;
const offline = new Set<string>();
const byOrigin = new Map<string, TestMachine>();
let cloudRelayPosts = 0;

function notFound(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${origin}`), { code: 'ENOTFOUND' }) });
}

async function protocolRoute(request: Request): Promise<Response> {
  switch (new URL(request.url).pathname) {
    case CARD_PATH: return handleCard(request);
    case PAIR_PATH: return handlePair(request);
    case RPC_PATH: return handleRpc(request);
    default: return new Response('<html>not FLUJO</html>', { status: 404 });
  }
}

const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const url = new URL(request.url);
  if (url.origin === LOOPBACK) {
    if (url.pathname === CARD_PATH) return handleCard(request);
    return Response.json({ object: 'list', data: [] });
  }
  if (url.origin === ADDRESS.cloud && url.pathname === RPC_PATH && request.method === 'POST') {
    const body = await request.clone().text();
    if (body.includes('"relayTo"')) cloudRelayPosts += 1;
  }
  const target = byOrigin.get(url.origin);
  if (!target || offline.has(url.origin)) notFound(url.origin);
  return target.run(() => protocolRoute(request));
}) as typeof fetch;

async function pair(holder: TestMachine, joiner: TestMachine, address: string): Promise<void> {
  const invite = await holder.run(() => createInvite({ address }));
  await joiner.run(() => linkWithInvite({ invite: invite.inviteLink }));
}

async function readDesktop(): Promise<string> {
  try {
    await home.run(() => fleetJson(ids.desktop, '/v1/models', { background: true, timeoutMs: 2000 }));
    return 'OK';
  } catch (error) {
    if (error instanceof FleetError) return error.problem.code;
    throw error;
  }
}

const desktopEvents = (since: number) => recentFleetEvents(500).slice(since).filter(event => event.machineId === ids.desktop);
const awayLines = (since: number) => desktopEvents(since).filter(event => event.kind === 'problem' && event.problem?.code === 'PEER_UNREACHABLE');
const backLines = (since: number) => desktopEvents(since).filter(event => event.kind === 'machine.reachable');

/** What a FLUJO restart forgets: everything a fleet install keeps in memory. Only the files stay. */
async function restartEveryFlujo(): Promise<void> {
  await fleetSavesSettled();
  delete (globalThis as { __flujoFleetStore?: unknown }).__flujoFleetStore;
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  [home, desktop, cloud] = await Promise.all([makeMachine('home'), makeMachine('desktop'), makeMachine('cloud')]);
  byOrigin.set(ADDRESS.desktop, desktop).set(ADDRESS.cloud, cloud);
  ids = {
    home: (await home.run(getThisMachine)).card.machineId,
    desktop: (await desktop.run(getThisMachine)).card.machineId,
    cloud: (await cloud.run(getThisMachine)).card.machineId,
  };
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setRuntimeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
  await pair(desktop, home, ADDRESS.desktop);
  await pair(cloud, home, ADDRESS.cloud);
});

afterAll(async () => {
  stopFleetRuntime();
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

beforeEach(() => {
  forgetFleetNonces();
  offline.clear();
});

describe('a linked machine that is switched off', () => {
  it('is reported once however often it is read, and once more when it answers again', async () => {
    expect(await readDesktop()).toBe('OK');
    const since = recentFleetEvents(500).length;
    offline.add(ADDRESS.desktop);
    for (let read = 0; read < 4; read += 1) expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(awayLines(since)).toHaveLength(1);
    expect(awayLines(since)[0].text).toContain('cannot be reached right now');
    await fleetSavesSettled();
    expect((await home.run(() => getLink(ids.desktop)))?.unreachableSince).toEqual(expect.any(String));

    offline.delete(ADDRESS.desktop);
    expect(await readDesktop()).toBe('OK');
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(1);
    expect(backLines(since)[0].text).toContain('can be reached again');
    await fleetSavesSettled();
    expect((await home.run(() => getLink(ids.desktop)))?.unreachableSince).toBeUndefined();
  });

  it('is not reported again after a restart while it is still away, and is reported back after it', async () => {
    const since = recentFleetEvents(500).length;
    offline.add(ADDRESS.desktop);
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(awayLines(since)).toHaveLength(1);
    await restartEveryFlujo();
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(awayLines(since)).toHaveLength(1);

    offline.delete(ADDRESS.desktop);
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(1);
  });

  it('is not passed on through a machine that has no link with it on every read', async () => {
    await restartEveryFlujo();
    expect(await readDesktop()).toBe('OK');
    cloudRelayPosts = 0;
    offline.add(ADDRESS.desktop);
    for (let read = 0; read < 4; read += 1) expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(cloudRelayPosts).toBe(1);

    offline.delete(ADDRESS.desktop);
    expect(await readDesktop()).toBe('OK');
    offline.add(ADDRESS.desktop);
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(cloudRelayPosts).toBe(2);
  });

  it('is named by a machine without a link to it that was asked to pass a call on', async () => {
    await restartEveryFlujo();
    offline.add(ADDRESS.desktop);
    const error = await home.run(() => fleetJson(ids.desktop, '/v1/models', { background: true, timeoutMs: 2000 })).catch((caught: unknown) => caught);
    expect((error as FleetError).problem.detail).toContain('it is not linked with the machine the call is for');
  });
});
