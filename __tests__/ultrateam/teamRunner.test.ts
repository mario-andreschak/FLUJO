/** @jest-environment node */
import { contentDigest } from 'flujo-factory/workflows';
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { board } from './fakeFactoryTeam';

// The accounts file on disk is no part of the steps this suite counts; appUse and teamGatesRealBoard ask it for real.
jest.mock('@/backend/services/accounts/hostAccess', () => ({ ...jest.requireActual<object>('@/backend/services/accounts/hostAccess'), mayStartHostProgram: async () => true }));
jest.mock('flujo-factory/team', () => jest.requireActual('./fakeFactoryTeam'), { virtual: true });

const startHelper = jest.fn();
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({ startHelper: (...args: unknown[]) => startHelper(...args) }));
const runRemoteTurn = jest.fn();
jest.mock('@/backend/services/ultrateam/remoteMembers', () => ({ runRemoteTurn: (...args: unknown[]) => runRemoteTurn(...args) }));
const deliverTeamMessageToChat = jest.fn(async () => undefined);
jest.mock('@/backend/services/ultrateam/chatDelivery', () => ({ deliverTeamMessageToChat: (...args: unknown[]) => deliverTeamMessageToChat(...(args as [])), flushTeamOutbox: jest.fn() }));
const records = new Map<string, UltrateamRecord>();
const deletedChats = new Set<string>();
jest.mock('@/backend/execution/flow/conversationTrash', () => ({
  deletedConversations: async () => new Map([...deletedChats].map(id => [id, {}])),
}));
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  ULTRATEAM_GOAL_TASK: 'goal',
  tellChatOfTeam: jest.fn(),
  hasUltrateamEnded: jest.requireActual('@/backend/services/ultrateam/teamStore').hasUltrateamEnded,
  ultrateamDirectory: (id: string) => `/data/ultrateam/${id}`,
  ultrateamBoardPath: (id: string) => `/data/ultrateam/${id}/board.sqlite`,
  loadUltrateam: async (id: string) => records.get(id) ?? null,
  listUltrateams: async () => [...records.values()],
  createUltrateamRecord: async (record: UltrateamRecord) => { records.set(record.teamId, record); },
  deleteUltrateamRecord: async (id: string) => { records.delete(id); },
  mutateUltrateam: async (id: string, change: (record: UltrateamRecord) => UltrateamRecord | undefined) => {
    const current = records.get(id);
    if (!current) return null;
    const next = change(current);
    if (next) records.set(id, next);
    return records.get(id)!;
  },
}));
const writeRunResource = jest.fn();
const folderOfChat = jest.fn(async (..._args: unknown[]): Promise<{ name: string; path: string } | undefined> => undefined);
jest.mock('@/backend/services/projects/chatFolder', () => ({ folderOfChat: (...args: unknown[]) => folderOfChat(...args) }));
jest.mock('@/backend/services/runResources', () => ({ writeRunResource: (...args: unknown[]) => writeRunResource(...args) }));
const removeTeamDirectory = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('node:fs/promises', () => ({ ...jest.requireActual<object>('node:fs/promises'), mkdir: jest.fn(async () => undefined), rm: (...args: unknown[]) => removeTeamDirectory(...args) }));
const runs = { ended: jest.fn() };
jest.mock('@/backend/services/ultrateam/testPrograms', () => ({
  programsOfRunner: async () => [], endLeftPrograms: async () => undefined, endRunner: async (runner: number) => { runs.ended(runner); },
}));
const chat = {
  requireApproval: false, apps: [{ name: 'shell', tools: ['run'] }] as Array<{ name: string; tools: string[] }>,
  rules: {} as Record<string, unknown>, onApprovalRequired: undefined as 'fail' | undefined,
};
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: async (conversationId: string) => ({ conversationId, requireApproval: chat.requireApproval, onApprovalRequired: chat.onApprovalRequired,
    flowSnapshot: { nodes: [{ id: 'chat', data: { properties: chat.rules } }] },
  }),
}));
jest.mock('@/backend/execution/flow/helperAgents/helperFlow', () => ({ findParentStep: () => ({ nodeId: 'chat', servers: chat.apps }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: async () => null } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [
  { name: 'shell', transport: 'stdio', source: { type: 'marketplace', id: '@mario.andreschak/mcp-bash' } }, { name: 'notes', transport: 'streamable' },
] } }));

import {
  FAILED_REST_MAX_MS, FAILED_REST_MS, busyUltrateamMembers, deleteUltrateamsOfChat, holdTeamsOfChat, holdTeamsOfDeletedChat, isAnyTeamAtWork, restAfter, callMemberBoardTool, ensureUltrateamRunning, runningTurnMachine, startUltrateam, stopMemberLoop,
  isUltrateamLive, pauseUltrateam, resumeTeamsOfRestoredChat, resumeUltrateam, stopUltrateam, sweepUltrateams, ultrateamFleetSummary,
} from '@/backend/services/ultrateam/teamRunner';
import { ultrateamToolSetName } from '@/backend/services/ultrateam/chatTeams';
import { linkedMachineCaller, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { latestTeamMessages, viewUltrateam } from '@/backend/services/ultrateam/teamView';
import { isToolSetRegistered } from '@/backend/execution/flow/toolSets';
import { clearPendingApprovals, listLiveApprovals, listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { waitUntil } from '../helpers/waitFor';

function record(teamId: string, change: (members: UltrateamRecord['members']) => UltrateamRecord['members'] = (members) => members): UltrateamRecord {
  return {
    teamId, conversationId: 'chat-1', goal: 'Write a guide', status: 'working', createdAt: 1, updatedAt: 1,
    members: change([
      { name: 'boss', role: 'lead', childConversationId: 'c-boss', turns: 0 },
      { name: 'ana', role: 'builder', childConversationId: 'c-ana', turns: 0, instructions: 'Write part one.' },
      { name: 'rita', role: 'reviewer', childConversationId: 'c-rita', turns: 0 },
    ]),
  };
}

const member = (teamId: string, name: string) => records.get(teamId)!.members.find((candidate) => candidate.name === name)!;
const work = (taskId = 'part-1') => ({ reason: 'work', actions: [{ taskId, action: 'claim', candidateId: null }] });

/** Lets the runner's loops take their next steps (and, with fake timers, its pauses pass) until `done` holds. */
function until(done: () => boolean, advanceMs = 0): Promise<void> {
  let step = 0;
  return waitUntil(() => {
    if (advanceMs && step++ && !done()) jest.advanceTimersByTime(advanceMs);
    return done();
  });
}

describe('the Ultrateam runner (#1706)', () => {
  beforeEach(() => { board.reset(); records.clear(); deletedChats.clear(); startHelper.mockReset(); runRemoteTurn.mockReset(); deliverTeamMessageToChat.mockClear(); removeTeamDirectory.mockClear(); });

  it('runs each member as a helper in one conversation, woken by the board, with its board tools under its own name', async () => {
    records.set('team-a', record('team-a'));
    board.waits.set('ana', [work(), { reason: 'work', actions: [{ action: 'read_messages', unread: 2 }] }, { reason: 'done', actions: [] }]);
    board.waits.set('boss', [{ reason: 'done', actions: [] }]);
    board.waits.set('rita', [{ reason: 'done', actions: [] }]);
    startHelper.mockResolvedValue({ status: 'completed', text: 'ok', childConversationId: 'c-ana', usage: { inputTokens: 10, outputTokens: 5 } });
    await ensureUltrateamRunning(records.get('team-a')!);
    await until(() => member('team-a', 'ana').turns === 2);
    expect(isToolSetRegistered(ultrateamToolSetName('team-a', 'ana'))).toBe(true);
    const calls = startHelper.mock.calls.map(([request]) => request);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ parentConversationId: 'chat-1', childConversationId: 'c-ana', toolSets: ['ultrateam.team-a.ana'], deliverToParent: false, label: 'ana' });
    expect(calls[0].continueConversation).toBeUndefined();
    expect(calls[0].prompt).toMatch(/You are ana, one agent of a FACTORY team[\s\S]*Write part one\.[\s\S]*The team's goal: Write a guide[\s\S]*claim part-1/);
    expect(calls[1]).toMatchObject({ childConversationId: 'c-ana', continueConversation: true });
    expect(calls[1].prompt).toMatch(/2 unread messages \(read them with factory_inbox\)/);
    expect(member('team-a', 'ana')).toMatchObject({ turns: 2, occupantTurns: 2, usage: { inputTokens: 20, outputTokens: 10 }, conversationModel: '', conversationMachineId: '' });
    await stopUltrateam('team-a');
    expect(isToolSetRegistered(ultrateamToolSetName('team-a', 'ana'))).toBe(false);
  });

  it('tells the chat whenever something happens on the board, so nobody has to ask again and again', async () => {
    records.set('team-tells', record('team-tells'));
    for (const name of ['ana', 'boss', 'rita']) board.waits.set(name, [{ reason: 'done', actions: [] }]);
    await ensureUltrateamRunning(records.get('team-tells')!);
    const heard: ExecutionEvent[] = [];
    const forget = executionEventBus.subscribe('chat-1', event => heard.push(event));
    const announce = jest.spyOn(executionEventBus, 'announce');
    board.listeners.at(-1)!({ events: [{ topic: 'task', type: 'claimed', taskId: 'part-1' }] });
    await Promise.all(announce.mock.results.map(({ value }) => value));
    forget();
    expect(heard).toEqual([expect.objectContaining({ type: 'team:update', teamId: 'team-tells', conversationId: 'chat-1' })]);
    await stopUltrateam('team-tells');
  });

  it('gives the member\'s effort to its conversation on every turn, and clears it for a member without one (#1889)', async () => {
    records.set('team-e', record('team-e', (members) => members.map((entry) => entry.name === 'ana' ? { ...entry, model: 'gpt-x', effort: 'high' } : entry)));
    board.waits.set('ana', [work()]);
    board.waits.set('boss', [work('goal')]);
    startHelper.mockImplementation(async (request: { childConversationId: string }) => ({ status: 'completed', childConversationId: request.childConversationId }));
    await ensureUltrateamRunning(records.get('team-e')!);
    await until(() => startHelper.mock.calls.length === 2);
    const byChild = Object.fromEntries(startHelper.mock.calls.map(([request]) => [request.childConversationId, request]));
    expect(byChild['c-ana']).toMatchObject({ model: 'gpt-x', modelOverrides: { reasoningEffort: 'high' } });
    expect(byChild['c-boss'].modelOverrides).toBeNull();
    await stopUltrateam('team-e');
  });

  it('registers the board tools of a member added after the team started, when its loop starts', async () => {
    records.set('team-g', record('team-g'));
    await ensureUltrateamRunning(records.get('team-g')!);
    expect(isToolSetRegistered(ultrateamToolSetName('team-g', 'bea'))).toBe(false);
    records.set('team-g', { ...records.get('team-g')!, members: [...records.get('team-g')!.members, { name: 'bea', role: 'builder', childConversationId: 'c-bea', turns: 0 }] });
    await ensureUltrateamRunning(records.get('team-g')!);
    expect(isToolSetRegistered(ultrateamToolSetName('team-g', 'bea'))).toBe(true);
    await stopUltrateam('team-g');
  });

  describe('when a member fails again and again (#1880)', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] }));
    afterEach(() => jest.useRealTimers());

    it.each(['ENOSPC: no space left on device, write', 'database or disk is full'])('knows a full disk in "%s", until a turn works again', async (error) => {
      records.set('team-d', record('team-d'));
      board.waits.set('ana', [work(), work()]);
      board.pending.set('ana', { actions: work().actions });
      startHelper.mockResolvedValueOnce({ status: 'failed', error, childConversationId: 'c-ana' }).mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-d')!);
      await until(() => Boolean(member('team-d', 'ana').lastError));
      expect(member('team-d', 'ana').lastProblem).toBe('DISK_FULL');
      await until(() => !member('team-d', 'ana').lastError, 60_000);
      expect(member('team-d', 'ana').lastProblem).toBeUndefined();
      await stopUltrateam('team-d');
    });

    it('gives the seat one fresh agent on the same AI, then stops only that member, says so in the chat, and the team goes on', async () => {
      records.set('team-f', record('team-f'));
      board.waits.set('ana', Array.from({ length: 8 }, () => work()));
      board.waits.set('boss', [work('goal')]);
      startHelper.mockImplementation(async (request: { childConversationId: string }) => request.childConversationId === 'c-boss'
        ? { status: 'completed', childConversationId: 'c-boss' }
        : { status: 'failed', error: 'The model is down.', childConversationId: request.childConversationId });
      await ensureUltrateamRunning(records.get('team-f')!);
      await until(() => Boolean(member('team-f', 'ana').failed), 30_000);

      const anaCalls = startHelper.mock.calls.map(([request]) => request).filter((request) => request.label.startsWith('ana'));
      expect(anaCalls).toHaveLength(6);
      // Three failed turns of the first agent, then three of the fresh one in a new conversation.
      expect(anaCalls.slice(0, 3).every((request) => request.childConversationId === 'c-ana' && request.continueConversation === undefined)).toBe(true);
      const fresh = anaCalls[3].childConversationId;
      expect(fresh).not.toBe('c-ana');
      expect(anaCalls.slice(3).every((request) => request.childConversationId === fresh)).toBe(true);
      expect(anaCalls[3].prompt).toMatch(/You take over the seat ana from an earlier agent \(the agent before you kept failing\)/);
      expect(member('team-f', 'ana')).toMatchObject({
        failed: { error: 'The model is down.' }, lastError: 'The model is down.', autoReplaced: true, childConversationId: fresh,
        formerOccupants: [expect.objectContaining({ childConversationId: 'c-ana', reason: 'failed', turns: 0 })],
      });
      expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.objectContaining({ teamId: 'team-f' }), expect.objectContaining({
        kind: 'message', content: expect.stringMatching(/ana paused its work[\s\S]*The model is down\.[\s\S]*tries again by itself in 15 minutes[\s\S]*team_member \{teamId:"[^"]+", action:"replace", name:"ana"\}/),
        shown: expect.stringMatching(/^ana paused its work((?!team_member)[\s\S])*tries again by itself in 15 minutes\.$/),
      }));
      expect(records.get('team-f')!.status).toBe('working');
      expect(member('team-f', 'boss')).toMatchObject({ turns: 1, occupantTurns: 1 });
      expect(member('team-f', 'boss').failed).toBeUndefined();
      // The failed member waits for a person or the chat: no more turns.
      const before = startHelper.mock.calls.length;
      for (let step = 0; step < 20; step += 1) {
        jest.advanceTimersByTime(60_000);
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(startHelper.mock.calls.length).toBe(before);
      expect(isAnyTeamAtWork()).toBe(true);
      await pauseUltrateam('team-f');
      await ensureUltrateamRunning(records.get('team-f')!);
      expect(isAnyTeamAtWork()).toBe(false);
      await stopUltrateam('team-f');
    });

    it('waits for a member\'s machine that cannot be reached, without counting it against the agent or giving the seat a fresh one (#1894)', async () => {
      records.set('team-u', record('team-u', (members) => members.map((entry) => entry.name === 'ana' ? { ...entry, machineId: 'laptop-2' } : entry)));
      board.waits.set('ana', [work()]);
      board.pending.set('ana', { actions: work().actions });
      const unreachable = { status: 'failed', unreachable: 'PEER_UNREACHABLE', error: 'Laptop cannot be reached right now.', childConversationId: 'c-ana' };
      for (let attempt = 0; attempt < 6; attempt += 1) runRemoteTurn.mockResolvedValueOnce(unreachable);
      runRemoteTurn.mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-u')!);
      await until(() => Boolean(member('team-u', 'ana').lastError));
      expect(member('team-u', 'ana')).toMatchObject({ lastError: 'Laptop cannot be reached right now. FLUJO tries again by itself in 30 seconds.', lastProblem: 'PEER_UNREACHABLE' });
      jest.advanceTimersByTime(29_000);
      await new Promise((resolve) => setImmediate(resolve));
      expect(runRemoteTurn).toHaveBeenCalledTimes(1);
      expect(isAnyTeamAtWork()).toBe(true);
      await until(() => member('team-u', 'ana').occupantTurns === 1, 30_000);
      expect(runRemoteTurn).toHaveBeenCalledTimes(7);
      expect(runRemoteTurn.mock.calls.every(([, request]) => request.childConversationId === 'c-ana' && request.continueConversation === false)).toBe(true);
      expect(member('team-u', 'ana')).toMatchObject({ turns: 1, failures: 0, childConversationId: 'c-ana' });
      expect(member('team-u', 'ana').failed).toBeUndefined();
      expect(member('team-u', 'ana').formerOccupants).toBeUndefined();
      expect(member('team-u', 'ana').lastError).toBeUndefined();
      await stopUltrateam('team-u');
    });

    it('tells the chat once when a member\'s machine stays out of reach for a long time, and keeps waiting for it (#1894)', async () => {
      records.set('team-q', record('team-q', (members) => members.map((entry) => entry.name === 'ana' ? { ...entry, machineId: 'laptop-2' } : entry)));
      board.waits.set('ana', [work()]);
      board.pending.set('ana', { actions: work().actions });
      const unreachable = { status: 'failed', unreachable: 'PEER_UNREACHABLE', error: 'Laptop cannot be reached right now.', childConversationId: 'c-ana' };
      for (let attempt = 0; attempt < 10; attempt += 1) runRemoteTurn.mockResolvedValueOnce(unreachable);
      runRemoteTurn.mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-q')!);
      await until(() => member('team-q', 'ana').occupantTurns === 1, 60_000);
      const notes = (deliverTeamMessageToChat.mock.calls as unknown as Array<[unknown, { content: string; shown: string }]>)
        .filter(([, message]) => message.content.includes('has not reached its machine'));
      expect(notes).toHaveLength(1);
      expect(notes[0][1].content).toMatch(/^ana has not reached its machine for 3\d minutes: Laptop cannot be reached right now\.[\s\S]*team_member \{teamId:"[^"]+", action:"replace", name:"ana", machineId:""\}/);
      expect(notes[0][1].shown).toMatch(/work waits for it\.$/);
      expect(member('team-q', 'ana')).toMatchObject({ failures: 0, childConversationId: 'c-ana' });
      expect(member('team-q', 'ana').failed).toBeUndefined();
      await stopUltrateam('team-q');
    });

    it('rests longer each time a member keeps failing, and tells the chat only the first time (#1894)', async () => {
      records.set('team-n', record('team-n', (members) => members.map((entry) => entry.name === 'ana'
        ? { ...entry, failed: { at: Date.now() - FAILED_REST_MS - 1_000, error: 'The model is gone.', restMs: FAILED_REST_MS }, rests: 1, failures: 3, autoReplaced: true }
        : entry)));
      board.waits.set('ana', Array.from({ length: 6 }, () => work()));
      board.pending.set('ana', { actions: work().actions });
      startHelper.mockImplementation(async (request: { label: string; childConversationId: string }) => (request.label.startsWith('ana')
        ? { status: 'failed', error: 'The model is gone.', childConversationId: request.childConversationId }
        : { status: 'completed', childConversationId: request.childConversationId }));
      await ensureUltrateamRunning(records.get('team-n')!);
      await until(() => Boolean(member('team-n', 'ana').failed), 30_000);
      expect(member('team-n', 'ana')).toMatchObject({ rests: 2, failed: { error: 'The model is gone.', restMs: 2 * FAILED_REST_MS }, childConversationId: 'c-ana' });
      expect(deliverTeamMessageToChat).not.toHaveBeenCalled();
      jest.advanceTimersByTime(FAILED_REST_MS + 60_000);
      await ensureUltrateamRunning(records.get('team-n')!);
      expect(member('team-n', 'ana').failed).toBeDefined();
      jest.advanceTimersByTime(FAILED_REST_MS);
      await ensureUltrateamRunning(records.get('team-n')!);
      expect(member('team-n', 'ana').failed).toBeUndefined();
      expect([restAfter(1), restAfter(2), restAfter(3), restAfter(20)]).toEqual([FAILED_REST_MS, 2 * FAILED_REST_MS, 4 * FAILED_REST_MS, FAILED_REST_MAX_MS]);
      await stopUltrateam('team-n');
    });

    it('waits longer after each failed turn and forgets the failures after a turn works', async () => {
      records.set('team-r', record('team-r'));
      board.waits.set('ana', [work(), work()]);
      startHelper
        .mockResolvedValueOnce({ status: 'failed', error: 'busy', childConversationId: 'c-ana' })
        .mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-r')!);
      await until(() => member('team-r', 'ana').failures === 1);
      expect(startHelper).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(29_000);
      await new Promise((resolve) => setImmediate(resolve));
      expect(startHelper).toHaveBeenCalledTimes(1);
      expect(isAnyTeamAtWork()).toBe(true);
      await until(() => member('team-r', 'ana').occupantTurns === 1, 1_000);
      expect(isAnyTeamAtWork()).toBe(false);
      expect(member('team-r', 'ana')).toMatchObject({ failures: 0, turns: 2 });
      expect(member('team-r', 'ana').lastError).toBeUndefined();
      // The failed first turn did not count for the agent: its second try still got the whole first prompt.
      expect(startHelper.mock.calls[1][0].continueConversation).toBeUndefined();
      await stopUltrateam('team-r');
    });
  });

  it('lets a member that failed again and again try again by itself after its rest (#1894)', async () => {
    const failedAt = (ago: number) => ({ at: Date.now() - ago, error: 'The model is down.' });
    records.set('team-h', record('team-h', (members) => members.map((entry) => entry.name === 'ana'
      ? { ...entry, failed: failedAt(FAILED_REST_MS + 1_000), failures: 3, autoReplaced: true, lastError: 'The model is down.' }
      : entry.name === 'rita' ? { ...entry, failed: failedAt(60_000), failures: 3, autoReplaced: true } : entry)));
    board.waits.set('ana', [work()]);
    board.waits.set('rita', [work('review-1')]);
    startHelper.mockImplementation(async (request: { childConversationId: string }) => ({ status: 'completed', childConversationId: request.childConversationId }));
    await ensureUltrateamRunning(records.get('team-h')!);
    await until(() => member('team-h', 'ana').occupantTurns === 1);
    expect(member('team-h', 'ana')).toMatchObject({ failures: 0, autoReplaced: undefined, childConversationId: 'c-ana' });
    expect(member('team-h', 'ana').failed).toBeUndefined();
    // A member that only just stopped still rests.
    expect(member('team-h', 'rita').failed).toBeDefined();
    expect(startHelper.mock.calls.some(([request]) => request.childConversationId === 'c-rita')).toBe(false);
    await stopUltrateam('team-h');
  });

  it('goes on after Stop where it was, once the turns that Stop ended are over', async () => {
    records.set('team-s', record('team-s'));
    board.waits.set('ana', [work(), work('part-2')]);
    board.tasks.push({ taskId: 'part-1', problem: 'Write part one.', status: 'accepted' }, { taskId: 'part-2', problem: 'Write part two.', status: 'ready' }, { taskId: 'old', problem: 'Not wanted.', status: 'cancelled' });
    const turns: Array<(result: unknown) => void> = [];
    startHelper.mockImplementation((request: { label: string }) => new Promise((resolve) => { if (request.label === 'ana') turns.push(resolve); }));
    await ensureUltrateamRunning(records.get('team-s')!);
    await until(() => turns.length === 1);
    await stopUltrateam('team-s');
    expect(records.get('team-s')).toMatchObject({ status: 'stopped', finishedAt: expect.any(Number) });
    const goesOn = resumeUltrateam('team-s');
    for (let step = 0; step < 20; step += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(turns).toHaveLength(1);
    turns[0]({ status: 'cancelled', childConversationId: 'c-ana' });
    expect(await goesOn).toMatchObject({ status: 'working', finishedAt: undefined, fleetSummary: undefined });
    await until(() => turns.length === 2);
    await until(() => records.get('team-s')!.tasks !== undefined);
    expect(records.get('team-s')!.tasks).toEqual({ done: 1, total: 2 });
    expect(member('team-s', 'ana').childConversationId).toBe('c-ana');
    await stopUltrateam('team-s');
    turns[1]({ status: 'cancelled', childConversationId: 'c-ana' });
  });

  it('does not begin again after its job was done', async () => {
    records.set('team-done', { ...record('team-done'), status: 'finished', result: 'The guide.' });
    expect(await resumeUltrateam('team-done')).toMatchObject({ status: 'finished' });
    expect(isUltrateamLive('team-done')).toBe(false);
  });

  it('is paused by Stop in its chat', async () => {
    records.set('team-hold', record('team-hold'));
    await ensureUltrateamRunning(records.get('team-hold')!);
    await holdTeamsOfChat('chat-1');
    expect(records.get('team-hold')).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
    await stopUltrateam('team-hold');
  });

  it('works on when only a later part of its chat goes away', async () => {
    records.set('team-before', { ...record('team-before'), createdAt: 1_000 });
    records.set('team-after', { ...record('team-after'), createdAt: 3_000 });
    expect(await holdTeamsOfChat('chat-1', 2_000)).toEqual(['team-after']);
    expect(records.get('team-before')).toMatchObject({ status: 'working' });
    expect(records.get('team-after')).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
    await stopUltrateam('team-before');
    await stopUltrateam('team-after');
  });

  it('pauses a deleted chat team until the chat is restored, then lets it go on', async () => {
    records.set('team-deleted', record('team-deleted'));
    await holdTeamsOfDeletedChat('chat-1');
    expect(records.get('team-deleted')).toMatchObject({ status: 'paused', pausedBy: 'chat-deleted' });

    await resumeTeamsOfRestoredChat('chat-1');
    expect(records.get('team-deleted')).toMatchObject({ status: 'working', pausedBy: undefined });
    await stopUltrateam('team-deleted');
  });

  it('retries a board resume that failed after the team was marked working', async () => {
    records.set('team-resume-retry', record('team-resume-retry'));
    await ensureUltrateamRunning(records.get('team-resume-retry')!);
    await pauseUltrateam('team-resume-retry');
    let resumes = 0;
    board.during.set('factory_resume', async () => {
      if (resumes++ === 0) throw new Error('database is locked');
    });

    await expect(resumeUltrateam('team-resume-retry')).rejects.toThrow('database is locked');
    expect(records.get('team-resume-retry')).toMatchObject({ status: 'working', resumePending: true });
    expect(board.paused).toBe(true);

    await sweepUltrateams();

    expect(records.get('team-resume-retry')).toMatchObject({ status: 'working', resumePending: undefined });
    expect(board.paused).toBe(false);
    expect(board.supervisorCalls.filter(([name]) => name === 'factory_resume')).toHaveLength(2);
    await stopUltrateam('team-resume-retry');
  });

  it('heals a team left working when its chat deletion was interrupted', async () => {
    records.set('team-deleted-restart', record('team-deleted-restart'));
    deletedChats.add('chat-1');

    await sweepUltrateams();

    expect(records.get('team-deleted-restart')).toMatchObject({ status: 'paused', pausedBy: 'chat-deleted' });
    expect(isUltrateamLive('team-deleted-restart')).toBe(false);
  });

  it('removes a team with its chat when the chat leaves the trash for good', async () => {
    records.set('team-forgotten', { ...record('team-forgotten'), status: 'paused', pausedBy: 'chat-deleted' });

    await deleteUltrateamsOfChat('chat-1');

    expect(records.has('team-forgotten')).toBe(false);
    expect(removeTeamDirectory).toHaveBeenCalledWith('/data/ultrateam/team-forgotten', { recursive: true, force: true });
  });

  it('keeps the working mark of a member\'s new loop when the old loop\'s turn ends late (#1894)', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      records.set('team-k', record('team-k'));
      board.waits.set('ana', [work(), work('part-2')]);
      const turns: Array<(result: unknown) => void> = [];
      startHelper.mockImplementation((request: { label: string }) => new Promise((resolve) => { if (request.label.startsWith('ana')) turns.push(resolve); }));
      await ensureUltrateamRunning(records.get('team-k')!);
      await until(() => turns.length === 1);
      expect(busyUltrateamMembers('team-k').has('ana')).toBe(true);
      const stopping = stopMemberLoop('team-k', 'ana');
      jest.advanceTimersByTime(30_000);
      await stopping;
      await ensureUltrateamRunning(records.get('team-k')!);
      await until(() => turns.length === 2);
      turns[0]({ status: 'cancelled', childConversationId: 'c-ana' });
      for (let step = 0; step < 20; step += 1) await new Promise((resolve) => setImmediate(resolve));
      expect(busyUltrateamMembers('team-k').has('ana')).toBe(true);
      turns[1]({ status: 'completed', childConversationId: 'c-ana' });
      await until(() => !busyUltrateamMembers('team-k').has('ana'));
      await stopUltrateam('team-k');
    } finally { jest.useRealTimers(); }
  });

  describe('when a task changes while a member works on it (#1918)', () => {
    const changed = (agentId: string, ended?: true, by = 'root') => board.listeners.at(-1)!({ events: [
      { topic: 'task', type: 'task_changed', taskId: 'part-1', agentId, details: { revision: 1, what: ['text'], by, ...(ended ? { ended } : {}) }, at: '2026-12-24T10:00:00Z' },
    ] });
    const untilStopped = (result: Record<string, unknown>) => ({ signal }: { signal: AbortSignal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ childConversationId: 'c-ana', usage: { inputTokens: 7, outputTokens: 1 }, ...result }), { once: true });
    });
    const turns = () => startHelper.mock.calls.map(([request]) => request);

    it('its turn ends, and it goes on in the same conversation with what the board says now', async () => {
      records.set('team-t', record('team-t'));
      board.waits.set('ana', [work()]);
      board.pending.set('ana', { actions: work().actions });
      startHelper.mockImplementationOnce(untilStopped({ status: 'cancelled' })).mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-t')!);
      await until(() => turns().length === 1);
      changed('ana');
      changed('rita', true);
      changed('ana', true, 'ana');
      expect(turns()[0].signal.aborted).toBe(false);
      changed('ana', true);
      await until(() => member('team-t', 'ana').occupantTurns === 1);
      expect(turns()).toHaveLength(2);
      expect(turns()[1]).toMatchObject({ childConversationId: 'c-ana', continueConversation: true, prompt: expect.stringMatching(/You are ana, one agent of a FACTORY team[\s\S]*claim part-1/) });
      expect(records.get('team-t')!.status).toBe('working');
      expect(member('team-t', 'ana')).toMatchObject({ turns: 2, failures: 0, usage: { inputTokens: 7, outputTokens: 1 } });
      await stopUltrateam('team-t');
    });

    it('after a restart of FLUJO it still goes on in the conversation it had begun', async () => {
      records.set('team-r', record('team-r'));
      board.waits.set('ana', [work()]);
      startHelper.mockImplementationOnce(untilStopped({ status: 'cancelled' })).mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-r')!);
      await until(() => turns().length === 1);
      changed('ana', true);
      await until(() => member('team-r', 'ana').turns === 1);
      const saved = structuredClone(records.get('team-r')!);
      await stopUltrateam('team-r');
      records.set('team-r', saved);
      board.waits.set('ana', [work()]);
      const before = turns().length;
      await ensureUltrateamRunning(records.get('team-r')!);
      await until(() => turns().length > before);
      expect(turns()[before]).toMatchObject({ childConversationId: 'c-ana', continueConversation: true, prompt: expect.stringMatching(/You are ana, one agent of a FACTORY team/) });
      await stopUltrateam('team-r');
    });

    it('the program of an outside member is stopped and started again, once, and only when its work ended', async () => {
      const base = record('team-u');
      records.set('team-u', { ...base, members: [...base.members, { name: 'cody', role: 'builder', childConversationId: 'c-cody', turns: 0, outside: { program: 'codex', folder: '/work' } }] });
      const programs = () => board.supervisorCalls.map(([name]) => name).filter((name) => /^factory_(start|stop)_worker$/.test(name));
      await ensureUltrateamRunning(records.get('team-u')!);
      expect(programs()).toEqual(['factory_start_worker']);
      changed('cody');
      changed('cody', true);
      await until(() => programs().length === 3);
      expect(programs()).toEqual(['factory_start_worker', 'factory_stop_worker', 'factory_start_worker']);
      await stopUltrateam('team-u');
    });

    it('a team is at work while the program of an outside member runs, and at rest while that waits for work', async () => {
      const base = record('team-w');
      records.set('team-w', { ...base, members: [{ name: 'cody', role: 'builder', childConversationId: 'c-cody', turns: 0, outside: { program: 'codex', folder: '/work' } }] });
      await ensureUltrateamRunning(records.get('team-w')!);
      board.workers = [{ agentId: 'cody', state: 'running' }];
      await ensureUltrateamRunning(records.get('team-w')!);
      expect(isAnyTeamAtWork()).toBe(true);
      board.workers = [{ agentId: 'cody', state: 'waiting' }];
      await ensureUltrateamRunning(records.get('team-w')!);
      expect(isAnyTeamAtWork()).toBe(false);
      await stopUltrateam('team-w');
    });

    it('a team is at work while a member that left work undone waits to be offered it again', async () => {
      records.set('team-v', record('team-v'));
      board.waits.set('ana', [work()]);
      startHelper.mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-v')!);
      expect(isAnyTeamAtWork()).toBe(false);
      board.pending.set('ana', { actions: work().actions });
      await until(() => member('team-v', 'ana').occupantTurns === 1);
      await until(isAnyTeamAtWork);
      await stopUltrateam('team-v');
      expect(isAnyTeamAtWork()).toBe(false);
    });

    it('that is no failure of a member on another machine either', async () => {
      records.set('team-o', record('team-o', (members) => members.map((entry) => entry.name === 'ana' ? { ...entry, machineId: 'laptop-2', occupantTurns: 1, turns: 1 } : entry)));
      board.waits.set('ana', [work()]);
      board.pending.set('ana', { actions: work().actions });
      runRemoteTurn.mockImplementationOnce((_machine: string, _request: unknown, signal: AbortSignal) => untilStopped({ status: 'cancelled' })({ signal }))
        .mockResolvedValue({ status: 'completed', childConversationId: 'c-ana' });
      await ensureUltrateamRunning(records.get('team-o')!);
      await until(() => runRemoteTurn.mock.calls.length === 1);
      changed('ana', true);
      await until(() => member('team-o', 'ana').occupantTurns === 2);
      expect(runRemoteTurn.mock.calls[1][1]).toMatchObject({ childConversationId: 'c-ana', continueConversation: true });
      expect(member('team-o', 'ana').lastError).toBeUndefined();
      expect(records.get('team-o')!.status).toBe('working');
      await stopUltrateam('team-o');
    });
  });

  it('knows which machine a member\'s running turn runs on (#1894)', async () => {
    records.set('team-z', record('team-z', (members) => members.map((entry) => entry.name === 'ana' ? { ...entry, machineId: 'laptop-2' } : entry)));
    board.waits.set('ana', [work()]);
    let finish!: (result: unknown) => void;
    runRemoteTurn.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await ensureUltrateamRunning(records.get('team-z')!);
    await until(() => runningTurnMachine('team-z', 'ana') === 'laptop-2');
    expect(runningTurnMachine('team-z', 'boss')).toBeUndefined();
    finish({ status: 'completed', childConversationId: 'c-ana' });
    await until(() => runningTurnMachine('team-z', 'ana') === undefined);
    await stopUltrateam('team-z');
  });

  describe('members who left the team (#1894)', () => {
    const status = { cells: [{ id: 'boss', status: 'idle' }, { id: 'ana', status: 'idle' }, { id: 'cy', status: 'idle' }], tasks: [] };
    const handle = { call: jest.fn(async (name: string) => (name === 'factory_status' ? status : { taskId: 'part-9' })) };
    beforeEach(() => {
      handle.call.mockClear();
      records.set('team-l', record('team-l', (members) => [...members, { name: 'cy', role: 'builder', childConversationId: 'c-cy', turns: 0, retired: true }]));
    });

    it('get no task from another member either (#1918)', async () => {
      await expect(callMemberBoardTool('team-l', handle, 'factory_change_task', { assignee: 'cy', taskId: 'part-9' })).rejects.toThrow(/cy left the team and takes no new work/);
      await callMemberBoardTool('team-l', handle, 'factory_change_task', { assignee: 'ana', taskId: 'part-9' });
      expect(handle.call).toHaveBeenCalledTimes(1);
    });

    it('get no new work: assigning to one is refused in plain words', async () => {
      await expect(callMemberBoardTool('team-l', handle, 'factory_assign', { assignee: 'cy', taskId: 'part-9' })).rejects.toThrow(/cy left the team and takes no new work/);
      expect(handle.call).not.toHaveBeenCalled();
      expect(await callMemberBoardTool('team-l', handle, 'factory_assign', { assignee: 'ana', taskId: 'part-9' })).toEqual({ taskId: 'part-9' });
    });

    it('show as retired on the board, so the lead does not count on them', async () => {
      expect(await callMemberBoardTool('team-l', handle, 'factory_status', {})).toEqual({
        tasks: [], cells: [{ id: 'boss', status: 'idle' }, { id: 'ana', status: 'idle' }, { id: 'cy', status: 'retired', note: 'Left the team; takes no new work.' }],
      });
    });

    it('the lead hears once of open work still given to one', async () => {
      board.tasks.push({ taskId: 'part-4', assignee: 'cy', status: 'running' }, { taskId: 'part-5', assignee: 'cy', status: 'accepted' });
      await ensureUltrateamRunning(records.get('team-l')!);
      await ensureUltrateamRunning(records.get('team-l')!);
      const told = board.supervisorCalls.filter(([name, args]) => name === 'factory_message' && String((args as { text: string }).text).includes('cy, who left the team'));
      expect(told).toEqual([['factory_message', expect.objectContaining({ recipient: 'boss', text: expect.stringMatching(/^part-4 is still given to cy/) })]]);
      await stopUltrateam('team-l');
    });
  });

  it('runs every turn of a team a linked machine started as that machine\'s work, also after a restart (#1894)', async () => {
    const seen: Array<string | undefined> = [];
    startHelper.mockImplementation(async (request: { childConversationId: string }) => { seen.push(linkedMachineCaller()); return { status: 'completed', childConversationId: request.childConversationId }; });
    const started = await runForLinkedMachine('m_abcdefghijklmnopqrstuvwxyz', () => startUltrateam('chat-9', {
      goal: 'Write a guide', members: [{ name: 'boss', role: 'lead' }, { name: 'ana', role: 'builder' }, { name: 'rita', role: 'reviewer' }],
    }));
    expect(started.startedByMachine).toBe('m_abcdefghijklmnopqrstuvwxyz');
    await stopUltrateam(started.teamId);
    records.set(started.teamId, { ...started, status: 'working' });
    board.waits.set('ana', [work()]);
    await ensureUltrateamRunning(records.get(started.teamId)!);
    await until(() => seen.length === 1);
    expect(seen).toEqual(['m_abcdefghijklmnopqrstuvwxyz']);
    await stopUltrateam(started.teamId);
  });

  it('runs the turns of a team the person started as this machine\'s own work, even when a linked machine\'s call set its loop going (#1894)', async () => {
    const seen: string[] = [];
    startHelper.mockImplementation(async (request: { childConversationId: string }) => { seen.push(linkedMachineCaller() ?? 'this machine'); return { status: 'completed', childConversationId: request.childConversationId }; });
    records.set('team-o', record('team-o'));
    board.waits.set('ana', [work()]);
    await runForLinkedMachine('m_abcdefghijklmnopqrstuvwxyz', () => ensureUltrateamRunning(records.get('team-o')!));
    await until(() => seen.length === 1);
    expect(seen).toEqual(['this machine']);
    await stopUltrateam('team-o');
  });

  it('gives the seat a fresh agent when its AI changed, and the fresh agent goes on with the seat\'s work (#1880)', async () => {
    records.set('team-m', record('team-m', (members) => members.map((entry) => entry.name === 'ana'
      ? { ...entry, model: 'model-b', turns: 4, occupantTurns: 4, conversationModel: 'model-a', conversationMachineId: '' } : entry)));
    board.waits.set('ana', [work()]);
    startHelper.mockImplementation(async (request: { childConversationId: string }) => ({ status: 'completed', childConversationId: request.childConversationId }));
    await ensureUltrateamRunning(records.get('team-m')!);
    await until(() => startHelper.mock.calls.length === 1);
    const request = startHelper.mock.calls[0][0];
    expect(request.childConversationId).not.toBe('c-ana');
    expect(request.continueConversation).toBeUndefined();
    expect(request).toMatchObject({ model: 'model-b', toolSets: ['ultrateam.team-m.ana'] });
    expect(request.prompt).toMatch(/You take over the seat ana from an earlier agent \(the seat got another AI\)\. Everything the seat owns is still yours/);
    await until(() => member('team-m', 'ana').occupantTurns === 1);
    expect(member('team-m', 'ana')).toMatchObject({
      turns: 5, conversationModel: 'model-b',
      formerOccupants: [expect.objectContaining({ childConversationId: 'c-ana', model: 'model-a', reason: 'model-changed', turns: 4 })],
    });
    await stopUltrateam('team-m');
  });

  it('runs a member on another machine through the fleet link (#1889)', async () => {
    records.set('team-x', record('team-x', (members) => members.map((entry) => entry.name === 'ana' ? { ...entry, machineId: 'laptop-2', model: 'qwen', effort: 'low' } : entry)));
    board.waits.set('ana', [work()]);
    runRemoteTurn.mockResolvedValue({ status: 'completed', childConversationId: 'c-ana', usage: { inputTokens: 3, outputTokens: 4 } });
    await ensureUltrateamRunning(records.get('team-x')!);
    await until(() => member('team-x', 'ana').turns === 1);
    expect(startHelper).not.toHaveBeenCalled();
    expect(runRemoteTurn).toHaveBeenCalledWith('laptop-2', expect.objectContaining({
      teamId: 'team-x', member: 'ana', childConversationId: 'c-ana', continueConversation: false, model: 'qwen', effort: 'low', goal: 'Write a guide',
      prompt: expect.stringContaining('claim part-1'),
    }), expect.any(AbortSignal));
    expect(member('team-x', 'ana')).toMatchObject({ conversationMachineId: 'laptop-2', usage: { inputTokens: 3, outputTokens: 4 } });
    await stopUltrateam('team-x');
  });

  it('counts a turn the member\'s machine stopped on its own as failed, not as the chat being stopped', async () => {
    records.set('team-y', record('team-y', (members) => members.map((entry) => entry.name === 'ana' ? { ...entry, machineId: 'laptop-2' } : entry)));
    board.waits.set('ana', [work()]);
    runRemoteTurn.mockResolvedValue({ status: 'cancelled', childConversationId: 'c-ana' });
    await ensureUltrateamRunning(records.get('team-y')!);
    await until(() => member('team-y', 'ana').failures === 1);
    expect(records.get('team-y')!.status).toBe('working');
    expect(member('team-y', 'ana').lastError).toMatch(/stopped on the member's machine/);
    await stopUltrateam('team-y');
  });

  describe('what the Fleet map shows of a team (#1972)', () => {
    const accepted = () => { for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] }); };
    const states = (teamId: string) => Object.fromEntries(records.get(teamId)!.fleetSummary!.members.map((entry) => [entry.name, entry.state]));

    it('is kept when the team stops, and read again without opening the board', async () => {
      records.set('team-s1', record('team-s1'));
      board.tasks.push({ taskId: 'part-1', problem: 'Write part one', assignee: 'ana', reviewerId: 'rita', status: 'running' });
      board.pending.set('boss', { actions: [], done: true });
      await ensureUltrateamRunning(records.get('team-s1')!);
      await stopUltrateam('team-s1');
      expect(records.get('team-s1')).toMatchObject({ status: 'stopped', fleetSummary: { swarmId: 'team-s1', status: 'stopped', tasks: { open: 0, working: 1, review: 0, done: 0 } } });
      expect(states('team-s1')).toEqual({ boss: 'done', ana: 'stopped', rita: 'stopped' });
      const opened = board.opened;
      expect((await ultrateamFleetSummary(records.get('team-s1')!)).members.find((entry) => entry.name === 'ana')?.currentTask).toBe('Write part one');
      expect(board.opened).toBe(opened);
    });

    it('is kept after the answer reached the chat and the last turn ended, with nobody shown as working', async () => {
      records.set('team-s2', record('team-s2'));
      for (const name of ['boss', 'ana', 'rita']) board.waits.set(name, [...(name === 'rita' ? [work('goal')] : []), { reason: 'done', actions: [] }]);
      let endTurn!: (result: unknown) => void;
      startHelper.mockImplementation(() => new Promise((resolve) => { endTurn = resolve; }));
      await ensureUltrateamRunning(records.get('team-s2')!);
      await until(() => busyUltrateamMembers('team-s2').has('rita'));
      accepted();
      await until(() => deliverTeamMessageToChat.mock.calls.length > 0);
      expect(records.get('team-s2')!.fleetSummary).toBeUndefined();
      expect((await ultrateamFleetSummary(records.get('team-s2')!)).members.map((entry) => entry.state)).toEqual(['done', 'done', 'done']);
      expect(states('team-s2')).toEqual({ boss: 'done', ana: 'done', rita: 'done' });
      endTurn({ status: 'completed', childConversationId: 'c-rita' });
      await until(() => !isUltrateamLive('team-s2'));
    });

    it('is not kept while the board cannot be read, so the next look reads it again', async () => {
      records.set('team-s3', record('team-s3'));
      board.tasks.push({ taskId: 'part-1', problem: 'Write part one', assignee: 'ana', reviewerId: 'rita', status: 'accepted' });
      await ensureUltrateamRunning(records.get('team-s3')!);
      board.listTasks = async () => { throw new Error('database is locked'); };
      await stopUltrateam('team-s3');
      expect(records.get('team-s3')!.fleetSummary).toBeUndefined();
      expect((await ultrateamFleetSummary(records.get('team-s3')!)).tasks.done).toBe(0);
      expect(records.get('team-s3')!.fleetSummary).toBeUndefined();
      board.listTasks = null;
      expect((await ultrateamFleetSummary(records.get('team-s3')!)).tasks.done).toBe(1);
      expect(records.get('team-s3')!.fleetSummary?.tasks.done).toBe(1);
    });

    it('is read fresh, and not kept, while the team works', async () => {
      records.set('team-s4', record('team-s4'));
      await ultrateamFleetSummary(records.get('team-s4')!);
      board.tasks.push({ taskId: 'part-1', problem: 'Write part one', assignee: 'ana', reviewerId: 'rita', status: 'running' });
      expect((await ultrateamFleetSummary(records.get('team-s4')!)).tasks.working).toBe(1);
      expect(records.get('team-s4')!.fleetSummary).toBeUndefined();
    });

    it('never holds up Stop: the running turn is cut off before the board is read', async () => {
      records.set('team-s5', record('team-s5'));
      board.waits.set('ana', [work()]);
      let turn: AbortSignal | undefined;
      startHelper.mockImplementation((request: { signal?: AbortSignal }) => { turn = request.signal; return new Promise(() => undefined); });
      await ensureUltrateamRunning(records.get('team-s5')!);
      await until(() => Boolean(turn));
      let readBoard!: () => void;
      board.listTasks = () => new Promise((resolve) => { readBoard = () => resolve({ tasks: [] }); });
      const stopping = stopUltrateam('team-s5');
      await until(() => Boolean(readBoard));
      expect(turn!.aborted).toBe(true);
      readBoard();
      await stopping;
      expect(isUltrateamLive('team-s5')).toBe(false);
    });
  });

  it('starts new teams so they can grow while they work (#1889)', async () => {
    const started = await startUltrateam('chat-9', { goal: 'Write a guide', members: [{ name: 'boss', role: 'lead' }, { name: 'ana', role: 'builder', effort: 'high' }, { name: 'rita', role: 'reviewer' }] }, { title: 'Guide' });
    expect(board.created[0]).toMatchObject({ growthMode: 'budget-only' });
    expect(started).toMatchObject({ title: 'Guide', status: 'working' });
    expect(started.members.find((entry) => entry.name === 'ana')).toMatchObject({ effort: 'high', occupantTurns: 0 });
    await stopUltrateam(started.teamId);
  });

  it.each([
    ['starts an outside member', undefined],
    ['never starts an outside member on a hosted FLUJO, and shows why', '1'],
  ])('%s', async (_title, hostedCustomer) => {
    const base = record('team-o');
    records.set('team-o', { ...base, members: [...base.members, { name: 'cody', role: 'builder', childConversationId: 'c-cody', turns: 0, outside: { program: 'codex', folder: '/work' } }] });
    if (hostedCustomer) process.env.FLUJO_HOSTED_CUSTOMER = hostedCustomer;
    try {
      await ensureUltrateamRunning(records.get('team-o')!);
    } finally { delete process.env.FLUJO_HOSTED_CUSTOMER; }
    const started = board.supervisorCalls.filter(([name]) => name === 'factory_start_worker');
    const cody = member('team-o', 'cody');
    if (hostedCustomer) {
      expect(started).toEqual([]);
      expect(cody.lastError).toMatch(/Outside workers .* are not available on this hosted FLUJO/);
    } else {
      expect(started).toEqual([['factory_start_worker', expect.objectContaining({ agentId: 'cody', provider: 'codex', cwd: '/work' })]]);
      expect(cody.lastError).toBeUndefined();
    }
    await stopUltrateam('team-o');
  });

  it('pauses the team when the chat was stopped, instead of spending more', async () => {
    records.set('team-b', record('team-b'));
    board.waits.set('ana', [work()]);
    startHelper.mockResolvedValue({ status: 'cancelled', childConversationId: 'c-ana' });
    await ensureUltrateamRunning(records.get('team-b')!);
    await until(() => records.get('team-b')!.status === 'paused');
    expect(records.get('team-b')).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
    expect(board.supervisorCalls.some(([name]) => name === 'factory_pause')).toBe(true);
    await stopUltrateam('team-b');
  });

  it('keeps accepted work retryable when its board cannot be read once', async () => {
    records.set('team-retry-result', record('team-retry-result'));
    await ensureUltrateamRunning(records.get('team-retry-result')!);
    let reads = 0;
    board.goalRead = async () => {
      reads += 1;
      if (reads === 1) throw new Error('database is locked');
    };
    board.goalStatus = 'accepted';

    for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
    await until(() => reads === 1);
    for (let step = 0; step < 20; step += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(records.get('team-retry-result')).toMatchObject({ status: 'working' });
    expect(records.get('team-retry-result')!.result).toBeUndefined();

    await sweepUltrateams();

    await until(() => records.get('team-retry-result')!.status === 'finished');
    expect(records.get('team-retry-result')!.result).toMatch(/The guide\.[\s\S]*guide\.md[\s\S]*# Guide/);
    expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.objectContaining({ teamId: 'team-retry-result' }), expect.objectContaining({
      content: expect.stringContaining("The lead's answer:\n\nThe guide."),
    }));
  });


  it('keeps a late accepted answer after its chat moved to trash', async () => {
    records.set('team-late-trash-answer', record('team-late-trash-answer'));
    await ensureUltrateamRunning(records.get('team-late-trash-answer')!);
    await holdTeamsOfDeletedChat('chat-1');
    board.goalStatus = 'accepted';

    for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
    await until(() => records.get('team-late-trash-answer')!.status === 'finished');

    expect(records.get('team-late-trash-answer')).toMatchObject({
      status: 'finished',
      outbox: [expect.objectContaining({ id: 'ultrateam-result-team-late-trash-answer', kind: 'completion' })],
    });
  });

  it('finishes when the reviewer accepted the whole job and brings the lead\'s answer into the chat', async () => {
    records.set('team-c', record('team-c'));
    await ensureUltrateamRunning(records.get('team-c')!);
    for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
    await until(() => deliverTeamMessageToChat.mock.calls.length > 0);
    expect(records.get('team-c')).toMatchObject({ status: 'finished' });
    expect(records.get('team-c')!.result).toMatch(/The guide\.[\s\S]*guide\.md[\s\S]*# Guide/);
    expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.objectContaining({ teamId: 'team-c' }), expect.objectContaining({
      id: 'ultrateam-result-team-c', kind: 'completion', senderConversationId: 'c-boss', content: expect.stringContaining('# Guide'),
      shown: expect.stringContaining('# Guide'),
    }));
    // Saved with the team's end, so a restart before the delivery still brings it.
    expect(records.get('team-c')!.outbox).toEqual([expect.objectContaining({ id: 'ultrateam-result-team-c', kind: 'completion' })]);
  });

  it.each([
    ['tells the chat that the files are not in its folder yet', { name: 'shop', path: '/home/mia/shop' }, true, /not into the folder of this chat \(\/home\/mia\/shop\)\. [\s\S]*write each one that is missing/],
    ['says nothing about a folder in a chat without one', undefined, true, /Write the final answer for the person from this\.$/],
    ['says nothing about files when the lead handed in none', { name: 'shop', path: '/home/mia/shop' }, false, /Write the final answer for the person from this\.$/],
  ])('%s', async (_what, folder, hasFiles, words) => {
    const team = `team-folder-${Boolean(folder)}-${hasFiles}`;
    folderOfChat.mockResolvedValue(folder);
    if (!hasFiles) board.candidateFiles = [];
    records.set(team, record(team));
    await ensureUltrateamRunning(records.get(team)!);
    for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
    await until(() => deliverTeamMessageToChat.mock.calls.length > 0);
    expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ content: expect.stringMatching(words) }));
    folderOfChat.mockResolvedValue(undefined);
  });

  it('brings every file of the answer whole, however large or many: short ones as text, the rest as files of the chat', async () => {
    const log = 'é'.repeat(200_000);
    const picture = Buffer.from([0x89, 0x50, 0, 0, 1, 2, 3]);
    board.candidateFiles = [
      { path: 'slugify.test.js', text: "assert.equal(slugify('  Héllo, Wörld!  '), 'hello-world');\n" },
      { path: 'run.log', text: log }, { path: 'logo.png', text: picture },
      ...Array.from({ length: 150 }, (_, index) => ({ path: `part-${index}.md`, text: `Part ${index}` })),
    ];
    writeRunResource.mockImplementation(async (input: { name: string }) => ({ uri: `flujo://run/chat-1/${input.name}` }));
    records.set('team-accents', record('team-accents'));
    await ensureUltrateamRunning(records.get('team-accents')!);
    for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
    await until(() => records.get('team-accents')!.status === 'finished');
    const result = records.get('team-accents')!.result!;
    expect(result).toContain("--- slugify.test.js ---\nassert.equal(slugify('  Héllo, Wörld!  '), 'hello-world');\n");
    expect(result).toContain('--- run.log ---\nflujo://run/chat-1/run.log\n');
    expect(result).toContain('--- logo.png ---\nflujo://run/chat-1/logo.png\n');
    expect(result).toContain('--- part-149.md ---\nPart 149');
    const saved = new Map(writeRunResource.mock.calls.map(([input]) => [input.name, Buffer.from(input.data.base64, 'base64')]));
    expect(saved.get('run.log')!.toString('utf8')).toBe(log);
    expect(saved.get('logo.png')).toEqual(picture);
    expect(writeRunResource.mock.calls.map(([input]) => input.idempotencyKey)).toContain('ultrateam-result:team-accents:goal-v1:run.log');
  });

  it('says so when the files of the answer cannot be listed', async () => {
    board.candidateFiles = { map: () => { throw new Error('The board is busy.'); } } as never;
    records.set('team-unlisted', record('team-unlisted'));
    await ensureUltrateamRunning(records.get('team-unlisted')!);
    for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
    await until(() => records.get('team-unlisted')!.status === 'finished');
    expect(records.get('team-unlisted')!.result).toMatch(/The guide\.[\s\S]*could not be listed/);
  });

  describe('the tests the lead declared for a task (#1965)', () => {
    type Run = { action: string; runId: string; candidateId?: string; gateId?: string };
    // eslint-disable-next-line flujo/test-waits-without-times -- factory_assign requires a numeric timeoutMs on every declared gate
    const gate = (id = 'unit') => ({ id, command: '$node', args: ['--test', `${id}.test.mjs`], adapter: 'node-tap', scope: 'development', timeoutMs: 1_000 });
    const inVerification = (taskId = 'part-1', gates = [gate()]) => ({ taskId, assignee: 'ana', status: 'verification', gates, candidate: { id: `${taskId}-v1` }, verifications: [] as Array<Record<string, unknown>> });
    const calls = (action: string) => board.supervisorCalls.filter(([name, args]) => name === 'factory_verification' && (args as Run).action === action).map(([, args]) => args as Run);
    const messages = () => board.supervisorCalls.filter(([name]) => name === 'factory_message').map(([, args]) => args as { recipient: string; text: string; taskId: string });
    const accepted = (taskId = 'part-1') => {
      for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'review_recorded', taskId, agentId: 'ana', details: { accepted: true }, at: '' }] });
    };
    /** Like FACTORY: a passed test accepts the task once all have passed, any other result sends it back. */
    const finishes = (args: Run, outcome = 'passed') => {
      const task = board.tasks.find((candidate) => (candidate.candidate as { id: string }).id === args.candidateId) as ReturnType<typeof inVerification>;
      const result = { runId: args.runId, gateDigest: contentDigest(task.gates.find(({ id }) => id === (args.gateId ?? 'unit'))), outcome, reason: outcome === 'passed' ? null : 'TAP reports failures despite exit zero.', diagnosticsRef: 'sha256:out' };
      task.verifications.push(result);
      if (outcome !== 'passed') task.status = 'revision_required';
      else if (task.verifications.length === task.gates.length) task.status = 'accepted';
      return { runId: args.runId, status: 'completed', result };
    };
    const settled = async (steps = 200) => { for (let step = 0; step < steps; step += 1) { jest.advanceTimersByTime(1_000); await new Promise((resolve) => setImmediate(resolve)); } };

    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
      chat.requireApproval = false;
      chat.apps = [{ name: 'shell', tools: ['run'] }];
      chat.rules = {};
      chat.onApprovalRequired = undefined;
      runs.ended.mockClear();
    });
    afterEach(async () => {
      for (const id of [...records.keys()]) await stopUltrateam(id);
      clearPendingApprovals('chat-1');
      getConversationStates().delete('chat-1');
      jest.useRealTimers();
    });
    const start = async (teamId: string) => { records.set(teamId, record(teamId)); await ensureUltrateamRunning(records.get(teamId)!); };

    it('run once the reviewer accepted the hand-in: one after the other for a task, beside each other for two', async () => {
      await start('team-t1');
      const going = new Set<string>();
      const together = new Set<string>();
      board.verify = (raw) => {
        const args = raw as Run;
        if (args.action === 'start') { going.add(`${args.candidateId} ${args.gateId}`); together.add([...going].sort().join(' + ')); return { runId: args.runId, status: 'running' }; }
        const run = calls('start').find((started) => started.runId === args.runId)!;
        going.delete(`${run.candidateId} ${run.gateId}`);
        return finishes(run);
      };
      board.tasks = [inVerification('part-1', [gate('unit'), gate('lint')]), inVerification('part-2')];
      accepted();
      accepted('part-2');
      await until(() => board.tasks.every((task) => task.status === 'accepted'), 1_000);
      expect(calls('start').map(({ candidateId, gateId }) => [candidateId, gateId])).toEqual([['part-1-v1', 'unit'], ['part-2-v1', 'unit'], ['part-1-v1', 'lint']]);
      expect(together).toContain('part-1-v1 unit + part-2-v1 unit');
      expect([...together].filter((names) => names.includes('lint') && names.includes('part-1-v1 unit'))).toEqual([]);
      expect(messages()).toEqual([]);
    });

    it('do not run before the reviewer accepted, or when it sent the work back', async () => {
      board.tasks = [{ ...inVerification(), status: 'review' }, { ...inVerification('part-2'), status: 'revision_required' }];
      board.verify = (args) => finishes(args as Run);
      await start('team-t2');
      accepted();
      await settled(20);
      expect(calls('start')).toEqual([]);
    });

    it('tell the builder what failed, with the output', async () => {
      await start('team-t3');
      board.output = { stdout: 'not ok 1 - makes a slug', stderr: '' };
      board.verify = (args) => finishes(args as Run, 'failed');
      board.tasks = [inVerification()];
      accepted();
      await until(() => messages().length === 1, 1_000);
      expect(messages()[0]).toMatchObject({ recipient: 'ana', taskId: 'part-1', text: expect.stringMatching(/its test "unit" failed: node --test unit\.test\.mjs[\s\S]*not ok 1 - makes a slug[\s\S]*hand in again/) });
      await settled(20);
      expect(calls('start')).toHaveLength(1);
    });

    it('that waited while FLUJO was closed run after a restart, and a run that was still going is picked up', async () => {
      board.tasks = [inVerification()];
      let looks = 0;
      board.verify = (raw) => {
        const args = raw as Run;
        looks += 1;
        return looks < 3 ? { runId: args.runId, status: 'running' } : finishes({ ...args, candidateId: 'part-1-v1' });
      };
      await start('team-t4');
      await until(() => board.tasks[0].status === 'accepted', 1_000);
      expect(new Set([...calls('start'), ...calls('reconcile')].map((run) => run.runId)).size).toBe(1);
    });

    it('start again under a new name when a run ended without a result, and the lead hears of it once', async () => {
      await start('team-t5');
      let healthy = false;
      board.verify = (raw) => (healthy && (raw as Run).action === 'start' ? finishes(raw as Run) : { runId: (raw as Run).runId, status: 'unknown' });
      board.tasks = [inVerification()];
      accepted();
      await until(() => messages().length === 1, 1_000);
      expect(messages()[0]).toMatchObject({ recipient: 'boss', text: expect.stringMatching(/"unit" of part-1 ended 2 times without a result[\s\S]*starting it again by itself/) });
      const names = () => calls('start').map((run) => run.runId);
      expect(new Set(names()).size).toBe(2);
      expect(isAnyTeamAtWork()).toBe(true);
      await ensureUltrateamRunning(records.get('team-t5')!);
      await settled(5);
      expect(names()).toHaveLength(2);
      jest.advanceTimersByTime(30_000);
      await ensureUltrateamRunning(records.get('team-t5')!);
      await until(() => names().length === 3);
      healthy = true;
      jest.advanceTimersByTime(10 * 60_000);
      await ensureUltrateamRunning(records.get('team-t5')!);
      await until(() => board.tasks[0].status === 'accepted', 1_000);
      expect(messages()).toHaveLength(1);
    });

    it('that were already going before a restart and never end start again, because their process may be another program by now', async () => {
      await start('team-t16');
      board.verify = (raw) => ((raw as Run).runId.endsWith('-1') ? { runId: (raw as Run).runId, status: 'running' } : finishes(raw as Run));
      board.tasks = [inVerification()];
      accepted();
      await until(() => board.tasks[0].status === 'accepted', 1_000);
      expect(calls('start')).toHaveLength(2);
      expect(runs.ended).not.toHaveBeenCalled();
    });

    it('go on when FLUJO cannot find out which program runs them, and are not started a second time beside it', async () => {
      await start('team-t30');
      board.during.set('testRun', async () => { throw new Error('The board could not be read.'); });
      board.verify = (raw) => ((raw as Run).action === 'start' ? { runId: (raw as Run).runId, status: 'running' } : finishes({ ...(raw as Run), candidateId: 'part-1-v1' }));
      board.tasks = [inVerification()];
      accepted();
      await until(() => board.tasks[0].status === 'accepted', 1_000);
      expect(calls('start')).toHaveLength(1);
    });

    it('without a time limit hold up only their own task', async () => {
      await start('team-t17');
      board.verify = (raw) => ((raw as Run).candidateId === 'part-2-v1' ? finishes(raw as Run) : { runId: (raw as Run).runId, status: 'running' });
      const { timeoutMs: _none, ...withoutLimit } = gate();
      board.tasks = [inVerification('part-1', [withoutLimit as ReturnType<typeof gate>]), inVerification('part-2')];
      accepted();
      await until(() => board.tasks[1].status === 'accepted', 1_000);
      await settled(200);
      expect(calls('start').filter((run) => run.candidateId === 'part-1-v1')).toHaveLength(1);
      expect(isAnyTeamAtWork()).toBe(true);
    });

    it('whose program is not on this computer wait for it, and the lead hears which one it is and that it can change the test', async () => {
      await start('team-t18');
      board.verify = (args) => finishes(args as Run);
      const missing = { ...gate(), command: 'no-such-program' };
      board.tasks = [inVerification('part-1', [missing])];
      accepted();
      await until(() => messages().length === 1, 1_000);
      expect(messages()[0]).toMatchObject({ recipient: 'boss', text: expect.stringMatching(/cannot start: there is no program "no-such-program"[\s\S]*factory_change_task[\s\S]*tell the person/) });
      expect(calls('start')).toEqual([]);
      expect(isAnyTeamAtWork()).toBe(false);
      missing.command = process.execPath;
      jest.advanceTimersByTime(10 * 60_000);
      await ensureUltrateamRunning(records.get('team-t18')!);
      await until(() => board.tasks[0].status === 'accepted', 1_000);
      expect(messages()).toHaveLength(1);
    });

    it('on a Git commit send the task back at once, because they run on handed-in files', async () => {
      await start('team-t19');
      board.output = { stdout: '', stderr: '' };
      board.tasks = [{ ...inVerification(), candidate: { id: 'part-1-v1', source: { repository: 'x', commit: 'y' } } }];
      accepted();
      await until(() => messages().length === 1, 1_000);
      expect(messages()[0]).toMatchObject({ recipient: 'ana', text: expect.stringMatching(/this hand-in is a Git commit\. Hand in the files with factory_submit_workspace/) });
      expect(calls('start')).toEqual([]);
    });

    it('of other tasks go on while one keeps ending without a result', async () => {
      await start('team-t7');
      board.verify = (raw) => ((raw as Run).candidateId === 'part-2-v1' ? finishes(raw as Run) : { runId: (raw as Run).runId, status: 'unknown' });
      board.tasks = [inVerification(), inVerification('part-2')];
      accepted();
      await until(() => board.tasks[1].status === 'accepted', 1_000);
      await until(() => messages().length === 1, 1_000);
      expect(messages()[0]).toMatchObject({ recipient: 'boss', text: expect.stringMatching(/ended 2 times without a result/) });
    });

    it('wait while the team is paused and run when it goes on, without counting the pause as a lost run', async () => {
      await start('team-t8');
      board.verify = (args) => finishes(args as Run);
      board.tasks = [inVerification()];
      await pauseUltrateam('team-t8');
      accepted();
      await settled(20);
      expect(calls('start')).toEqual([]);
      await resumeUltrateam('team-t8');
      for (const listener of board.listeners) listener({ events: [{ topic: 'team', type: 'resumed', at: '' }] });
      await until(() => board.tasks[0].status === 'accepted', 1_000);
      expect(messages()).toEqual([]);
    });

    describe('when the chat asks before its tools run', () => {
      const cards = () => listPendingToolCalls('chat-1');

      it('need one approval in the chat first', async () => {
        chat.requireApproval = true;
        await start('team-t9');
        board.verify = (args) => { if ((args as Run).action === 'reconcile') throw new Error('Verifier run not found.'); return finishes(args as Run); };
        board.tasks = [inVerification()];
        accepted();
        await until(() => cards().length === 1);
        expect(JSON.parse(cards()[0].function.arguments)).toEqual({ task: 'part-1', command: 'node --test unit.test.mjs' });
        expect(calls('start')).toEqual([]);
        resolvePendingApproval('chat-1', cards()[0].id, { approved: true });
        await until(() => board.tasks[0].status === 'accepted', 1_000);
        expect(cards()).toEqual([]);
      });

      it('do not run after a no; the lead hears it, and FLUJO asks again when the team is resumed', async () => {
        chat.requireApproval = true;
        await start('team-t10');
        board.tasks = [inVerification()];
        accepted();
        await until(() => cards().length === 1);
        const refused = cards()[0].id;
        expect((await viewUltrateam(records.get('team-t10')!)).waitingCalls).toEqual([refused]);
        resolvePendingApproval('chat-1', refused, { approved: false });
        await until(() => messages().length === 1);
        expect(messages()[0]).toMatchObject({ recipient: 'boss', text: expect.stringMatching(/did not allow the test "unit"[\s\S]*asks again when the team is paused and resumed/) });
        await ensureUltrateamRunning(records.get('team-t10')!);
        await settled(20);
        expect(cards()).toEqual([]);
        expect(calls('start')).toEqual([]);
        for (const listener of board.listeners) listener({ events: [{ topic: 'team', type: 'resumed', at: '' }] });
        await until(() => cards().length === 1);
        // An open page hides a call it answered, so the new question needs a name of its own.
        expect(cards()[0].id).not.toBe(refused);
      });

      it('are asked under the same name after a restart, and a no given before it still counts', async () => {
        chat.requireApproval = true;
        await start('team-t23');
        board.tasks = [inVerification()];
        accepted();
        await until(() => cards().length === 1);
        const [{ id }] = cards();
        const restart = async () => {
          for (const kept of ['__flujoUltrateams', '__flujoToolApprovals'] as const) (globalThis as unknown as Record<string, Map<string, unknown>>)[kept].clear();
          await ensureUltrateamRunning(records.get('team-t23')!);
        };
        await restart();
        await until(() => cards().length === 1);
        expect(cards()[0].id).toBe(id);
        resolvePendingApproval('chat-1', id, { approved: false, said: 'Not on my computer.' });
        await until(() => messages().length === 1);
        expect(messages()[0]).toMatchObject({ recipient: 'boss', text: expect.stringContaining('The person said: Not on my computer.') });
        await restart();
        await settled(20);
        expect(cards()).toEqual([]);
        expect(calls('start')).toEqual([]);
      });

      it('wait for the person as long as it takes', async () => {
        chat.requireApproval = true;
        await start('team-t11');
        board.verify = (args) => { if ((args as Run).action === 'reconcile') throw new Error('Verifier run not found.'); return finishes(args as Run); };
        board.tasks = [inVerification()];
        accepted();
        await until(() => cards().length === 1);
        const [asked] = listLiveApprovals();
        jest.advanceTimersByTime(24 * 60 * 60_000);
        await settled(20);
        expect(listLiveApprovals()).toEqual([asked]);
        expect(messages()).toEqual([]);
        expect(isAnyTeamAtWork()).toBe(false);
        resolvePendingApproval('chat-1', cards()[0].id, { approved: true });
        await until(() => board.tasks[0].status === 'accepted', 1_000);
      });

      it('pause the team when the person stopped the chat instead of answering', async () => {
        chat.requireApproval = true;
        await start('team-t12');
        board.tasks = [inVerification()];
        accepted();
        await until(() => cards().length === 1);
        getConversationStates().set('chat-1', { conversationId: 'chat-1', isCancelled: true, requireApproval: true } as never);
        clearPendingApprovals('chat-1');
        await until(() => records.get('team-t12')!.status === 'paused');
        expect(records.get('team-t12')).toMatchObject({ pausedBy: 'chat-stopped' });
        expect(messages()).toEqual([]);
      });

      it('need an approval too when the chat\'s own agent cannot run commands', async () => {
        chat.apps = [{ name: 'notes', tools: ['run'] }, { name: 'shell', tools: ['status'] }];
        await start('team-t13');
        board.tasks = [inVerification()];
        accepted();
        await until(() => cards().length === 1);
        expect(calls('start')).toEqual([]);
      });

      it.each([[{ requireApprovalForWrites: true }], [{ requireApprovalFor: ['run'] }]])('need one when the agent\'s own step asks before it runs a command: %j', async (rules) => {
        chat.rules = rules;
        await start('team-t20');
        board.tasks = [inVerification()];
        accepted();
        await until(() => cards().length === 1);
        expect(calls('start')).toEqual([]);
      });

      it('need one when the lead marked them as live, also where commands run unasked', async () => {
        await start('team-t21');
        board.tasks = [inVerification('part-1', [{ ...gate(), scope: 'live' }])];
        accepted();
        await until(() => cards().length === 1);
        expect(JSON.parse(cards()[0].function.arguments)).toEqual({ task: 'part-1', command: 'node --test unit.test.mjs', scope: 'live' });
      });

      it('are not called refused when nobody can be asked', async () => {
        chat.requireApproval = true;
        chat.onApprovalRequired = 'fail';
        await start('team-t22');
        board.tasks = [inVerification()];
        accepted();
        await until(() => messages().length === 1);
        expect(messages()[0]).toMatchObject({ recipient: 'boss', text: expect.stringMatching(/needs the person's OK, and nobody can be asked/) });
        expect((await viewUltrateam(records.get('team-t22')!)).tasks[0].tests).toBe('waiting');
      });
    });

    it('show on the board from the question to the result', async () => {
      chat.requireApproval = true;
      await start('team-t15');
      const shown = async (task: Record<string, unknown>) => {
        board.tasks = [task];
        return (await viewUltrateam(records.get('team-t15')!)).tasks[0].tests;
      };
      const task = inVerification('part-1', [gate('unit'), gate('lint')]);
      expect(await shown({ ...task, status: 'review' })).toBeUndefined();
      expect(await shown({ ...task, gates: [] })).toBeUndefined();
      expect(await shown(task)).toBe('waiting');
      accepted();
      await until(() => listPendingToolCalls('chat-1').length === 1);
      expect(await shown(task)).toBe('asking');
      resolvePendingApproval('chat-1', listPendingToolCalls('chat-1')[0].id, { approved: false });
      await until(() => messages().length === 1);
      clearPendingApprovals('chat-1');
      await settled(5);
      expect(await shown(task)).toBe('declined');
      const passed = { runId: 'a', outcome: 'passed' };
      expect(await shown({ ...task, status: 'accepted', verifications: [passed, passed] })).toBe('passed');
      expect(await shown({ ...task, status: 'revision_required', verifications: [passed, { runId: 'b', outcome: 'timed_out' }] })).toBe('failed');
    });

    it('that could never run are refused when the task is given out, with what to write instead', async () => {
      records.set('team-t14', record('team-t14'));
      const handle = { call: jest.fn(async () => ({ taskId: 'part-1', gates: [gate()] })) };
      const assign = (change: Record<string, unknown>) => callMemberBoardTool('team-t14', handle as never, 'factory_assign', { taskId: 'part-1', assignee: 'ana', gates: [{ ...gate(), ...change }] });
      await expect(assign({ command: 'no-such-program' })).rejects.toThrow(/no program "no-such-program"[\s\S]*"\$node"/);
      await expect(assign({ timeoutMs: undefined })).rejects.toThrow(/"unit" a timeoutMs/);
      await expect(callMemberBoardTool('team-t14', handle as never, 'factory_workflow', { action: 'create', input: { taskId: 'part-1', gates: [{ ...gate(), command: 'no-such-program' }] } })).rejects.toThrow(/no program "no-such-program"/);
      await expect(callMemberBoardTool('team-t14', handle as never, 'factory_change_task', { taskId: 'part-1', gates: [{ ...gate(), command: 'no-such-program' }] })).rejects.toThrow(/^The task was not changed\. .*no program "no-such-program"/);
      await expect(callMemberBoardTool('team-t14', handle as never, 'factory_plan_parts', { parentTask: 'goal', parts: [{ id: 'one' }, { id: 'two', gates: [{ ...gate(), command: 'no-such-program' }] }] })).rejects.toThrow(/^The parts were not planned\. .*no program "no-such-program"/);
      await expect(callMemberBoardTool('team-t14', handle as never, 'factory_verification', { action: 'run', candidateId: 'part-1-v1', gateId: 'unit' })).rejects.toThrow(/FLUJO runs a task's tests by itself/);
      expect(handle.call).not.toHaveBeenCalled();
      await expect(assign({})).resolves.toMatchObject({ taskId: 'part-1' });
      await expect(callMemberBoardTool('team-t14', handle as never, 'factory_workflow', { action: 'submit', taskId: 'part-1', input: { source: { repository: 'x', commit: 'y' } } })).rejects.toThrow(/factory_submit_workspace/);
    });
  });

  it('brings a member\'s message to root into the chat', async () => {
    records.set('team-d', record('team-d'));
    await ensureUltrateamRunning(records.get('team-d')!);
    for (const listener of board.listeners) listener({ events: [{ topic: 'message', type: 'message_sent', messageId: 'm1', from: 'ana', to: 'root', audience: 'direct', text: 'Which style?', kind: 'question', at: '' }] });
    await until(() => board.supervisorCalls.some(([name]) => name === 'factory_inbox'));
    expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      id: 'ultrateam-message-team-d-m1', kind: 'message', senderConversationId: 'c-ana', shown: 'Which style?', content: expect.stringMatching(/\(question\) Which style\?[\s\S]*team_message \(teamId team-d, recipient ana, replyTo m1\)/),
    }));
    expect(board.supervisorCalls).toContainEqual(['factory_inbox', { markRead: ['m1'] }]);
    expect(await latestTeamMessages('team-d')).toMatchObject([{ from: 'ana', to: 'root', text: 'Which style?' }]);
    expect(JSON.stringify(await viewUltrateam(records.get('team-d')!))).not.toContain('Which style?');
    await stopUltrateam('team-d');
  });
});
