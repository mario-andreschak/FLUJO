jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { randomUUID } from 'node:crypto';
import type { FleetLinkRecord } from '@/shared/types/fleet';
import { setAdvertisedAddresses, setAdvertisedPower } from '@/backend/services/fleet/advertised';
import { FleetError } from '@/backend/services/fleet/errors';
import { fleetFetch, fleetJson, fleetReachability, noteLinkProblem, noteLinkSeen, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine, thisMachineId } from '@/backend/services/fleet/identity';
import { answeringCall, hasOpenInbox } from '@/backend/services/fleet/inbox';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { askMachinesThatAreComingBack, connectAgain, createInvite, getLink, linkWithInvite, previewInvite, setPairingTransportForTests, unlink, updateLink } from '@/backend/services/fleet/links';
import type { FleetFetch } from '@/backend/services/fleet/patientFetch';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { handleCard, handleInbox, handlePair, handleReply, handleRpc, handleUnlink } from '@/backend/services/fleet/protocol';
import { reconsiderInboxes, setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { assertRelayToken, withNewRelayToken } from '@/backend/services/fleet/relayTokens';
import { noteAddressFailed } from '@/backend/services/fleet/routes';
import { forgetFleetNonces, signFleetRequest } from '@/backend/services/fleet/signing';
import {
  CARD_PATH, INBOX_PATH, PAIR_PATH, PROBLEM_MARK, PROTOCOL_ANSWER_HEADERS, REPLY_PATH, RPC_PATH, UNDELIVERED_MARK, UNLINK_PATH,
} from '@/backend/services/fleet/wire';
import { goneIfNotHere, goneThing } from '@/backend/services/missing/goneThings';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const LOOPBACK = 'http://127.0.0.1:4999';
const ADDRESS = { b: 'https://b.fleet.test', r: 'https://r.fleet.test', c: 'https://c.fleet.test', s: 'https://s.fleet.test' };
const B_AT_HOME = 'http://192.168.77.2:4210';
const B_AT_HOME_ENCRYPTED = 'https://192.168.77.2:4210';

let a: TestMachine, b: TestMachine, r: TestMachine, c: TestMachine, s: TestMachine;
let ids: Record<'a' | 'b' | 'r' | 'c' | 's', string>;
const offline = new Set<string>();
const hanging = new Set<string>();
let hangingTries = 0;
const byOrigin = new Map<string, TestMachine>();
let releaseSecondPiece: () => void = () => undefined;
/** A call with `?held` tells the test it is running, then waits until the test lets it answer. */
let heldCall: { running(): void; released: Promise<void> } | undefined;
const loopbackCalls: Array<{ path: string; principal: unknown; machine: string }> = [];

function notFound(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${origin}`), { code: 'ENOTFOUND' }) });
}

/**
 * Headers a protocol route answered with that the home-network door and the tunnels would not pass on
 * (`PROTOCOL_ANSWER_HEADERS`, listener.ts): a protocol header missing from that list works here and fails there.
 */
const headersTheDoorDrops: string[] = [];

async function protocolRoute(request: Request): Promise<Response> {
  const answer = await routeProtocol(request);
  answer.headers.forEach((_value, name) => {
    if (!PROTOCOL_ANSWER_HEADERS.includes(name)) headersTheDoorDrops.push(`${new URL(request.url).pathname}: ${name}`);
  });
  return answer;
}

async function routeProtocol(request: Request): Promise<Response> {
  switch (new URL(request.url).pathname) {
    case CARD_PATH: return handleCard(request);
    case PAIR_PATH: return handlePair(request);
    case RPC_PATH: return handleRpc(request);
    case INBOX_PATH: return handleInbox(request);
    case REPLY_PATH: return handleReply(request);
    case UNLINK_PATH: return handleUnlink(request);
    default: return new Response('<html>not FLUJO</html>', { status: 404 });
  }
}

/** This FLUJO's own routes, reached over loopback by the dispatcher of whichever machine runs the call. */
async function ownRoutes(incoming: Request): Promise<Response> {
  const url = new URL(incoming.url);
  const headers = new Headers(incoming.headers);
  headers.set('host', url.host);
  const body = incoming.method === 'GET' || incoming.method === 'HEAD' ? undefined : await incoming.text();
  const request = new Request(incoming.url, { method: incoming.method, headers, body });
  if (url.pathname === CARD_PATH) return handleCard(request);
  const me = await thisMachineId();
  const principal = await readFleetPrincipal(request);
  loopbackCalls.push({ path: `${url.pathname}${url.search}`, principal, machine: me });
  if (url.searchParams.has('hang')) return new Promise<Response>(() => undefined);
  if (url.searchParams.has('held') && heldCall) {
    heldCall.running();
    await heldCall.released;
  }
  if (url.pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: `model-on-${me}` }], principal });
  if (url.pathname === '/v1/chat/completions') {
    const encoder = new TextEncoder();
    let release: () => void = () => undefined;
    const second = new Promise<void>(resolve => { release = resolve; });
    releaseSecondPiece = release;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(`data: first ${body}\n\n`));
        await second;
        controller.enqueue(encoder.encode('data: second\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'a=1; Path=/' } });
  }
  if (url.pathname === '/redirect') return new Response(null, { status: 302, headers: { location: `${LOOPBACK}/v1/models` } });
  return Response.json({ error: 'no such route' }, { status: 404 });
}

const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const origin = new URL(request.url).origin;
  if (origin === LOOPBACK) return ownRoutes(request);
  const target = byOrigin.get(origin);
  if (hanging.has(origin)) {
    hangingTries += 1;
    return new Promise<Response>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError'))));
  }
  if (!target || offline.has(origin)) notFound(origin);
  return target.run(() => protocolRoute(request));
}) as typeof fetch;

function connectionReset(): never {
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
}

async function pair(holder: TestMachine, joiner: TestMachine, address?: string): Promise<void> {
  const invite = await holder.run(() => createInvite(address ? { address } : {}));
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

const until = (check: () => boolean, what: string): Promise<void> => waitUntil(check, { waitingFor: what });

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  [a, b, r, c, s] = await Promise.all([makeMachine('a'), makeMachine('b'), makeMachine('r'), makeMachine('c'), makeMachine('s')]);
  byOrigin.set(ADDRESS.b, b).set(ADDRESS.r, r).set(ADDRESS.c, c).set(ADDRESS.s, s).set(B_AT_HOME, b).set(B_AT_HOME_ENCRYPTED, b);
  ids = {
    a: (await a.run(getThisMachine)).card.machineId,
    b: (await b.run(getThisMachine)).card.machineId,
    r: (await r.run(getThisMachine)).card.machineId,
    c: (await c.run(getThisMachine)).card.machineId,
    s: (await s.run(getThisMachine)).card.machineId,
  };
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setRuntimeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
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

beforeEach(() => forgetFleetNonces());

afterEach(() => {
  expect(headersTheDoorDrops.splice(0)).toEqual([]);
});

describe('pairing', () => {
  it('links two machines with an invite; both keep the other card and the scopes', async () => {
    await pair(b, a, ADDRESS.b);
    const onA = await a.run(() => getLink(ids.b));
    const onB = await b.run(() => getLink(ids.a));
    expect(onA).toMatchObject({ machineId: ids.b, address: ADDRESS.b });
    expect(onA?.scopesGranted).toContain('impersonate');
    expect(onB).toMatchObject({ machineId: ids.a });
    expect(onB?.scopesHeld).toEqual(onA?.scopesGranted);
    expect(onB?.address).toBeUndefined();
  });

  it('refuses the same invite twice, an invite of this machine and an invite with no address', async () => {
    const invite = await b.run(() => createInvite({ address: ADDRESS.b }));
    await r.run(() => linkWithInvite({ invite: invite.inviteLink }));
    expect(await codeOf(c.run(() => linkWithInvite({ invite: invite.inviteLink })))).toBe('INVITE_USED');
    const own = await a.run(() => createInvite({ address: ADDRESS.b }));
    expect(await codeOf(a.run(() => linkWithInvite({ invite: own.inviteLink })))).toBe('SELF_LINK');
    const nowhere = await b.run(() => createInvite());
    expect(invite.address).toBe(ADDRESS.b);
    expect(nowhere.address).toBeUndefined();
    for (const refused of [a.run(() => linkWithInvite({ invite: nowhere.inviteLink })), a.run(() => previewInvite(nowhere.inviteLink))]) {
      const problem = await refused.then(() => null, (error: FleetError) => error.problem);
      expect(problem).toMatchObject({ code: 'PEER_UNREACHABLE', action: expect.stringContaining('"In the home network"') });
      expect(problem?.action).toContain('make a new invite');
      expect(problem?.action).not.toContain('anyway');
    }
    expect(await codeOf(a.run(() => linkWithInvite({ invite: 'not an invite' })))).toBe('INVITE_INVALID');
    await r.run(() => unlink(ids.b));
  });

  it('an empty 404 means nobody serves the address right now; a 404 page means a FLUJO that cannot link', async () => {
    const invite = await b.run(() => createInvite({ address: ADDRESS.b }));
    const answers = [new Response('', { status: 404 }), new Response('<html>This page could not be found.</html>', { status: 404 })];
    setPairingTransportForTests((async () => answers.shift() ?? new Response('', { status: 500 })) as typeof fetch);
    try {
      const problemOf = (work: Promise<unknown>) => work.then(() => null, (error: FleetError) => error.problem);
      expect(await problemOf(a.run(() => linkWithInvite({ invite: invite.inviteLink })))).toMatchObject({
        code: 'PEER_UNREACHABLE', detail: expect.stringContaining('empty answer'),
      });
      expect(await problemOf(a.run(() => linkWithInvite({ invite: invite.inviteLink })))).toMatchObject({
        code: 'PEER_REFUSED', action: expect.stringContaining('Update FLUJO'),
      });
    } finally {
      setPairingTransportForTests(route);
    }
  });

  it('names a machine that links again the way this machine calls it', async () => {
    await b.run(() => updateLink(ids.a, link => ({ ...link, localName: 'Office laptop' })));
    await pair(b, a, ADDRESS.b);
    const linked = b.run(() => recentFleetEvents(500)).filter(event => event.kind === 'machine.linked' && event.machineId === ids.a);
    expect(linked.at(-1)?.text).toBe('Connected with Office laptop');
  });
});

describe('signed calls', () => {
  it('runs a call on the other machine over loopback with the calling machine as principal', async () => {
    const models = await a.run(() => fleetJson<{ data: Array<{ id: string }>; principal: { peerId: string; scopes: string[] } }>(ids.b, '/v1/models'));
    expect(models.data[0].id).toBe(`model-on-${ids.b}`);
    expect(models.principal.peerId).toBe(ids.a);
    expect(models.principal.scopes).toContain('models');
    expect(await a.run(() => getLink(ids.b).then(link => link?.lastRoute))).toBe('direct');
  });

  it('streams the answer as it is produced', async () => {
    const response = await a.run(() => fleetFetch(ids.b, '/v1/chat/completions', { method: 'POST', body: 'hello', headers: { 'content-type': 'application/json' } }));
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('set-cookie')).toBe('a=1; Path=/');
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe('data: first hello\n\n');
    releaseSecondPiece();
    let rest = '';
    for (let next = await reader.read(); !next.done; next = await reader.read()) rest += next.value;
    expect(rest).toBe('data: second\n\n');
  });

  it('keeps redirects inside the other FLUJO relative', async () => {
    const response = await a.run(() => fleetFetch(ids.b, '/redirect'));
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/v1/models');
  });

  it('answers SCOPE_DENIED when the link does not allow the path, and follows a narrowed link at once', async () => {
    await b.run(() => updateLink(ids.a, link => ({ ...link, scopesGranted: ['read'] })));
    const error = await a.run(() => fleetJson(ids.b, '/v1/models')).catch((caught: unknown) => caught);
    expect((error as FleetError).problem.code).toBe('SCOPE_DENIED');
    expect((error as FleetError).problem.message).toContain('"Use AI models"');
    await b.run(() => updateLink(ids.a, link => ({ ...link, scopesGranted: ['read', 'models', 'chat', 'impersonate'] })));
    expect(await codeOf(a.run(() => fleetJson(ids.b, '/v1/models')))).toBe('OK');
  });

  it('says PEER_UNREACHABLE with when it was last seen when no route reaches the machine', async () => {
    offline.add(ADDRESS.b);
    try {
      const error = await a.run(() => fleetJson(ids.b, '/v1/models')).catch((caught: unknown) => caught);
      expect((error as FleetError).problem.code).toBe('PEER_UNREACHABLE');
      expect((error as FleetError).problem.detail).toMatch(/Last seen \d{4}-/);
    } finally {
      offline.delete(ADDRESS.b);
    }
  });

  it('starts its answer at once, so a proxy that gives up on a late start does not cut a long call', async () => {
    let running: () => void = () => undefined;
    let release: () => void = () => undefined;
    const busy = new Promise<void>(resolve => { running = resolve; });
    heldCall = { running: () => running(), released: new Promise<void>(resolve => { release = resolve; }) };
    const cut: string[] = [];
    setFleetTransportForTests((async (input: string | URL | Request, init?: RequestInit) => {
      const request = requestOf(input as string, init);
      const url = new URL(request.url);
      if (url.origin !== ADDRESS.b || url.pathname !== RPC_PATH) return route(request);
      let started = false;
      const answer = route(request).then(response => { started = true; return response; });
      await busy;
      release();
      if (started) return answer;
      cut.push(request.url);
      return new Response('<html>524: A timeout occurred</html>', { status: 524, headers: { 'content-type': 'text/html' } });
    }) as typeof fetch);
    try {
      const models = await a.run(() => fleetJson<{ data: Array<{ id: string }> }>(ids.b, '/v1/models?held=1'));
      expect(models.data[0].id).toBe(`model-on-${ids.b}`);
      expect(cut).toEqual([]);
    } finally {
      heldCall = undefined;
      release();
      setFleetTransportForTests(route);
    }
  });

  it('never sends a change on when something in front of the machine answers for it after the call went through', async () => {
    const ran = () => loopbackCalls.filter(call => call.machine === ids.b && call.path === '/v1/models?gateway=1').length;
    const elsewhere: string[] = [];
    setFleetTransportForTests((async (input: string | URL | Request, init?: RequestInit) => {
      const request = requestOf(input as string, init);
      const url = new URL(request.url);
      if (url.pathname === RPC_PATH && url.origin === ADDRESS.b) {
        await (await route(request)).text();
        return new Response('<html>502 Bad Gateway</html>', { status: 502 });
      }
      if (url.pathname === RPC_PATH) elsewhere.push(url.origin);
      return route(request);
    }) as typeof fetch);
    try {
      const error = await a.run(() => fleetFetch(ids.b, '/v1/models?gateway=1', { method: 'POST', body: '{}' })).catch((caught: unknown) => caught);
      expect((error as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', message: expect.stringContaining('not sent again') });
      expect(ran()).toBe(1);
      expect(elsewhere).toEqual([]);
    } finally {
      setFleetTransportForTests(route);
    }
  });

  it('never sends a change twice when the connection breaks after it was sent', async () => {
    let posts = 0;
    setFleetTransportForTests((async () => {
      posts += 1;
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
    }) as unknown as typeof fetch);
    try {
      const error = await a.run(() => fleetFetch(ids.b, '/v1/chat/completions', { method: 'POST', body: '{}' })).catch((caught: unknown) => caught);
      expect((error as FleetError).problem.code).toBe('PEER_UNREACHABLE');
      expect(posts).toBe(1);
    } finally {
      setFleetTransportForTests(route);
    }
  });
});

describe('a call its caller cancels', () => {
  it('is not a problem with the link: no red line on the Fleet page, no problem on the machine', async () => {
    await a.run(() => fleetJson(ids.b, '/v1/models'));
    const problems = () => recentFleetEvents(500).filter(event => event.kind === 'problem' && event.machineId === ids.b).length;
    const before = problems();
    const cancel = new AbortController();
    setFleetTransportForTests((async (_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The window was closed', 'AbortError')));
      cancel.abort();
    })) as unknown as typeof fetch);
    try {
      expect(await codeOf(a.run(() => fleetFetch(ids.b, '/v1/models', { signal: cancel.signal })))).toBe('PEER_TIMEOUT');
      expect(problems()).toBe(before);
      const link = await a.run(() => getLink(ids.b));
      expect(fleetReachability(link!).problem).toBeUndefined();
    } finally {
      setFleetTransportForTests(route);
    }
  });
});

it('keeps a machine that is called directly as such when it also opens a line here', async () => {
  await a.run(() => fleetJson(ids.b, '/v1/models'));
  const link = (await a.run(() => getLink(ids.b)))!;
  const routeAfterItsLine = () => a.run(() => { noteLinkSeen(link, 'reverse'); return fleetReachability(link).route; });
  expect(routeAfterItsLine()).toBe('direct');
  a.run(() => noteLinkProblem(link, { code: 'PEER_UNREACHABLE', message: 'No answer.', at: new Date().toISOString() }));
  expect(routeAfterItsLine()).toBe('reverse');
});

describe('reverse inbox', () => {
  it('lets a machine nobody can call answer through the line it keeps open', async () => {
    expect(await a.run(() => reconsiderInboxes())).toEqual([ids.b]);
    await until(() => b.run(() => hasOpenInbox(ids.a)), 'the inbox of a on b');
    const models = await b.run(() => fleetJson<{ data: Array<{ id: string }>; principal: { peerId: string } }>(ids.a, '/v1/models'));
    expect(models.data[0].id).toBe(`model-on-${ids.a}`);
    expect(models.principal.peerId).toBe(ids.b);
    await fleetSavesSettled();
    expect(await b.run(() => getLink(ids.a).then(link => link?.lastRoute))).toBe('reverse');
  });

  it('tells the asking machine which calls it is working on, and stops one nobody waits for', async () => {
    jest.useFakeTimers({ doNotFake: ['Date', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout'] });
    const forgotten = new AbortController();
    const done = a.run(() => answeringCall('nobody-asked', { machineId: ids.b, address: ADDRESS.b }, forgotten, route));
    a.run(() => jest.advanceTimersByTime(15_000));
    jest.useRealTimers();
    await until(() => forgotten.signal.aborted, 'the forgotten call to be stopped');
    done();
  });

  it('streams answers through the line as they are produced', async () => {
    const response = await b.run(() => fleetFetch(ids.a, '/v1/chat/completions', { method: 'POST', body: 'reverse' }));
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe('data: first reverse\n\n');
    releaseSecondPiece();
    let rest = '';
    for (let next = await reader.read(); !next.done; next = await reader.read()) rest += next.value;
    expect(rest).toBe('data: second\n\n');
  });

  it('keeps keys and logins off an open line kept over plain http on the home network', async () => {
    await pair(b, s, B_AT_HOME);
    expect(await s.run(() => reconsiderInboxes())).toEqual([ids.b]);
    await until(() => b.run(() => hasOpenInbox(ids.s)), 'the inbox of s on b');
    expect(b.run(() => hasOpenInbox(ids.s, { encrypted: true }))).toBe(false);
    const models = await b.run(() => fleetJson<{ data: Array<{ id: string }> }>(ids.s, '/v1/models'));
    expect(models.data[0].id).toBe(`model-on-${ids.s}`);
    const screens = () => loopbackCalls.filter(call => call.machine === ids.s && call.path === '/api/env').length;
    const error = await b.run(() => fleetJson(ids.s, '/api/env')).catch((caught: unknown) => caught);
    expect((error as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', message: expect.stringContaining('only travel over an encrypted route') });
    expect((error as FleetError).problem.action).toContain('Tailscale on both of them (in the same tailnet), or a Cloudflare tunnel');
    expect(screens()).toBe(0);
  });

  it('pairs, calls and keeps the open line encrypted on the home network, with the key the invite names', async () => {
    const calls: Array<{ path: string; origin: string; peerKey?: string }> = [];
    const noted: FleetFetch = (input, init) => {
      const url = new URL(String(input));
      calls.push({ path: url.pathname, origin: url.origin, peerKey: init?.peerKey });
      return route(input, init);
    };
    b.run(() => setAdvertisedAddresses('network', [B_AT_HOME]));
    setPairingTransportForTests(noted);
    setRuntimeTransportForTests(noted);
    try {
      const { publicKey } = (await b.run(getThisMachine)).card;
      await s.run(() => unlink(ids.b));
      await s.run(() => reconsiderInboxes());
      await pair(b, s);
      expect(calls).toEqual([
        { path: CARD_PATH, origin: B_AT_HOME, peerKey: undefined },
        { path: PAIR_PATH, origin: B_AT_HOME_ENCRYPTED, peerKey: publicKey },
      ]);
      expect(await s.run(() => reconsiderInboxes())).toEqual([ids.b]);
      await until(() => b.run(() => hasOpenInbox(ids.s, { encrypted: true })), 'the encrypted inbox of s on b');
      const answered = await b.run(() => fleetFetch(ids.s, '/api/env'));
      expect(answered.status).toBe(404);
      expect(loopbackCalls.at(-1)).toMatchObject({ machine: ids.s, path: '/api/env' });
      const onTheLine = calls.slice(2).filter(call => call.path === INBOX_PATH || call.path === REPLY_PATH);
      expect(new Set(onTheLine.map(call => call.path)).size).toBe(2);
      expect(onTheLine.every(call => call.origin === B_AT_HOME_ENCRYPTED && call.peerKey === publicKey)).toBe(true);
    } finally {
      setPairingTransportForTests(route);
      setRuntimeTransportForTests(route);
      b.run(() => setAdvertisedAddresses('network', []));
    }
  });

  it('passes the refusal of the answering machine back', async () => {
    await a.run(() => updateLink(ids.b, link => ({ ...link, scopesGranted: ['read'] })));
    expect(await codeOf(b.run(() => fleetJson(ids.a, '/v1/models')))).toBe('SCOPE_DENIED');
    await a.run(() => updateLink(ids.b, link => ({ ...link, scopesGranted: ['read', 'models', 'chat', 'impersonate'] })));
  });
});

describe('relay', () => {
  it('reaches a machine behind another machine through a third that both are linked with', async () => {
    await pair(r, c, ADDRESS.r);
    await pair(r, a, ADDRESS.r);
    await pair(c, a, ADDRESS.c);
    offline.add(ADDRESS.c);
    try {
      expect(await c.run(() => reconsiderInboxes())).toEqual([ids.r]);
      await until(() => r.run(() => hasOpenInbox(ids.c)), 'the inbox of c on r');
      const models = await a.run(() => fleetJson<{ data: Array<{ id: string }>; principal: { peerId: string } }>(ids.c, '/v1/models'));
      expect(models.data[0].id).toBe(`model-on-${ids.c}`);
      expect(models.principal.peerId).toBe(ids.a);
      await fleetSavesSettled();
      expect(await a.run(() => getLink(ids.c).then(link => link?.lastRoute))).toBe('relay');
    } finally {
      offline.delete(ADDRESS.c);
    }
  });

  it('does not wait for an address that failed a moment ago while another route takes the call', async () => {
    offline.add(ADDRESS.c);
    try {
      await a.run(() => fleetJson(ids.c, '/v1/models'));
      offline.delete(ADDRESS.c);
      hanging.add(ADDRESS.c);
      hangingTries = 0;
      const started = Date.now();
      const models = await a.run(() => fleetJson<{ data: Array<{ id: string }> }>(ids.c, '/v1/models'));
      expect(models.data[0].id).toBe(`model-on-${ids.c}`);
      expect(Date.now() - started).toBeLessThan(3000);
      expect(hangingTries).toBe(0);
    } finally {
      offline.delete(ADDRESS.c);
      hanging.delete(ADDRESS.c);
    }
  });

  it('keeps asking the relay that passed calls on last time after it could not pass one on', async () => {
    let refusals = 0;
    setFleetTransportForTests((async (input: string | URL | Request, init?: RequestInit) => {
      const request = requestOf(input as string, init);
      const url = new URL(request.url);
      if (refusals === 0 && url.origin === ADDRESS.r && url.pathname === RPC_PATH && request.method === 'POST') {
        refusals += 1;
        const problem = { code: 'PEER_UNREACHABLE', message: 'This machine cannot pass the call on.', at: new Date().toISOString() };
        return Response.json({ problem }, { status: 502, headers: { [PROBLEM_MARK]: '1', [UNDELIVERED_MARK]: '1' } });
      }
      return route(request);
    }) as typeof fetch);
    offline.add(ADDRESS.c);
    try {
      const models = await a.run(() => fleetJson<{ data: Array<{ id: string }> }>(ids.c, '/v1/models'));
      expect(refusals).toBe(1);
      expect(models.data[0].id).toBe(`model-on-${ids.c}`);
    } finally {
      setFleetTransportForTests(route);
      offline.delete(ADDRESS.c);
    }
  });

  it('waits for the answer through a relay as long as the caller does, not a fixed five minutes', async () => {
    // eslint-disable-next-line flujo/test-waits-without-times -- passing the caller's own timeoutMs through the relay is what is tested here
    const body = JSON.stringify({ id: randomUUID(), method: 'GET', path: '/v1/models?hang=1', headers: {}, relayTo: ids.c, timeoutMs: 300 });
    const headers = await a.run(() => signFleetRequest({ method: 'POST', path: RPC_PATH, to: ids.c, body }));
    const started = Date.now();
    const answer = await r.run(() => handleRpc(new Request(`${ADDRESS.r}${RPC_PATH}`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body,
    })));
    expect(Date.now() - started).toBeLessThan(3000);
    expect(((await answer.json()) as { problem: { code: string } }).problem.code).toBe('PEER_TIMEOUT');
  });

  it('never sends a change through a second relay when the line to the first broke after sending it', async () => {
    await pair(s, c, ADDRESS.s);
    await pair(s, a, ADDRESS.s);
    expect(await c.run(() => reconsiderInboxes())).toEqual(expect.arrayContaining([ids.r, ids.s]));
    await until(() => s.run(() => hasOpenInbox(ids.c)), 'the inbox of c on s');
    const ran = () => loopbackCalls.filter(call => call.machine === ids.c && call.path === '/v1/models?change=1').length;
    let broken = false;
    setFleetTransportForTests((async (input: string | URL | Request, init?: RequestInit) => {
      const request = requestOf(input as string, init);
      const url = new URL(request.url);
      if (!broken && url.pathname === RPC_PATH && request.method === 'POST' && (url.origin === ADDRESS.r || url.origin === ADDRESS.s)) {
        broken = true;
        await route(request);
        connectionReset();
      }
      return route(request);
    }) as typeof fetch);
    offline.add(ADDRESS.c);
    try {
      const error = await a.run(() => fleetFetch(ids.c, '/v1/models?change=1', { method: 'POST', body: '{}' })).catch((caught: unknown) => caught);
      expect((error as FleetError).problem.code).toBe('PEER_UNREACHABLE');
      expect(broken).toBe(true);
      await until(() => ran() === 1, 'the change on c');
      expect(ran()).toBe(1);
    } finally {
      setFleetTransportForTests(route);
      offline.delete(ADDRESS.c);
    }
  });
});

describe('relays and proxies', () => {
  it('never sends a change through a second relay when a proxy in front of the first gave up waiting', async () => {
    const ran = () => loopbackCalls.filter(call => call.machine === ids.c && call.path === '/v1/models?proxy=1').length;
    const relayPosts: string[] = [];
    setFleetTransportForTests((async (input: string | URL | Request, init?: RequestInit) => {
      const request = requestOf(input as string, init);
      const url = new URL(request.url);
      if (url.pathname === RPC_PATH && request.method === 'POST' && (url.origin === ADDRESS.r || url.origin === ADDRESS.s)) {
        relayPosts.push(url.origin);
        void (await route(request)).text().catch(() => undefined);
        return new Response('<html>524: A timeout occurred</html>', { status: 524, headers: { 'content-type': 'text/html' } });
      }
      return route(request);
    }) as typeof fetch);
    offline.add(ADDRESS.c);
    try {
      const error = await a.run(() => fleetFetch(ids.c, '/v1/models?proxy=1', { method: 'POST', body: '{}' })).catch((caught: unknown) => caught);
      expect((error as FleetError).problem.code).toBe('PEER_TIMEOUT');
      expect(relayPosts).toHaveLength(1);
      await until(() => ran() === 1, 'the change on c');
      expect(ran()).toBe(1);
    } finally {
      setFleetTransportForTests(route);
      offline.delete(ADDRESS.c);
    }
  });

  it('checks a relay address that failed a moment ago when nothing else takes the call', async () => {
    offline.add(ADDRESS.c);
    try {
      a.run(() => {
        noteAddressFailed(ids.r, ADDRESS.r, 'it failed a moment ago');
        noteAddressFailed(ids.s, ADDRESS.s, 'it failed a moment ago');
      });
      const models = await a.run(() => fleetJson<{ data: Array<{ id: string }> }>(ids.c, '/v1/models'));
      expect(models.data[0].id).toBe(`model-on-${ids.c}`);
    } finally {
      offline.delete(ADDRESS.c);
    }
  });

  it('checks again the address of a machine it reaches directly before it sends a call through any relay', async () => {
    await a.run(() => fleetJson(ids.b, '/v1/models'));
    a.run(() => noteAddressFailed(ids.b, ADDRESS.b, 'one call was lost'));
    const elsewhere: string[] = [];
    setFleetTransportForTests((async (input: string | URL | Request, init?: RequestInit) => {
      const request = requestOf(input as string, init);
      const origin = new URL(request.url).origin;
      if (origin !== ADDRESS.b && origin !== LOOPBACK) elsewhere.push(request.url);
      return route(request);
    }) as typeof fetch);
    try {
      const models = await a.run(() => fleetJson<{ data: Array<{ id: string }> }>(ids.b, '/v1/models'));
      expect(models.data[0].id).toBe(`model-on-${ids.b}`);
      expect(elsewhere).toEqual([]);
    } finally {
      setFleetTransportForTests(route);
    }
  });

  it('does not blame encryption when the machine has an encrypted address of its own and only a relay is plain', async () => {
    const me = (await a.run(getThisMachine)).card;
    const plainRelay: FleetLinkRecord = {
      machineId: `m_${'d'.repeat(26)}`,
      card: { ...me, machineId: `m_${'d'.repeat(26)}`, name: 'Home desktop', addresses: ['http://192.168.77.9:4210'] },
      scopesGranted: [], scopesHeld: ['read'], pairedAt: new Date().toISOString(),
    };
    await a.run(() => mutateLinks(links => ({ links: [plainRelay, ...links], result: undefined })));
    for (const address of [ADDRESS.b, B_AT_HOME, B_AT_HOME_ENCRYPTED]) offline.add(address);
    try {
      const error = await a.run(() => fleetJson(ids.b, '/api/env')).catch((caught: unknown) => caught);
      expect((error as FleetError).problem.code).toBe('PEER_UNREACHABLE');
      expect((error as FleetError).problem.message).toContain('cannot be reached right now');
    } finally {
      for (const address of [ADDRESS.b, B_AT_HOME, B_AT_HOME_ENCRYPTED]) offline.delete(address);
      await a.run(() => mutateLinks(links => ({ links: links.filter(link => link.machineId !== plainRelay.machineId), result: undefined })));
    }
  });

  it('reaches a machine that keeps no open line here through another machine that keeps one here and one there', async () => {
    await pair(c, b, ADDRESS.c);
    offline.add(ADDRESS.c);
    try {
      expect(b.run(() => hasOpenInbox(ids.c))).toBe(false);
      await until(() => b.run(() => hasOpenInbox(ids.s)), 'the inbox of s on b');
      await until(() => s.run(() => hasOpenInbox(ids.c)), 'the inbox of c on s');
      const models = await b.run(() => fleetJson<{ data: Array<{ id: string }>; principal: { peerId: string } }>(ids.c, '/v1/models'));
      expect(models.data[0].id).toBe(`model-on-${ids.c}`);
      expect(models.principal.peerId).toBe(ids.b);
      await fleetSavesSettled();
      expect(await b.run(() => getLink(ids.c).then(link => link?.lastRoute))).toBe('relay');
    } finally {
      offline.delete(ADDRESS.c);
    }
  });

  it('says why when a machine that sleeps when idle cannot reach one that keeps no open line on it', async () => {
    const me = (await b.run(getThisMachine)).card;
    const away: FleetLinkRecord = {
      machineId: `m_${'e'.repeat(26)}`,
      card: { ...me, machineId: `m_${'e'.repeat(26)}`, name: 'Studio desktop', addresses: [] },
      scopesGranted: [], scopesHeld: ['read', 'models'], pairedAt: new Date().toISOString(),
    };
    await b.run(() => mutateLinks(links => ({ links: [...links, away], result: undefined })));
    b.run(() => setAdvertisedPower({ mode: 'sleep-when-idle', idleMinutes: 30 }));
    try {
      const error = await b.run(() => fleetJson(away.machineId, '/v1/models')).catch((caught: unknown) => caught);
      expect((error as FleetError).problem.code).toBe('PEER_UNREACHABLE');
      expect((error as FleetError).problem.action).toContain('only while it uses this one, because this machine sleeps when idle');
    } finally {
      b.run(() => setAdvertisedPower(undefined));
      await b.run(() => mutateLinks(links => ({ links: links.filter(link => link.machineId !== away.machineId), result: undefined })));
    }
  });
});

describe('unlinking', () => {
  it('tells the other machine, which then refuses the removed machine', async () => {
    stopFleetRuntime();
    const relayed = (token: string) => new Request('http://127.0.0.1:4999/api/fleet/machines/x/v1/models', { headers: { authorization: `Bearer ${token}` } });
    const tokenForB = await a.run(() => withNewRelayToken(ids.b, { workspace: 'default-workspace', kind: 'model', id: 'model-on-b' }, async made => made));
    const tokenForR = await a.run(() => withNewRelayToken(ids.r, { workspace: 'default-workspace', kind: 'tool-server', id: 'github' }, async made => made));
    await a.run(() => assertRelayToken(relayed(tokenForB), ids.b));
    const result = await a.run(() => unlink(ids.b));
    expect(await codeOf(a.run(() => assertRelayToken(relayed(tokenForB), ids.b)))).toBe('NOT_LINKED');
    await a.run(() => assertRelayToken(relayed(tokenForR), ids.r));
    expect(result).toEqual({ peerTold: true });
    expect(await a.run(() => getLink(ids.b))).toBeNull();
    expect(await b.run(() => getLink(ids.a))).toBeNull();
    expect(await codeOf(a.run(() => fleetFetch(ids.b, '/v1/models')))).toBe('LINK_REVOKED');
    expect(await codeOf(b.run(() => fleetFetch(ids.a, '/v1/models')))).toBe('LINK_REVOKED');
  });

  it('removes the link here even when the other machine cannot be told', async () => {
    offline.add(ADDRESS.r);
    try {
      const token = await a.run(() => withNewRelayToken(ids.r, { workspace: 'default-workspace', kind: 'tool-server', id: 'github' }, async made => made));
      const result = await a.run(() => unlink(ids.r));
      expect(result.peerTold).toBe(false);
      expect(result.problem?.code).toBe('PEER_UNREACHABLE');
      expect(await a.run(() => getLink(ids.r))).toBeNull();
      const relayed = new Request('http://127.0.0.1:4999/api/fleet/machines/x/mcp/github', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
      expect(await codeOf(a.run(() => assertRelayToken(relayed, ids.r)))).toBe('NOT_LINKED');
    } finally {
      offline.delete(ADDRESS.r);
    }
  });
});

describe('connecting a disconnected machine again', () => {
  const relayed = (token: string) => new Request('http://127.0.0.1:4999/api/fleet/machines/x/v1/models', { headers: { authorization: `Bearer ${token}` } });
  const between = async () => [await a.run(() => getLink(ids.b)), await b.run(() => getLink(ids.a))].map(link => link && [link.scopesGranted, link.scopesHeld]);

  beforeEach(async () => {
    stopFleetRuntime();
    offline.clear();
    if (!await a.run(() => getLink(ids.b)) || !await b.run(() => getLink(ids.a))) await pair(b, a, ADDRESS.b);
  });

  it('needs no invitation: both work together as before, and what was set up with it works again', async () => {
    const token = await a.run(() => withNewRelayToken(ids.b, { workspace: 'default-workspace', kind: 'model', id: 'model-on-b' }, async made => made));
    await a.run(() => updateLink(ids.b, link => ({ ...link, localName: 'Office' })));
    const before = await between();
    await a.run(() => unlink(ids.b));
    expect(await a.run(() => goneThing('machine', ids.b))).toMatchObject({ name: 'Office', trashId: `machine~${ids.b}` });

    await a.run(() => connectAgain(ids.b));

    expect(await between()).toEqual(before);
    expect(await a.run(() => goneIfNotHere('machine', ids.b))).toBeUndefined();
    await a.run(() => assertRelayToken(relayed(token), ids.b));
    expect((await a.run(() => fleetFetch(ids.b, '/v1/models'))).status).toBe(200);
  });

  it('works after a machine that never heard of it was away', async () => {
    const before = await between();
    offline.add(ADDRESS.b);
    expect((await a.run(() => unlink(ids.b))).peerTold).toBe(false);
    offline.clear();
    await a.run(() => connectAgain(ids.b));
    expect(await between()).toEqual(before);
  });

  it('waits for a machine that is away and connects it once it is back', async () => {
    const before = await between();
    await a.run(() => unlink(ids.b));
    offline.add(ADDRESS.b);
    await a.run(() => connectAgain(ids.b));
    expect(await a.run(() => askMachinesThatAreComingBack())).toBe(1);
    expect(await b.run(() => getLink(ids.a))).toBeNull();

    offline.clear();
    expect(await a.run(() => askMachinesThatAreComingBack())).toBe(0);
    expect(await between()).toEqual(before);
  });

  it('lets a machine nobody can call find out through its open line', async () => {
    const before = await between();
    await b.run(() => unlink(ids.a));
    expect(await a.run(() => reconsiderInboxes())).toContain(ids.b);
    await b.run(() => connectAgain(ids.a));
    await waitUntil(async () => Boolean(await a.run(() => getLink(ids.b))), { waitingFor: 'a to hear that b wants it back' });
    stopFleetRuntime();
    expect(await between()).toEqual(before);
  });

  it('stays apart when the other side ended it too, and says that it takes an invitation', async () => {
    await b.run(() => unlink(ids.a));
    expect(await codeOf(a.run(() => connectAgain(ids.b)))).toBe('NOT_LINKED');
    expect(await a.run(() => goneThing('machine', ids.b))).not.toHaveProperty('trashId');

    await pair(b, a, ADDRESS.b);
    offline.add(ADDRESS.b);
    await a.run(() => unlink(ids.b));
    offline.clear();
    await b.run(() => unlink(ids.a));
    expect(await codeOf(a.run(() => connectAgain(ids.b)))).toBe('PEER_REFUSED');
    expect(await a.run(() => goneThing('machine', ids.b))).not.toHaveProperty('trashId');
  });
});
