/** @jest-environment node */
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';

type Wait = { reason: string; actions: Array<Record<string, unknown>>; unread?: number; open?: number; done?: boolean; fingerprint?: string };
const waits = new Map<string, Wait[]>();
const listeners: Array<(batch: { events: unknown[] }) => void> = [];
const supervisorCalls: Array<[string, unknown]> = [];

jest.mock('flujo-factory/team', () => {
  class FakeMember {
    constructor(public agentId: string) {}
    tools = [{ name: 'factory_workflow', description: 'The job board.', inputSchema: { type: 'object' } }];
    prompt(options: { instructions?: string; rolePrompt?: string } = {}) { return `You are ${this.agentId}, one agent of a FACTORY team.\n${options.rolePrompt ?? 'role'}\n${options.instructions ?? ''}`; }
    pending() { return { open: 1, actions: [], unread: 0, fingerprint: '', done: false }; }
    async waitForWork(): Promise<Wait> {
      const queue = waits.get(this.agentId) ?? [];
      return queue.shift() ?? new Promise(() => undefined);
    }
    async call(name: string, args: unknown) {
      if (this.agentId === 'root') supervisorCalls.push([name, args]);
      if (name === 'factory_workflow' && (args as { action?: string }).action === 'get') return { status: 'working', candidate: { id: 'goal-v1', summary: 'The guide.' } };
      if (name === 'factory_candidate_files') return (args as { path?: string }).path ? { text: '# Guide\n' } : { files: [{ path: 'guide.md', size: 8 }] };
      if (name === 'factory_workers') return { workers: [] };
      return {};
    }
  }
  class FactoryTeam {
    constructor(public database: string) {}
    member(id: string) { return new FakeMember(id); }
    supervisor() { return new FakeMember('root'); }
    subscribe(listener: (batch: { events: unknown[] }) => void) { listeners.push(listener); return () => undefined; }
    async *changes() { /* no history */ }
    notify() { /* nothing */ }
    close() { /* nothing */ }
    create() { /* nothing */ }
  }
  return { FactoryTeam };
}, { virtual: true });

const startHelper = jest.fn();
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({ startHelper: (...args: unknown[]) => startHelper(...args) }));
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

import { ensureUltrateamRunning, memberLabel, stopUltrateam, ultrateamToolSetName } from '@/backend/services/ultrateam/teamRunner';
import { isToolSetRegistered } from '@/backend/execution/flow/toolSets';

function record(teamId: string): UltrateamRecord {
  return {
    teamId, conversationId: 'chat-1', goal: 'Write a guide', status: 'working', createdAt: 1, updatedAt: 1,
    members: [
      { name: 'boss', role: 'lead', childConversationId: 'c-boss', turns: 0 },
      { name: 'ana', role: 'builder', childConversationId: 'c-ana', turns: 0, instructions: 'Write part one.' },
      { name: 'rita', role: 'reviewer', childConversationId: 'c-rita', turns: 0 },
    ],
  };
}

/** Lets the runner's loops take their next steps until `done` holds. */
async function until(done: () => boolean): Promise<void> {
  for (let step = 0; step < 1000 && !done(); step += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(done()).toBe(true);
}

describe('the Ultrateam runner (#1706)', () => {
  beforeEach(() => { waits.clear(); listeners.length = 0; records.clear(); startHelper.mockReset(); deliverTeamMessageToChat.mockClear(); supervisorCalls.length = 0; });

  it('runs each member as a helper in one conversation, woken by the board, with its board tools under its own name', async () => {
    records.set('team-a', record('team-a'));
    waits.set('ana', [
      { reason: 'work', actions: [{ taskId: 'part-1', action: 'claim', candidateId: null }] },
      { reason: 'work', actions: [{ action: 'read_messages', unread: 2 }] },
      { reason: 'done', actions: [] },
    ]);
    waits.set('boss', [{ reason: 'done', actions: [] }]);
    waits.set('rita', [{ reason: 'done', actions: [] }]);
    startHelper.mockResolvedValue({ status: 'completed', text: 'ok', childConversationId: 'c-ana', usage: { inputTokens: 10, outputTokens: 5 } });
    await ensureUltrateamRunning(records.get('team-a')!);
    await until(() => records.get('team-a')!.members.find((member) => member.name === 'ana')!.turns === 2);
    expect(isToolSetRegistered(ultrateamToolSetName('team-a', 'ana'))).toBe(true);
    const calls = startHelper.mock.calls.map(([request]) => request);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ parentConversationId: 'chat-1', childConversationId: 'c-ana', toolSets: ['ultrateam.team-a.ana'], deliverToParent: false, label: memberLabel({ name: 'ana', role: 'builder' }) });
    expect(calls[0].continueConversation).toBeUndefined();
    expect(calls[0].prompt).toMatch(/You are ana, one agent of a FACTORY team[\s\S]*Write part one\.[\s\S]*The team's goal: Write a guide[\s\S]*claim part-1/);
    expect(calls[1]).toMatchObject({ childConversationId: 'c-ana', continueConversation: true });
    expect(calls[1].prompt).toMatch(/2 unread messages \(read them with factory_inbox\)/);
    expect(records.get('team-a')!.members.find((member) => member.name === 'ana')).toMatchObject({ turns: 2, usage: { inputTokens: 20, outputTokens: 10 } });
    await stopUltrateam('team-a');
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
    const started = supervisorCalls.filter(([name]) => name === 'factory_start_worker');
    const cody = records.get('team-o')!.members.find((member) => member.name === 'cody')!;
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
    waits.set('ana', [{ reason: 'work', actions: [{ taskId: 'part-1', action: 'claim', candidateId: null }] }]);
    startHelper.mockResolvedValue({ status: 'cancelled', childConversationId: 'c-ana' });
    await ensureUltrateamRunning(records.get('team-b')!);
    await until(() => records.get('team-b')!.status === 'paused');
    expect(records.get('team-b')).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
    expect(supervisorCalls.some(([name]) => name === 'factory_pause')).toBe(true);
    await stopUltrateam('team-b');
  });

  it('finishes when the reviewer accepted the whole job and brings the lead\'s answer into the chat', async () => {
    records.set('team-c', record('team-c'));
    await ensureUltrateamRunning(records.get('team-c')!);
    for (const listener of listeners) listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'boss', details: {}, at: '' }] });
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
    for (const listener of listeners) listener({ events: [{ topic: 'message', type: 'message_sent', messageId: 'm1', from: 'ana', to: 'root', audience: 'direct', text: 'Which style?', kind: 'question', at: '' }] });
    await until(() => supervisorCalls.some(([name]) => name === 'factory_inbox'));
    expect(deliverTeamMessageToChat).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      id: 'ultrateam-message-team-d-m1', kind: 'message', senderConversationId: 'c-ana', content: expect.stringMatching(/\(question\) Which style\?[\s\S]*team_message/),
    }));
    expect(supervisorCalls).toContainEqual(['factory_inbox', { markRead: ['m1'] }]);
    await stopUltrateam('team-d');
  });
});
