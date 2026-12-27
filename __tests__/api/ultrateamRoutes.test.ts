/** @jest-environment node */
/** The team API (#1870, #1880, #1889): start, change and read a team; a member's turn and board tools across machines. */

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/utils/http/localRequest', () => ({ assertLocalRequest: () => null }));

const service = {
  loadUltrateam: jest.fn(), viewUltrateam: jest.fn(), listUltrateams: jest.fn(), listChatUltrateams: jest.fn(),
  startUltrateamTeam: jest.fn(), pauseUltrateam: jest.fn(), resumeUltrateam: jest.fn(), stopUltrateam: jest.fn(), stopUltrateamMember: jest.fn(),
  messageUltrateamLead: jest.fn(), addUltrateamMember: jest.fn(), addUltrateamTask: jest.fn(), changeUltrateamTask: jest.fn(), setUltrateamMember: jest.fn(), replaceUltrateamMember: jest.fn(),
  retireUltrateamMember: jest.fn(), pageUltrateamEvents: jest.fn(), listTeamModelChoices: jest.fn(), memberMachineChoices: jest.fn(),
};
jest.mock('@/backend/services/ultrateam', () => {
  const { UltrateamActionError } = jest.requireActual('@/backend/services/ultrateam/teamErrors');
  const { readEventsLimit } = jest.requireActual('@/backend/services/ultrateam/teamEvents');
  return new Proxy({ UltrateamActionError, readEventsLimit }, {
    get: (target: Record<string, unknown>, name: string) => target[name] ?? ((...args: unknown[]) => (service as Record<string, jest.Mock>)[name](...args)),
  });
});
jest.mock('@/backend/services/ultrateam/teamEvents', () => ({ ...jest.requireActual('@/backend/services/ultrateam/teamEvents') }));
let principal: { peerId: string; scopes: string[] } | null = null;
jest.mock('@/backend/services/fleet/internalAuth', () => ({
  readFleetPrincipal: async () => principal,
  checkFleetPrincipal: async () => (principal ? { kind: 'fleet', principal } : { kind: 'none' }),
  fleetAccountPrincipal: async () => ({ multiUser: false }),
}));
const answerMemberBoard = jest.fn();
jest.mock('@/backend/services/ultrateam/memberBoard', () => ({ answerMemberBoard: (...args: unknown[]) => answerMemberBoard(...args) }));
const remote = { serveRemoteTurn: jest.fn(), cancelServedTurn: jest.fn() };
jest.mock('@/backend/services/ultrateam/remoteMembers', () => ({
  ...jest.requireActual('@/backend/services/ultrateam/remoteMembers'),
  serveRemoteTurn: (...args: unknown[]) => remote.serveRemoteTurn(...args),
  cancelServedTurn: (...args: unknown[]) => remote.cancelServedTurn(...args),
}));
jest.mock('@/backend/services/projects/projectStore', () => ({ loadProjectState: async () => ({ projects: ['/home/me/docs'] }) }));
const fleetJson = jest.fn();
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: (...args: unknown[]) => fleetJson(...args), fleetFetch: jest.fn() }));

import { POST as startTeam } from '@/app/api/ultrateam/route';
import { GET as readTeam, PATCH as changeTeam } from '@/app/api/ultrateam/[teamId]/route';
import { GET as readEvents } from '@/app/api/ultrateam/[teamId]/events/route';
import { POST as boardCall } from '@/app/api/ultrateam/[teamId]/members/[member]/board/route';
import { DELETE as stopTurn, POST as runTurn } from '@/app/api/ultrateam/remote/turn/route';
import { GET as readModels } from '@/app/api/ultrateam/models/route';
import { UltrateamActionError } from '@/backend/services/ultrateam/teamErrors';
import { FleetError } from '@/backend/services/fleet/errors';

const TEAM = 'team-k1-0123abcd';
const json = (url: string, method: string, body?: unknown) => new Request(`http://localhost${url}`, {
  method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const team = (teamId = TEAM) => ({ params: Promise.resolve({ teamId }) });

describe('the Ultrateam API', () => {
  beforeEach(() => {
    for (const mock of Object.values(service)) mock.mockReset();
    answerMemberBoard.mockReset(); remote.serveRemoteTurn.mockReset(); remote.cancelServedTurn.mockReset(); fleetJson.mockReset(); principal = null;
    service.loadUltrateam.mockResolvedValue({ teamId: TEAM, members: [{ name: 'ana' }] });
    service.viewUltrateam.mockImplementation(async (record: { teamId: string }) => ({ teamId: record.teamId, view: true }));
  });

  it('POST /api/ultrateam starts a team and answers its id and chat', async () => {
    service.startUltrateamTeam.mockResolvedValue({ teamId: TEAM, conversationId: 'chat-new' });
    const response = await startTeam(json('/api/ultrateam', 'POST', { goal: 'g', members: [] }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ teamId: TEAM, conversationId: 'chat-new' });
    service.startUltrateamTeam.mockRejectedValue(new UltrateamActionError('The team was not started:\n- goal: say what the team should achieve.'));
    const refused = await startTeam(json('/api/ultrateam', 'POST', {}));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toMatch(/goal: say what/);
    service.startUltrateamTeam.mockRejectedValue(new Error('disk full'));
    const broken = await startTeam(json('/api/ultrateam', 'POST', {}));
    expect(broken.status).toBe(500);
    expect((await broken.json()).error).toBe('Starting the team failed: disk full');
  });

  it.each([
    [{ action: 'message', text: 'hi' }, 'messageUltrateamLead', [TEAM, 'hi', undefined]],
    [{ action: 'message', text: 'hi', taskId: 'part-1' }, 'messageUltrateamLead', [TEAM, 'hi', 'part-1']],
    [{ action: 'add-task', name: 'ana', text: 'Fix it', operationId: '64c4f693-ef51-4f6a-90f0-34002ae801c1' }, 'addUltrateamTask', [TEAM, { action: 'add-task', name: 'ana', text: 'Fix it', operationId: '64c4f693-ef51-4f6a-90f0-34002ae801c1' }]],
    [{ action: 'change-task', taskId: 'part-1', name: null }, 'changeUltrateamTask', [TEAM, { action: 'change-task', taskId: 'part-1', name: null }, 'person']],
    [{ action: 'add-member', member: { name: 'bea' } }, 'addUltrateamMember', [TEAM, { role: 'builder', name: 'bea' }]],
    [{ action: 'set-member', name: 'ana', effort: 'high' }, 'setUltrateamMember', [TEAM, { action: 'set-member', name: 'ana', effort: 'high' }]],
    [{ action: 'replace-member', name: 'ana', model: 'm' }, 'replaceUltrateamMember', [TEAM, { action: 'replace-member', name: 'ana', model: 'm' }]],
    [{ action: 'retire-member', name: 'ana' }, 'retireUltrateamMember', [TEAM, 'ana']],
    [{ action: 'pause' }, 'pauseUltrateam', [TEAM, 'person']],
  ])('PATCH %j calls %s and answers the team as it is now', async (body, name, args) => {
    (service as Record<string, jest.Mock>)[name].mockResolvedValue({ teamId: TEAM });
    const response = await changeTeam(json(`/api/ultrateam/${TEAM}`, 'PATCH', body), team());
    expect(response.status).toBe(200);
    expect((service as Record<string, jest.Mock>)[name]).toHaveBeenCalledWith(...args);
    expect(await response.json()).toEqual({ team: { teamId: TEAM, view: true } });
  });

  it('PATCH change-task answers the id of the task it changed or made, and GET shows the changes of the task asked for', async () => {
    service.changeUltrateamTask.mockResolvedValue({ taskId: 'part-1-2' });
    const changed = await changeTeam(json(`/api/ultrateam/${TEAM}`, 'PATCH', { action: 'change-task', taskId: 'part-1', text: 'Again' }), team());
    expect(await changed.json()).toEqual({ team: { teamId: TEAM, view: true }, task: 'part-1-2' });
    service.memberMachineChoices.mockResolvedValue([]);
    await readTeam(json(`/api/ultrateam/${TEAM}?changesOf=part-1`, 'GET'), team());
    expect(service.viewUltrateam).toHaveBeenLastCalledWith(expect.objectContaining({ teamId: TEAM }), 'part-1', undefined);
    await readTeam(json(`/api/ultrateam/${TEAM}?changesOf=part-1&file=docs%2Fguide.md`, 'GET'), team());
    expect(service.viewUltrateam).toHaveBeenLastCalledWith(expect.objectContaining({ teamId: TEAM }), 'part-1', 'docs/guide.md');
  });

  it('PATCH answers a refused change with its words and status, and lists the actions for an unknown one', async () => {
    service.retireUltrateamMember.mockRejectedValue(new UltrateamActionError('ana still owns open work (part-1). Replace it instead.', 409));
    const refused = await changeTeam(json(`/api/ultrateam/${TEAM}`, 'PATCH', { action: 'retire-member', name: 'ana' }), team());
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'ana still owns open work (part-1). Replace it instead.' });
    const unknown = await changeTeam(json(`/api/ultrateam/${TEAM}`, 'PATCH', { action: 'promote' }), team());
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error).toMatch(/replace-member \{name, model\?, effort\?, machineId\?\} or retire-member \{name\}/);
    expect((await changeTeam(json('/api/ultrateam/x', 'PATCH', { action: 'pause' }), team('x'))).status).toBe(400);
    service.loadUltrateam.mockResolvedValue(null);
    expect((await changeTeam(json(`/api/ultrateam/${TEAM}`, 'PATCH', { action: 'pause' }), team())).status).toBe(404);
  });

  it('GET /events pages the history and checks the cursor and limit', async () => {
    service.pageUltrateamEvents.mockResolvedValue({ events: [{ topic: 'team', type: 'paused', at: 'x' }], cursor: 'ue1:abc', more: false });
    const response = await readEvents(json(`/api/ultrateam/${TEAM}/events?after=ue1:xyz&limit=50`, 'GET'), team());
    expect(response.status).toBe(200);
    expect(service.pageUltrateamEvents).toHaveBeenCalledWith(TEAM, { after: 'ue1:xyz', limit: 50 });
    expect(await response.json()).toEqual({ events: [{ topic: 'team', type: 'paused', at: 'x' }], cursor: 'ue1:abc', more: false });
    expect((await readEvents(json(`/api/ultrateam/${TEAM}/events?limit=5000`, 'GET'), team())).status).toBe(400);
  });

  it('a member\'s turn and board tools answer only linked machines', async () => {
    const turn = { teamId: TEAM, member: 'ana', homeWorkspace: 'default-workspace', goal: 'g', label: 'ana', prompt: 'p', childConversationId: 'c-ana', continueConversation: false };
    const denied = await runTurn(json('/api/ultrateam/remote/turn', 'POST', turn));
    expect(denied.status).toBe(403);
    expect((await denied.json()).problem).toMatchObject({ code: 'SCOPE_DENIED' });
    principal = { peerId: 'home-1', scopes: ['chat'] };
    remote.serveRemoteTurn.mockReturnValue(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"type":"alive"}\n')); controller.close(); } }));
    const streamed = await runTurn(json('/api/ultrateam/remote/turn', 'POST', turn));
    expect(streamed.headers.get('content-type')).toMatch(/application\/x-ndjson/);
    expect(await streamed.text()).toBe('{"type":"alive"}\n');
    expect(remote.serveRemoteTurn).toHaveBeenCalledWith('home-1', turn, expect.any(AbortSignal));
    expect((await runTurn(json('/api/ultrateam/remote/turn', 'POST', { ...turn, teamId: 'nope' }))).status).toBe(400);
    remote.cancelServedTurn.mockReturnValue(true);
    expect(await (await stopTurn(json(`/api/ultrateam/remote/turn?teamId=${TEAM}&member=ana`, 'DELETE'))).json()).toEqual({ stopped: true });
    expect(remote.cancelServedTurn).toHaveBeenCalledWith('home-1', TEAM, 'ana');

    answerMemberBoard.mockResolvedValue({ status: 200, body: { jsonrpc: '2.0', id: 1, result: { tools: [] } } });
    const boardAnswer = await boardCall(json(`/api/ultrateam/${TEAM}/members/ana/board`, 'POST', { id: 1, method: 'tools/list' }), { params: Promise.resolve({ teamId: TEAM, member: 'ana' }) });
    expect(await boardAnswer.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    expect(answerMemberBoard).toHaveBeenCalledWith(principal, TEAM, 'ana', { id: 1, method: 'tools/list' });
  });

  it('GET /models lists this machine\'s AIs or asks a linked machine, and names a machine it cannot reach', async () => {
    service.listTeamModelChoices.mockResolvedValue([{ id: 'm1', name: 'Smart', efforts: ['low', 'high'] }]);
    expect(await (await readModels(json('/api/ultrateam/models', 'GET'))).json()).toEqual({ models: [{ id: 'm1', name: 'Smart', efforts: ['low', 'high'] }], folders: [{ path: '/home/me/docs', name: 'docs' }] });
    fleetJson.mockResolvedValue({ models: [{ id: 'r1', name: 'Qwen', efforts: [] }] });
    expect(await (await readModels(json('/api/ultrateam/models?machineId=laptop-2', 'GET'))).json()).toEqual({ models: [{ id: 'r1', name: 'Qwen', efforts: [] }] });
    expect(fleetJson).toHaveBeenCalledWith('laptop-2', '/api/ultrateam/models', expect.objectContaining({ timeoutMs: 30_000 }));
    fleetJson.mockRejectedValue(FleetError.of('PEER_UNREACHABLE', 'The machine laptop-2 cannot be reached.'));
    const unreachable = await readModels(json('/api/ultrateam/models?machineId=laptop-2', 'GET'));
    expect(unreachable.status).toBe(502);
    expect(await unreachable.json()).toMatchObject({ error: 'The machine laptop-2 cannot be reached.', problem: { code: 'PEER_UNREACHABLE' } });
  });

  it('GET /models reads a machine through the machine that hosts the team, and a linked machine cannot read a third one here (#1894)', async () => {
    fleetJson.mockResolvedValue({ models: [{ id: 'g1', name: 'Big', efforts: [] }] });
    const through = await readModels(json('/api/ultrateam/models?machineId=m_gpubox&through=m_studiopc', 'GET'));
    expect(await through.json()).toEqual({ models: [{ id: 'g1', name: 'Big', efforts: [] }] });
    expect(fleetJson).toHaveBeenCalledWith('m_studiopc', '/api/ultrateam/models?machineId=m_gpubox', expect.objectContaining({ timeoutMs: 60_000 }));
    expect((await readModels(json('/api/ultrateam/models?through=m_studiopc', 'GET'))).status).toBe(400);
    expect((await readModels(json('/api/ultrateam/models?machineId=m_gpubox&through=bad%20id', 'GET'))).status).toBe(400);
    fleetJson.mockClear();
    principal = { peerId: 'm_abcdefghijklmnopqrstuvwxyz', scopes: ['chat'] };
    const marked = await readModels(json('/api/ultrateam/models?machineId=m_gpubox', 'GET'));
    expect(marked.status).toBe(403);
    expect(await marked.json()).toMatchObject({ problem: { code: 'SCOPE_DENIED', message: 'A connected machine can only read the AIs of the machine it calls.' } });
    expect(fleetJson).not.toHaveBeenCalled();
  });

  it('GET /[teamId] names the machines a member can be placed on, or why they cannot be read (#1894)', async () => {
    service.memberMachineChoices.mockResolvedValue([{ machineId: 'm_gpubox', name: 'GPU Box' }]);
    expect(await (await readTeam(json(`/api/ultrateam/${TEAM}`, 'GET'), team())).json()).toEqual({ team: { teamId: TEAM, view: true }, machines: [{ machineId: 'm_gpubox', name: 'GPU Box' }] });
    service.memberMachineChoices.mockRejectedValue(new Error('The links file is busy.'));
    const answer = await readTeam(json(`/api/ultrateam/${TEAM}`, 'GET'), team());
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ team: { teamId: TEAM, view: true }, machinesProblem: 'The links file is busy.' });
  });
});
