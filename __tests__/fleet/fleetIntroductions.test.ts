jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import os from 'node:os';
import { acceptPeerCard, sendAddressNotices, setNoticeTransportForTests } from '@/backend/services/fleet/addressNotices';
import { fleetJson, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { FleetError } from '@/backend/services/fleet/errors';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine, givenMachineName, renameThisMachine } from '@/backend/services/fleet/identity';
import { readFleetPrincipal, type FleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { parseInviteLink } from '@/backend/services/fleet/invites';
import {
  acceptIntroduction, announceOwnName, changeIntroductionSettings, forgetIntroduced, INTRODUCTION_INVITE_PATH, leftOutOfIntroductions, noteRenamed, offerIntroductionInvite,
  sweepIntroductions,
} from '@/backend/services/fleet/introductions';
import { changeIntroductions, pairKey, readIntroductions } from '@/backend/services/fleet/introductionStore';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { createInvite, getLink, linkWithInvite, listLinks, setPairingTransportForTests, unlink, updateLink } from '@/backend/services/fleet/links';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { powerEntry } from '@/backend/services/fleet/machines';
import { handleCard, handlePair, handleRpc, handleUnlink } from '@/backend/services/fleet/protocol';
import { carriesSecrets, forgetRouteChecks } from '@/backend/services/fleet/routes';
import { forgetFleetNonces } from '@/backend/services/fleet/signing';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { CARD_PATH, PAIR_PATH, RPC_PATH, UNLINK_PATH } from '@/backend/services/fleet/wire';
import {
  buildFleetInviteLink, FLEET_INTRODUCED_SCOPES, FLEET_SCOPES, type FleetIntroducer, type FleetIntroductionAnswer, type FleetLinkRecord, type FleetScope,
} from '@/shared/types/fleet';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const LOOPBACK = 'http://127.0.0.1:4997';

interface Member { machine: TestMachine; id: string; address: string }

const byOrigin = new Map<string, TestMachine>();
const offline = new Set<string>();
const calls: Array<{ on: string; path: string }> = [];
/** Every address a call went to, reached or not. */
const reached: string[] = [];
/** Machines that run a FLUJO from before introductions: they have none of its routes. */
const olderFlujos = new Set<string>();
/** Routes that do their work but whose answer never comes back to the caller. */
const lostAnswers = new Set<string>();
/** Holds back the answer of the next pairing at `origin` (after that machine stored the link) until `until`. */
let pairHold: { origin: string; stored: () => void; until: Promise<void> } | undefined;
let made = 0;

function notFound(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${origin}`), { code: 'ENOTFOUND' }) });
}

async function protocolRoute(request: Request): Promise<Response> {
  const url = new URL(request.url);
  switch (url.pathname) {
    case CARD_PATH: return handleCard(request);
    case PAIR_PATH: return handlePair(request);
    case RPC_PATH: return handleRpc(request);
    case UNLINK_PATH: return handleUnlink(request);
    default: return new Response('<html>not FLUJO</html>', { status: 404 });
  }
}

function problemAnswer(error: unknown): Response {
  const problem = error instanceof FleetError ? error.problem : { code: 'INTERNAL', message: String(error), at: new Date().toISOString() };
  return Response.json({ error: problem.message, problem }, { status: error instanceof FleetError ? 400 : 500 });
}

/** The routes introductions use, on whichever machine runs the signed call (as the Next.js routes call them). */
async function ownRoutes(incoming: Request): Promise<Response> {
  const url = new URL(incoming.url);
  const headers = new Headers(incoming.headers);
  headers.set('host', url.host);
  const text = incoming.method === 'GET' || incoming.method === 'HEAD' ? undefined : await incoming.text();
  const request = new Request(incoming.url, { method: incoming.method, headers, body: text });
  if (url.pathname === CARD_PATH) return handleCard(request);
  const me = (await getThisMachine()).card.machineId;
  calls.push({ on: me, path: `${request.method} ${url.pathname}` });
  const principal = await readFleetPrincipal(request);
  const body = JSON.parse(text || '{}') as Record<string, unknown>;
  const key = `${request.method} ${url.pathname}`;
  try {
    if (olderFlujos.has(me) && url.pathname.startsWith('/api/fleet/introductions/')) return Response.json({ error: 'no such route' }, { status: 404 });
    const answer = await ownRoute(key, me, principal, body);
    if (lostAnswers.has(key)) throw FleetError.of('PEER_TIMEOUT', 'The answer did not come back in time.');
    return answer;
  } catch (error) {
    return problemAnswer(error);
  }
}

/** One of the routes on the machine `me` that introductions use. */
async function ownRoute(key: string, me: string, principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<Response> {
  switch (key) {
    case 'GET /v1/models': return Response.json({ machine: me, from: principal?.peerId });
    case 'POST /api/fleet/introductions/invite': return Response.json(await offerIntroductionInvite(principal, body));
    case 'POST /api/fleet/introductions/accept': return Response.json(await acceptIntroduction(principal, body));
    case 'POST /api/fleet/introductions/forget': return Response.json(await forgetIntroduced(principal, body));
    case 'POST /api/fleet/reach/card': return Response.json(await acceptPeerCard(principal, body));
    case 'PATCH /api/fleet/this': {
      const renamed = await renameThisMachine(String(body.name));
      await announceOwnName(renamed.card.name, principal);
      await sendAddressNotices();
      return Response.json({ ...renamed, fingerprint: 'test' });
    }
    default: return Response.json({ error: 'no such route' }, { status: 404 });
  }
}

const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const origin = new URL(request.url).origin;
  if (origin === LOOPBACK) return ownRoutes(request);
  reached.push(origin);
  const target = byOrigin.get(origin);
  if (!target || offline.has(origin)) notFound(origin);
  const response = await target.run(() => protocolRoute(request));
  const hold = pairHold;
  if (hold?.origin === origin && new URL(request.url).pathname === PAIR_PATH) {
    pairHold = undefined;
    hold.stored();
    await hold.until;
  }
  return response;
}) as typeof fetch;

async function member(name: string): Promise<Member> {
  made += 1;
  const machine = await makeMachine(`${name}${made}`);
  const address = `https://${name}-${made}.fleet.test`;
  byOrigin.set(address, machine);
  return { machine, id: (await machine.run(getThisMachine)).card.machineId, address };
}

/** `joiner` links with `holder` through an invite `holder` made, the way a person pastes one. */
async function pair(holder: Member, joiner: Member): Promise<void> {
  const invite = await holder.machine.run(() => createInvite({ address: holder.address }));
  await joiner.machine.run(() => linkWithInvite({ invite: invite.inviteLink }));
}

/** A FLUJO (`hub`) linked with every one of `members`, which allow it everything. */
async function fleet(count: number): Promise<{ hub: Member; members: Member[] }> {
  const hub = await member('hub');
  const members = await Promise.all(Array.from({ length: count }, (_, index) => member(String.fromCharCode(120 + index))));
  for (const one of members) await pair(one, hub);
  return { hub, members };
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof FleetError) return error.problem.code;
    throw error;
  }
  return 'OK';
}

const sorted = (scopes: readonly FleetScope[] | undefined) => [...(scopes ?? [])].sort();
const introductionCalls = () => calls.filter(call => call.path.includes('/introductions/'));
const introducer = (hub: Member, name: string): FleetIntroducer => ({ machineId: hub.id, name, at: new Date().toISOString() });

/** A machine Fleet made, at `url` (for the parts of a sweep that look at made machines). */
const managedAt = (url: string): NonNullable<FleetLinkRecord['managed']> => ({
  provider: 'docker', accountId: 'local', providerMachineId: 'container-1', resources: {}, size: { cpus: 1, memoryGb: 2, diskGb: 10 }, power: 'always-on', idleMinutes: 30,
  url, image: 'flujo', createdAt: new Date().toISOString(),
});

/** What the link store looks like once a removed link is past the 30 days it is kept. */
async function dropLinkRecord(machineId: string): Promise<void> {
  await mutateLinks(links => ({ links: links.filter(link => link.machineId !== machineId), result: null }));
}

beforeAll(() => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setNoticeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
});

afterAll(async () => {
  setFleetTransportForTests(undefined);
  setPairingTransportForTests(undefined);
  setNoticeTransportForTests(undefined);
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
  olderFlujos.clear();
  lostAnswers.clear();
  pairHold = undefined;
  calls.length = 0;
  reached.length = 0;
  for (const machine of byOrigin.values()) machine.run(() => forgetRouteChecks());
});

it('open Fleet pages hear of a new name, new rights and the switch for introductions', async () => {
  const { hub, members: [x] } = await fleet(1);
  const told = jest.fn();
  const stop = followWorkspaceChanges(told);
  const edits: Record<string, () => Promise<unknown>> = {
    'a connected machine': () => updateLink(x.id, link => ({ ...link, localName: 'Studio', scopesGranted: ['read'] })),
    'this machine': async () => announceOwnName((await renameThisMachine('Main PC')).card.name, null),
    'the switch': () => changeIntroductionSettings({ enabled: false }),
  };
  for (const [what, change] of Object.entries(edits)) {
    told.mockClear();
    await hub.machine.run(change);
    expect([what, told.mock.calls]).toEqual([what, [['fleet']]]);
  }
  stop();
});

describe('introductions', () => {
  it('links two machines the hub may change directly, marked with the hub, with the introduced rights each way', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await x.machine.run(() => updateLink(hub.id, link => ({ ...link, localName: 'Main PC' })));

    await hub.machine.run(() => sweepIntroductions());

    const onX = await x.machine.run(() => getLink(y.id));
    const onY = await y.machine.run(() => getLink(x.id));
    expect(onX?.introducedBy).toMatchObject({ machineId: hub.id, name: 'Main PC' });
    expect(onY?.introducedBy).toMatchObject({ machineId: hub.id });
    for (const link of [onX, onY]) {
      expect(sorted(link?.scopesGranted)).toEqual(sorted(FLEET_INTRODUCED_SCOPES));
      expect(sorted(link?.scopesHeld)).toEqual(sorted(FLEET_INTRODUCED_SCOPES));
    }
    expect(await y.machine.run(() => fleetJson(x.id, '/v1/models'))).toEqual({ machine: x.id, from: y.id });
    expect(await x.machine.run(() => fleetJson(y.id, '/v1/models'))).toEqual({ machine: y.id, from: x.id });
    expect(hub.machine.run(() => recentFleetEvents()).some(event => event.kind === 'machine.introduced')).toBe(true);
    expect((await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toMatchObject({ state: 'introduced' });

    calls.length = 0;
    await hub.machine.run(() => sweepIntroductions());
    expect(calls.filter(call => call.path.includes('/introductions/'))).toEqual([]);
  });

  it('never lets an introduced link do more than the hub may do on that machine', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    const narrow: FleetScope[] = ['read', 'chat', 'manage'];
    await x.machine.run(() => updateLink(hub.id, link => ({ ...link, scopesGranted: narrow })));
    await hub.machine.run(() => updateLink(x.id, link => ({ ...link, scopesHeld: narrow })));

    await hub.machine.run(() => sweepIntroductions());

    expect(sorted((await x.machine.run(() => getLink(y.id)))?.scopesGranted)).toEqual(['chat', 'read']);
    expect(sorted((await y.machine.run(() => getLink(x.id)))?.scopesHeld)).toEqual(['chat', 'read']);
    expect(sorted((await y.machine.run(() => getLink(x.id)))?.scopesGranted)).toEqual(sorted(FLEET_INTRODUCED_SCOPES));
  });

  it('introduces every pair of a larger fleet in one sweep', async () => {
    const { hub, members } = await fleet(3);
    await hub.machine.run(() => sweepIntroductions());
    for (const one of members) {
      for (const other of members.filter(entry => entry !== one)) {
        expect((await one.machine.run(() => getLink(other.id)))?.introducedBy?.machineId).toBe(hub.id);
      }
    }
  });

  it('only takes introductions from a linked FLUJO that may change settings here', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    expect(await codeOf(x.machine.run(() => offerIntroductionInvite(null, { forMachineId: y.id })))).toBe('SCOPE_DENIED');
    expect(await codeOf(x.machine.run(() => offerIntroductionInvite({ peerId: hub.id, scopes: ['read', 'chat'] }, { forMachineId: y.id })))).toBe('SCOPE_DENIED');
    expect(await codeOf(x.machine.run(() => acceptIntroduction({ peerId: hub.id, scopes: ['operate'] }, { invite: 'x' })))).toBe('SCOPE_DENIED');
    expect(await codeOf(x.machine.run(() => offerIntroductionInvite({ peerId: hub.id, scopes: ['manage'] }, { forMachineId: x.id })))).toBe('INVALID_REQUEST');

    await x.machine.run(() => updateLink(hub.id, link => ({ ...link, scopesGranted: ['read'] })));
    expect(await codeOf(hub.machine.run(() => fleetJson(x.id, INTRODUCTION_INVITE_PATH, {
      method: 'POST', body: JSON.stringify({ forMachineId: y.id }), headers: { 'content-type': 'application/json' },
    })))).toBe('SCOPE_DENIED');
    await hub.machine.run(() => sweepIntroductions());
    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    expect((await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toMatchObject({ state: 'waiting', problem: { code: 'SCOPE_DENIED' } });
  });

  it('refuses an introduction invite used by any machine but the one it was made for', async () => {
    const { hub, members: [x, y, z] } = await fleet(3);
    const offer = await hub.machine.run(() => fleetJson<FleetIntroductionAnswer>(x.id, INTRODUCTION_INVITE_PATH, {
      method: 'POST', body: JSON.stringify({ forMachineId: y.id }), headers: { 'content-type': 'application/json' },
    }));
    expect(offer.outcome).toBe('invite');
    const { code } = parseInviteLink(offer.invite!);
    const invite = buildFleetInviteLink({ address: x.address, machineId: x.id, code });
    expect(await codeOf(z.machine.run(() => linkWithInvite({ invite })))).toBe('INVITE_INVALID');
    expect(await x.machine.run(() => getLink(z.id))).toBeNull();
  });

  it('declines while introductions are switched off there, and asks again only much later', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await x.machine.run(() => changeIntroductionSettings({ enabled: false }));
    await y.machine.run(() => changeIntroductionSettings({ enabled: false }));
    const before = Date.now();

    await hub.machine.run(() => sweepIntroductions());

    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    const waiting = (await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)];
    expect(waiting).toMatchObject({ state: 'waiting', problem: { code: 'PEER_REFUSED' } });
    expect(Date.parse(waiting.nextAt ?? '')).toBeGreaterThan(before + 5 * 60 * 60_000);
    expect(await codeOf(x.machine.run(() => changeIntroductionSettings({ enabled: 'yes' })))).toBe('INVALID_REQUEST');
  });

  it('never links again two machines whose hand-made link the person removed', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await pair(y, x);
    await x.machine.run(() => unlink(y.id));

    await hub.machine.run(() => sweepIntroductions());

    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    expect(await y.machine.run(() => getLink(x.id))).toBeNull();
    expect((await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toMatchObject({ state: 'waiting' });
  });

  it('keeps an introduced link the person removed by hand removed, also for another FLUJO that could introduce them', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await hub.machine.run(() => sweepIntroductions());
    await x.machine.run(() => unlink(y.id));
    expect((await x.machine.run(() => getLink(y.id, { includeRevoked: true })))?.introducedBy).toBeUndefined();

    const other = await member('other');
    await pair(x, other);
    await pair(y, other);
    await other.machine.run(() => sweepIntroductions());

    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    expect(await y.machine.run(() => getLink(x.id))).toBeNull();
    expect((await other.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toMatchObject({ state: 'waiting', problem: { code: 'PEER_REFUSED' } });
  });

  it('settles a pair that is already linked without a new link', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await pair(x, y);
    await hub.machine.run(() => sweepIntroductions());
    expect((await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toMatchObject({ state: 'already' });
    expect((await x.machine.run(() => getLink(y.id)))?.introducedBy).toBeUndefined();
  });

  it('has the machines it introduced forget a machine the person removed on the hub, once they are back', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await hub.machine.run(() => sweepIntroductions());
    offline.add(x.address);

    await hub.machine.run(() => unlink(y.id));
    await hub.machine.run(() => sweepIntroductions());
    expect(await x.machine.run(() => getLink(y.id))).not.toBeNull();
    expect((await hub.machine.run(readIntroductions)).forget[y.id]).toMatchObject({ tell: [x.id], failures: 1 });

    offline.delete(x.address);
    await hub.machine.run(() => sweepIntroductions(Date.now() + 2 * 60_000));
    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    expect((await hub.machine.run(readIntroductions)).forget[y.id]).toBeUndefined();
  });

  it('forgets only a link the calling FLUJO introduced', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await pair(x, y);
    expect(await x.machine.run(() => forgetIntroduced({ peerId: hub.id, scopes: ['manage'] }, { machineId: y.id }))).toEqual({ forgotten: false });
    expect(await x.machine.run(() => getLink(y.id))).not.toBeNull();
  });

  it('has a machine forget a removed one also when the hub never heard back that it introduced the two', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    lostAnswers.add('POST /api/fleet/introductions/accept');
    await hub.machine.run(() => sweepIntroductions());
    lostAnswers.clear();
    expect((await x.machine.run(() => getLink(y.id)))?.introducedBy?.machineId).toBe(hub.id);
    expect((await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toMatchObject({ state: 'waiting', problem: { code: 'PEER_TIMEOUT' } });

    await hub.machine.run(() => unlink(y.id));
    await hub.machine.run(() => sweepIntroductions());

    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    expect((await hub.machine.run(readIntroductions)).forget[y.id]).toBeUndefined();
  });

  it('never calls a deleted machine, and the machines introduced to it forget it', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await hub.machine.run(() => sweepIntroductions());
    offline.add(y.address);
    reached.length = 0;

    await hub.machine.run(() => unlink(y.id, { gone: true }));
    await hub.machine.run(() => sweepIntroductions());

    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    expect(reached.filter(origin => origin === y.address)).toEqual([]);
    expect(recentFleetEvents().filter(event => event.kind === 'machine.unlinked' && event.machineId === y.id).every(event => !event.text.includes('did not hear'))).toBe(true);
    expect((await x.machine.run(readIntroductions)).removed[y.id]).toBeUndefined();
    expect((await hub.machine.run(readIntroductions)).removed[y.id]).toBeUndefined();
  });

  it('gives both machines the same introducer when two FLUJOs introduce them at the same moment', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    const other = await member('other');
    await pair(x, other);
    await pair(y, other);
    const offer = (from: Member, on: Member, forMachineId: string) => from.machine.run(() => fleetJson<FleetIntroductionAnswer>(on.id, INTRODUCTION_INVITE_PATH, {
      method: 'POST', body: JSON.stringify({ forMachineId }), headers: { 'content-type': 'application/json' },
    }));
    const onX = await offer(hub, x, y.id);
    const onY = await offer(other, y, x.id);
    const scopes = [...FLEET_INTRODUCED_SCOPES];
    let release = () => {};
    const storedOnX = new Promise<void>(stored => {
      pairHold = { origin: x.address, stored, until: new Promise<void>(resolve => { release = resolve; }) };
    });

    // Y uses the hub's invite; X stores that link, and before Y hears back, X uses the other FLUJO's invite.
    const late = y.machine.run(() => linkWithInvite({
      invite: buildFleetInviteLink({ address: x.address, machineId: x.id, code: parseInviteLink(onX.invite!).code }), scopes, introducedBy: introducer(hub, 'Hub'),
    }));
    await storedOnX;
    await x.machine.run(() => linkWithInvite({
      invite: buildFleetInviteLink({ address: y.address, machineId: y.id, code: parseInviteLink(onY.invite!).code }), scopes, introducedBy: introducer(other, 'Other'),
    }));
    release();
    await late;

    const first = [hub.id, other.id].sort()[0];
    expect((await x.machine.run(() => getLink(y.id)))?.introducedBy?.machineId).toBe(first);
    expect((await y.machine.run(() => getLink(x.id)))?.introducedBy?.machineId).toBe(first);
  });

  it('keeps a removal for good, past the 30 days a removed link is kept, until the person links the two by hand', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await pair(y, x);
    await x.machine.run(() => unlink(y.id));
    expect((await x.machine.run(readIntroductions)).removed[y.id]).toEqual(expect.any(String));
    expect((await y.machine.run(readIntroductions)).removed[x.id]).toEqual(expect.any(String));

    await x.machine.run(() => dropLinkRecord(y.id));
    await y.machine.run(() => dropLinkRecord(x.id));
    await hub.machine.run(() => sweepIntroductions());

    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
    expect(await y.machine.run(() => getLink(x.id))).toBeNull();
    expect((await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toMatchObject({ state: 'waiting', problem: { code: 'PEER_REFUSED' } });

    await pair(y, x);
    expect((await x.machine.run(readIntroductions)).removed[y.id]).toBeUndefined();
    expect((await y.machine.run(readIntroductions)).removed[x.id]).toBeUndefined();
  });

  it('notes for good a removal from before that list existed, the first time an introduction asks', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await pair(y, x);
    await x.machine.run(() => unlink(y.id));
    await x.machine.run(() => changeIntroductions(file => { delete file.removed[y.id]; }));

    expect(await x.machine.run(() => offerIntroductionInvite({ peerId: hub.id, scopes: ['manage'] }, { forMachineId: y.id }))).toEqual({ outcome: 'declined', reason: 'removed' });
    expect((await x.machine.run(readIntroductions)).removed[y.id]).toEqual(expect.any(String));
  });

  it('never closes an invite the person made to make room for an introduction invite', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    const first = await x.machine.run(() => createInvite({ address: x.address }));
    for (let i = 0; i < 8; i += 1) await x.machine.run(() => createInvite({ address: x.address }));
    const offer = await x.machine.run(() => offerIntroductionInvite({ peerId: hub.id, scopes: [...FLEET_SCOPES] }, { forMachineId: y.id }));
    expect(offer.outcome).toBe('invite');
    await x.machine.run(() => createInvite({ address: x.address }));

    const z = await member('z');
    await z.machine.run(() => linkWithInvite({ invite: first.inviteLink }));
    expect(await x.machine.run(() => getLink(z.id))).not.toBeNull();
  });

  it('asks no machine it has not heard from lately, nor one that sleeps', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await hub.machine.run(() => sweepIntroductions(Date.now() + 11 * 60_000));
    expect(introductionCalls()).toEqual([]);
    expect((await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)]).toBeUndefined();

    await hub.machine.run(() => updateLink(x.id, link => ({ ...link, managed: managedAt(x.address) })));
    powerEntry(x.id).state = 'sleeping';
    try {
      await hub.machine.run(() => sweepIntroductions());
      expect(introductionCalls()).toEqual([]);
    } finally {
      powerEntry(x.id).state = undefined;
    }

    await hub.machine.run(() => sweepIntroductions());
    expect((await x.machine.run(() => getLink(y.id)))?.introducedBy?.machineId).toBe(hub.id);
  });

  it('asks an older FLUJO again only hours later, or at once when its version changes', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    olderFlujos.add(x.id);
    olderFlujos.add(y.id);
    const before = Date.now();

    await hub.machine.run(() => sweepIntroductions());
    const waiting = (await hub.machine.run(readIntroductions)).pairs[pairKey(x.id, y.id)];
    expect(waiting).toMatchObject({ state: 'waiting', problem: { code: 'PEER_REFUSED' } });
    expect(Date.parse(waiting.nextAt ?? '')).toBeGreaterThan(before + 5 * 60 * 60_000);
    const leftOut = () => hub.machine.run(async () => [...await leftOutOfIntroductions(await listLinks())]);
    expect([[x.id], [y.id]]).toContainEqual(await leftOut());

    calls.length = 0;
    await hub.machine.run(() => sweepIntroductions(Date.now() + 2 * 60_000));
    expect(introductionCalls()).toEqual([]);

    olderFlujos.clear();
    await hub.machine.run(() => updateLink(x.id, link => ({ ...link, card: { ...link.card, flujoVersion: '99.0.0' } })));
    await hub.machine.run(() => sweepIntroductions());
    expect((await x.machine.run(() => getLink(y.id)))?.introducedBy?.machineId).toBe(hub.id);
    expect(await leftOut()).toEqual([]);
  });

  it('introduces nothing while introductions are switched off on the introducing FLUJO itself', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await hub.machine.run(() => changeIntroductionSettings({ enabled: false }));

    await hub.machine.run(() => sweepIntroductions());

    expect(introductionCalls()).toEqual([]);
    expect(await x.machine.run(() => getLink(y.id))).toBeNull();
  });
});

describe('names (#1946)', () => {
  it('gives a machine the name the person gave it on the hub, and every linked machine hears it', async () => {
    const { hub, members: [x, y] } = await fleet(2);
    await hub.machine.run(() => sweepIntroductions());
    await hub.machine.run(() => updateLink(x.id, link => ({ ...link, localName: 'Build box' })));
    await hub.machine.run(() => noteRenamed(x.id, 'Build box'));

    await hub.machine.run(() => sweepIntroductions());

    expect((await x.machine.run(getThisMachine)).card.name).toBe('Build box');
    expect((await hub.machine.run(() => getLink(x.id)))?.card.name).toBe('Build box');
    expect((await y.machine.run(() => getLink(x.id)))?.card.name).toBe('Build box');
    expect(x.machine.run(() => recentFleetEvents()).some(event => event.machineId === hub.id && event.text.includes('named this FLUJO "Build box"'))).toBe(true);
    const named = recentFleetEvents().filter(event => event.kind === 'machine.named' && event.named?.name === 'Build box');
    expect(named.some(event => event.machineId === hub.id && event.named?.of === 'this')).toBe(true);
    expect(named.some(event => event.machineId === x.id && event.named?.of === 'machine')).toBe(true);
    expect((await hub.machine.run(readIntroductions)).names[x.id]).toMatchObject({ name: 'Build box', told: 'Build box' });
  });

  it('names a machine this FLUJO made once, and keeps a name the person gave it on the machine itself', async () => {
    const { hub, members: [x] } = await fleet(1);
    await hub.machine.run(() => updateLink(x.id, link => ({ ...link, localName: 'Cloud one', managed: managedAt(x.address) })));
    await hub.machine.run(() => sweepIntroductions());
    expect((await x.machine.run(getThisMachine)).card.name).toBe('Cloud one');

    await x.machine.run(() => renameThisMachine('My own name'));
    calls.length = 0;
    await hub.machine.run(() => sweepIntroductions());
    expect((await x.machine.run(getThisMachine)).card.name).toBe('My own name');
    expect(calls.filter(call => call.path === 'PATCH /api/fleet/this')).toEqual([]);
  });

  it('leaves the name of a machine the hub may not change, and asks again once that changes', async () => {
    const { hub, members: [x] } = await fleet(1);
    const before = (await x.machine.run(getThisMachine)).card.name;
    await x.machine.run(() => updateLink(hub.id, link => ({ ...link, scopesGranted: ['read'] })));
    await hub.machine.run(() => updateLink(x.id, link => ({ ...link, localName: 'Renamed', scopesHeld: ['read', 'manage'] })));
    await hub.machine.run(() => noteRenamed(x.id, 'Renamed'));

    await hub.machine.run(() => sweepIntroductions());
    expect((await x.machine.run(getThisMachine)).card.name).toBe(before);
    expect((await hub.machine.run(readIntroductions)).names[x.id]).toMatchObject({ name: 'Renamed', refusedOn: expect.any(String) });

    await x.machine.run(() => updateLink(hub.id, link => ({ ...link, scopesGranted: ['read', 'manage'] })));
    await hub.machine.run(() => updateLink(x.id, link => ({ ...link, scopesHeld: ['manage', 'read', 'chat'] })));
    await hub.machine.run(() => sweepIntroductions());
    expect((await x.machine.run(getThisMachine)).card.name).toBe('Renamed');
  });

  it('does not take the number of a container for its name, because every update gives it another one', async () => {
    const { FLUJO_CONTAINER: before } = process.env;
    const number = jest.spyOn(os, 'hostname').mockReturnValue('3f2a9c01b7de');
    process.env.FLUJO_CONTAINER = '1';
    try {
      const fresh = await makeMachine('contained');
      expect((await fresh.run(getThisMachine)).card.name).toBe('FLUJO in Docker');
      number.mockReturnValue('kitchen');
      expect((await fresh.run(getThisMachine)).card.name).toBe('kitchen');
    } finally {
      number.mockRestore();
      if (before === undefined) delete process.env.FLUJO_CONTAINER; else process.env.FLUJO_CONTAINER = before;
    }
  });

  it('starts a new machine with the name in FLUJO_FLEET_NAME and keeps it', async () => {
    process.env.FLUJO_FLEET_NAME = '  Fly.io 2 ';
    try {
      expect(givenMachineName()).toBe('Fly.io 2');
      const fresh = await makeMachine('named');
      expect((await fresh.run(getThisMachine)).card.name).toBe('Fly.io 2');
      delete process.env.FLUJO_FLEET_NAME;
      expect((await fresh.run(getThisMachine)).card.name).toBe('Fly.io 2');
    } finally {
      delete process.env.FLUJO_FLEET_NAME;
    }
    expect(givenMachineName({ FLUJO_FLEET_NAME: 'two\nlines' })).toBeUndefined();
    expect(givenMachineName({ FLUJO_FLEET_NAME: 'x'.repeat(65) })).toBeUndefined();
    expect(givenMachineName({})).toBeUndefined();
  });

  it('lets a new name travel over the home network, while introductions need an encrypted route', () => {
    expect(carriesSecrets({ method: 'PATCH', path: '/api/fleet/this' })).toBe(false);
    expect(carriesSecrets({ method: 'POST', path: '/api/fleet/introductions/invite' })).toBe(true);
    expect(carriesSecrets({ method: 'POST', path: '/api/fleet/introductions/accept' })).toBe(true);
  });
});
