/** @jest-environment node */
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { board } from './fakeFactoryTeam';

jest.mock('flujo-factory/team', () => jest.requireActual('./fakeFactoryTeam'), { virtual: true });

const fleetFetch = jest.fn();
jest.mock('@/backend/services/fleet/client', () => ({ fleetFetch: (...args: unknown[]) => fleetFetch(...args) }));
const ensureAwake = jest.fn(async () => undefined);
jest.mock('@/backend/services/fleet/machines', () => ({ ensureAwake: (...args: unknown[]) => ensureAwake(...(args as [])) }));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: async (id: string) => ({ machineId: id, card: { name: 'Studio PC' } }) }));
const startHelper = jest.fn();
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({ startHelper: (...args: unknown[]) => startHelper(...args) }));
const createTeamChat = jest.fn(async (options: { conversationId: string }) => options.conversationId);
jest.mock('@/backend/services/ultrateam/teamChat', () => ({
  createTeamChat: (...args: unknown[]) => createTeamChat(...(args as [{ conversationId: string }])),
  resolveTeamModel: async (ref?: string) => (ref === 'unknown' ? null : { id: `id-of-${ref ?? 'first'}` }),
}));
jest.mock('@/backend/services/ultrateam/chatDelivery', () => ({ deliverTeamMessageToChat: jest.fn(async () => undefined), flushTeamOutbox: jest.fn() }));
const records = new Map<string, UltrateamRecord>();
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  ULTRATEAM_GOAL_TASK: 'goal',
  ultrateamDirectory: (id: string) => `/data/ultrateam/${id}`,
  ultrateamBoardPath: (id: string) => `/data/ultrateam/${id}/board.sqlite`,
  loadUltrateam: async (id: string) => records.get(id) ?? null,
  listUltrateams: async () => [...records.values()],
  mutateUltrateam: async () => null,
}));

import { FleetError } from '@/backend/services/fleet/errors';
import { executeToolSetTool, isToolSetRegistered, toolSetToolsFor } from '@/backend/execution/flow/toolSets';
import {
  REMOTE_TURN_PATH, boardEndpointPath, cancelServedTurn, checkRemoteTurnRequest, relayToolSetName, remoteTeamChatId, runRemoteTurn, serveRemoteTurn,
  type RemoteTurnRequest,
} from '@/backend/services/ultrateam/remoteMembers';
import { answerMemberBoard } from '@/backend/services/ultrateam/memberBoard';
import { ensureUltrateamRunning, isTeamWorkingElsewhere, runningTurnMachine, stopUltrateam } from '@/backend/services/ultrateam/teamRunner';

async function until(done: () => boolean): Promise<void> {
  for (let step = 0; step < 2000 && !done(); step += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(done()).toBe(true);
}

const TEAM = 'team-k1-0123abcd';
const request: RemoteTurnRequest = {
  teamId: TEAM, member: 'ana', homeWorkspace: 'default-workspace', goal: 'Write a guide', label: 'ana · Ultrateam builder',
  prompt: 'claim part-1', childConversationId: 'c-ana', continueConversation: false, model: 'qwen', effort: 'high',
};

function ndjson(lines: unknown[], { end = true }: { end?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      if (end) controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
}

async function readLines(stream: ReadableStream<Uint8Array>): Promise<Array<Record<string, unknown>>> {
  const text = await new Response(stream).text();
  return text.trim().split('\n').map((line) => JSON.parse(line));
}

describe('members on other machines (#1889)', () => {
  beforeEach(() => { fleetFetch.mockReset(); startHelper.mockReset(); ensureAwake.mockClear(); createTeamChat.mockClear(); board.reset(); records.clear(); });

  describe('home: running a member\'s turn on its machine', () => {
    it('wakes the machine, asks it to run the turn and reads the answer as it streams', async () => {
      fleetFetch.mockResolvedValue(ndjson([
        { type: 'started', childConversationId: 'c-ana', chatConversationId: 'fleet-team-x' }, { type: 'alive' },
        { type: 'result', result: { status: 'completed', text: 'Done.', childConversationId: 'other', usage: { inputTokens: 5, outputTokens: 6 } } },
      ]));
      const result = await runRemoteTurn('laptop-2', request, new AbortController().signal);
      expect(ensureAwake).toHaveBeenCalledWith('laptop-2');
      expect(fleetFetch).toHaveBeenCalledWith('laptop-2', REMOTE_TURN_PATH, expect.objectContaining({ method: 'POST', body: JSON.stringify(request) }));
      expect(result).toEqual({ status: 'completed', text: 'Done.', childConversationId: 'c-ana', usage: { inputTokens: 5, outputTokens: 6 } });
    });

    it('turns a machine that is off, busy or lost into a turn that waits for the machine, with its own words (#1894)', async () => {
      fleetFetch.mockRejectedValueOnce(FleetError.of('PEER_UNREACHABLE', 'The machine laptop-2 cannot be reached.', { detail: 'last seen 5 minutes ago' }));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).toMatchObject({ unreachable: true, error: 'The machine laptop-2 cannot be reached. (last seen 5 minutes ago)' });
      fleetFetch.mockRejectedValueOnce(new Error('socket hang up'));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).toMatchObject({ unreachable: true });
      fleetFetch.mockResolvedValueOnce(Response.json({ error: 'Busy' }, { status: 503 }));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).toMatchObject({ unreachable: true, error: expect.stringMatching(/refused to run ana's turn\. \(Busy\)/) });
      fleetFetch.mockResolvedValueOnce(Response.json({ problem: { code: 'MACHINE_BUSY', message: 'The machine is busy.' } }, { status: 409 }));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).toMatchObject({ unreachable: true });
      fleetFetch.mockResolvedValueOnce(ndjson([{ type: 'alive' }]));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).toMatchObject({ unreachable: true, error: expect.stringMatching(/ended the turn without an answer/) });
    });

    it('counts a lasting refusal (no link, a missing scope, a request that does not fit) as a failed turn, so the team hears of it (#1894)', async () => {
      fleetFetch.mockResolvedValueOnce(Response.json({ error: 'Forbidden', problem: { code: 'SCOPE_DENIED', message: 'This machine may not run chats for you.', detail: 'missing scope chat', action: 'Grant chat on the Fleet page.' } }, { status: 403 }));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).toEqual({
        childConversationId: 'c-ana', status: 'failed', error: 'This machine may not run chats for you. (missing scope chat) Grant chat on the Fleet page.',
      });
      fleetFetch.mockRejectedValueOnce(FleetError.of('LINK_REVOKED', 'The link to laptop-2 was removed.'));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).not.toHaveProperty('unreachable');
      fleetFetch.mockRejectedValueOnce(FleetError.of('NOT_LINKED', 'laptop-2 is not linked.'));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).not.toHaveProperty('unreachable');
      fleetFetch.mockResolvedValueOnce(Response.json({ error: 'Invalid model' }, { status: 400 }));
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).toMatchObject({ status: 'failed', error: expect.stringMatching(/Invalid model/) });
      ensureAwake.mockRejectedValueOnce(FleetError.of('PROVIDER_AUTH_REJECTED', 'The cloud provider refused the saved key.') as never);
      expect(await runRemoteTurn('laptop-2', request, new AbortController().signal)).not.toHaveProperty('unreachable');
    });

    it('passes on a turn that ran there and failed as the agent\'s own failure', async () => {
      fleetFetch.mockResolvedValueOnce(ndjson([{ type: 'result', result: { status: 'failed', error: 'The model is down.', childConversationId: 'x' } }]));
      const result = await runRemoteTurn('laptop-2', request, new AbortController().signal);
      expect(result).toEqual({ status: 'failed', error: 'The model is down.', childConversationId: 'c-ana' });
    });

    it('stops the turn on the machine when the member is stopped at home', async () => {
      const controller = new AbortController();
      fleetFetch.mockImplementation(async (_machine: string, path: string, init: { method?: string; signal?: AbortSignal }) => {
        if (init.method === 'DELETE') return Response.json({ stopped: true });
        return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      });
      const turn = runRemoteTurn('laptop-2', request, controller.signal);
      await new Promise((resolve) => setImmediate(resolve));
      controller.abort();
      expect(await turn).toEqual({ childConversationId: 'c-ana', status: 'cancelled' });
      expect(fleetFetch).toHaveBeenCalledWith('laptop-2', `${REMOTE_TURN_PATH}?teamId=${TEAM}&member=ana`, expect.objectContaining({ method: 'DELETE' }));
    });

    it('counts a machine that goes silent during a turn as a lost connection', async () => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
      try {
        fleetFetch.mockResolvedValue(ndjson([{ type: 'started', childConversationId: 'c-ana', chatConversationId: 'x' }], { end: false }));
        const turn = runRemoteTurn('laptop-2', request, new AbortController().signal);
        for (let step = 0; step < 5; step += 1) await new Promise((resolve) => setImmediate(resolve));
        jest.advanceTimersByTime(91_000);
        expect(await turn).toMatchObject({ unreachable: true, error: expect.stringMatching(/Lost contact with the machine laptop-2: no word from it for 90 seconds/) });
      } finally { jest.useRealTimers(); }
    });
  });

  describe('the member\'s machine: running a turn for another machine\'s team', () => {
    it('runs the turn under a chat for the team, with its AI and effort and board tools that call back home', async () => {
      const homeCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
      fleetFetch.mockImplementation(async (machine: string, path: string, init: { body: string }) => {
        expect(machine).toBe('home-1');
        const body = JSON.parse(init.body);
        homeCalls.push({ path, body });
        if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'factory_workflow', description: 'The job board.', inputSchema: { type: 'object' } }] } });
        return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"actions":[]}' }], structuredContent: { actions: [] } } });
      });
      let toolResult: unknown;
      startHelper.mockImplementation(async (helper: { toolSets: string[]; childConversationId: string }) => {
        expect(isToolSetRegistered(helper.toolSets[0])).toBe(true);
        toolSetToolsFor(helper.toolSets, { conversationId: helper.childConversationId });
        toolResult = await executeToolSetTool('factory_workflow', { action: 'next' }, { conversationId: helper.childConversationId });
        return { status: 'completed', text: 'ok', childConversationId: helper.childConversationId };
      });
      const lines = await readLines(serveRemoteTurn('home-1', request, new AbortController().signal));
      expect(lines.map((line) => line.type)).toEqual(['started', 'result']);
      expect(lines[1]).toMatchObject({ result: { status: 'completed', childConversationId: 'c-ana' } });
      expect(createTeamChat).toHaveBeenCalledWith({ conversationId: remoteTeamChatId('home-1', TEAM), title: 'Team from Studio PC: Write a guide', modelId: 'id-of-qwen' });
      expect(startHelper).toHaveBeenCalledWith(expect.objectContaining({
        parentConversationId: remoteTeamChatId('home-1', TEAM), childConversationId: 'c-ana', model: 'id-of-qwen', modelOverrides: { reasoningEffort: 'high' },
        toolSets: [relayToolSetName('home-1', TEAM, 'ana')], deliverToParent: false, prompt: 'claim part-1',
      }));
      expect(homeCalls.map((call) => [call.path, call.body.method])).toEqual([
        [boardEndpointPath(TEAM, 'ana', 'default-workspace'), 'tools/list'],
        [boardEndpointPath(TEAM, 'ana', 'default-workspace'), 'tools/call'],
      ]);
      expect(homeCalls[1].body.params).toEqual({ name: 'factory_workflow', arguments: { action: 'next' } });
      expect(toolResult).toEqual({ success: true, data: { actions: [] } });
      expect(isToolSetRegistered(relayToolSetName('home-1', TEAM, 'ana'))).toBe(false);
    });

    it('answers a failed turn when this machine lacks the AI or cannot reach the board', async () => {
      const lines = await readLines(serveRemoteTurn('home-1', { ...request, model: 'unknown' }, new AbortController().signal));
      expect(lines.at(-1)).toMatchObject({ type: 'result', result: { status: 'failed', error: 'This machine has no AI called "unknown". Pick one of its AIs for the member.' } });
      fleetFetch.mockRejectedValue(FleetError.of('PEER_UNREACHABLE', 'The home machine cannot be reached.'));
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
      try {
        const stream = serveRemoteTurn('home-1', request, new AbortController().signal);
        const reading = readLines(stream);
        for (let step = 0; step < 20; step += 1) { await new Promise((resolve) => setImmediate(resolve)); jest.advanceTimersByTime(1_000); }
        expect((await reading).at(-1)).toMatchObject({ result: { status: 'failed', error: 'The home machine cannot be reached.' } });
      } finally { jest.useRealTimers(); }
      expect(startHelper).not.toHaveBeenCalled();
    });

    it('stops a running turn when home asks', async () => {
      fleetFetch.mockImplementation(async () => Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
      startHelper.mockImplementation((helper: { signal: AbortSignal; childConversationId: string }) => new Promise((resolve) => {
        helper.signal.addEventListener('abort', () => resolve({ status: 'cancelled', childConversationId: helper.childConversationId }));
      }));
      const reading = readLines(serveRemoteTurn('home-1', request, new AbortController().signal));
      for (let step = 0; step < 20 && !startHelper.mock.calls.length; step += 1) await new Promise((resolve) => setImmediate(resolve));
      expect(cancelServedTurn('home-1', TEAM, 'ana')).toBe(true);
      expect((await reading).at(-1)).toMatchObject({ result: { status: 'cancelled' } });
      expect(cancelServedTurn('home-1', TEAM, 'ana')).toBe(false);
    });

    it('starts the member\'s next turn only when the one before has ended: both use the same conversation (#1918)', async () => {
      fleetFetch.mockImplementation(async () => Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
      let end!: () => void;
      startHelper.mockImplementationOnce(() => new Promise((resolve) => { end = () => resolve({ status: 'cancelled', childConversationId: 'c-ana' }); }))
        .mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      const first = readLines(serveRemoteTurn('home-1', request, new AbortController().signal));
      await until(() => startHelper.mock.calls.length === 1);
      const second = readLines(serveRemoteTurn('home-1', { ...request, continueConversation: true }, new AbortController().signal));
      expect(startHelper.mock.calls[0][0].signal.aborted).toBe(true);
      for (let step = 0; step < 20; step += 1) await new Promise((resolve) => setImmediate(resolve));
      expect(startHelper).toHaveBeenCalledTimes(1);
      end();
      expect((await first).at(-1)).toMatchObject({ result: { status: 'cancelled' } });
      expect((await second).at(-1)).toMatchObject({ result: { status: 'completed' } });
    });

    it('checks a turn request and names every wrong field', () => {
      expect(checkRemoteTurnRequest(request)).toEqual({ ok: true, request });
      const long = { ...request, prompt: 'x'.repeat(500_000), goal: 'y'.repeat(30_000) };
      expect(checkRemoteTurnRequest(long)).toEqual({ ok: true, request: long });
      expect(checkRemoteTurnRequest({ ...request, teamId: '../x', effort: 'enormous', prompt: '' })).toEqual({ ok: false, error: 'A team member\'s turn needs valid: teamId, prompt, effort.' });
    });
  });

  describe('home: the member\'s board tools for its machine', () => {
    const record = (): UltrateamRecord => ({
      teamId: TEAM, conversationId: 'chat-1', goal: 'Write a guide', status: 'working', createdAt: 1, updatedAt: 1,
      members: [
        { name: 'boss', role: 'lead', childConversationId: 'c-boss', turns: 0 },
        { name: 'ana', role: 'builder', childConversationId: 'c-ana', turns: 0, machineId: 'laptop-2' },
        { name: 'rita', role: 'reviewer', childConversationId: 'c-rita', turns: 0 },
      ],
    });

    it('answers only the machine the member runs on, and runs every call as that member', async () => {
      records.set(TEAM, record());
      const principal = { peerId: 'laptop-2', scopes: ['chat' as const] };
      expect((await answerMemberBoard(null, TEAM, 'ana', { id: 1, method: 'tools/list' })).status).toBe(403);
      const other = await answerMemberBoard({ peerId: 'tablet', scopes: [] }, TEAM, 'ana', { id: 1, method: 'tools/list' });
      expect(other).toMatchObject({ status: 403, body: { problem: { code: 'SCOPE_DENIED', message: 'ana does not run on the machine that asked.' } } });
      expect((await answerMemberBoard(principal, TEAM, 'boss', { id: 1, method: 'tools/list' })).status).toBe(403);
      const listed = await answerMemberBoard(principal, TEAM, 'ana', { id: 1, method: 'tools/list' });
      expect(listed).toMatchObject({ status: 200, body: { id: 1, result: { tools: [{ name: 'factory_workflow' }] } } });
      const called = await answerMemberBoard(principal, TEAM, 'ana', { id: 2, method: 'tools/call', params: { name: 'factory_workflow', arguments: { action: 'next' } } });
      expect(called.status).toBe(200);
      expect(board.memberCalls).toEqual([['ana', 'factory_workflow', { action: 'next' }]]);
      expect((await answerMemberBoard(principal, TEAM, 'ana', { id: 3, method: 'initialize' })).body.result).toMatchObject({ serverInfo: { name: 'flujo-ultrateam-board' } });
      records.set(TEAM, { ...record(), status: 'finished' });
      expect((await answerMemberBoard(principal, TEAM, 'ana', { id: 4, method: 'tools/list' })).body.error?.message).toMatch(/not at work anymore/);
    });

    it('keeps answering the machine a moved member\'s running turn started on, until that turn ends (#1894)', async () => {
      records.set(TEAM, record());
      board.waits.set('ana', [{ reason: 'work', actions: [{ taskId: 'part-1', action: 'claim', candidateId: null }] }]);
      const encoder = new TextEncoder();
      let finish!: () => void;
      fleetFetch.mockImplementation(async (_machine: string, _path: string, init: { method?: string }) => {
        if (init.method === 'DELETE') return Response.json({ stopped: true });
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'started', childConversationId: 'c-ana', chatConversationId: 'x' })}\n`));
            finish = () => {
              controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'result', result: { status: 'completed', childConversationId: 'c-ana' } })}\n`));
              controller.close();
            };
          },
        }), { status: 200 });
      });
      await ensureUltrateamRunning(records.get(TEAM)!);
      await until(() => runningTurnMachine(TEAM, 'ana') === 'laptop-2');
      records.set(TEAM, { ...record(), members: record().members.map((entry) => entry.name === 'ana' ? { ...entry, machineId: 'tablet' } : entry) });
      const ask = (peerId: string, id: number) => answerMemberBoard({ peerId, scopes: ['chat'] }, TEAM, 'ana', { id, method: 'tools/list' });
      expect((await ask('laptop-2', 1)).status).toBe(200);
      expect((await ask('tablet', 2)).status).toBe(200);
      expect(isTeamWorkingElsewhere()).toBe(true);
      finish();
      await until(() => runningTurnMachine(TEAM, 'ana') === undefined);
      expect(isTeamWorkingElsewhere()).toBe(false);
      expect(await ask('laptop-2', 3)).toMatchObject({ status: 403, body: { problem: { code: 'SCOPE_DENIED' } } });
      await stopUltrateam(TEAM);
    });

    it('refuses work for a member who left and shows its seat as retired (#1894)', async () => {
      records.set(TEAM, { ...record(), members: [...record().members, { name: 'cy', role: 'builder', childConversationId: 'c-cy', turns: 0, retired: true }] });
      const principal = { peerId: 'laptop-2', scopes: ['chat' as const] };
      const assigned = await answerMemberBoard(principal, TEAM, 'ana', { id: 1, method: 'tools/call', params: { name: 'factory_assign', arguments: { assignee: 'cy', taskId: 'x' } } });
      expect(assigned.body.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/cy left the team and takes no new work/) }] });
      expect(board.memberCalls).toEqual([]);
    });
  });
});
