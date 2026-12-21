/** @jest-environment node */
import { stepToolSetNames } from '@/backend/execution/flow/toolSets';

const startUltrateam = jest.fn();
const listChatUltrateams = jest.fn();
jest.mock('@/backend/services/ultrateam/teamRunner', () => ({
  startUltrateam: (...args: unknown[]) => startUltrateam(...args),
  stopUltrateam: jest.fn(),
  stopUltrateamMember: jest.fn(),
  withUltrateamBoard: jest.fn(),
}));
jest.mock('@/backend/services/ultrateam/teamView', () => ({ viewUltrateam: jest.fn() }));
const memberActions = { addUltrateamMember: jest.fn(), setUltrateamMember: jest.fn(), replaceUltrateamMember: jest.fn(), retireUltrateamMember: jest.fn() };
jest.mock('@/backend/services/ultrateam/teamMembers', () => ({
  addUltrateamMember: (...args: unknown[]) => memberActions.addUltrateamMember(...args),
  setUltrateamMember: (...args: unknown[]) => memberActions.setUltrateamMember(...args),
  replaceUltrateamMember: (...args: unknown[]) => memberActions.replaceUltrateamMember(...args),
  retireUltrateamMember: (...args: unknown[]) => memberActions.retireUltrateamMember(...args),
}));
jest.mock('@/backend/services/ultrateam/teamStore', () => ({ listChatUltrateams: (...args: unknown[]) => listChatUltrateams(...args) }));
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

  it('starts a checked team, and only one at a time per chat', async () => {
    startUltrateam.mockResolvedValue({ teamId: 'team-a-12345678', members: team.members });
    const started = await executeUltrateamTool('team_start', team, 'chat-1');
    expect(started).toMatchObject({ success: true, data: { teamId: 'team-a-12345678' } });
    expect(startUltrateam).toHaveBeenCalledWith('chat-1', expect.objectContaining({ goal: 'Write a guide' }));
    listChatUltrateams.mockResolvedValue([{ teamId: 'team-a-12345678', status: 'working', members: team.members }]);
    const again = await executeUltrateamTool('team_start', team, 'chat-1');
    expect(again.success).toBe(false);
    expect(again.error).toMatch(/already has a team at work/);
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
});
