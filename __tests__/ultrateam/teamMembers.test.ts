/** @jest-environment node */
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { board } from './fakeFactoryTeam';

jest.mock('flujo-factory/team', () => jest.requireActual('./fakeFactoryTeam'), { virtual: true });

const startHelper = jest.fn();
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({ startHelper: (...args: unknown[]) => startHelper(...args) }));
jest.mock('@/backend/services/ultrateam/remoteMembers', () => ({ runRemoteTurn: jest.fn() }));
jest.mock('@/backend/services/ultrateam/chatDelivery', () => ({ deliverTeamMessageToChat: jest.fn(async () => undefined), flushTeamOutbox: jest.fn() }));
const links = new Map<string, { machineId: string; revokedAt?: string; card?: { name: string } }>();
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: async (id: string) => links.get(id) ?? null,
  listLinks: async () => [...links.values()].filter((link) => !link.revokedAt),
}));
const folders = new Map<string, string | null>();
jest.mock('@/backend/services/projects/chatFolder', () => ({
  placeInFolder: async (folder: string) => {
    const { WorkspaceMutationError } = jest.requireActual('@/utils/workspace');
    if (folder === '/gone') throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'That folder is not a project of this workspace.');
    return folder;
  },
  setFolderOfChat: async (id: string, folder: string | null) => { folders.set(id, folder); },
}));
const createTeamChat = jest.fn(async () => 'new-chat');
const resolveTeamModel = jest.fn(async (ref?: string) => (ref === 'missing' ? null : { id: ref ?? 'first-model' }));
jest.mock('@/backend/services/ultrateam/teamChat', () => ({
  createTeamChat: (...args: unknown[]) => createTeamChat(...(args as [])),
  resolveTeamModel: (...args: unknown[]) => resolveTeamModel(...(args as [string])),
}));
let quickChat = true;
jest.mock('@/backend/services/workspace/modelAccess', () => ({ isQuickChatEnabled: async () => quickChat }));
const chats = new Set<string>(['chat-1', 'chat-busy']);
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: async (id: string) => (chats.has(id) ? { conversationId: id } : undefined) }));
jest.mock('@/utils/storage/backend', () => ({
  loadCollectionItem: jest.fn(async (_collection: string, _id: string, fallback: unknown) => fallback),
  saveCollectionItem: jest.fn(async () => undefined),
}));
const records = new Map<string, UltrateamRecord>();
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  ULTRATEAM_GOAL_TASK: 'goal',
  hasUltrateamEnded: jest.requireActual('@/backend/services/ultrateam/teamStore').hasUltrateamEnded,
  tellChatOfTeam: jest.fn(),
  ultrateamDirectory: (id: string) => `/data/ultrateam/${id}`,
  ultrateamBoardPath: (id: string) => `/data/ultrateam/${id}/board.sqlite`,
  loadUltrateam: async (id: string) => records.get(id) ?? null,
  listUltrateams: async () => [...records.values()],
  listChatUltrateams: async (conversationId: string) => [...records.values()].filter((record) => record.conversationId === conversationId),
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

import {
  addUltrateamMember, memberMachineChoices, messageUltrateamLead, replaceUltrateamMember, retireUltrateamMember, setUltrateamMember, startUltrateamTeam,
} from '@/backend/services/ultrateam/teamMembers';
import { executeUltrateamTool } from '@/backend/services/ultrateam/teamTools';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { ultrateamToolSetName } from '@/backend/services/ultrateam/chatTeams';
import { ensureUltrateamRunning, stopUltrateam } from '@/backend/services/ultrateam/teamRunner';
import { UltrateamActionError } from '@/backend/services/ultrateam/teamErrors';
import { executeToolSetTool, isToolSetRegistered, toolSetToolsFor } from '@/backend/execution/flow/toolSets';
import { waitUntil } from '../helpers/waitFor';

const TEAM = 'team-k1-0123abcd';

function record(change: (members: UltrateamRecord['members']) => UltrateamRecord['members'] = (members) => members): UltrateamRecord {
  return {
    teamId: TEAM, conversationId: 'chat-1', goal: 'Write a guide', status: 'working', createdAt: 1, updatedAt: 1,
    members: change([
      { name: 'boss', role: 'lead', childConversationId: 'c-boss', turns: 0 },
      { name: 'ana', role: 'builder', childConversationId: 'c-ana', turns: 0 },
      { name: 'rita', role: 'reviewer', childConversationId: 'c-rita', turns: 0 },
    ]),
  };
}
const member = (name: string) => records.get(TEAM)!.members.find((candidate) => candidate.name === name)!;
const work = (taskId = 'part-1') => ({ reason: 'work', actions: [{ taskId, action: 'claim', candidateId: null }] });

async function refused(action: Promise<unknown>, message: RegExp, status?: number): Promise<void> {
  const error = await action.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(UltrateamActionError);
  expect((error as UltrateamActionError).message).toMatch(message);
  if (status) expect((error as UltrateamActionError).status).toBe(status);
}

describe('changing an Ultrateam while it works (#1870, #1880, #1889)', () => {
  beforeEach(() => {
    board.reset(); records.clear(); links.clear(); startHelper.mockReset(); createTeamChat.mockClear(); resolveTeamModel.mockClear(); quickChat = true;
    startHelper.mockImplementation(async (request: { childConversationId: string }) => ({ status: 'completed', childConversationId: request.childConversationId }));
  });
  afterEach(async () => { if (records.has(TEAM)) await stopUltrateam(TEAM); });

  describe('add-member', () => {
    it('gives a new builder its seat on the board, its board tools and its loop, and tells the lead', async () => {
      records.set(TEAM, record());
      await ensureUltrateamRunning(records.get(TEAM)!);
      board.waits.set('bea', [work('part-2')]);
      const updated = await addUltrateamMember(TEAM, { name: 'bea', role: 'builder', model: 'fast', effort: 'low', instructions: 'Write part two.' });
      expect(board.added).toEqual([{ id: 'bea', role: 'developer', parentId: 'boss', purpose: 'Write part two.' }]);
      expect(updated.members.at(-1)).toMatchObject({ name: 'bea', role: 'builder', model: 'fast', effort: 'low', turns: 0, occupantTurns: 0 });
      expect(isToolSetRegistered(ultrateamToolSetName(TEAM, 'bea'))).toBe(true);
      await waitUntil(() => startHelper.mock.calls.some(([request]) => request.label.startsWith('bea')));
      const request = startHelper.mock.calls.find(([candidate]) => candidate.label.startsWith('bea'))![0];
      expect(request).toMatchObject({ toolSets: [ultrateamToolSetName(TEAM, 'bea')], model: 'fast', modelOverrides: { reasoningEffort: 'low' } });
      expect(board.supervisorCalls).toContainEqual(['factory_message', expect.objectContaining({ recipient: 'boss', text: expect.stringMatching(/bea joined the team as a builder[\s\S]*factory_assign/) })]);
    });

    it('joins a paused team: its board opens for the change only, and the builder starts when the team resumes', async () => {
      records.set(TEAM, { ...record(), status: 'paused', pausedBy: 'person' });
      await ensureUltrateamRunning(records.get(TEAM)!);
      board.paused = true;
      await addUltrateamMember(TEAM, { name: 'bea', role: 'builder' });
      expect(board.added).toEqual([expect.objectContaining({ id: 'bea' })]);
      expect(board.supervisorCalls.map(([name]) => name).filter((name) => name !== 'factory_workflow')).toEqual(['factory_resume', 'factory_pause', 'factory_resume', 'factory_message', 'factory_pause']);
      expect(board.paused).toBe(true);
      await messageUltrateamLead(TEAM, 'Welcome bea.');
      expect(board.supervisorCalls).toContainEqual(['factory_message', { recipient: 'boss', text: 'Welcome bea.' }]);
      expect(board.paused).toBe(true);
      expect(startHelper).not.toHaveBeenCalled();
    });

    it('takes only builders with a free name and a linked machine, and names what the board refused', async () => {
      records.set(TEAM, record());
      await refused(addUltrateamMember(TEAM, { name: 'lou', role: 'reviewer' }), /Only builders can join/);
      await refused(addUltrateamMember(TEAM, { name: 'Ana', role: 'builder' }), /two members have this name/);
      await refused(addUltrateamMember(TEAM, { name: 'far', role: 'builder', machineId: 'laptop-2' }), /The machine laptop-2 is not connected to this FLUJO/, 409);
      board.addRefusal = 'CAPACITY: the team has 16 cells.';
      await refused(addUltrateamMember(TEAM, { name: 'bea', role: 'builder' }), /The team's board would not take bea: CAPACITY: the team has 16 cells\./, 409);
      expect(records.get(TEAM)!.members).toHaveLength(3);
      records.set(TEAM, { ...records.get(TEAM)!, status: 'finished' });
      await refused(addUltrateamMember(TEAM, { name: 'bea', role: 'builder' }), /not at work anymore/, 409);
    });
  });

  describe('set-member', () => {
    it('changes a member\'s AI, effort, machine and instructions, each from its next turn; null clears them', async () => {
      records.set(TEAM, record((members) => members.map((entry) => entry.name === 'ana' ? { ...entry, model: 'old', turns: 3 } : entry)));
      links.set('laptop-2', { machineId: 'laptop-2' });
      await setUltrateamMember(TEAM, { name: 'ana', model: 'new', effort: 'HIGH', machineId: 'laptop-2', instructions: 'Be brief.' });
      // A conversation from before seats noted its AI and machine now, so the runner sees the change.
      expect(member('ana')).toMatchObject({ model: 'new', effort: 'high', machineId: 'laptop-2', instructions: 'Be brief.', conversationModel: 'old', conversationMachineId: '', instructionsSeen: '' });
      await setUltrateamMember(TEAM, { name: 'ana', effort: null, machineId: '', instructions: null });
      expect(member('ana')).toMatchObject({ model: 'new' });
      expect(member('ana').effort).toBeUndefined();
      expect(member('ana').machineId).toBeUndefined();
      expect(member('ana').instructions).toBeUndefined();
    });

    it('names a wrong change and changes nothing', async () => {
      records.set(TEAM, record());
      await refused(setUltrateamMember(TEAM, { name: 'ana', effort: 'enormous' }), /effort is one of minimal, low/);
      await refused(setUltrateamMember(TEAM, { name: 'ana', machineId: 'nowhere' }), /not connected/);
      await refused(setUltrateamMember(TEAM, { name: 'zed', model: 'x' }), /no member zed/, 404);
      links.set('gone', { machineId: 'gone', revokedAt: '2026-12-01' });
      await refused(setUltrateamMember(TEAM, { name: 'ana', machineId: 'gone' }), /not connected/);
      expect(member('ana')).toEqual(record().members[1]);
    });
  });

  describe('replace-member', () => {
    it('gives a failed member\'s seat a fresh agent that goes on with the seat\'s task under the seat\'s name', async () => {
      records.set(TEAM, record((members) => members.map((entry) => entry.name === 'ana'
        ? { ...entry, turns: 5, occupantTurns: 2, failed: { at: 1, error: 'down' }, lastError: 'down', failures: 3, autoReplaced: true } : entry)));
      await ensureUltrateamRunning(records.get(TEAM)!);
      board.pending.set('ana', { actions: [{ taskId: 'part-1', action: 'continue', candidateId: null }] });
      board.waits.set('ana', [{ reason: 'work', actions: [{ taskId: 'part-1', action: 'continue', candidateId: null }] }]);
      const updated = await replaceUltrateamMember(TEAM, { name: 'ana', model: 'sturdy', effort: 'medium' });
      const seat = updated.members.find((entry) => entry.name === 'ana')!;
      expect(seat.childConversationId).not.toBe('c-ana');
      expect(seat).toMatchObject({ model: 'sturdy', effort: 'medium', occupantTurns: 0, failures: 0, stopped: false, turns: 5 });
      expect(seat.failed).toBeUndefined();
      expect(seat.autoReplaced).toBeUndefined();
      expect(seat.lastError).toBeUndefined();
      expect(seat.formerOccupants).toEqual([expect.objectContaining({ childConversationId: 'c-ana', reason: 'replaced', turns: 2 })]);
      await waitUntil(() => startHelper.mock.calls.some(([request]) => request.childConversationId === seat.childConversationId));
      const request = startHelper.mock.calls.find(([candidate]) => candidate.childConversationId === seat.childConversationId)![0];
      expect(request.continueConversation).toBeUndefined();
      expect(request.toolSets).toEqual([ultrateamToolSetName(TEAM, 'ana')]);
      expect(request.prompt).toMatch(/You take over the seat ana from an earlier agent \(the person gave this seat a fresh agent\)[\s\S]*continue part-1/);
      // The fresh agent's board tools still act as the seat "ana", the task's assignee, so its task goes on.
      toolSetToolsFor([ultrateamToolSetName(TEAM, 'ana')], { conversationId: seat.childConversationId });
      await executeToolSetTool('factory_workflow', { action: 'next' }, { conversationId: seat.childConversationId });
      expect(board.memberCalls).toContainEqual(['ana', 'factory_workflow', { action: 'next' }]);
    });

    it('lifts a stop, and refuses a member who left', async () => {
      records.set(TEAM, record((members) => members.map((entry) => entry.name === 'ana' ? { ...entry, stopped: true } : entry.name === 'rita' ? { ...entry, retired: true } : entry)));
      expect((await replaceUltrateamMember(TEAM, { name: 'ana' })).members[1].stopped).toBe(false);
      await refused(replaceUltrateamMember(TEAM, { name: 'rita' }), /left the team/, 409);
    });
  });

  describe('retire-member', () => {
    beforeEach(() => {
      records.set(TEAM, record((members) => [...members, { name: 'bea', role: 'builder', childConversationId: 'c-bea', turns: 0 }]));
    });

    it('lets a builder without open work leave: its loop and tools end and the lead hears of it', async () => {
      await ensureUltrateamRunning(records.get(TEAM)!);
      board.tasks.push({ taskId: 'part-2', assignee: 'bea', status: 'accepted' });
      expect(isToolSetRegistered(ultrateamToolSetName(TEAM, 'bea'))).toBe(true);
      const updated = await retireUltrateamMember(TEAM, 'bea');
      expect(updated.members.find((entry) => entry.name === 'bea')!.retired).toBe(true);
      expect(isToolSetRegistered(ultrateamToolSetName(TEAM, 'bea'))).toBe(false);
      expect(board.supervisorCalls).toContainEqual(['factory_message', expect.objectContaining({ recipient: 'boss', text: expect.stringMatching(/bea left the team/) })]);
    });

    it('says to replace a member that owns open work, and keeps the lead, the reviewer and the last builder', async () => {
      board.tasks.push({ taskId: 'part-2', assignee: 'bea', status: 'running' }, { taskId: 'part-3', assignee: 'bea', status: 'review' });
      await refused(retireUltrateamMember(TEAM, 'bea'), /bea still owns open work \(part-2, part-3\)\. Give those tasks to another member first, or replace bea/, 409);
      await refused(retireUltrateamMember(TEAM, 'boss'), /leads the team and stays\. Replace it/, 409);
      await refused(retireUltrateamMember(TEAM, 'rita'), /the team's one reviewer and stays/, 409);
      records.set(TEAM, record());
      await refused(retireUltrateamMember(TEAM, 'ana'), /only builder\. Add another builder first/, 409);
    });

    it('marks the member as leaving before it looks for open work, so nothing can be given to it in between, and takes the mark back when it owns work (#1894)', async () => {
      const seenWhileChecking: Array<boolean | undefined> = [];
      board.tasks.push({ taskId: 'part-2', assignee: 'bea', status: 'running' });
      const list = board.tasks;
      Object.defineProperty(board, 'tasks', { configurable: true, get: () => { seenWhileChecking.push(member('bea').retired); return list; } });
      try {
        await refused(retireUltrateamMember(TEAM, 'bea'), /bea still owns open work \(part-2\)/, 409);
      } finally {
        Object.defineProperty(board, 'tasks', { configurable: true, writable: true, value: list });
      }
      expect(seenWhileChecking).toEqual([true]);
      expect(member('bea').retired).toBeUndefined();
    });

    it('takes the mark back when its open work cannot be checked, and says so (#1894)', async () => {
      const list = board.tasks;
      Object.defineProperty(board, 'tasks', { configurable: true, get: () => { throw new Error('The board is busy.'); } });
      try {
        await refused(retireUltrateamMember(TEAM, 'bea'), /bea stays on the team for now, because its open work could not be checked: The board is busy\./, 409);
      } finally {
        Object.defineProperty(board, 'tasks', { configurable: true, writable: true, value: list });
      }
      expect(member('bea').retired).toBeUndefined();
      await retireUltrateamMember(TEAM, 'bea');
      expect(member('bea').retired).toBe(true);
    });
  });

  describe('a change a linked machine asks for (#1894)', () => {
    const CALLER = 'm_abcdefghijklmnopqrstuvwxyz';
    const THIRD = 'm_zyxwvutsrqponmlkjihgfedcba';
    beforeEach(() => {
      records.set(TEAM, record());
      links.set(CALLER, { machineId: CALLER, card: { name: 'Laptop' } });
      links.set(THIRD, { machineId: THIRD, card: { name: 'GPU Box' } });
      links.set('m_revokedrevokedrevokedrevok', { machineId: 'm_revokedrevokedrevokedrevok', revokedAt: '2026-12-01T00:00:00.000Z', card: { name: 'Old' } });
    });
    const asCaller = <T>(work: () => Promise<T>) => runForLinkedMachine(CALLER, work);

    it('places members only on the team\'s machine or on the caller itself, never on this machine\'s other links', async () => {
      await refused(asCaller(() => addUltrateamMember(TEAM, { name: 'far', role: 'builder', machineId: THIRD })),
        new RegExp(`The connected machine ${CALLER} asked for this change, and it can place members only on the team's machine or on itself, not on ${THIRD}`), 403);
      await refused(asCaller(() => setUltrateamMember(TEAM, { name: 'ana', machineId: THIRD })), /not on m_zyx/, 403);
      await refused(asCaller(() => replaceUltrateamMember(TEAM, { name: 'ana', machineId: THIRD })), /not on m_zyx/, 403);
      await refused(asCaller(() => startUltrateamTeam({
        goal: 'x', conversationId: 'chat-busy', members: [{ name: 'boss', role: 'lead' }, { name: 'cy', role: 'builder', machineId: THIRD }, { name: 'rita', role: 'reviewer' }],
      })), /not on m_zyx/, 403);
      expect(records.get(TEAM)!.members.map((entry) => entry.machineId)).toEqual([undefined, undefined, undefined]);
      await asCaller(() => setUltrateamMember(TEAM, { name: 'ana', machineId: CALLER }));
      expect(member('ana').machineId).toBe(CALLER);
      await setUltrateamMember(TEAM, { name: 'ana', machineId: THIRD });
      expect(member('ana').machineId).toBe(THIRD);
    });

    it('the chat\'s team_start refuses the same, and checks that a member\'s machine is linked', async () => {
      const team = { goal: 'x', members: [{ name: 'boss', role: 'lead' }, { name: 'cy', role: 'builder', machineId: THIRD }, { name: 'rita', role: 'reviewer' }] };
      expect(await asCaller(() => executeUltrateamTool('team_start', team, 'chat-busy'))).toMatchObject({ success: false, error: expect.stringMatching(/^The team was not started: .*not on m_zyx/) });
      const unlinked = { ...team, members: team.members.map((entry) => entry.name === 'cy' ? { ...entry, machineId: 'm_unlinkedunlinkedunlinkedun' } : entry) };
      expect(await executeUltrateamTool('team_start', unlinked, 'chat-busy')).toMatchObject({ success: false, error: expect.stringMatching(/is not connected to this FLUJO/) });
    });

    it('names the machines a member can be placed on as this machine names them: all of them for the person, only itself for the caller', async () => {
      expect(await memberMachineChoices()).toEqual([{ machineId: CALLER, name: 'Laptop' }, { machineId: THIRD, name: 'GPU Box' }]);
      expect(await asCaller(() => memberMachineChoices())).toEqual([{ machineId: CALLER, name: 'Laptop' }]);
    });
  });

  it('message: brings the person\'s words to the lead', async () => {
    records.set(TEAM, record());
    await messageUltrateamLead(TEAM, '  Please hurry.  ');
    expect(board.supervisorCalls).toContainEqual(['factory_message', { recipient: 'boss', text: 'Please hurry.' }]);
    await refused(messageUltrateamLead(TEAM, '   '), /text is the message/);
  });

  describe('starting a team through the API', () => {
    const members = [{ name: 'boss', role: 'lead', model: 'smart' }, { name: 'ana', role: 'builder', effort: 'high' }, { name: 'rita', role: 'reviewer' }];
    afterEach(async () => { for (const id of [...records.keys()]) await stopUltrateam(id); });

    it('creates a chat of its own with the lead\'s AI when no chat is given', async () => {
      const started = await startUltrateamTeam({ goal: 'Write a guide', members, title: 'Guide team' });
      expect(started.conversationId).toBe('new-chat');
      expect(createTeamChat).toHaveBeenCalledWith({ title: 'Guide team', modelId: 'smart', agentTools: true });
      expect(folders).toEqual(new Map([['new-chat', null]]));
      await startUltrateamTeam({ goal: 'Write a guide', members, folder: '/projects/docs' });
      expect(folders.get('new-chat')).toBe('/projects/docs');
      createTeamChat.mockClear();
      await refused(startUltrateamTeam({ goal: 'x', members, folder: '/gone' }), /not a project/, 409);
      expect(createTeamChat).not.toHaveBeenCalled();
      expect(records.get(started.teamId)).toMatchObject({ conversationId: 'new-chat', title: 'Guide team', goal: 'Write a guide', status: 'working' });
      expect(records.get(started.teamId)!.members[1]).toMatchObject({ effort: 'high' });
    });

    it('uses a given chat, for as many teams as asked, and refuses what it cannot do', async () => {
      const started = await startUltrateamTeam({ goal: 'Write a guide', members, conversationId: 'chat-1' });
      expect(started.conversationId).toBe('chat-1');
      expect(createTeamChat).not.toHaveBeenCalled();
      const second = await startUltrateamTeam({ goal: 'Translate the guide', members, conversationId: 'chat-1' });
      expect(second.conversationId).toBe('chat-1');
      expect(second.teamId).not.toBe(started.teamId);
      expect([...records.values()].filter((record) => record.conversationId === 'chat-1' && record.status === 'working')).toHaveLength(2);
      await refused(startUltrateamTeam({ goal: 'x', members, conversationId: 'no-such-chat' }), /no such chat/, 404);
      await refused(startUltrateamTeam({ goal: 'x', members: [{ name: 'boss', role: 'lead' }] }), /exactly one reviewer[\s\S]*at least one builder/);
      await refused(startUltrateamTeam({ goal: 'x', members: [{ name: 'boss', role: 'lead', model: 'missing' }, ...members.slice(1)] }), /no AI called "missing"/, 409);
      quickChat = false;
      await refused(startUltrateamTeam({ goal: 'x', members }), /AIs without an agent are switched off/, 409);
    });
  });
});
