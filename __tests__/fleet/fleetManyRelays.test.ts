jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { fleetJson, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { hasOpenInbox, stopInboxKeeper } from '@/backend/services/fleet/inbox';
import { createInvite, linkWithInvite, listLinks, setPairingTransportForTests } from '@/backend/services/fleet/links';
import { handleCard, handleInbox, handlePair, handleReply, handleRpc } from '@/backend/services/fleet/protocol';
import { reconsiderInboxes, setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { CARD_PATH, INBOX_PATH, PAIR_PATH, REACH_CARD_PATH, REPLY_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

/** A machine that only the sixth of six linked machines can reach is reached through that one. */

const LOOPBACK = 'http://127.0.0.1:4997';
const DESKTOP = 'https://desktop.relays.test';
const relayAddress = (index: number) => `https://relay-${index}.relays.test`;
const LAST_AT_HOME = 'http://192.168.88.9:4210';
const RELAYS = 6;

const machines: TestMachine[] = [];
const byOrigin = new Map<string, TestMachine>();
const offline = new Set<string>();
const checked: string[] = [];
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
  const target = byOrigin.get(url.origin);
  if (url.pathname === CARD_PATH) checked.push(url.origin);
  if (!target || offline.has(url.origin)) {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${url.origin}`), { code: 'ENOTFOUND' }) });
  }
  return target.run(() => protocolRoute(request));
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
  const [home, desktop] = machines;
  const last = machines[1 + RELAYS];
  await pair(desktop, home, DESKTOP);
  for (let index = 0; index < RELAYS; index += 1) await pair(machines[2 + index], home, relayAddress(index));
  await pair(last, desktop, LAST_AT_HOME);
  await desktop.run(() => reconsiderInboxes());
  await waitUntil(() => last.run(() => hasOpenInbox(desktopId)), { waitingFor: 'the open line on the last relay', timeoutMs: 10_000 });
  offline.add(DESKTOP);
  await expect(home.run(() => fleetJson(desktopId, '/v1/models', { timeoutMs: 5_000 }))).resolves.toMatchObject({ object: 'list' });
}, 60_000);

it('checks an address once for all calls that wait for it while every machine is away', async () => {
  const [home] = machines;
  const links = await home.run(() => listLinks());
  for (const origin of byOrigin.keys()) offline.add(origin);
  checked.length = 0;
  await Promise.all(links.map(link => expect(home.run(() => fleetJson(link.machineId, '/v1/models', { method: 'POST', background: true, timeoutMs: 5_000 }))).rejects.toThrow()));
  const times = links.map(link => checked.filter(origin => origin === link.address).length);
  expect(times).toEqual(links.map(() => 1));
}, 60_000);
