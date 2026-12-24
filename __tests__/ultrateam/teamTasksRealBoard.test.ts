/** @jest-environment node */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FactoryTeam } from 'flujo-factory/team';
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';

let team: FactoryTeam;
let record: UltrateamRecord;
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  ...jest.requireActual('@/backend/services/ultrateam/teamStore'), loadUltrateam: async () => record,
}));
jest.mock('@/backend/services/ultrateam/teamRunner', () => ({
  withUltrateamBoard: (_teamId: string, change: (board: FactoryTeam) => unknown) => change(team),
}));

import { addUltrateamTask, messageUltrateamLead } from '@/backend/services/ultrateam/teamMembers';
import { readUltrateamSummaryView } from '@/backend/services/ultrateam/teamFleetSummary';

/** What the person gives a team at work, on FACTORY's real board: its rules decide what a team takes (#1918). */
describe('a person\'s own tasks on the team\'s board (#1918)', () => {
  let folder: string;
  const get = (taskId: string) => team.supervisor().call('factory_workflow', { action: 'get', taskId });
  const mail = async (agent: string): Promise<Array<{ text: string; taskId?: string }>> => (await team.member(agent).call('factory_inbox', { markRead: false })).messages;
  const member = (name: string, role: 'lead' | 'builder' | 'reviewer') => ({ name, role, childConversationId: `c-${name}`, turns: 0 });

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'team-tasks-'));
    team = new FactoryTeam(path.join(folder, 'board.sqlite'));
    team.create({ mission: 'A tool', agents: [{ id: 'boss', role: 'coordinator' }, { id: 'ana', parentId: 'boss' }, { id: 'rita', role: 'verifier', parentId: 'boss' }] });
    await team.supervisor().call('factory_assign', { taskId: 'goal', assignee: 'boss', problem: 'A tool', acceptance: 'It works', verificationPolicy: { mode: 'review-only', reason: 'The reviewer judges it.' } });
    record = {
      teamId: 'team-1', conversationId: 'chat-1', goal: 'A tool', status: 'working', createdAt: 1, updatedAt: 1,
      members: [member('boss', 'lead'), member('ana', 'builder'), member('rita', 'reviewer')],
    } as UltrateamRecord;
  });
  afterEach(async () => {
    team.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('go to the builder as a part of the job, and the lead and the builder hear of them', async () => {
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix the login page!\nIt hangs.' });
    expect(await get('fix-the-login-page-it')).toMatchObject({ assignee: 'ana', parentTask: 'goal', status: 'ready', problem: 'Fix the login page!\nIt hangs.' });
    expect((await mail('boss')).map(({ text }) => text).join('\n')).toContain('added a task for ana: Fix the login page!');
    expect(team.member('ana').pending().actions).toEqual([expect.objectContaining({ taskId: 'fix-the-login-page-it', action: 'claim' })]);
  });

  it('may say the same twice, and in any script', async () => {
    for (const text of ['Fix it', 'Fix it', '修复登录页面', '修复登录页面', 'Übersetze das Menü']) await addUltrateamTask('team-1', { name: 'ana', text });
    for (const taskId of ['fix-it', 'fix-it-2', 'task', 'task-2', 'ubersetze-das-menu']) expect(await get(taskId)).toMatchObject({ assignee: 'ana' });
  });

  it('join a paused team, which stays paused', async () => {
    record.status = 'paused';
    await team.supervisor().call('factory_pause');
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' });
    expect(await get('fix-it')).toMatchObject({ assignee: 'ana' });
    expect((await team.supervisor().call('factory_status')).control.status).toBe('paused');
  });

  it('go only to builders, and only until the lead handed in the whole job', async () => {
    await expect(addUltrateamTask('team-1', { name: 'rita', text: 'Fix it' })).rejects.toThrow('rita does not build. Give the task to a builder.');
    record.members[1].stopped = true;
    await expect(addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' })).rejects.toThrow('ana was stopped and takes no new work.');
    record.members[1].stopped = false;
    await expect(addUltrateamTask('team-1', { name: 'ana', text: ' ' })).rejects.toThrow('what should be done');
    await team.member('boss').call('factory_workflow', { action: 'claim', taskId: 'goal' });
    await team.member('boss').call('factory_submit_workspace', { taskId: 'goal', submissionId: 'goal-v1', summary: 'Done.', files: [{ path: 'tool.txt', content: 'x' }] });
    await expect(addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' })).rejects.toThrow('already handed in the whole job');
  });

  it('may be as long as the person writes them, and so may a message', async () => {
    const heard = async () => (await mail('boss')).map(({ text }) => text.replace(/^\(Part \d+ of \d+\)\n/, '')).join('');
    const task = `Fix it. ${'Every detail. '.repeat(20_000)}end`;
    await addUltrateamTask('team-1', { name: 'ana', text: task });
    expect(await get('fix-it-every-detail-every')).toMatchObject({ problem: task });
    const { view } = await readUltrateamSummaryView(record, team, new Set(), () => 'waiting');
    expect(view.tasks).toContainEqual(expect.objectContaining({ problem: task, acceptance: task }));
    expect(await heard()).toContain(`added a task for ana: ${task}`);
    await team.member('boss').call('factory_inbox', {});
    await messageUltrateamLead('team-1', task);
    expect(await heard()).toBe(task);
  });

  it('can be talked about with the lead, who sees which task is meant', async () => {
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' });
    await messageUltrateamLead('team-1', 'Give this to somebody else.', 'fix-it');
    expect(await mail('boss')).toContainEqual(expect.objectContaining({ text: 'Give this to somebody else.', taskId: 'fix-it' }));
  });
});
