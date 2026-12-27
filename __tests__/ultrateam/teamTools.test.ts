/** @jest-environment node */
import { stepToolSetNames } from '@/backend/execution/flow/toolSets';

const startUltrateam = jest.fn();
const listChatUltrateams = jest.fn();
const boardCall = jest.fn();
const stopUltrateam = jest.fn();
const resumeUltrateam = jest.fn();
const recentUltrateamEvents = jest.fn();
jest.mock('@/backend/services/ultrateam/teamRunner', () => ({
  letTeamWorkForWhoeverAsks: async (record: unknown) => record,
  startUltrateam: (...args: unknown[]) => startUltrateam(...args),
  stopUltrateam: (...args: unknown[]) => stopUltrateam(...args),
  resumeUltrateam: (...args: unknown[]) => resumeUltrateam(...args),
  stopUltrateamMember: jest.fn(),
  recentUltrateamEvents: (...args: unknown[]) => recentUltrateamEvents(...args),
  withUltrateamBoard: (teamId: string, action: (board: unknown) => unknown) => action({ supervisor: () => ({ call: (...args: unknown[]) => boardCall(teamId, ...args) }) }),
}));
jest.mock('@/backend/services/ultrateam/teamView', () => ({ viewUltrateam: jest.fn() }));
const memberActions = { addUltrateamMember: jest.fn(), setUltrateamMember: jest.fn(), replaceUltrateamMember: jest.fn(), retireUltrateamMember: jest.fn() };
jest.mock('@/backend/services/ultrateam/teamMembers', () => ({
  addUltrateamMember: (...args: unknown[]) => memberActions.addUltrateamMember(...args),
  setUltrateamMember: (...args: unknown[]) => memberActions.setUltrateamMember(...args),
  replaceUltrateamMember: (...args: unknown[]) => memberActions.replaceUltrateamMember(...args),
  retireUltrateamMember: (...args: unknown[]) => memberActions.retireUltrateamMember(...args),
}));
const changeUltrateamTask = jest.fn();
jest.mock('@/backend/services/ultrateam/taskChanges', () => ({ changeUltrateamTask: (...args: unknown[]) => changeUltrateamTask(...args) }));
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  listChatUltrateams: (...args: unknown[]) => listChatUltrateams(...args),
  hasUltrateamEnded: ({ status }: { status: string }) => !['working', 'paused'].includes(status),
}));
jest.mock('@/utils/storage/backend', () => ({
  loadCollectionItem: jest.fn(async (_collection: string, _id: string, fallback: unknown) => fallback),
  saveCollectionItem: jest.fn(async () => undefined),
}));

import { askedForTeam, executeUltrateamTool, registerUltrateamTools, ULTRATEAM_TOOL_SET } from '@/backend/services/ultrateam/teamTools';

const team = {
  goal: 'Write a guide',
  members: [{ name: 'boss', role: 'lead' }, { name: 'ana', role: 'builder' }, { name: 'rita', role: 'reviewer' }],
};

describe('the chat\'s team tools (#1706)', () => {
  beforeAll(() => registerUltrateamTools());
  beforeEach(() => { startUltrateam.mockReset(); listChatUltrateams.mockReset(); listChatUltrateams.mockResolvedValue([]); });

  it('counts only a line the person typed as asking for a team', () => {
    expect(askedForTeam({ role: 'user', content: '/ultrateam write a guide' })).toBe(true);
    expect(askedForTeam({ role: 'user', content: [{ type: 'text', text: '  /ULTRATEAM go' }] })).toBe(true);
    expect(askedForTeam({ role: 'user', content: 'please /ultrateam this' })).toBe(false);
    expect(askedForTeam({ role: 'user', content: '/ultrateam x', injected: true })).toBe(false);
    expect(askedForTeam({ role: 'user', content: '/ultrateam x', agentMessage: { kind: 'message' } })).toBe(false);
    expect(askedForTeam({ role: 'assistant', content: '/ultrateam x' })).toBe(false);
  });

  it('offers the team tools after /ultrateam and on steps whose Ultracode is "always", and nowhere else', () => {
    expect(stepToolSetNames({}, { conversationId: 'plain', messages: [{ id: '1', role: 'user', content: 'hello' }] as never })).toBeUndefined();
    expect(stepToolSetNames({}, { conversationId: 'asked', messages: [{ id: '1', role: 'user', content: '/ultrateam build it' }] as never })).toEqual([ULTRATEAM_TOOL_SET]);
    expect(stepToolSetNames({ ultracode: 'always' } as never, { conversationId: 'always' })).toContain(ULTRATEAM_TOOL_SET);
    expect(stepToolSetNames({}, { conversationId: 'chat-on', ultracodeChat: 'on' } as never)).toContain(ULTRATEAM_TOOL_SET);
    expect(stepToolSetNames({ toolSets: ['other'] }, { conversationId: 'listed' })).toEqual(['other']);
  });

  it('names every problem of a proposal and starts nothing', async () => {
    const outcome = await executeUltrateamTool('team_start', { goal: 'x', members: [{ name: 'boss', role: 'lead' }] }, 'chat-1');
    expect(outcome.success).toBe(false);
    expect(outcome.error).toMatch(/exactly one reviewer[\s\S]*at least one builder/);
    expect(startUltrateam).not.toHaveBeenCalled();
  });

  it('starts a checked team, also next to one that is at work', async () => {
    startUltrateam.mockResolvedValue({ teamId: 'team-a-12345678', members: team.members });
    const started = await executeUltrateamTool('team_start', team, 'chat-1');
    expect(started).toMatchObject({ success: true, data: { teamId: 'team-a-12345678' } });
    expect(startUltrateam).toHaveBeenCalledWith('chat-1', expect.objectContaining({ goal: 'Write a guide' }));
    listChatUltrateams.mockResolvedValue([{ teamId: 'team-a-12345678', status: 'working', members: team.members }]);
    const again = await executeUltrateamTool('team_start', team, 'chat-1');
    expect(again.success).toBe(true);
    expect(startUltrateam).toHaveBeenCalledTimes(2);
  });

  describe('with two teams in one chat', () => {
    const older = { teamId: 'team-old', goal: 'Write a guide', status: 'working', members: team.members };
    const newer = { teamId: 'team-new', goal: 'Build a page', status: 'working', members: [...team.members, { name: 'kim', role: 'builder' }] };
    beforeEach(() => {
      boardCall.mockReset().mockResolvedValue({ sent: true });
      stopUltrateam.mockReset();
      listChatUltrateams.mockResolvedValue([older, newer]);
      recentUltrateamEvents.mockImplementation(async (teamId: string) => teamId === 'team-old'
        ? [{ topic: 'message', type: 'message_sent', messageId: 'question-1', from: 'ana', to: 'root' }] : []);
    });

    it('brings an answer to the older team that asked, although the newer one has a member of the same name', async () => {
      const answer = { recipient: 'ana', text: 'Short and friendly', replyTo: 'question-1' };
      expect(await executeUltrateamTool('team_message', { ...answer, teamId: 'team-old' }, 'chat-1')).toMatchObject({ success: true });
      expect(await executeUltrateamTool('team_message', answer, 'chat-1')).toMatchObject({ success: true });
      expect(boardCall.mock.calls.map(([teamId]) => teamId)).toEqual(['team-old', 'team-old']);
    });

    it('finds the team by its member when only one team has it', async () => {
      await executeUltrateamTool('team_message', { recipient: 'kim', text: 'Go on' }, 'chat-1');
      expect(boardCall).toHaveBeenCalledWith('team-new', 'factory_message', expect.objectContaining({ recipient: 'kim' }));
    });

    it.each([
      ['team_message', { recipient: 'ana', text: 'Hurry up' }],
      ['team_message', { recipient: 'team', text: 'Hurry up' }],
      ['team_member', { action: 'add', name: 'kim' }],
      ['team_stop', {}],
    ])('%s %j names the teams instead of guessing', async (name, args) => {
      const outcome = await executeUltrateamTool(name, args, 'chat-1');
      expect(outcome.success).toBe(false);
      expect(outcome.error).toMatch(/teamId[\s\S]*team-old: Write a guide \(members: boss, ana, rita\)[\s\S]*team-new: Build a page/);
      expect(boardCall).not.toHaveBeenCalled();
      expect(stopUltrateam).not.toHaveBeenCalled();
    });

    it('lets a stopped team go on when the person asks for it, and says when it had finished', async () => {
      listChatUltrateams.mockResolvedValue([{ ...older, status: 'stopped' }]);
      resumeUltrateam.mockResolvedValueOnce({ ...older, status: 'working' }).mockResolvedValueOnce({ ...older, status: 'finished' });
      expect(await executeUltrateamTool('team_go_on', {}, 'chat-1')).toEqual({ success: true, data: { goesOn: 'team-old' } });
      expect(await executeUltrateamTool('team_go_on', {}, 'chat-1')).toMatchObject({ success: false, error: expect.stringContaining('team_start') });
    });

    it('means the team at work once the other one has finished', async () => {
      listChatUltrateams.mockResolvedValue([older, { ...newer, status: 'finished' }]);
      await executeUltrateamTool('team_stop', {}, 'chat-1');
      expect(stopUltrateam).toHaveBeenCalledWith('team-old');
    });
  });

  it('refuses outside members while they are switched off', async () => {
    const outside = { ...team, members: [...team.members.slice(0, 2), { name: 'rita', role: 'reviewer', outside: { program: 'codex', folder: 'C:/w' } }] };
    const outcome = await executeUltrateamTool('team_start', outside, 'chat-1');
    expect(outcome.error).toMatch(/switched off/);
  });
  it('team_member adds, changes, replaces and retires members, and passes on why a change was refused (#1880, #1889)', async () => {
    const chatTeam = { teamId: 'team-a-12345678', status: 'working', members: team.members };
    listChatUltrateams.mockResolvedValue([chatTeam]);
    const after = (members: Array<Record<string, unknown>>) => ({ teamId: 'team-a-12345678', members });
    memberActions.addUltrateamMember.mockResolvedValue(after([...team.members, { name: 'bea', role: 'builder', effort: 'low' }]));
    expect(await executeUltrateamTool('team_member', { action: 'add', name: 'bea', effort: 'low', machineId: '' }, 'chat-1')).toMatchObject({ success: true, data: { member: { name: 'bea', effort: 'low', retired: false } } });
    expect(memberActions.addUltrateamMember).toHaveBeenCalledWith('team-a-12345678', { name: 'bea', role: 'builder', model: undefined, effort: 'low', machineId: undefined, instructions: undefined });
    memberActions.setUltrateamMember.mockResolvedValue(after(team.members));
    await executeUltrateamTool('team_member', { action: 'set', name: 'ana', model: 'fast' }, 'chat-1');
    expect(memberActions.setUltrateamMember).toHaveBeenCalledWith('team-a-12345678', expect.objectContaining({ name: 'ana', model: 'fast' }));
    memberActions.replaceUltrateamMember.mockRejectedValue(new Error('The machine laptop-2 is not linked to this FLUJO.'));
    expect(await executeUltrateamTool('team_member', { action: 'replace', name: 'ana', machineId: 'laptop-2' }, 'chat-1')).toEqual({ success: false, error: 'The machine laptop-2 is not linked to this FLUJO.' });
    memberActions.retireUltrateamMember.mockResolvedValue(after([{ name: 'ana', role: 'builder', retired: true }]));
    expect(await executeUltrateamTool('team_member', { action: 'retire', name: 'ana' }, 'chat-1')).toMatchObject({ success: true, data: { member: { retired: true } } });
    expect(await executeUltrateamTool('team_member', { action: 'promote', name: 'ana' }, 'chat-1')).toMatchObject({ success: false, error: expect.stringMatching(/add, set, replace or retire/) });
  });

  it('team_task changes a task that is already given out, and passes on why it cannot (#1918)', async () => {
    listChatUltrateams.mockResolvedValue([{ teamId: 'team-a-12345678', status: 'working', members: team.members }]);
    changeUltrateamTask.mockResolvedValue({ taskId: 'part-1', problem: 'Shorter' });
    expect(await executeUltrateamTool('team_task', { taskId: 'part-1', text: 'Shorter' }, 'chat-1')).toEqual({ success: true, data: { teamId: 'team-a-12345678', task: { taskId: 'part-1', problem: 'Shorter' } } });
    await executeUltrateamTool('team_task', { taskId: 'part-1', name: '' }, 'chat-1');
    expect(changeUltrateamTask).toHaveBeenLastCalledWith('team-a-12345678', expect.objectContaining({ taskId: 'part-1', name: null }), 'chat');
    changeUltrateamTask.mockRejectedValue(new Error('rita does not build.'));
    expect(await executeUltrateamTool('team_task', { taskId: 'part-1', name: 'rita' }, 'chat-1')).toEqual({ success: false, error: 'rita does not build.' });
  });
});
