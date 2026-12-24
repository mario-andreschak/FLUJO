/**
 * The FLUJO tool server's fleet tools (#1890) against the real owner routes they call (#1894): ask, start a team,
 * read and change it, and wake or put a machine to sleep. The routes take only the owner's writes (JSON with
 * `X-Flujo-Owner-Action: 1`), so a page on another site cannot start any of it, and the tools must send that mark.
 * Only the work behind the routes is replaced; every guard runs as in FLUJO.
 */

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/fleet/power', () => ({ startFleetPower: () => undefined }));

const mockWork = {
  ask: jest.fn(), start: jest.fn(), read: jest.fn(), change: jest.fn(), power: jest.fn(), copy: jest.fn(), use: jest.fn(),
};
jest.mock('@/backend/services/fleet/remoteWork', () => ({
  ...jest.requireActual('@/backend/services/fleet/remoteWork'),
  askMachine: (...args: unknown[]) => mockWork.ask(...args),
  startTeamOn: (...args: unknown[]) => mockWork.start(...args),
  readTeamOn: (...args: unknown[]) => mockWork.read(...args),
  changeTeamOn: (...args: unknown[]) => mockWork.change(...args),
}));
jest.mock('@/backend/services/fleet/machines', () => ({ machineAction: (...args: unknown[]) => mockWork.power(...args) }));
jest.mock('@/backend/services/fleet/copy', () => ({
  ...jest.requireActual('@/backend/services/fleet/copy'),
  copyToMachine: (...args: unknown[]) => mockWork.copy(...args),
}));
jest.mock('@/backend/services/fleet/use', () => ({
  ...jest.requireActual('@/backend/services/fleet/use'),
  makeUsableHere: (...args: unknown[]) => mockWork.use(...args),
}));

import { callFleetTool, setFleetFetchForTests } from '../../mcp-servers/flujo/src/fleetTools';
import * as askRoute from '@/app/api/fleet/machines/[machineId]/ask/route';
import * as copyRoute from '@/app/api/fleet/machines/[machineId]/copy/route';
import * as removeRoute from '@/app/api/fleet/machines/[machineId]/remove/route';
import * as useRoute from '@/app/api/fleet/machines/[machineId]/use/route';
import * as teamsRoute from '@/app/api/fleet/machines/[machineId]/teams/route';
import * as teamRoute from '@/app/api/fleet/machines/[machineId]/teams/[teamId]/route';
import * as actionsRoute from '@/app/api/fleet/machines/[machineId]/actions/route';

const BASE = 'http://127.0.0.1:4317';
const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const TEAM = 'team-abc123-0123abcd';
const DIRECTORY = { machines: [{ machineId: MACHINE, name: 'GPU Box', kind: 'runpod', state: 'online' }] };
const TEAM_MEMBERS = [{ name: 'boss', role: 'lead' }, { name: 'ana', role: 'builder' }, { name: 'rita', role: 'reviewer' }];

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** This FLUJO's routes, as Next.js would call them for the tool server's loopback requests. */
function routeOf(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
  const machine = /^\/api\/fleet\/machines\/([^/]+)\/(ask|copy|use|teams|actions)(?:\/([^/]+))?$/.exec(pathname);
  if (!machine) return null;
  const [, machineId, kind, teamId] = machine;
  const routes: Record<string, Record<string, unknown>> = { ask: askRoute, copy: copyRoute, use: useRoute, actions: actionsRoute, teams: teamId ? teamRoute : teamsRoute };
  const handler = routes[kind][method] as Handler | undefined;
  return handler ? { handler, params: { machineId, ...(teamId ? { teamId: decodeURIComponent(teamId) } : {}) } } : null;
}

async function serve(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  if (url.pathname === '/api/fleet/directory') return Response.json(DIRECTORY);
  const route = routeOf(method, url.pathname);
  if (!route) return Response.json({ error: `no route ${method} ${url.pathname}` }, { status: 404 });
  const headers = new Headers(init?.headers);
  headers.set('host', url.host);
  const request = new Request(url, { method, headers, ...(init?.body === undefined ? {} : { body: init.body as string }) });
  return route.handler(request, { params: Promise.resolve(route.params) });
}

const textOf = (result: { content: Array<{ type: string; text?: string }> }) => result.content[0].text ?? '';
const saved = { ...process.env };

beforeEach(() => {
  for (const mock of Object.values(mockWork)) mock.mockReset();
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  process.env.FLUJO_BASE_URL = BASE;
  setFleetFetchForTests(serve);
});

afterEach(() => {
  process.env = { ...saved };
  setFleetFetchForTests(undefined);
  jest.restoreAllMocks();
});

describe('the fleet tools reach the guarded routes as the owner', () => {
  it('fleet_ask asks through the ask route', async () => {
    mockWork.ask.mockResolvedValue({ machineId: MACHINE, asked: 'flow-FLUJO', answer: 'Done.', conversationId: 'c-1' });
    const result = await callFleetTool('fleet_ask', { machine: 'GPU Box', message: 'Run the tests' });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(textOf(result))).toMatchObject({ answer: 'Done.', conversationId: 'c-1' });
    expect(mockWork.ask).toHaveBeenCalledWith(MACHINE, expect.objectContaining({ message: 'Run the tests' }), expect.any(AbortSignal));
  });

  it('fleet_start_team starts a team with a lead, a builder and a reviewer', async () => {
    mockWork.start.mockResolvedValue({ machineId: MACHINE, teamId: TEAM, conversationId: 'c-9' });
    const result = await callFleetTool('fleet_start_team', { machine: MACHINE, goal: 'Ship it', members: TEAM_MEMBERS });
    expect(JSON.parse(textOf(result))).toMatchObject({ teamId: TEAM });
    expect(mockWork.start).toHaveBeenCalledWith(MACHINE, expect.objectContaining({ goal: 'Ship it', members: TEAM_MEMBERS }));
  });

  it('fleet_team reads the team and passes member changes on with the bodies the team API takes', async () => {
    mockWork.read.mockResolvedValue({ team: { status: 'working' } });
    mockWork.change.mockResolvedValue({ team: { status: 'working' } });
    expect(JSON.parse(textOf(await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'status' }))).team).toEqual({ status: 'working' });
    for (const [args, body] of [
      [{ action: 'pause' }, { action: 'pause' }],
      [{ action: 'message', text: 'Focus on tests' }, { action: 'message', text: 'Focus on tests' }],
      [{ action: 'message', text: 'Too long', taskId: 'part-1' }, { action: 'message', text: 'Too long', taskId: 'part-1' }],
      [{ action: 'add-task', name: 'ana', text: 'Fix the login page' }, { action: 'add-task', name: 'ana', text: 'Fix the login page' }],
      [{ action: 'change-task', taskId: 'part-1', text: 'Shorter', acceptance: 'One page' }, { action: 'change-task', taskId: 'part-1', text: 'Shorter', acceptance: 'One page' }],
      [{ action: 'change-task', taskId: 'part-1', name: '' }, { action: 'change-task', taskId: 'part-1', name: null }],
      [{ action: 'change-task', taskId: 'part-1', takenBack: true }, { action: 'change-task', taskId: 'part-1', takenBack: true }],
      [{ action: 'add-member', name: 'cy', model: 'Qwen', instructions: 'Docs' }, { action: 'add-member', member: { name: 'cy', role: 'builder', model: 'Qwen', instructions: 'Docs' } }],
      [{ action: 'set-member', name: 'ana', effort: 'high', memberMachineId: '' }, { action: 'set-member', name: 'ana', effort: 'high', machineId: '' }],
      [{ action: 'replace-member', name: 'ana', model: 'Qwen', instructions: 'ignored' }, { action: 'replace-member', name: 'ana', model: 'Qwen' }],
      [{ action: 'retire-member', name: 'cy' }, { action: 'retire-member', name: 'cy' }],
      [{ action: 'stop-member', name: 'ana' }, { action: 'stop-member', member: 'ana' }],
    ] as const) {
      const result = await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, ...args });
      expect([args.action, result.isError]).toEqual([args.action, undefined]);
      expect(mockWork.change).toHaveBeenLastCalledWith(MACHINE, TEAM, body, undefined);
    }
    expect(textOf(await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'retire-member' }))).toBe('Say which member (name) for retire-member.');
  });

  it('fleet_power wakes and puts a machine to sleep through the actions route', async () => {
    mockWork.power.mockResolvedValue({ machineId: MACHINE, state: 'online' });
    const result = await callFleetTool('fleet_power', { machine: 'GPU Box', action: 'wake' });
    expect(result.isError).toBeUndefined();
    expect(mockWork.power).toHaveBeenCalledWith(MACHINE, { action: 'wake' });
  });
});

describe('the routes refuse writes without the owner\'s mark', () => {
  const marks = { host: '127.0.0.1:4317', 'content-type': 'application/json', 'x-flujo-owner-action': '1' };
  const post = (path: string, headers: Record<string, string>, body: unknown, method = 'POST') =>
    new Request(`${BASE}${path}`, { method, headers, body: JSON.stringify(body) });
  const params = (value: Record<string, string>) => ({ params: Promise.resolve(value) }) as never;

  it.each([
    ['a plain-text post from another page', { host: '127.0.0.1:4317', 'content-type': 'text/plain' }],
    ['JSON without the owner\'s mark', { host: '127.0.0.1:4317', 'content-type': 'application/json' }],
    ['the owner\'s mark from another site', { ...marks, 'sec-fetch-site': 'cross-site' }],
  ])('%s starts nothing', async (_what, headers) => {
    const machine = { machineId: MACHINE };
    const refused = [
      await askRoute.POST(post(`/api/fleet/machines/${MACHINE}/ask`, headers, { message: 'hi' }), params(machine)),
      await copyRoute.POST(post(`/api/fleet/machines/${MACHINE}/copy`, headers, { items: [{ kind: 'login', id: 'codex' }], withSecrets: true }), params(machine)),
      await removeRoute.POST(post(`/api/fleet/machines/${MACHINE}/remove`, headers, { kind: 'flow', name: 'Writer' }), params(machine)),
      await useRoute.POST(post(`/api/fleet/machines/${MACHINE}/use`, headers, { kind: 'model', id: 'q' }), params(machine)),
      await teamsRoute.POST(post(`/api/fleet/machines/${MACHINE}/teams`, headers, { goal: 'x', members: TEAM_MEMBERS }), params(machine)),
      await teamRoute.PATCH(post(`/api/fleet/machines/${MACHINE}/teams/${TEAM}`, headers, { action: 'stop' }, 'PATCH'), params({ ...machine, teamId: TEAM })),
    ];
    expect(refused.map(answer => answer.status)).toEqual([403, 403, 403, 403, 403, 403]);
    for (const mock of Object.values(mockWork)) expect(mock).not.toHaveBeenCalled();
  });

  it('the owner\'s own JSON write with the mark goes through', async () => {
    mockWork.change.mockResolvedValue({ team: { status: 'stopped' } });
    const answer = await teamRoute.PATCH(post(`/api/fleet/machines/${MACHINE}/teams/${TEAM}?teamWorkspace=team-b`, marks, { action: 'stop' }, 'PATCH'), params({ machineId: MACHINE, teamId: TEAM }));
    expect(answer.status).toBe(200);
    expect(mockWork.change).toHaveBeenCalledWith(MACHINE, TEAM, { action: 'stop' }, 'team-b');
  });
});
