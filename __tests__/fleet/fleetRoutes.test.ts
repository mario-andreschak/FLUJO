jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { randomBytes } from 'node:crypto';
import {
  acceptManagerNotice, acceptPeerCard, acceptToldAddress, checkSetAddresses, reachCardAnswer, sendAddressNotices, setNoticeTransportForTests,
} from '@/backend/services/fleet/addressNotices';
import { setAdvertisedAddresses, setAdvertisedPower } from '@/backend/services/fleet/advertised';
import { challengedCard, checkChallengeAnswer } from '@/backend/services/fleet/challenge';
import { fleetJson, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { FleetError } from '@/backend/services/fleet/errors';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { createInvite, getLink, linkWithInvite, setPairingTransportForTests, updateLink } from '@/backend/services/fleet/links';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { handleCard, handlePair, handleRpc } from '@/backend/services/fleet/protocol';
import { readReach } from '@/backend/services/fleet/reachStore';
import { inboxWanted } from '@/backend/services/fleet/inbox';
import { carriesSecrets, forgetRouteChecks, receivePath, routeViews } from '@/backend/services/fleet/routes';
import type { FleetRequestInit } from '@/backend/services/fleet/patientFetch';
import { waitUntil } from '../helpers/waitFor';
import { forgetFleetNonces } from '@/backend/services/fleet/signing';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { CARD_PATH, PAIR_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const LOOPBACK = 'http://127.0.0.1:4998';
const ADDRESS = {
  a: 'https://a.fleet.test',
  b: 'https://b.fleet.test',
  c: 'https://c.fleet.test',
  bFast: 'https://b-fast.fleet.test',
  bSlow: 'https://b-slow.fleet.test',
  bMoved: 'https://b-moved.fleet.test',
  bProvider: 'https://b-provider.fleet.test',
  bLan: 'http://192.168.50.7:4210',
  bLanEncrypted: 'https://192.168.50.7:4210',
  bInside: 'http://172.17.0.2:4210',
  bInsideEncrypted: 'https://172.17.0.2:4210',
  wrong: 'https://wrong.fleet.test',
};

let a: TestMachine, b: TestMachine, c: TestMachine;
let ids: Record<'a' | 'b' | 'c', string>;
const byOrigin = new Map<string, TestMachine>();
const offline = new Set<string>();
const slow = new Map<string, number>();
const checks = new Map<string, number>();
const rpcs: string[] = [];
const TEAM_ANSWERS: Record<string, object> = {
  known: { error: 'Bo builds.', code: 'team-member-has-work', values: { member: 'Bo' } },
  newer: { error: 'Later.', code: 'from-a-newer-flujo' },
};
/** The machines a copy with keys arrived at. */
const received: string[] = [];
const notices: Array<{ from: string; to: string; path: string }> = [];
let refuseNoticesOn: string | null = null;

function notFound(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${origin}`), { code: 'ENOTFOUND' }) });
}

function otherKey(): never {
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('certificate signature failure'), { code: 'CERT_SIGNATURE_FAILURE' }) });
}

// eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the stand-in network's latency for a slow address is what route ordering is measured against, not a guess at when FLUJO is done
const latency = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function protocolRoute(request: Request): Promise<Response> {
  const url = new URL(request.url);
  switch (url.pathname) {
    case CARD_PATH:
      if (url.searchParams.has('challenge')) checks.set(url.origin, (checks.get(url.origin) ?? 0) + 1);
      return handleCard(request);
    case PAIR_PATH: return handlePair(request);
    case RPC_PATH:
      rpcs.push(url.origin);
      return handleRpc(request);
    default: return new Response('<html>not FLUJO</html>', { status: 404 });
  }
}

function problemAnswer(error: unknown): Response {
  const problem = error instanceof FleetError ? error.problem : { code: 'INTERNAL', message: String(error), at: new Date().toISOString() };
  return Response.json({ error: problem.message, problem }, { status: error instanceof FleetError ? 400 : 500 });
}

/** This FLUJO's own routes, reached over loopback by the dispatcher of whichever machine runs the call. */
async function ownRoutes(incoming: Request): Promise<Response> {
  const url = new URL(incoming.url);
  const headers = new Headers(incoming.headers);
  headers.set('host', url.host);
  const body = incoming.method === 'GET' || incoming.method === 'HEAD' ? undefined : await incoming.text();
  const request = new Request(incoming.url, { method: incoming.method, headers, body });
  if (url.pathname === CARD_PATH) return handleCard(request);
  const me = (await getThisMachine()).card.machineId;
  const principal = await readFleetPrincipal(request);
  try {
    if (url.pathname.startsWith('/api/ultrateam/')) return Response.json(TEAM_ANSWERS[url.pathname.split('/')[3]], { status: 409 });
    if (url.pathname === '/v1/models') return Response.json({ machine: me, from: principal?.peerId });
    if (url.pathname === '/api/fleet/receive') {
      received.push(me);
      return Response.json({ stored: true });
    }
    if (url.pathname === '/api/fleet/reach/card' && request.method === 'GET') return Response.json(await reachCardAnswer(url.searchParams.get('machineId')));
    if (url.pathname === '/api/fleet/reach/card') {
      notices.push({ from: principal?.peerId ?? '', to: me, path: url.pathname });
      if (refuseNoticesOn === me) return Response.json({ error: 'no such route' }, { status: 404 });
      return Response.json(await acceptPeerCard(principal, JSON.parse(body ?? '{}') as Record<string, unknown>));
    }
    if (url.pathname === '/api/fleet/reach/address') {
      notices.push({ from: principal?.peerId ?? '', to: me, path: url.pathname });
      return Response.json(await acceptManagerNotice(principal, JSON.parse(body ?? '{}') as Record<string, unknown>));
    }
  } catch (error) {
    return problemAnswer(error);
  }
  return Response.json({ error: 'no such route' }, { status: 404 });
}

const route = (async (input: string | URL | Request, init?: FleetRequestInit) => {
  const request = requestOf(input as string, init);
  const origin = new URL(request.url).origin;
  if (origin === LOOPBACK) return ownRoutes(request);
  const target = byOrigin.get(origin);
  if (!target || offline.has(origin)) notFound(origin);
  if (origin === ADDRESS.bLanEncrypted && init?.peerKey !== (await target.run(getThisMachine)).card.publicKey) otherKey();
  const delay = slow.get(origin);
  if (delay) await latency(delay);
  return target.run(() => protocolRoute(request));
}) as typeof fetch;

async function pair(holder: TestMachine, joiner: TestMachine, address: string): Promise<void> {
  const invite = await holder.run(() => createInvite({ address }));
  await joiner.run(() => linkWithInvite({ invite: invite.inviteLink }));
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

function reset(): void {
  checks.clear();
  rpcs.length = 0;
  received.length = 0;
  notices.length = 0;
  offline.clear();
  slow.clear();
  for (const machine of [a, b, c]) machine.run(() => forgetRouteChecks());
}

function clockAheadByAnHour(): { setRight: () => void; pass: (minutes: number) => void; restore: () => void } {
  let aheadMs = 60 * 60_000;
  let passedMs = 0;
  const [realNow, realPassed] = [Date.now.bind(Date), performance.now.bind(performance)];
  const spies = [
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + aheadMs + passedMs),
    jest.spyOn(performance, 'now').mockImplementation(() => realPassed() + passedMs),
  ];
  return {
    setRight: () => { aheadMs = 0; },
    pass: (minutes) => { passedMs += minutes * 60_000; },
    restore: () => { for (const spy of spies) spy.mockRestore(); },
  };
}

/** Points the link `on` keeps for `to` at exactly these addresses. */
async function addresses(on: TestMachine, to: string, first: string | undefined, learned: string[] = []): Promise<void> {
  await on.run(() => updateLink(to, link => ({ ...link, address: first, learnedAddresses: learned, card: { ...link.card, addresses: [], encryptedAddresses: undefined } })));
}

/** As `on` knows `to` once its card says it answers encrypted on the home network. */
async function encryptedAtHome(on: TestMachine, to: string, cardFrom?: string): Promise<void> {
  await on.run(() => updateLink(to, link => ({
    ...link, address: ADDRESS.bLan, learnedAddresses: [], card: { ...link.card, issuedAt: cardFrom ?? link.card.issuedAt, addresses: [ADDRESS.bLan], encryptedAddresses: [ADDRESS.bLanEncrypted] },
  })));
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  [a, b, c] = await Promise.all([makeMachine('a'), makeMachine('b'), makeMachine('c')]);
  for (const [origin, machine] of [
    [ADDRESS.a, a], [ADDRESS.b, b], [ADDRESS.c, c], [ADDRESS.bFast, b], [ADDRESS.bSlow, b], [ADDRESS.bMoved, b],
    [ADDRESS.bProvider, b], [ADDRESS.bLan, b], [ADDRESS.bLanEncrypted, b], [ADDRESS.wrong, c],
  ] as const) byOrigin.set(origin, machine);
  ids = {
    a: (await a.run(getThisMachine)).card.machineId,
    b: (await b.run(getThisMachine)).card.machineId,
    c: (await c.run(getThisMachine)).card.machineId,
  };
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setNoticeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
  await pair(b, a, ADDRESS.b);
  await pair(c, a, ADDRESS.c);
  await pair(b, c, ADDRESS.b);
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
  reset();
});

describe('address check', () => {
  it('signs the nonce and the address the caller used with the machine key', async () => {
    const nonce = randomBytes(18).toString('base64url');
    const answer = await b.run(() => challengedCard(new URL(`${ADDRESS.b}${CARD_PATH}?challenge=${nonce}&address=${encodeURIComponent(ADDRESS.b)}`)));
    const expected = { machineId: ids.b, publicKey: answer.card.publicKey };
    expect(answer.challenge).toMatchObject({ nonce, address: ADDRESS.b });
    expect(checkChallengeAnswer(answer, expected, nonce, ADDRESS.b)).toMatchObject({ ok: true });
    expect(checkChallengeAnswer(answer, expected, nonce, ADDRESS.bFast)).toMatchObject({ ok: false, reason: 'no-proof' });
    expect(checkChallengeAnswer(answer, expected, randomBytes(18).toString('base64url'), ADDRESS.b)).toMatchObject({ ok: false, reason: 'no-proof' });
    const other = await c.run(getThisMachine);
    expect(checkChallengeAnswer(answer, { machineId: ids.c, publicKey: other.card.publicKey }, nonce, ADDRESS.b)).toMatchObject({ ok: false, reason: 'other-machine' });
    expect(checkChallengeAnswer({ error: 'nope' }, expected, nonce, ADDRESS.b)).toMatchObject({ ok: false, reason: 'not-a-card' });
  });

  it('answers the plain card when the challenge or the address is not usable', async () => {
    const short = await b.run(() => challengedCard(new URL(`${ADDRESS.b}${CARD_PATH}?challenge=short&address=${encodeURIComponent(ADDRESS.b)}`)));
    expect(short.challenge).toBeUndefined();
    const plainHttp = await b.run(() => challengedCard(new URL(`${ADDRESS.b}${CARD_PATH}?challenge=${'x'.repeat(20)}&address=${encodeURIComponent('http://example.com')}`)));
    expect(plainHttp.challenge).toBeUndefined();
    const lan = await b.run(() => challengedCard(new URL(`${ADDRESS.bLan}${CARD_PATH}?challenge=${'x'.repeat(20)}&address=${encodeURIComponent(ADDRESS.bLan)}`)));
    expect(lan.challenge?.address).toBe(ADDRESS.bLan);
  });
});

describe('route choice', () => {
  it('checks an address once before the first signed call and reuses it', async () => {
    await addresses(a, ids.b, ADDRESS.b);
    for (let call = 0; call < 3; call += 1) {
      expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b, from: ids.a });
    }
    expect(checks.get(ADDRESS.b)).toBe(1);
    expect(rpcs).toEqual([ADDRESS.b, ADDRESS.b, ADDRESS.b]);
    const link = await a.run(() => getLink(ids.b));
    expect(a.run(() => routeViews(link!))[0]).toMatchObject({
      address: ADDRESS.b, state: 'verified', kind: 'public', checkedAt: expect.any(String), answeredAt: expect.any(String),
    });
  });

  it('keeps the reason a linked computer names, and leaves out one this FLUJO does not know', async () => {
    const problemOf = async (team: string) => (await a.run(() => fleetJson(ids.b, `/api/ultrateam/${team}`)).catch((error: FleetError) => error) as FleetError).problem;
    expect(await problemOf('known')).toMatchObject({ code: 'PEER_REFUSED', detail: '409: Bo builds.', refusal: { code: 'team-member-has-work', values: { member: 'Bo' } } });
    expect(await problemOf('newer')).toMatchObject({ code: 'PEER_REFUSED', detail: '409: Later.' });
    expect(await problemOf('newer')).not.toHaveProperty('refusal');
  });

  it('skips an address where another machine answers and says ROUTE_MISMATCH', async () => {
    await addresses(a, ids.b, ADDRESS.wrong, [ADDRESS.b]);
    expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b });
    expect(rpcs).toEqual([ADDRESS.b]);
    const mismatch = a.run(() => recentFleetEvents()).find(event => event.problem?.code === 'ROUTE_MISMATCH' && event.machineId === ids.b);
    expect(mismatch?.problem?.detail).toContain(ids.c);
    await a.run(() => fleetJson(ids.b, '/v1/models'));
    expect(checks.get(ADDRESS.wrong)).toBe(1);
    const link = await a.run(() => getLink(ids.b));
    const views = a.run(() => routeViews(link!));
    expect(views.find(view => view.address === ADDRESS.wrong)).toMatchObject({ state: 'mismatch', checkedAt: expect.any(String) });
    expect(views.find(view => view.address === ADDRESS.wrong)).not.toHaveProperty('answeredAt');
    expect(views.find(view => view.address === ADDRESS.b)).toMatchObject({ answeredAt: expect.any(String) });
  });

  it('checks a skipped address again after ten minutes, also when the computer\'s clock was an hour ahead', async () => {
    await addresses(a, ids.b, ADDRESS.wrong);
    offline.add(ADDRESS.c);
    const clock = clockAheadByAnHour();
    const call = () => codeOf(a.run(() => fleetJson(ids.b, '/v1/models')));
    try {
      expect(await call()).toBe('PEER_UNREACHABLE');
      clock.setRight();
      clock.pass(9);
      await call();
      expect(checks.get(ADDRESS.wrong)).toBe(1);
      clock.pass(2);
      await call();
      expect(checks.get(ADDRESS.wrong)).toBe(2);
    } finally {
      clock.restore();
    }
  });

  it('uses the fastest checked address first and falls back to the next one', async () => {
    slow.set(ADDRESS.bSlow, 150);
    await addresses(a, ids.b, ADDRESS.bSlow, [ADDRESS.bFast]);
    await a.run(() => fleetJson(ids.b, '/v1/models'));
    expect(rpcs).toEqual([ADDRESS.bFast]);
    const slowChecked = async () => {
      const link = await a.run(() => getLink(ids.b));
      return a.run(() => routeViews(link!)).some(view => view.address === ADDRESS.bSlow && view.state === 'verified');
    };
    await waitUntil(slowChecked, { waitingFor: 'the slow address to be checked', timeoutMs: 5_000 });
    await a.run(() => fleetJson(ids.b, '/v1/models'));
    expect(rpcs).toEqual([ADDRESS.bFast, ADDRESS.bFast]);
    expect(checks.get(ADDRESS.bSlow)).toBe(1);
    offline.add(ADDRESS.bFast);
    expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b });
    expect(rpcs.at(-1)).toBe(ADDRESS.bSlow);
  });

  it('keeps keys and logins off the home network while the other machine only takes plain calls there', async () => {
    await addresses(a, ids.b, ADDRESS.bLan);
    expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b });
    expect(rpcs).toEqual([ADDRESS.bLan]);
    offline.add(ADDRESS.b);
    const refused = await a.run(() => fleetJson(ids.b, '/api/fleet/receive', { method: 'POST', body: '{}', timeoutMs: 3000 })).catch((caught: unknown) => caught);
    expect(rpcs.filter(origin => origin === ADDRESS.bLan)).toHaveLength(1);
    expect((refused as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', message: expect.stringContaining('only travel over an encrypted route') });
    expect((refused as FleetError).problem.action).toContain('Tailscale on both of them (in the same tailnet), or a Cloudflare tunnel');
    expect(carriesSecrets({ method: 'POST', path: '/api/fleet/receive' })).toBe(true);
    expect(carriesSecrets({ method: 'POST', path: receivePath(true) })).toBe(true);
    expect(carriesSecrets({ method: 'GET', path: '/api/env' })).toBe(true);
    expect(carriesSecrets({ method: 'GET', path: '/some/ui/page' })).toBe(true);
    expect(carriesSecrets({ method: 'POST', path: '/v1/chat/completions' })).toBe(false);
  });

  it('sends keys, logins and everything else encrypted over the home network, and nothing plain any more', async () => {
    await encryptedAtHome(a, ids.b);
    offline.add(ADDRESS.b).add(ADDRESS.c);
    expect(await a.run(() => fleetJson(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 }))).toEqual({ stored: true });
    expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b });
    offline.add(ADDRESS.bLanEncrypted);
    expect(await codeOf(a.run(() => fleetJson(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 })))).toBe('PEER_UNREACHABLE');
    expect(rpcs).toEqual([ADDRESS.bLanEncrypted, ADDRESS.bLanEncrypted]);
  });

  it.each([
    ['the invite named', ADDRESS.bLan, []],
    ['another FLUJO told it', undefined, [ADDRESS.bLan]],
  ])('keeps reaching a machine behind a passed-on port, now encrypted, at the address %s, which is not on its card', async (_from, invited, learned) => {
    await encryptedAtHome(a, ids.b);
    await a.run(() => updateLink(ids.b, link => ({
      ...link, address: invited, learnedAddresses: learned, card: { ...link.card, addresses: [ADDRESS.bInside], encryptedAddresses: [ADDRESS.bInsideEncrypted] },
    })));
    offline.add(ADDRESS.b).add(ADDRESS.c);
    expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b });
    expect(await a.run(() => fleetJson(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 }))).toEqual({ stored: true });
    expect(rpcs).toEqual([ADDRESS.bLanEncrypted, ADDRESS.bLanEncrypted]);
    byOrigin.set(ADDRESS.bLanEncrypted, c);
    try {
      forgetRouteChecks();
      expect(await codeOf(a.run(() => fleetJson(ids.b, '/v1/models', { timeoutMs: 3000 })))).toBe('PEER_UNREACHABLE');
      expect(rpcs).toHaveLength(2);
      expect((await a.run(() => getLink(ids.b)))?.learnedAddresses).toEqual([]);
    } finally {
      byOrigin.set(ADDRESS.bLanEncrypted, b);
    }
  });

  it('treats a machine without the right key at the encrypted home address as another machine and sends it nothing', async () => {
    await encryptedAtHome(a, ids.b);
    offline.add(ADDRESS.b).add(ADDRESS.c);
    byOrigin.set(ADDRESS.bLanEncrypted, c).set(ADDRESS.bLan, c);
    try {
      expect(await codeOf(a.run(() => fleetJson(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 })))).toBe('PEER_UNREACHABLE');
      expect(await codeOf(a.run(() => fleetJson(ids.b, '/v1/models', { timeoutMs: 3000 })))).toBe('PEER_UNREACHABLE');
      expect(rpcs).toEqual([]);
      const link = await a.run(() => getLink(ids.b));
      const views = a.run(() => routeViews(link!));
      expect(views).toEqual([expect.objectContaining({ address: ADDRESS.bLanEncrypted, state: 'mismatch', problem: expect.objectContaining({ code: 'ROUTE_MISMATCH' }) })]);
    } finally {
      byOrigin.set(ADDRESS.bLanEncrypted, b).set(ADDRESS.bLan, b);
    }
  });

  it('finds a machine again that went back to a version without encryption, without sending it keys', async () => {
    await encryptedAtHome(a, ids.b, new Date(0).toISOString());
    offline.add(ADDRESS.b).add(ADDRESS.c).add(ADDRESS.bLanEncrypted);
    const send = () => codeOf(a.run(() => fleetJson(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 })));
    expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b });
    expect(rpcs.at(-1)).toBe(ADDRESS.bLan);
    expect(await send()).toBe('PEER_UNREACHABLE');
    expect(received).toEqual([]);
  });

  it('sends a copy without keys or logins over the home network', async () => {
    await addresses(a, ids.b, ADDRESS.bLan);
    expect(receivePath(false)).toBe('/api/fleet/receive?keys=none');
    expect(carriesSecrets({ method: 'POST', path: receivePath(false) })).toBe(false);
    expect(carriesSecrets({ method: 'POST', path: receivePath(true, true) })).toBe(true);
    expect(carriesSecrets({ method: 'POST', path: receivePath(false, true) })).toBe(false);
    expect(await a.run(() => fleetJson(ids.b, receivePath(false), { method: 'POST', body: '{}', timeoutMs: 3000 }))).toEqual({ stored: true });
    expect(rpcs).toEqual([ADDRESS.bLan]);
  });

  it('asks the other linked machines where a machine went when no known address answers', async () => {
    await addresses(a, ids.b, ADDRESS.b);
    await addresses(c, ids.b, ADDRESS.b, [ADDRESS.bMoved]);
    offline.add(ADDRESS.b);
    expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, '/v1/models'))).toMatchObject({ machine: ids.b });
    expect(rpcs.at(-1)).toBe(ADDRESS.bMoved);
    expect((await a.run(() => getLink(ids.b)))?.learnedAddresses).toEqual([ADDRESS.bMoved]);
  });
});

describe('telling linked machines about new addresses', () => {
  it('sends the new signed card once to every linked machine, which keeps it', async () => {
    await addresses(b, ids.a, ADDRESS.a);
    await addresses(b, ids.c, ADDRESS.c);
    await addresses(a, ids.b, ADDRESS.b);
    const tunnel = 'https://b-tunnel.trycloudflare.com';
    b.run(() => setAdvertisedAddresses('cloudflare', [tunnel]));
    try {
      await b.run(() => sendAddressNotices());
      expect(notices.filter(entry => entry.from === ids.b).map(entry => entry.to).sort()).toEqual([ids.a, ids.c].sort());
      expect((await a.run(() => getLink(ids.b)))?.card.addresses).toContain(tunnel);
      expect((await c.run(() => getLink(ids.b)))?.card.addresses).toContain(tunnel);
      notices.length = 0;
      await b.run(() => sendAddressNotices());
      expect(notices).toEqual([]);
      const delivered = (await b.run(readReach)).delivered ?? {};
      expect(Object.keys(delivered).sort()).toEqual([ids.a, ids.c].sort());
    } finally {
      b.run(() => setAdvertisedAddresses('cloudflare', []));
    }
  });

  it('moves machines that are already linked over to encrypted home-network calls, without a new invite', async () => {
    await addresses(b, ids.a, ADDRESS.a);
    await addresses(b, ids.c, ADDRESS.c);
    await addresses(a, ids.b, ADDRESS.bLan);
    b.run(() => setAdvertisedAddresses('network', [ADDRESS.bLan]));
    try {
      const card = (await b.run(getThisMachine)).card;
      expect(card).toMatchObject({ addresses: [ADDRESS.bLan], encryptedAddresses: [ADDRESS.bLanEncrypted] });
      await b.run(() => sendAddressNotices());
      expect(await a.run(() => fleetJson(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 }))).toEqual({ stored: true });
      expect(rpcs.at(-1)).toBe(ADDRESS.bLanEncrypted);
    } finally {
      b.run(() => setAdvertisedAddresses('network', []));
    }
  });

  it('offers an address that was set as http:// encrypted when the machine answers that way there, and keys travel then', async () => {
    await addresses(b, ids.a, ADDRESS.a);
    await addresses(b, ids.c, ADDRESS.c);
    await addresses(a, ids.b, ADDRESS.bLan);
    process.env.FLUJO_FLEET_PUBLIC_URL = ADDRESS.bLan;
    try {
      offline.add(ADDRESS.bLanEncrypted);
      await b.run(() => checkSetAddresses());
      expect((await b.run(getThisMachine)).card).toMatchObject({ addresses: [ADDRESS.bLan], encryptedAddresses: [] });

      offline.delete(ADDRESS.bLanEncrypted);
      await b.run(() => checkSetAddresses());
      expect((await b.run(getThisMachine)).card).toMatchObject({ addresses: [ADDRESS.bLan], encryptedAddresses: [ADDRESS.bLanEncrypted] });
      await b.run(() => sendAddressNotices());
      expect(await a.run(() => fleetJson(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 }))).toEqual({ stored: true });
      expect(rpcs.at(-1)).toBe(ADDRESS.bLanEncrypted);

      const encryptedNow = async () => (await b.run(getThisMachine)).card.encryptedAddresses;
      offline.add(ADDRESS.bLanEncrypted);
      for (const expected of [[ADDRESS.bLanEncrypted], [ADDRESS.bLanEncrypted], []]) {
        await b.run(() => checkSetAddresses());
        expect(await encryptedNow()).toEqual(expected);
      }
    } finally {
      delete process.env.FLUJO_FLEET_PUBLIC_URL;
      await b.run(() => checkSetAddresses());
    }
  });

  it('sends the first call with keys encrypted right after both machines were updated, before any notice arrived', async () => {
    await addresses(a, ids.b, ADDRESS.bLan);
    await a.run(() => updateLink(ids.b, link => ({ ...link, card: { ...link.card, issuedAt: new Date(0).toISOString() } })));
    offline.add(ADDRESS.b).add(ADDRESS.c);
    b.run(() => setAdvertisedAddresses('network', [ADDRESS.bLan]));
    try {
      expect(await a.run(() => fleetJson<{ machine: string }>(ids.b, receivePath(true), { method: 'POST', body: '{}', timeoutMs: 3000 }))).toEqual({ stored: true });
      expect(rpcs).toEqual([ADDRESS.bLanEncrypted]);
    } finally {
      b.run(() => setAdvertisedAddresses('network', []));
    }
  });

  it('takes only the calling machine\'s own card with the linked key', async () => {
    const signedB = await b.run(getThisMachine);
    const signedC = await c.run(getThisMachine);
    expect(await codeOf(a.run(() => acceptPeerCard({ peerId: ids.c, scopes: ['read'] }, signedB as unknown as Record<string, unknown>)))).toBe('SIGNATURE_REJECTED');
    expect(await codeOf(a.run(() => acceptPeerCard(null, signedB as unknown as Record<string, unknown>)))).toBe('SCOPE_DENIED');
    expect(await codeOf(a.run(() => acceptPeerCard({ peerId: ids.b, scopes: ['read'] }, { ...signedB, signature: signedC.signature } as unknown as Record<string, unknown>)))).toBe('SIGNATURE_REJECTED');
    expect(await a.run(() => acceptPeerCard({ peerId: ids.b, scopes: ['read'] }, signedB as unknown as Record<string, unknown>))).toEqual({ updated: expect.any(Boolean) });
  });

  it('names a new address in the home network as it is used: encrypted', async () => {
    await a.run(() => updateLink(ids.b, link => ({ ...link, card: { ...link.card, addresses: [], encryptedAddresses: undefined } })));
    b.run(() => setAdvertisedAddresses('network', [ADDRESS.bLan]));
    try {
      const signed = await b.run(getThisMachine);
      await a.run(() => acceptPeerCard({ peerId: ids.b, scopes: ['read'] }, signed as unknown as Record<string, unknown>));
      expect(a.run(() => recentFleetEvents()).at(-1)!.text).toContain(`can now be reached at ${ADDRESS.bLanEncrypted}`);
    } finally {
      b.run(() => setAdvertisedAddresses('network', []));
    }
  });

  it('tells a machine that was away again after half a minute, also when the computer\'s clock was an hour ahead', async () => {
    await addresses(b, ids.a, ADDRESS.a);
    await addresses(b, ids.c, ADDRESS.c);
    offline.add(ADDRESS.a);
    b.run(() => setAdvertisedAddresses('cloudflare', ['https://b-third.trycloudflare.com']));
    const clock = clockAheadByAnHour();
    const toldA = () => notices.filter(entry => entry.to === ids.a).length;
    try {
      await b.run(() => sendAddressNotices());
      clock.setRight();
      offline.delete(ADDRESS.a);
      await b.run(() => sendAddressNotices());
      expect(toldA()).toBe(0);
      clock.pass(1);
      await b.run(() => sendAddressNotices());
      expect(toldA()).toBe(1);
    } finally {
      clock.restore();
      b.run(() => setAdvertisedAddresses('cloudflare', []));
    }
  });

  it('stops telling a machine that cannot take the notice until the next change', async () => {
    await addresses(b, ids.a, ADDRESS.a);
    await addresses(b, ids.c, ADDRESS.c);
    refuseNoticesOn = ids.a;
    b.run(() => setAdvertisedAddresses('cloudflare', ['https://b-second.trycloudflare.com']));
    try {
      await b.run(() => sendAddressNotices());
      expect(notices.filter(entry => entry.to === ids.a)).toHaveLength(1);
      notices.length = 0;
      await b.run(() => sendAddressNotices());
      expect(notices).toEqual([]);
    } finally {
      refuseNoticesOn = null;
      b.run(() => setAdvertisedAddresses('cloudflare', []));
    }
  });

  it('tells a cloud machine its provider address, which it checks before offering it', async () => {
    await addresses(a, ids.b, ADDRESS.b);
    await a.run(() => updateLink(ids.b, link => ({
      ...link,
      managed: {
        provider: 'modal', accountId: 'acc', providerMachineId: 'sb-1', resources: {}, size: { cpus: 1, memoryGb: 1, diskGb: 1 },
        power: 'always-on', idleMinutes: 30, url: ADDRESS.bProvider, image: 'flujo', createdAt: new Date().toISOString(),
      },
    })));
    try {
      await a.run(() => sendAddressNotices());
      expect(notices.filter(entry => entry.path === '/api/fleet/reach/address')).toEqual([
        { from: ids.a, to: ids.b, path: '/api/fleet/reach/address' }, { from: ids.a, to: ids.b, path: '/api/fleet/reach/address' },
      ]);
      expect((await b.run(getThisMachine)).card.addresses).toContain(ADDRESS.bProvider);
      expect(await codeOf(b.run(() => acceptToldAddress({ peerId: ids.a, scopes: ['operate'] }, { address: ADDRESS.wrong })))).toBe('ROUTE_MISMATCH');
      expect(await codeOf(b.run(() => acceptToldAddress({ peerId: ids.a, scopes: ['read'] }, { address: ADDRESS.bProvider })))).toBe('SCOPE_DENIED');
      expect(await codeOf(b.run(() => acceptToldAddress({ peerId: ids.a, scopes: ['operate'] }, { address: ADDRESS.bLan })))).toBe('INVALID_REQUEST');
    } finally {
      await a.run(() => updateLink(ids.b, link => {
        const { managed: _managed, ...rest } = link;
        return rest;
      }));
    }
  });

  it('tells a cloud machine that it sleeps when idle, so every machine linked with it lets it sleep', async () => {
    await addresses(a, ids.b, ADDRESS.b);
    await addresses(b, ids.c, ADDRESS.c);
    await addresses(c, ids.b, ADDRESS.b);
    await a.run(() => updateLink(ids.b, link => ({
      ...link,
      managed: {
        provider: 'fly', accountId: 'acc', providerMachineId: 'fm-1', resources: {}, size: { cpus: 1, memoryGb: 1, diskGb: 1 },
        power: 'sleep-when-idle', idleMinutes: 20, image: 'flujo', createdAt: new Date().toISOString(),
      },
    })));
    try {
      await a.run(() => sendAddressNotices());
      expect((await b.run(getThisMachine)).card.power).toEqual({ mode: 'sleep-when-idle', idleMinutes: 20 });
      expect((await b.run(readReach)).toldPower).toMatchObject({ mode: 'sleep-when-idle', idleMinutes: 20, by: ids.a });
      await b.run(() => sendAddressNotices());
      const onC = await c.run(() => getLink(ids.b));
      expect(onC?.card.power).toEqual({ mode: 'sleep-when-idle', idleMinutes: 20 });
      const cCard = (await c.run(getThisMachine)).card;
      expect(c.run(() => inboxWanted(onC!, cCard, Date.now() + 21 * 60_000))).toBe(false);
      notices.length = 0;
      await a.run(() => sendAddressNotices());
      expect(notices.filter(entry => entry.path === '/api/fleet/reach/address')).toEqual([]);
      expect(await codeOf(b.run(() => acceptManagerNotice({ peerId: ids.a, scopes: ['operate'] }, { power: { mode: 'nap', idleMinutes: 5 } })))).toBe('INVALID_REQUEST');
      expect(await codeOf(b.run(() => acceptManagerNotice({ peerId: ids.c, scopes: ['read'] }, { power: { mode: 'always-on', idleMinutes: 5 } })))).toBe('SCOPE_DENIED');
      expect(await codeOf(b.run(() => acceptManagerNotice({ peerId: ids.a, scopes: ['operate'] }, {})))).toBe('INVALID_REQUEST');
    } finally {
      await a.run(() => updateLink(ids.b, link => {
        const { managed: _managed, ...rest } = link;
        return rest;
      }));
      b.run(() => setAdvertisedPower(undefined));
    }
  });
});
