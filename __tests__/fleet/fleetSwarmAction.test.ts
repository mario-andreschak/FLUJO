/**
 * The Fleet page's owner routes added for the map and for linking (#1888, #1889, #1894):
 * - `POST /api/fleet/swarms/[swarmId]/action` pauses, resumes or stops a swarm on this machine (an Ultrateam in its
 *   own workspace, or a FACTORY fleet through FACTORY's control door) or on a linked machine (its own team route,
 *   scope `operate`);
 * - `POST /api/fleet/links/preview` reads the signed card an invite leads to, without linking or using the invite.
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));

const mockTeams = new Map<string, { workspace: string; status: string }>();
const mockActions: Array<{ teamId: string; action: string; workspace: string }> = [];
function mockAct(action: string) {
  return async (teamId: string) => {
    const { getCurrentWorkspace } = jest.requireActual('@/utils/workspace') as typeof import('@/utils/workspace');
    const team = mockTeams.get(teamId);
    if (!team || team.workspace !== getCurrentWorkspace()) return null;
    mockActions.push({ teamId, action, workspace: getCurrentWorkspace() });
    team.status = { pause: 'paused', resume: 'working', stop: 'stopped' }[action] ?? team.status;
    return { teamId, status: team.status };
  };
}
jest.mock('@/backend/services/ultrateam', () => ({
  UltrateamActionError: class UltrateamActionError extends Error { constructor(message: string, readonly status = 400) { super(message); } },
  loadUltrateam: async (teamId: string) => {
    const { getCurrentWorkspace } = jest.requireActual('@/utils/workspace') as typeof import('@/utils/workspace');
    const team = mockTeams.get(teamId);
    return team && team.workspace === getCurrentWorkspace() ? { teamId, status: team.status } : null;
  },
  pauseUltrateam: (teamId: string) => mockAct('pause')(teamId),
  resumeUltrateam: (teamId: string) => mockAct('resume')(teamId),
  stopUltrateam: (teamId: string) => mockAct('stop')(teamId),
}));
jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  listWorkspaces: async () => [{ name: 'default' }, { name: 'team-b' }],
}));

const mockFiled: Array<{ fleet: string; body: Record<string, unknown> }> = [];
const mockFactory: { refuse?: unknown } = {};
jest.mock('@/backend/services/factory/fleetsConfig', () => ({ resolveFleetsConfig: async () => ({ url: new URL('https://factory.test/v1/fleets'), controlToken: 't', by: 'Mario' }) }));
jest.mock('@/backend/services/factory/fleetControl', () => {
  const actual = jest.requireActual('@/backend/services/factory/fleetControl');
  return {
    ...actual,
    fileFleetRequest: async (_config: unknown, request: { fleet: string; body: Record<string, unknown> }) => {
      if (mockFactory.refuse) throw mockFactory.refuse;
      mockFiled.push(request);
      return { id: `req-${mockFiled.length}`, kind: request.body.kind, by: 'Mario', requestedAt: null, status: 'waiting', text: '' };
    },
  };
});

import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { buildFleetInviteLink, FLEET_HEADERS, type FleetEvent } from '@/shared/types/fleet';
import { POST as swarmActionRoute } from '@/app/api/fleet/swarms/[swarmId]/action/route';
import { POST as previewRoute } from '@/app/api/fleet/links/preview/route';
import { FleetRequestError } from '@/backend/services/factory/fleetControl';
import { setFleetTransportForTests } from '@/backend/services/fleet/client';
import { fingerprint, getThisMachine } from '@/backend/services/fleet/identity';
import { mintFleetInternalToken, readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { openInviteCount } from '@/backend/services/fleet/invites';
import { createInvite, getLink, linkWithInvite, previewInvite, setPairingTransportForTests } from '@/backend/services/fleet/links';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { handleCard, handlePair, handleRpc } from '@/backend/services/fleet/protocol';
import { setRuntimeTransportForTests, stopFleetRuntime } from '@/backend/services/fleet/runtime';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { actOnSwarm } from '@/backend/services/fleet/swarmActions';
import { CARD_PATH, PAIR_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const LOOPBACK = 'http://127.0.0.1:4996';
const B_ADDRESS = 'https://b.swarms.test';
const C_ADDRESS = 'https://c.swarms.test';
const TEAM = 'team-abc123-0123abcd';
const TEAM_B = 'team-abc123-89abcdef';

let a: TestMachine, b: TestMachine, c: TestMachine;
let ids: Record<'a' | 'b' | 'c', string>;
const remoteCalls: Array<{ machine: string; method: string; path: string }> = [];

async function ownRoutes(incoming: Request): Promise<Response> {
  const url = new URL(incoming.url);
  const headers = new Headers(incoming.headers);
  headers.set('host', url.host);
  const body = incoming.method === 'GET' || incoming.method === 'HEAD' ? undefined : await incoming.text();
  const request = new Request(incoming.url, { method: incoming.method, headers, body });
  if (url.pathname === CARD_PATH) return handleCard(request);
  if (!(await readFleetPrincipal(request))) return Response.json({ error: 'no fleet principal' }, { status: 401 });
  const me = (await getThisMachine()).card.machineId;
  remoteCalls.push({ machine: me, method: request.method, path: `${url.pathname}${url.search}` });
  const team = /^\/api\/ultrateam\/(team-[a-z0-9-]+)$/.exec(url.pathname);
  if (team && request.method === 'PATCH') {
    const { action } = JSON.parse(body ?? '{}') as { action: string };
    return Response.json({ team: { teamId: team[1], status: action === 'pause' ? 'paused' : 'working', workspace: url.searchParams.get('workspace') } });
  }
  const swarm = /^\/api\/fleet\/swarms\/([^/]+)\/action$/.exec(url.pathname);
  if (swarm && request.method === 'POST') {
    return swarmActionRoute(new NextRequest(incoming.url, { method: 'POST', headers, body }), { params: Promise.resolve({ swarmId: decodeURIComponent(swarm[1]) }) });
  }
  return Response.json({ error: 'no such route' }, { status: 404 });
}

const route = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = requestOf(input as string, init);
  const url = new URL(request.url);
  if (url.origin === LOOPBACK) return ownRoutes(request);
  const target = url.origin === B_ADDRESS ? b : url.origin === C_ADDRESS ? c : null;
  if (!target) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${url.host}`), { code: 'ENOTFOUND' }) });
  return target.run(() => url.pathname === PAIR_PATH ? handlePair(request) : url.pathname === RPC_PATH ? handleRpc(request) : url.pathname === CARD_PATH ? handleCard(request) : new Response('not FLUJO', { status: 404 }));
}) as typeof fetch;

function ownerPost(path: string, body: unknown): NextRequest {
  return new NextRequest(`http://127.0.0.1:4996${path}`, {
    method: 'POST',
    headers: { host: '127.0.0.1:4996', 'content-type': 'application/json', 'x-flujo-owner-action': '1', origin: 'http://127.0.0.1:4996' },
    body: JSON.stringify(body),
  });
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'OK';
  } catch (error) {
    return (error as { problem?: { code?: string } }).problem?.code ?? String(error);
  }
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  [a, b, c] = await Promise.all([makeMachine('swarm-a'), makeMachine('swarm-b'), makeMachine('swarm-c')]);
  await Promise.all([a, b, c].map(machine => fs.mkdir(path.join(machine.dir, 'workspaces', 'default-workspace', 'db'), { recursive: true })));
  ids = {
    a: (await a.run(getThisMachine)).card.machineId,
    b: (await b.run(getThisMachine)).card.machineId,
    c: (await c.run(getThisMachine)).card.machineId,
  };
  setFleetTransportForTests(route);
  setPairingTransportForTests(route);
  setRuntimeTransportForTests(route);
  jest.spyOn(globalThis, 'fetch').mockImplementation(route);
  const toB = await b.run(() => createInvite({ address: B_ADDRESS }));
  await a.run(() => linkWithInvite({ invite: toB.inviteLink }));
  const toC = await c.run(() => createInvite({ address: C_ADDRESS, scopes: ['read'] }));
  await a.run(() => linkWithInvite({ invite: toC.inviteLink }));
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
  mockTeams.clear();
  mockActions.length = 0;
  mockFiled.length = 0;
  mockFactory.refuse = undefined;
  remoteCalls.length = 0;
});

describe('pausing, resuming and stopping a swarm from the Fleet map', () => {
  it('changes a team on this machine in its own workspace, found without being told', async () => {
    mockTeams.set(TEAM, { workspace: 'team-b', status: 'working' });
    expect(await a.run(() => actOnSwarm(TEAM, { machineId: ids.a, action: 'pause' }))).toEqual({
      ok: true, swarmId: TEAM, machineId: ids.a, action: 'pause', status: 'paused',
    });
    expect(await a.run(() => actOnSwarm(TEAM, { machineId: ids.a, action: 'resume', workspace: 'team-b' }))).toMatchObject({ status: 'working' });
    expect(mockActions).toEqual([
      { teamId: TEAM, action: 'pause', workspace: 'team-b' },
      { teamId: TEAM, action: 'resume', workspace: 'team-b' },
    ]);
    expect(await codeOf(a.run(() => actOnSwarm(TEAM_B, { machineId: ids.a, action: 'stop' })))).toBe('SWARM_NOT_FOUND');
  });

  it('files pause and resume of a FACTORY fleet with FACTORY, and says plainly that it cannot be stopped', async () => {
    expect(await a.run(() => actOnSwarm('night-fleet', { machineId: ids.a, action: 'pause' }))).toEqual({
      ok: true, swarmId: 'night-fleet', machineId: ids.a, action: 'pause', status: 'waiting', factoryRequestId: 'req-1',
    });
    await a.run(() => actOnSwarm('night-fleet', { machineId: ids.a, action: 'resume' }));
    expect(mockFiled).toEqual([
      { fleet: 'night-fleet', body: { kind: 'pause', why: 'Paused in FLUJO.' } },
      { fleet: 'night-fleet', body: { kind: 'resume' } },
    ]);
    await expect(a.run(() => actOnSwarm('night-fleet', { machineId: ids.a, action: 'stop' }))).rejects.toMatchObject({
      problem: { code: 'INVALID_REQUEST', action: expect.stringContaining('Pause it here') },
    });
    mockFactory.refuse = new FleetRequestError(409, 'CONTROL_TOKEN_MISSING', 'This FLUJO has no control token for the fleets, so it can only show them.');
    await expect(a.run(() => actOnSwarm('night-fleet', { machineId: ids.a, action: 'pause' }))).rejects.toMatchObject({
      problem: { code: 'SCOPE_DENIED', detail: expect.stringContaining('CONTROL_TOKEN_MISSING') },
    });
  });

  it('changes a team on a linked machine through that machine\'s own team route', async () => {
    expect(await a.run(() => actOnSwarm(TEAM, { machineId: ids.b, action: 'pause', workspace: 'team-b' }))).toEqual({
      ok: true, swarmId: TEAM, machineId: ids.b, action: 'pause', status: 'paused',
    });
    expect(remoteCalls).toEqual([{ machine: ids.b, method: 'PATCH', path: `/api/ultrateam/${TEAM}?workspace=team-b` }]);
  });

  it('passes a FACTORY fleet shown by a linked machine to that machine', async () => {
    expect(await a.run(() => actOnSwarm('night-fleet', { machineId: ids.b, action: 'pause' }))).toMatchObject({
      ok: true, swarmId: 'night-fleet', machineId: ids.b, factoryRequestId: 'req-1',
    });
    expect(remoteCalls).toEqual([{ machine: ids.b, method: 'POST', path: '/api/fleet/swarms/night-fleet/action' }]);
  });

  it('needs "operate" on the other machine, and a link', async () => {
    expect(await codeOf(a.run(() => actOnSwarm(TEAM, { machineId: ids.c, action: 'stop' })))).toBe('SCOPE_DENIED');
    expect(remoteCalls).toEqual([]);
    expect(await codeOf(a.run(() => actOnSwarm(TEAM, { machineId: 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa', action: 'stop' })))).toBe('NOT_LINKED');
  });

  it('lets a linked machine change only this machine\'s own swarms, never pass a change on to a third machine', async () => {
    mockTeams.set(TEAM, { workspace: 'default', status: 'working' });
    const fromB = async (machineId: string) => new NextRequest(`${LOOPBACK}/api/fleet/swarms/${TEAM}/action`, {
      method: 'POST',
      headers: { host: '127.0.0.1:4996', 'content-type': 'application/json', [FLEET_HEADERS.internal]: await a.run(() => mintFleetInternalToken(ids.b, ['operate'])) },
      body: JSON.stringify({ machineId, action: 'stop' }),
    });
    const params = { params: Promise.resolve({ swarmId: TEAM }) };
    const relayed = await a.run(async () => swarmActionRoute(await fromB(ids.c), params));
    expect(relayed.status).toBe(403);
    expect((await relayed.json()).problem).toMatchObject({ code: 'SCOPE_DENIED', message: expect.stringContaining('only change the teams of the machine it calls') });
    expect(remoteCalls).toEqual([]);
    const own = await a.run(async () => swarmActionRoute(await fromB(ids.a), params));
    expect(own.status).toBe(200);
    expect(mockActions).toEqual([{ teamId: TEAM, action: 'stop', workspace: 'default' }]);
    expect(await a.run(() => runForLinkedMachine(ids.b, () => codeOf(actOnSwarm(TEAM, { machineId: ids.c, action: 'pause' }))))).toBe('SCOPE_DENIED');
  });

  it('marks the map event with the swarm and the machine it ran on', async () => {
    mockTeams.set(TEAM, { workspace: 'default', status: 'working' });
    await a.run(() => actOnSwarm(TEAM, { machineId: ids.a, action: 'pause' }));
    await a.run(() => actOnSwarm(TEAM, { machineId: ids.b, action: 'pause' }));
    const seen = recentFleetEvents(50).filter((event: FleetEvent) => event.kind === 'swarm').slice(-2);
    expect(seen.map(event => ({ machineId: event.machineId, toMachineId: event.toMachineId, swarmId: event.swarmId }))).toEqual([
      { machineId: ids.a, toMachineId: undefined, swarmId: TEAM },
      { machineId: undefined, toMachineId: ids.b, swarmId: TEAM },
    ]);
    expect(seen.map(event => event.text)).toEqual(['Paused a team.', expect.stringMatching(/^Paused a team on (?!m_)\S.*\.$/)]);
  });

  it('the route checks what it is sent and answers every failure as a fleet problem', async () => {
    mockTeams.set(TEAM, { workspace: 'default', status: 'working' });
    const params = (swarmId: string) => ({ params: Promise.resolve({ swarmId }) });
    const ok = await a.run(() => swarmActionRoute(ownerPost(`/api/fleet/swarms/${TEAM}/action`, { machineId: ids.a, action: 'stop' }), params(TEAM)));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, status: 'stopped' });
    for (const [swarmId, body] of [
      [TEAM, { machineId: ids.a, action: 'delete' }],
      [TEAM, { machineId: 'laptop', action: 'pause' }],
      ['../etc', { machineId: ids.a, action: 'pause' }],
      [TEAM, { machineId: ids.a, action: 'pause', workspace: '../x' }],
    ] as const) {
      const refused = await a.run(() => swarmActionRoute(ownerPost(`/api/fleet/swarms/x/action`, body), params(swarmId)));
      expect(refused.status).toBe(400);
      expect((await refused.json()).problem.code).toBe('INVALID_REQUEST');
    }
    const noOwner = new NextRequest(`http://127.0.0.1:4996/api/fleet/swarms/${TEAM}/action`, {
      method: 'POST', headers: { host: '127.0.0.1:4996', 'content-type': 'application/json' }, body: JSON.stringify({ machineId: ids.a, action: 'stop' }),
    });
    expect((await a.run(() => swarmActionRoute(noOwner, params(TEAM)))).status).toBe(403);
  });
});

describe('previewing an invite before linking', () => {
  it('shows the inviting machine\'s name, kind, version and four words, and leaves the invite unused', async () => {
    const invite = await c.run(() => createInvite({ address: C_ADDRESS }));
    const before = await c.run(openInviteCount);
    const card = (await c.run(getThisMachine)).card;
    const preview = await b.run(() => previewInvite(invite.inviteLink));
    expect(preview).toEqual({
      machineId: ids.c, address: C_ADDRESS, fingerprint: fingerprint(card.publicKey), name: card.name, kind: card.kind, flujoVersion: card.flujoVersion,
    });
    expect(preview.fingerprint).toBe(invite.fingerprint);
    expect(await c.run(openInviteCount)).toBe(before);
    expect(await b.run(() => getLink(ids.c))).toBeNull();
    const response = await b.run(() => previewRoute(ownerPost('/api/fleet/links/preview', { invite: invite.inviteLink })));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ machineId: ids.c, fingerprint: invite.fingerprint });
    await b.run(() => linkWithInvite({ invite: invite.inviteLink }));
    expect(await b.run(() => getLink(ids.c))).toMatchObject({ machineId: ids.c });
  });

  it('refuses an address that answers as another machine, an invite of this machine and a pasted mistake', async () => {
    const wrongAddress = buildFleetInviteLink({ address: B_ADDRESS, machineId: ids.c, code: 'abcdefghijklmnopqrstuvwxyz' });
    expect(await codeOf(a.run(() => previewInvite(wrongAddress)))).toBe('SIGNATURE_REJECTED');
    const own = await a.run(() => createInvite({ address: B_ADDRESS }));
    expect(await codeOf(a.run(() => previewInvite(own.inviteLink)))).toBe('SELF_LINK');
    const nowhere = buildFleetInviteLink({ address: 'https://nowhere.swarms.test', machineId: ids.c, code: 'abcdefghijklmnopqrstuvwxyz' });
    expect(await codeOf(a.run(() => previewInvite(nowhere)))).toBe('PEER_UNREACHABLE');
    const response = await a.run(() => previewRoute(ownerPost('/api/fleet/links/preview', { invite: 'hello' })));
    expect(response.status).toBe(400);
    expect((await response.json()).problem.code).toBe('INVITE_INVALID');
  });
});
