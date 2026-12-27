jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { fleetJson, noteLinkSeen, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { hasOpenInbox, stopInboxKeeper } from '@/backend/services/fleet/inbox';
import { createInvite, linkWithInvite, listLinks, setPairingTransportForTests } from '@/backend/services/fleet/links';
import { handleCard, handleInbox, handlePair, handleReply, handleRpc } from '@/backend/services/fleet/protocol';
import { machineCardAnswers } from '@/backend/services/fleet/routes';
import { reconsiderInboxes, setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { CARD_PATH, INBOX_PATH, PAIR_PATH, REACH_CARD_PATH, REPLY_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { waitUntil } from '../helpers/waitFor';
import { currentDataDir, makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

/** A machine that only the sixth of six linked machines can reach is reached through that one. */

const LOOPBACK = 'http://127.0.0.1:4997';
const DESKTOP = 'https://desktop.relays.test';
const relayAddress = (index: number) => `https://relay-${index}.relays.test`;
const LAST_AT_HOME = 'http://192.168.88.9:4210';
const RELAYS = 6;

const machines: TestMachine[] = [];
const byOrigin = new Map<string, TestMachine>();
const offline = new Set<string>();
const wrongClock = new Set<string>();
const checked: string[] = [];
let whileRelayIsAsked: ((relay: string) => Promise<void>) | undefined;
let whileDesktopIsAsked: (() => Promise<void>) | undefined;
let isDesktopHiddenFromHome = false;
let directFailure: 'gateway' | 'timeout' | undefined;
let desktopId: string;
let ids: string[];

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

const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const url = new URL(request.url);
  if (url.origin === LOOPBACK) {
    if (url.pathname === CARD_PATH) return handleCard(request);
    if (url.pathname === REACH_CARD_PATH) return Response.json(await getThisMachine());
    return Response.json({ object: 'list', data: [] });
  }
  if (url.origin === DESKTOP && url.pathname === RPC_PATH) {
    if (directFailure === 'gateway') return new Response('gateway timeout', { status: 504 });
    if (directFailure === 'timeout') {
      return await new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted', 'AbortError')), { once: true });
      });
    }
  }
  const target = byOrigin.get(url.origin);
  if (url.pathname === CARD_PATH) {
    checked.push(url.origin);
    if (url.origin === DESKTOP) await whileDesktopIsAsked?.();
    else await whileRelayIsAsked?.(url.origin);
  }
  const isHidden = isDesktopHiddenFromHome && url.origin === DESKTOP && currentDataDir() === machines[0].dir;
  if (!target || offline.has(url.origin) || isHidden) {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${url.origin}`), { code: 'ENOTFOUND' }) });
  }
  return target.run(async () => {
    if (!wrongClock.has(url.origin)) return protocolRoute(request);
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => performance.timeOrigin + performance.now() + 60 * 60_000);
    try { return await protocolRoute(request); } finally { clock.mockRestore(); }
  });
}) as typeof fetch;

async function pair(holder: TestMachine, joiner: TestMachine, address: string): Promise<void> {
  const invite = await holder.run(() => createInvite({ address }));
  await joiner.run(() => linkWithInvite({ invite: invite.inviteLink }));
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  for (const name of ['home', 'desktop', ...Array.from({ length: RELAYS }, (_, index) => `relay-${index}`)]) machines.push(await makeMachine(name));
  ids = await Promise.all(machines.map(async machine => (await machine.run(getThisMachine)).card.machineId));
  desktopId = ids[1];
  byOrigin.set(DESKTOP, machines[1]).set(LAST_AT_HOME, machines[1 + RELAYS]);
  for (let index = 0; index < RELAYS; index += 1) byOrigin.set(relayAddress(index), machines[2 + index]);
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setRuntimeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
  const [home, desktop] = machines;
  const last = machines[1 + RELAYS];
  await pair(desktop, home, DESKTOP);
  for (let index = 0; index < RELAYS; index += 1) await pair(machines[2 + index], home, relayAddress(index));
  await pair(last, desktop, LAST_AT_HOME);
  await desktop.run(() => reconsiderInboxes());
  await waitUntil(() => last.run(() => hasOpenInbox(desktopId)), { waitingFor: 'the open line on the last relay', timeoutMs: 10_000 });
});

afterAll(async () => {
  for (const machine of machines) machine.run(() => { for (const id of ids) stopInboxKeeper(id); });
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

it('tries every linked machine as a relay', async () => {
  const [home] = machines;
  offline.add(DESKTOP);
  await expect(home.run(() => fleetJson(desktopId, '/v1/models', { timeoutMs: 5_000 }))).resolves.toMatchObject({ object: 'list' });
}, 60_000);

it.each(['gateway', 'timeout'] as const)('uses another route for a safe read when the direct route ends with a %s', async (failure) => {
  offline.clear();
  await machines[0].run(async () => {
    const link = (await listLinks()).find(({ machineId }) => machineId === desktopId)!;
    noteLinkSeen(link, 'direct');
  });
  directFailure = failure;
  try {
    await expect(machines[0].run(() => fleetJson(desktopId, '/v1/models', { timeoutMs: 1_000 }))).resolves.toMatchObject({ object: 'list' });
  } finally {
    directFailure = undefined;
  }
}, 30_000);

const sendToDesktop = () => machines[0].run(() => fleetJson(desktopId, '/v1/chat/completions', { method: 'POST', timeoutMs: 5_000 }));
const allAway = () => { for (const origin of byOrigin.keys()) offline.add(origin); };

it("reaches a machine through a relay that did not answer before the computer's clock was set back", async () => {
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => performance.timeOrigin + performance.now() + 60 * 60_000);
  allAway();
  await expect(sendToDesktop()).rejects.toThrow('cannot be reached right now');
  clock.mockRestore();
  for (const origin of byOrigin.keys()) if (origin !== DESKTOP) offline.delete(origin);
  await waitUntil(() => machines[1 + RELAYS].run(() => hasOpenInbox(desktopId)), { waitingFor: 'the open line on the last relay', timeoutMs: 10_000 });
  await expect(sendToDesktop()).resolves.toMatchObject({ object: 'list' });
}, 60_000);

it('names the relay whose clock refused the call, not the target machine', async () => {
  const [home] = machines;
  const relay = RELAYS - 1;
  allAway();
  offline.delete(relayAddress(relay));
  await waitUntil(() => machines[2 + relay].run(() => hasOpenInbox(desktopId)), { waitingFor: 'the desktop line on the relay', timeoutMs: 10_000 });
  const before = home.run(() => recentFleetEvents(500).length);
  wrongClock.add(relayAddress(relay));
  try {
    await expect(sendToDesktop()).rejects.toThrow();
  } finally {
    wrongClock.delete(relayAddress(relay));
  }
  const clockEvents = home.run(() => recentFleetEvents(500).slice(before).filter(event => event.problem?.code === 'CLOCK_SKEW'));
  expect(clockEvents).toContainEqual(expect.objectContaining({ machineId: ids[2 + relay] }));
  expect(clockEvents).not.toContainEqual(expect.objectContaining({ machineId: desktopId }));
}, 30_000);

it('asks no relay again that another look just missed, but asks the machine itself again, which is back meanwhile', async () => {
  const [home] = machines;
  const links = await home.run(() => listLinks());
  allAway();
  await expect(sendToDesktop()).rejects.toThrow('cannot be reached right now');
  checked.length = 0;
  whileRelayIsAsked = async relay => {
    whileRelayIsAsked = undefined;
    await home.run(() => Promise.all(links.filter(link => link.address !== relay).map(machineCardAnswers)));
    offline.delete(DESKTOP);
  };
  await expect(sendToDesktop()).resolves.toMatchObject({ object: 'list' });
  expect(checked.sort()).toEqual([...links.map(link => link.address!), DESKTOP].sort());
}, 60_000);

it('looks for all relays at the same time', async () => {
  allAway();
  await expect(sendToDesktop()).rejects.toThrow('cannot be reached right now');
  offline.delete(LAST_AT_HOME);
  await waitUntil(() => machines[1 + RELAYS].run(() => hasOpenInbox(desktopId)), { waitingFor: 'the open line on the last relay', timeoutMs: 10_000 });
  offline.delete(relayAddress(RELAYS - 1));
  const silent = new Set(Array.from({ length: RELAYS }, (_, index) => relayAddress(index)));
  const allAsked = Promise.withResolvers<void>();
  whileRelayIsAsked = relay => {
    silent.delete(relay);
    if (silent.size === 0) allAsked.resolve();
    return allAsked.promise;
  };
  await expect(sendToDesktop()).resolves.toMatchObject({ object: 'list' });
}, 30_000);

it('looks for the machine itself already while the relays it was last reached through are silent, and only once', async () => {
  allAway();
  whileRelayIsAsked = undefined;
  await expect(sendToDesktop()).rejects.toThrow('cannot be reached right now');
  const desktopAsked = Promise.withResolvers<void>();
  whileRelayIsAsked = () => desktopAsked.promise;
  whileDesktopIsAsked = async () => desktopAsked.resolve();
  checked.length = 0;
  await expect(sendToDesktop()).rejects.toThrow('cannot be reached right now');
  expect(checked.filter(origin => origin === DESKTOP)).toHaveLength(1);
  whileDesktopIsAsked = undefined;
}, 30_000);

it('looks for relays already while the machine itself is silent at an address that worked half an hour ago', async () => {
  offline.clear();
  whileRelayIsAsked = undefined;
  const desktop = (await machines[0].run(() => listLinks())).find(({ machineId }) => machineId === desktopId)!;
  await expect(machines[0].run(() => machineCardAnswers(desktop))).resolves.toBe(true);
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => performance.timeOrigin + performance.now() + 31 * 60_000);
  const relayAsked = Promise.withResolvers<void>();
  whileRelayIsAsked = async () => relayAsked.resolve();
  whileDesktopIsAsked = () => relayAsked.promise;
  await expect(sendToDesktop()).resolves.toMatchObject({ object: 'list' });
  clock.mockRestore();
}, 30_000);

it('names the target machine when its own clock is wrong, and keeps the relay in use', async () => {
  const [home, desktop, relay] = machines;
  const relayId = ids[2];
  offline.clear();
  whileRelayIsAsked = undefined;
  whileDesktopIsAsked = undefined;
  await pair(desktop, relay, DESKTOP);
  allAway();
  offline.delete(DESKTOP);
  offline.delete(relayAddress(0));
  isDesktopHiddenFromHome = true;
  const linkOfRelay = (await relay.run(() => listLinks())).find(({ machineId }) => machineId === desktopId)!;
  await expect(relay.run(() => machineCardAnswers(linkOfRelay))).resolves.toBe(true);
  wrongClock.add(DESKTOP);
  const before = home.run(() => recentFleetEvents(500).length);
  await expect(sendToDesktop()).rejects.toMatchObject({ problem: { code: 'CLOCK_SKEW', saidBy: desktopId } });
  wrongClock.delete(DESKTOP);
  const clockEvents = home.run(() => recentFleetEvents(500).slice(before).filter(event => event.problem?.code === 'CLOCK_SKEW'));
  expect(clockEvents).not.toContainEqual(expect.objectContaining({ machineId: relayId }));
  await expect(sendToDesktop()).resolves.toMatchObject({ object: 'list' });
}, 30_000);
