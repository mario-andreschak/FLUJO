jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { randomUUID } from 'node:crypto';
import { FleetError } from '@/backend/services/fleet/errors';
import { fleetFetch, fleetJson, machineAnswers, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { hasOpenInbox, stopInboxKeeper } from '@/backend/services/fleet/inbox';
import { createInvite, getLink, linkWithInvite, setPairingTransportForTests } from '@/backend/services/fleet/links';
import { linkedMachines } from '@/backend/services/fleet/linkedMachines';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { handleCard, handleInbox, handlePair, handleReply, handleRpc } from '@/backend/services/fleet/protocol';
import { reconsiderInboxes, setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { forgetFleetNonces } from '@/backend/services/fleet/signing';
import { fleetDir, fleetSavesSettled } from '@/backend/services/fleet/store';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { CARD_PATH, INBOX_PATH, PAIR_PATH, REACH_CARD_PATH, REPLY_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

/**
 * Issue #1947: a desktop that is switched off is said once on the activity list of the machine that reads it, and
 * once more when it answers again, however often the Fleet page reads it and also after a restart. A cloud machine
 * that has no link with that desktop is not asked to pass every read on to it.
 */

const LOOPBACK = 'http://127.0.0.1:4998';
const ADDRESS = { desktop: 'https://desktop.quiet.test', cloud: 'https://cloud.quiet.test' };
/** The cloud machine as the desktop sees it: a plain http address, so the desktop's open line there carries no keys. */
const CLOUD_AT_HOME = 'http://192.168.88.3:4210';

let home: TestMachine, desktop: TestMachine, cloud: TestMachine;
let ids: Record<'home' | 'desktop' | 'cloud', string>;
const offline = new Set<string>();
const slow = new Set<string>();
/** Origins where a change is sent and then the connection breaks. */
const resetting = new Set<string>();
const byOrigin = new Map<string, TestMachine>();
let cloudRelayPosts = 0;
/** How far this test's clock runs ahead; it only ever grows, so no signed request looks older than an earlier one. */
let clockAheadMs = 0;

function notFound(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${origin}`), { code: 'ENOTFOUND' }) });
}

async function protocolRoute(request: Request): Promise<Response> {
  switch (new URL(request.url).pathname) {
    case CARD_PATH: return handleCard(request);
    case PAIR_PATH: return handlePair(request);
    case RPC_PATH: return handleRpc(request);
    case INBOX_PATH: return handleInbox(request);
    case REPLY_PATH: return handleReply(request);
    default: return new Response('<html>not FLUJO</html>', { status: 404 });
  }
}

const SLOW_PATH = '/v1/models/slow';
const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const url = new URL(request.url);
  if (url.origin === LOOPBACK) {
    if (url.pathname === CARD_PATH) return handleCard(request);
    if (url.pathname === REACH_CARD_PATH) return Response.json(await getThisMachine());
    return Response.json({ object: 'list', data: [] });
  }
  if (url.origin === ADDRESS.cloud && url.pathname === RPC_PATH && request.method === 'POST') {
    const body = await request.clone().text();
    if (body.includes('"relayTo"')) cloudRelayPosts += 1;
  }
  const target = byOrigin.get(url.origin);
  if (!target || offline.has(url.origin)) notFound(url.origin);
  const isSlow = slow.has(url.origin) || (slow.has(SLOW_PATH) && url.pathname === RPC_PATH && (await request.clone().text()).includes(SLOW_PATH));
  if (isSlow && url.pathname === RPC_PATH && request.method === 'POST') {
    return new Response('gateway timeout', { status: 504 });
  }
  if (resetting.has(url.origin) && url.pathname === RPC_PATH && request.method === 'POST') {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
  }
  return target.run(() => protocolRoute(request));
}) as typeof fetch;

async function pair(holder: TestMachine, joiner: TestMachine, address: string): Promise<void> {
  const invite = await holder.run(() => createInvite({ address }));
  await joiner.run(() => linkWithInvite({ invite: invite.inviteLink }));
}

async function codeOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return 'OK';
  } catch (error) {
    if (error instanceof FleetError) return error.problem.code;
    throw error;
  }
}

/** A status read, the way the Fleet page polls a machine. */
const readDesktop = (): Promise<string> => codeOf(() => home.run(() => fleetJson(ids.desktop, '/v1/models', { background: true, timeoutMs: 2000 })));
/** A call a person makes (opening the machine, running work on it). */
const useDesktop = (): Promise<string> => codeOf(() => home.run(() => fleetJson(ids.desktop, '/v1/models', { timeoutMs: 3000 })));

const desktopEvents = (since: number) => recentFleetEvents(500).slice(since).filter(event => event.machineId === ids.desktop);
const awayLines = (since: number) => desktopEvents(since).filter(event => event.kind === 'problem' && event.problem?.code === 'PEER_UNREACHABLE');
const slowLines = (since: number) => desktopEvents(since).filter(event => event.kind === 'problem' && event.problem?.code === 'PEER_TIMEOUT');
const backLines = (since: number) => desktopEvents(since).filter(event => event.kind === 'machine.reachable');

/** What a FLUJO restart forgets: everything a fleet install keeps in memory. Only the files stay. */
async function restartEveryFlujo(): Promise<void> {
  await fleetSavesSettled();
  delete (globalThis as { __flujoFleetStore?: unknown }).__flujoFleetStore;
}

/** What a restart of the home FLUJO alone forgets; the desktop and the cloud machine keep running. */
async function restartHome(): Promise<void> {
  await fleetSavesSettled();
  const store = (globalThis as { __flujoFleetStore?: { installs: Map<string, unknown> } }).__flujoFleetStore;
  store?.installs.delete(home.run(fleetDir));
}

const until = (check: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000): Promise<void> => waitUntil(check, { waitingFor: what, timeoutMs });
const homeLinkToDesktop = () => home.run(() => getLink(ids.desktop));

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
  const realNow = Date.now.bind(Date);
  jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockAheadMs);
  byOrigin.set(CLOUD_AT_HOME, cloud);
  await pair(desktop, home, ADDRESS.desktop);
  await pair(cloud, home, ADDRESS.cloud);
});

afterAll(async () => {
  for (const machine of [home, desktop, cloud]) machine.run(() => { for (const id of Object.values(ids)) stopInboxKeeper(id); });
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
  slow.clear();
  resetting.clear();
});

describe('a linked machine that is switched off', () => {
  it('is reported once however often it is read, and once more when it answers again', async () => {
    expect(await readDesktop()).toBe('OK');
    const since = recentFleetEvents(500).length;
    offline.add(ADDRESS.desktop);
    const timers = jest.spyOn(globalThis, 'setTimeout');
    const pausedToTryAgain = () => timers.mock.calls.some(([, ms]) => ms === 300);
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(pausedToTryAgain()).toBe(true);
    timers.mockClear();
    for (let read = 0; read < 3; read += 1) expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(pausedToTryAgain()).toBe(false);
    timers.mockRestore();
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
    expect((error as FleetError).problem.detail).toContain('it is not connected with the machine the call is for');
  });
});

describe('what is not counted as away', () => {
  it('a slow machine is said once and once more when it answers, also across a restart', async () => {
    expect(await readDesktop()).toBe('OK');
    const since = recentFleetEvents(500).length;
    slow.add(ADDRESS.desktop);
    for (let read = 0; read < 4; read += 1) expect(await readDesktop()).toBe('PEER_TIMEOUT');
    expect(slowLines(since)).toHaveLength(1);
    expect(awayLines(since)).toHaveLength(0);
    await fleetSavesSettled();
    expect(await homeLinkToDesktop()).toMatchObject({ slowSince: expect.any(String) });
    expect((await homeLinkToDesktop())?.unreachableSince).toBeUndefined();

    await restartEveryFlujo();
    for (let read = 0; read < 3; read += 1) expect(await readDesktop()).toBe('PEER_TIMEOUT');
    expect(slowLines(since)).toHaveLength(1);

    slow.delete(ADDRESS.desktop);
    expect(await readDesktop()).toBe('OK');
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(1);
    expect(backLines(since)[0]).toMatchObject({ recoveredFrom: 'slow', text: expect.stringContaining('answers again') });
    await fleetSavesSettled();
    expect((await homeLinkToDesktop())?.slowSince).toBeUndefined();
  });

  it('a machine that is too slow for one kind of request and quick for the others is said once in an hour, and once more when it stayed quick', async () => {
    expect(await readDesktop()).toBe('OK');
    const since = recentFleetEvents(500).length;
    let minutes = 0;
    const realNow = performance.now.bind(performance);
    const clock = jest.spyOn(performance, 'now').mockImplementation(() => realNow() + minutes * 60_000);
    const readSlowly = () => codeOf(() => home.run(() => fleetJson(ids.desktop, `${SLOW_PATH}/${randomUUID()}?after=${randomUUID()}`, { background: true, timeoutMs: 2000 })));
    slow.add(SLOW_PATH);
    for (; minutes < 60; minutes += 5) {
      expect(await readSlowly()).toBe('PEER_TIMEOUT');
      expect(await readDesktop()).toBe('OK');
    }
    expect([slowLines(since), backLines(since)].map(lines => lines.length)).toEqual([1, 0]);
    expect((await homeLinkToDesktop())?.slowKinds).toHaveLength(1);

    await restartHome();
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(0);
    slow.clear();
    expect(await readSlowly()).toBe('OK');
    expect([slowLines(since), backLines(since)].map(lines => lines.length)).toEqual([1, 1]);

    slow.add(SLOW_PATH);
    expect(await readSlowly()).toBe('PEER_TIMEOUT');
    minutes += 20;
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(1);
    minutes += 20;
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(2);
    clock.mockRestore();
  });

  it('a change whose connection broke after sending is told to whoever made it, not on the activity list', async () => {
    expect(await readDesktop()).toBe('OK');
    const since = recentFleetEvents(500).length;
    resetting.add(ADDRESS.desktop);
    const change = () => codeOf(() => home.run(() => fleetFetch(ids.desktop, '/v1/chat/completions', { method: 'POST', body: '{}', timeoutMs: 2000 })));
    expect(await change()).toBe('PEER_UNREACHABLE');
    expect(await change()).toBe('PEER_UNREACHABLE');
    expect(desktopEvents(since)).toHaveLength(0);
    await fleetSavesSettled();
    expect((await homeLinkToDesktop())?.unreachableSince).toBeUndefined();
    resetting.clear();
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(0);
  });
});

describe('the open line this machine keeps on a switched-off machine', () => {
  it('says it is away once together with the reads, and once that it is back when the line connects again', async () => {
    expect(await readDesktop()).toBe('OK');
    const since = recentFleetEvents(500).length;
    offline.add(ADDRESS.desktop);
    expect(await home.run(() => reconsiderInboxes())).toContain(ids.desktop);
    home.run(() => stopInboxKeeper(ids.cloud));
    await until(() => awayLines(since).length > 0, 'the open line to say the desktop is away');
    for (let read = 0; read < 3; read += 1) expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    await until(async () => (await homeLinkToDesktop())?.unreachableSince !== undefined, 'the saved away flag');
    expect(awayLines(since)).toHaveLength(1);
    const machines = await home.run(() => linkedMachines());
    const isMarked = Object.fromEntries(machines.map(({ machineId, awaySince }) => [machineId, awaySince !== undefined]));
    expect(isMarked).toEqual({ [ids.desktop]: true, [ids.cloud]: false });

    offline.delete(ADDRESS.desktop);
    await until(() => backLines(since).length > 0, 'the open line to connect again', 40_000);
    expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(1);
    expect(awayLines(since)).toHaveLength(1);
    home.run(() => stopInboxKeeper(ids.desktop));
  }, 60_000);
});

describe('a machine reached only through a relay', () => {
  /** Switches the desktop off: its open line on the cloud machine ends, and the cloud machine sees it gone. */
  async function switchDesktopOff(): Promise<void> {
    desktop.run(() => stopInboxKeeper(ids.cloud));
    const ahead = () => Date.now() + 11_000;
    await until(() => !cloud.run(() => hasOpenInbox(ids.desktop, {}, ahead())), 'the cloud machine to see the line end');
    clockAheadMs += 11_000;
  }

  async function switchDesktopOn(): Promise<void> {
    expect(await desktop.run(() => reconsiderInboxes())).toContain(ids.cloud);
    await until(() => cloud.run(() => hasOpenInbox(ids.desktop)), 'the desktop line on the cloud machine');
  }

  beforeAll(async () => {
    await pair(cloud, desktop, CLOUD_AT_HOME);
    await switchDesktopOn();
  });

  beforeEach(() => offline.add(ADDRESS.desktop));

  it('keeps asking the relay that passed calls on last time after a restart, and reaches the machine at once when it is back', async () => {
    expect(await useDesktop()).toBe('OK');
    await fleetSavesSettled();
    expect(await homeLinkToDesktop()).toMatchObject({ lastRoute: 'relay', lastRelayVia: ids.cloud });

    await switchDesktopOff();
    await restartHome();
    for (let read = 0; read < 2; read += 1) expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    const asked = cloudRelayPosts;
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(cloudRelayPosts).toBeGreaterThan(asked);

    await switchDesktopOn();
    expect(await readDesktop()).toBe('OK');
  }, 30_000);

  it('is asked through the relay whether it answers at all, without a word on the activity list', async () => {
    const desktopAnswers = async () => home.run(async () => machineAnswers((await getLink(ids.desktop))!));
    const since = recentFleetEvents(500).length;
    expect(await desktopAnswers()).toBe(true);
    await switchDesktopOff();
    expect(await desktopAnswers()).toBe(false);
    await switchDesktopOn();
    expect(desktopEvents(since)).toHaveLength(0);
  }, 30_000);

  it('lets a call a person makes through a paused relay at once when the machine is back', async () => {
    await switchDesktopOff();
    await home.run(() => mutateLinks(links => ({
      links: links.map(link => {
        if (link.machineId !== ids.desktop) return link;
        const older = { ...link };
        delete older.lastRelayVia;
        return older;
      }),
      result: undefined,
    })));
    await restartHome();
    const since = recentFleetEvents(500).length;
    cloudRelayPosts = 0;
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(cloudRelayPosts).toBe(3);
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(await readDesktop()).toBe('PEER_UNREACHABLE');
    expect(cloudRelayPosts).toBe(3);

    await switchDesktopOn();
    expect(await useDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(1);
  }, 30_000);

  it('neither pauses a relay nor calls the machine away when only keys cannot go down its plain line there', async () => {
    expect(await useDesktop()).toBe('OK');
    const since = recentFleetEvents(500).length;
    const error = await home.run(() => fleetJson(ids.desktop, '/api/env', { timeoutMs: 3000 })).catch((caught: unknown) => caught);
    expect((error as FleetError).problem.message).toContain('only travel over an encrypted route');
    expect(desktopEvents(since).filter(event => event.text.includes('cannot be reached'))).toHaveLength(0);
    await fleetSavesSettled();
    expect((await homeLinkToDesktop())?.unreachableSince).toBeUndefined();
    for (let read = 0; read < 2; read += 1) expect(await readDesktop()).toBe('OK');
    expect(backLines(since)).toHaveLength(0);
  }, 30_000);
});
