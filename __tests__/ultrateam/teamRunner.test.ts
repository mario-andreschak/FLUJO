/** @jest-environment node */
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { board } from './fakeFactoryTeam';

jest.mock('flujo-factory/team', () => jest.requireActual('./fakeFactoryTeam'), { virtual: true });

const startHelper = jest.fn();
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({ startHelper: (...args: unknown[]) => startHelper(...args) }));
const runRemoteTurn = jest.fn();
jest.mock('@/backend/services/ultrateam/remoteMembers', () => ({ runRemoteTurn: (...args: unknown[]) => runRemoteTurn(...args) }));
const deliverTeamMessageToChat = jest.fn(async () => undefined);
jest.mock('@/backend/services/ultrateam/chatDelivery', () => ({ deliverTeamMessageToChat: (...args: unknown[]) => deliverTeamMessageToChat(...(args as [])), flushTeamOutbox: jest.fn() }));
const records = new Map<string, UltrateamRecord>();
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  ULTRATEAM_GOAL_TASK: 'goal',
  ultrateamDirectory: (id: string) => `/data/ultrateam/${id}`,
  ultrateamBoardPath: (id: string) => `/data/ultrateam/${id}/board.sqlite`,
  loadUltrateam: async (id: string) => records.get(id) ?? null,
  listUltrateams: async () => [...records.values()],
  createUltrateamRecord: async (record: UltrateamRecord) => { records.set(record.teamId, record); },
  mutateUltrateam: async (id: string, change: (record: UltrateamRecord) => UltrateamRecord | undefined) => {
    const current = records.get(id);
    if (!current) return null;
    const next = change(current);
    if (next) records.set(id, next);
    return records.get(id)!;
  },
}));
jest.mock('node:fs/promises', () => ({ mkdir: jest.fn(async () => undefined) }));

import { ensureUltrateamRunning, memberLabel, startUltrateam, stopUltrateam, ultrateamToolSetName } from '@/backend/services/ultrateam/teamRunner';
import { isToolSetRegistered } from '@/backend/execution/flow/toolSets';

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
async function until(done: () => boolean, advanceMs = 0): Promise<void> {
  for (let step = 0; step < 2000 && !done(); step += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    if (advanceMs) jest.advanceTimersByTime(advanceMs);
  }
  expect(done()).toBe(true);
}

describe('the Ultrateam runner (#1706)', () => {
  beforeEach(() => { board.reset(); records.clear(); startHelper.mockReset(); runRemoteTurn.mockReset(); deliverTeamMessageToChat.mockClear(); });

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
    expect(calls[0]).toMatchObject({ parentConversationId: 'chat-1', childConversationId: 'c-ana', toolSets: ['ultrateam.team-a.ana'], deliverToParent: false, label: memberLabel({ name: 'ana', role: 'builder' }) });
    expect(calls[0].continueConversation).toBeUndefined();
    expect(calls[0].prompt).toMatch(/You are ana, one agent of a FACTORY team[\s\S]*Write part one\.[\s\S]*The team's goal: Write a guide[\s\S]*claim part-1/);
    expect(calls[1]).toMatchObject({ childConversationId: 'c-ana', continueConversation: true });
    expect(calls[1].prompt).toMatch(/2 unread messages \(read them with factory_inbox\)/);
    expect(member('team-a', 'ana')).toMatchObject({ turns: 2, occupantTurns: 2, usage: { inputTokens: 20, outputTokens: 10 }, conversationModel: '', conversationMachineId: '' });
    await stopUltrateam('team-a');
    expect(isToolSetRegistered(ultrateamToolSetName('team-a', 'ana'))).toBe(false);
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
        kind: 'message', content: expect.stringMatching(/ana stopped working[\s\S]*The model is down\.[\s\S]*team_member \{action:"replace", name:"ana"\}/),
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
      await stopUltrateam('team-f');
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
      await until(() => member('team-r', 'ana').occupantTurns === 1, 1_000);
      expect(member('team-r', 'ana')).toMatchObject({ failures: 0, turns: 2 });
      expect(member('team-r', 'ana').lastError).toBeUndefined();
      // The failed first turn did not count for the agent: its second try still got the whole first prompt.
      expect(startHelper.mock.calls[1][0].continueConversation).toBeUndefined();
      await stopUltrateam('team-r');
    });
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

  it('finishes when the reviewer accepted the whole job and brings the lead\'s answer into the chat', async () => {
    records.set('team-c', record('team-c'));
    await ensureUltrateamRunning(records.get('team-c')!);
    for (const listener of board.listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
    await until(() => deliverTeamMessageToChat.mock.calls.length > 0);
    expect(records.get('team-c')).toMatchObject({ status: 'finished' });
    expect(records.get('team-c')!.result).toMatch(/The guide\.[\s\S]*guide\.md[\s\S]*# Guide/);
    expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.objectContaining({ teamId: 'team-c' }), expect.objectContaining({
      id: 'ultrateam-result-team-c', kind: 'completion', senderConversationId: 'c-boss', content: expect.stringContaining('# Guide'),
    }));
  });

  it('brings a member\'s message to root into the chat', async () => {
    records.set('team-d', record('team-d'));
    await ensureUltrateamRunning(records.get('team-d')!);
    for (const listener of board.listeners) listener({ events: [{ topic: 'message', type: 'message_sent', messageId: 'm1', from: 'ana', to: 'root', audience: 'direct', text: 'Which style?', kind: 'question', at: '' }] });
    await until(() => board.supervisorCalls.some(([name]) => name === 'factory_inbox'));
    expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      id: 'ultrateam-message-team-d-m1', kind: 'message', senderConversationId: 'c-ana', content: expect.stringMatching(/\(question\) Which style\?[\s\S]*team_message/),
    }));
    expect(board.supervisorCalls).toContainEqual(['factory_inbox', { markRead: ['m1'] }]);
    await stopUltrateam('team-d');
  });
});
