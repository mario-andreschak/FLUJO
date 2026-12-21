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
import { fleetFetch, fleetJson, fleetReachability, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { getThisMachine, thisMachineId } from '@/backend/services/fleet/identity';
import { hasOpenInbox } from '@/backend/services/fleet/inbox';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { createInvite, getLink, linkWithInvite, setPairingTransportForTests, unlink, updateLink } from '@/backend/services/fleet/links';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { handleCard, handleInbox, handlePair, handleReply, handleRpc, handleUnlink } from '@/backend/services/fleet/protocol';
import { reconsiderInboxes, setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { assertRelayToken, issueRelayToken } from '@/backend/services/fleet/relayTokens';
import { forgetFleetNonces, signFleetRequest } from '@/backend/services/fleet/signing';
import { CARD_PATH, INBOX_PATH, PAIR_PATH, REPLY_PATH, RPC_PATH, UNLINK_PATH } from '@/backend/services/fleet/wire';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const LOOPBACK = 'http://127.0.0.1:4999';
const ADDRESS = { b: 'https://b.fleet.test', r: 'https://r.fleet.test', c: 'https://c.fleet.test', s: 'https://s.fleet.test' };
const B_AT_HOME = 'http://192.168.77.2:4210';

let a: TestMachine, b: TestMachine, r: TestMachine, c: TestMachine, s: TestMachine;
let ids: Record<'a' | 'b' | 'r' | 'c' | 's', string>;
const offline = new Set<string>();
const hanging = new Set<string>();
let hangingTries = 0;
const byOrigin = new Map<string, TestMachine>();
let releaseSecondPiece: () => void = () => undefined;
const loopbackCalls: Array<{ path: string; principal: unknown; machine: string }> = [];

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

const until = (check: () => boolean, what: string): Promise<void> => waitUntil(check, { waitingFor: what, timeoutMs: 5000 });

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  [a, b, r, c, s] = await Promise.all([makeMachine('a'), makeMachine('b'), makeMachine('r'), makeMachine('c'), makeMachine('s')]);
  byOrigin.set(ADDRESS.b, b).set(ADDRESS.r, r).set(ADDRESS.c, c).set(ADDRESS.s, s).set(B_AT_HOME, b);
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
    const refusal = await a.run(() => linkWithInvite({ invite: nowhere.inviteLink })).catch((caught: unknown) => caught);
    expect((refusal as FleetError).problem).toMatchObject({
      code: 'PEER_UNREACHABLE', action: expect.stringContaining('"Let FLUJOs on my network reach this one"'),
    });
    expect((refusal as FleetError).problem.action).toContain('make a new invite');
    expect(await codeOf(a.run(() => linkWithInvite({ invite: 'not an invite' })))).toBe('INVITE_INVALID');
    await r.run(() => unlink(ids.b));
  });

  it('names a machine that links again the way this machine calls it', async () => {
    await b.run(() => updateLink(ids.a, link => ({ ...link, localName: 'Office laptop' })));
    await pair(b, a, ADDRESS.b);
    const linked = b.run(() => recentFleetEvents(500)).filter(event => event.kind === 'machine.linked' && event.machineId === ids.a);
    expect(linked.at(-1)?.text).toBe('Linked with Office laptop');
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
    expect((error as FleetError).problem.message).toContain('"models"');
    await b.run(() => updateLink(ids.a, link => ({ ...link, scopesGranted: ['read', 'models', 'chat', 'impersonate'] })));
    expect(await codeOf(a.run(() => fleetJson(ids.b, '/v1/models')))).toBe('OK');
  });

  it('says PEER_UNREACHABLE with when it was last seen when no route reaches the machine', async () => {
    offline.add(ADDRESS.b);
    try {
      const error = await a.run(() => fleetJson(ids.b, '/v1/models', { timeoutMs: 2000 })).catch((caught: unknown) => caught);
      expect((error as FleetError).problem.code).toBe('PEER_UNREACHABLE');
      expect((error as FleetError).problem.detail).toMatch(/Last seen \d{4}-/);
    } finally {
      offline.delete(ADDRESS.b);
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
    const error = await b.run(() => fleetJson(ids.s, '/api/env', { timeoutMs: 3000 })).catch((caught: unknown) => caught);
    expect((error as FleetError).problem).toMatchObject({ code: 'PEER_UNREACHABLE', message: expect.stringContaining('only travel over an encrypted route') });
    expect((error as FleetError).problem.action).toContain('Tailscale or a Cloudflare tunnel');
    expect(screens()).toBe(0);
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

  it('waits for the answer through a relay as long as the caller does, not a fixed five minutes', async () => {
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
      expect(ran()).toBe(1);
    } finally {
      setFleetTransportForTests(route);
      offline.delete(ADDRESS.c);
    }
  });
});

describe('unlinking', () => {
  it('tells the other machine, which then refuses the removed machine', async () => {
    stopFleetRuntime();
    const relayed = (token: string) => new Request('http://127.0.0.1:4999/api/fleet/machines/x/v1/models', { headers: { authorization: `Bearer ${token}` } });
    const tokenForB = await a.run(() => issueRelayToken(ids.b));
    const tokenForR = await a.run(() => issueRelayToken(ids.r));
    await a.run(() => assertRelayToken(relayed(tokenForB), ids.b));
    const result = await a.run(() => unlink(ids.b));
    expect(await codeOf(a.run(() => assertRelayToken(relayed(tokenForB), ids.b)))).toBe('SCOPE_DENIED');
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
      const token = await a.run(() => issueRelayToken(ids.r));
      const result = await a.run(() => unlink(ids.r));
      expect(result.peerTold).toBe(false);
      expect(result.problem?.code).toBe('PEER_UNREACHABLE');
      expect(await a.run(() => getLink(ids.r))).toBeNull();
      const relayed = new Request('http://127.0.0.1:4999/api/fleet/machines/x/mcp/github', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
      expect(await codeOf(a.run(() => assertRelayToken(relayed, ids.r)))).toBe('SCOPE_DENIED');
    } finally {
      offline.delete(ADDRESS.r);
    }
  });
});
