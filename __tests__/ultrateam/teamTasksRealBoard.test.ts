/** @jest-environment node */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BesideTeam } from 'flujo-factory/team';
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';

let team: BesideTeam;
let record: UltrateamRecord;
let askingMachine: string | undefined;
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  ...jest.requireActual('@/backend/services/ultrateam/teamStore'), loadUltrateam: async () => record,
  keepUltrateamGoal: async (_teamId: string, goal: string) => { record.goal = goal; },
  mutateUltrateam: async (_teamId: string, change: (current: UltrateamRecord) => UltrateamRecord | undefined) => { record = change(record) ?? record; return record; },
}));
jest.mock('@/backend/services/fleet/fleetCaller', () => ({ linkedMachineAtWork: () => askingMachine }));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: async (id: string) => (id === 'm_laptop' ? { card: { name: 'Laptop' } } : null) }));
jest.mock('@/backend/services/ultrateam/teamRunner', () => ({
  letTeamWorkForWhoeverAsks: async (asked: UltrateamRecord) => asked,
  withUltrateamBoard: (_teamId: string, change: (board: BesideTeam) => unknown) => change(team),
}));

import { addTaskChanges, changeUltrateamTask } from '@/backend/services/ultrateam/taskChanges';
import { readUltrateamSummaryView } from '@/backend/services/ultrateam/teamFleetSummary';
import { addHandIn } from '@/backend/services/ultrateam/handIn';
import { addUltrateamTask, messageUltrateamLead } from '@/backend/services/ultrateam/teamMembers';

/** What the person gives a team at work, on FACTORY's real board: its rules decide what a team takes (#1918). */
describe('a person\'s own tasks on the team\'s board (#1918)', () => {
  let folder: string;
  const get = (taskId: string) => team.supervisor().call('factory_workflow', { action: 'get', taskId });
  const mail = async (agent: string): Promise<Array<{ text: string; taskId?: string }>> => (await team.member(agent).call('factory_inbox', { markRead: false })).messages;
  const member = (name: string, role: 'lead' | 'builder' | 'reviewer') => ({ name, role, childConversationId: `c-${name}`, turns: 0 });

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'team-tasks-'));
    team = new BesideTeam(path.join(folder, 'board.sqlite'));
    await team.create({ mission: 'A tool', agents: [{ id: 'boss', role: 'coordinator' }, { id: 'ana', parentId: 'boss' }, { id: 'bea', parentId: 'boss' }, { id: 'rita', role: 'verifier', parentId: 'boss' }] });
    await team.supervisor().call('factory_assign', { taskId: 'goal', assignee: 'boss', problem: 'A tool', acceptance: 'The goal is met in full: A tool', verificationPolicy: { mode: 'review-only', reason: 'The reviewer judges it.' } });
    record = {
      teamId: 'team-1', conversationId: 'chat-1', goal: 'A tool', status: 'working', createdAt: 1, updatedAt: 1,
      members: [member('boss', 'lead'), member('ana', 'builder'), member('bea', 'builder'), member('rita', 'reviewer')],
    } as UltrateamRecord;
  });
  afterEach(async () => {
    await team.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('go to the builder as a part of the job, and the lead and the builder hear of them', async () => {
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix the login page!\nIt hangs.' });
    expect(await get('fix-the-login-page-it')).toMatchObject({ assignee: 'ana', parentTask: 'goal', status: 'ready', problem: 'Fix the login page!\nIt hangs.' });
    expect((await mail('boss')).map(({ text }) => text).join('\n')).toContain('added a task for ana: Fix the login page!');
    expect((await team.member('ana').pending()).actions).toEqual([expect.objectContaining({ taskId: 'fix-the-login-page-it', action: 'claim' })]);
  });

  it('may say the same twice, and in any script', async () => {
    for (const text of ['Fix it', 'Fix it', '修复登录页面', '修复登录页面', 'Übersetze das Menü']) await addUltrateamTask('team-1', { name: 'ana', text });
    for (const taskId of ['fix-it', 'fix-it-2', 'task', 'task-2', 'ubersetze-das-menu']) expect(await get(taskId)).toMatchObject({ assignee: 'ana' });
  });

  it('adds a retried operation only once when its first answer was lost', async () => {
    const input = { name: 'ana', text: 'Fix it', operationId: '64c4f693-ef51-4f6a-90f0-34002ae801c1' };

    await addUltrateamTask('team-1', input);
    await addUltrateamTask('team-1', input);

    const { tasks = [] } = await team.supervisor().call('factory_workflow', { action: 'list' });
    expect(tasks.map(({ taskId }: { taskId: string }) => taskId)).toEqual(['fix-it', 'goal']);
    expect((await mail('boss')).filter(({ text }) => text.includes('The person added a task'))).toHaveLength(1);
  });

  it('reserves different task ids for concurrent requests with the same text', async () => {
    await Promise.all([
      addUltrateamTask('team-1', { name: 'ana', text: 'Fix it', operationId: '64c4f693-ef51-4f6a-90f0-34002ae801c1' }),
      addUltrateamTask('team-1', { name: 'ana', text: 'Fix it', operationId: '7937230f-a8d9-43dc-8be8-148a7df67bc0' }),
    ]);

    const { tasks = [] } = await team.supervisor().call('factory_workflow', { action: 'list' });
    expect(tasks.map(({ taskId }: { taskId: string }) => taskId)).toEqual(['fix-it', 'fix-it-2', 'goal']);
    expect(Object.values(record.taskAddOperations ?? {}).map(({ taskId }) => taskId).sort()).toEqual(['fix-it', 'fix-it-2']);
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
    /** The lead's one message, read in the parts its inbox gives. */
    const heard = async () => {
      let [part] = (await team.member('boss').call('factory_inbox', { markRead: false })).messages;
      let text: string = part.text;
      while (part.done === false) {
        [part] = (await team.member('boss').call('factory_inbox', { messageId: part.messageId, offset: part.nextOffset })).messages;
        text += part.text;
      }
      return text;
    };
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

  it('stay readable with the text that was written, also after the team was stopped', async () => {
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' });
    await team.member('ana').call('factory_workflow', { action: 'claim', taskId: 'fix-it' });
    await team.member('ana').call('factory_submit_workspace', {
      taskId: 'fix-it', submissionId: 'fix-it-v1', summary: 'It is fixed.', files: [{ path: 'guide.md', content: '# Guide\nFirst this.' }, { path: 'page.png', content: 'PNG\0\0\0' }],
    });
    record = { ...record, status: 'stopped', finishedAt: 2 };
    const { view } = await readUltrateamSummaryView(record, team, new Set(), () => 'waiting');
    expect(view.tasks.find(({ taskId }) => taskId === 'fix-it')).toMatchObject({ column: 'review', handedIn: expect.any(String) });
    await addHandIn(view, team, 'fix-it');
    expect(view.tasks.find(({ taskId }) => taskId === 'fix-it')!.handIn).toEqual({
      summary: 'It is fixed.', files: [{ path: 'guide.md', text: '# Guide\nFirst this.' }, { path: 'page.png' }],
    });
    await addHandIn(view, team, 'fix-it', 'page.png');
    expect(view.tasks.find(({ taskId }) => taskId === 'fix-it')!.handIn!.files).toEqual([{ path: 'page.png', base64: Buffer.from('PNG\0\0\0').toString('base64') }]);
  });

  it('show a long file whole once it is opened, and read no other one for that', async () => {
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' });
    await team.member('ana').call('factory_workflow', { action: 'claim', taskId: 'fix-it' });
    const long = 'All about it. '.repeat(10_000);
    await team.member('ana').call('factory_submit_workspace', {
      taskId: 'fix-it', submissionId: 'fix-it-v1', summary: 'Done.', files: [{ path: 'long.md', content: long }, { path: 'short.md', content: 'Short.' }],
    });
    const { view } = await readUltrateamSummaryView(record, team, new Set(), () => 'waiting');
    const files = async (file?: string) => {
      await addHandIn(view, team, 'fix-it', file);
      return view.tasks.find(({ taskId }) => taskId === 'fix-it')!.handIn!.files;
    };
    expect(await files()).toEqual([{ path: 'long.md' }, { path: 'short.md', text: 'Short.' }]);
    expect(await files('long.md')).toEqual([{ path: 'long.md', text: long }]);
  });

  it('shows the task of a member at work under Doing, also before the member took it on the board', async () => {
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' });
    const columnOf = async (busy: string[]) => (await readUltrateamSummaryView(record, team, new Set(busy), () => 'waiting')).view.tasks.find(({ taskId }) => taskId === 'fix-it')!.column;
    expect(await columnOf([])).toBe('todo');
    expect(await columnOf(['ana'])).toBe('doing');
  });

  it('can be talked about with the lead, who sees which task is meant', async () => {
    await addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' });
    await messageUltrateamLead('team-1', 'Give this to somebody else.', 'fix-it');
    expect(await mail('boss')).toContainEqual(expect.objectContaining({ text: 'Give this to somebody else.', taskId: 'fix-it' }));
  });

  describe('that are already given out', () => {
    const change = (input: Record<string, unknown>, by: 'person' | 'chat' = 'person') => changeUltrateamTask('team-1', { taskId: 'fix-it', ...input }, by);
    const view = async (changesOf = 'fix-it') => {
      const { view: seen } = await readUltrateamSummaryView(record, team, new Set(), () => 'waiting');
      await addTaskChanges(seen, record, team, changesOf);
      return seen;
    };
    const shown = async (taskId = 'fix-it') => (await view(taskId)).tasks.find((task) => task.taskId === taskId)!;
    const handIn = (name: string, submissionId: string) => team.member(name).call('factory_submit_workspace', { taskId: 'fix-it', submissionId, summary: 'Done.', files: [{ path: 'a.txt', content: submissionId }] });
    beforeEach(() => addUltrateamTask('team-1', { name: 'ana', text: 'Fix it' }));

    it('get a new text: work on the old one ends, and the earlier text stays readable', async () => {
      await team.member('ana').call('factory_workflow', { action: 'claim', taskId: 'fix-it' });
      await change({ text: 'Fix the menu instead' });
      expect(await shown()).toMatchObject({
        title: 'Fix the menu instead', problem: 'Fix the menu instead', acceptance: 'Fix the menu instead', column: 'todo', assignee: 'ana',
        changes: [{ what: ['text'], before: { problem: 'Fix it', acceptance: 'Fix it' } }],
      });
      expect((await mail('ana')).at(-1)).toMatchObject({ taskId: 'fix-it', text: expect.stringContaining('Fix the menu instead') });
      await expect(handIn('ana', 'for-the-old-text')).rejects.toThrow('Fix the menu instead');
      expect((await team.member('ana').pending()).actions).toContainEqual(expect.objectContaining({ taskId: 'fix-it', action: 'continue' }));
    });

    it('get their first text back with Undo: what was handed in for it counts again, letter by letter', async () => {
      const first = { text: 'Fix it on phones,\n', acceptance: 'It works. ' };
      await change(first);
      await team.member('ana').call('factory_inbox', {});
      await handIn('ana', 'fix-1');
      await change({ text: 'Fix the menu' });
      expect(await shown()).toMatchObject({ column: 'todo' });
      await change(first);
      expect(await shown()).toMatchObject({ column: 'review', changes: [{ what: ['text'], countsAgain: true }, { what: ['text'] }, { what: ['text'] }] });
      await team.member('rita').call('factory_review', { candidateId: 'fix-1', accepted: true, rationale: 'Good.' });
      expect(await shown()).toMatchObject({ column: 'done' });
    });

    it('go on when a new text differs only in the blank space around it', async () => {
      await change({ text: 'Fix it on phones,\n', acceptance: 'It works.' });
      await team.member('ana').call('factory_inbox', {});
      await handIn('ana', 'fix-1');
      await change({ text: 'Fix it on phones,', acceptance: ' It works.\n' }, 'chat');
      const { column, problem, changes } = await shown();
      expect({ column, problem, changes: changes!.length }).toEqual({ column: 'review', problem: 'Fix it on phones,\n', changes: 1 });
    });

    it('show the tests they have now, and the ones they had before the lead changed them', async () => {
      const tests = { id: 'unit', command: '$node', args: ['--test', 'a.test.mjs'], adapter: 'exit-code', scope: 'development' };
      await team.member('boss').call('factory_change_task', { taskId: 'fix-it', gates: [tests] });
      expect((await shown()).testCommands).toEqual(['node --test a.test.mjs']);
      await team.member('boss').call('factory_change_task', { taskId: 'fix-it', gates: [], reason: 'Nothing to run.' });
      const none = await shown();
      expect(none.testCommands).toBeUndefined();
      expect(none.changes).toMatchObject([
        { what: ['no_tests'], testsBefore: ['node --test a.test.mjs'], reason: 'Nothing to run.', by: { kind: 'member', name: 'boss' } }, { what: ['tests'], testsBefore: [] },
      ]);
    });

    it('show who changed them: the person, the AI of the chat, another machine or a member', async () => {
      await change({ text: 'Fix the menu' });
      await change({ text: 'Fix the header' }, 'chat');
      askingMachine = 'm_laptop';
      await change({ name: 'bea' });
      askingMachine = undefined;
      await team.member('boss').call('factory_change_task', { taskId: 'fix-it', problem: 'Fix the footer', acceptance: 'It is fixed.' });
      expect((await shown()).changes!.map(({ by }) => by)).toEqual([
        { kind: 'member', name: 'boss' }, { kind: 'machine', name: 'Laptop' }, { kind: 'chat' }, { kind: 'person' },
      ]);
    });

    it('show their earlier texts only for the task that was asked for', async () => {
      await addUltrateamTask('team-1', { name: 'ana', text: 'Another one' });
      await change({ text: 'Fix the menu' });
      const seen = await view('another-one');
      expect(seen.tasks.find(({ taskId }) => taskId === 'fix-it')).toMatchObject({ changedAt: expect.any(Number) });
      expect(seen.tasks.some((task) => task.changes)).toBe(false);
    });

    it('keep what counts as done when it says more than the text, and change it alone when only it was changed', async () => {
      await change({ acceptance: 'It works on phones.' });
      await change({ text: 'Fix the menu' });
      expect(await shown()).toMatchObject({ problem: 'Fix the menu', acceptance: 'It works on phones.' });
    });

    it('show a text of any length in full, so that changing it loses nothing', async () => {
      const long = `Fix it.\n${'A long story. '.repeat(3_000)}The end.`;
      await change({ text: long });
      expect((await shown()).problem).toBe(long);
    });

    it('go to another member, to nobody, and back', async () => {
      await change({ name: 'bea' });
      expect(await shown()).toMatchObject({ assignee: 'bea' });
      await change({ name: null });
      const nobody = await shown();
      expect(nobody.assignee).toBeUndefined();
      expect(nobody.changes).toEqual([expect.objectContaining({ what: ['assignee'] }), expect.objectContaining({ what: ['assignee'], assignee: 'bea' })]);
      await change({ name: 'ana' });
      expect((await team.member('ana').pending()).actions).toContainEqual(expect.objectContaining({ taskId: 'fix-it', action: 'claim' }));
    });

    it('are taken back and brought back, also while the team is paused', async () => {
      record.status = 'paused';
      await team.supervisor().call('factory_pause');
      await change({ takenBack: true });
      expect((await view()).tasks.map((task) => task.taskId)).toEqual(['goal']);
      expect((await view()).takenBack).toEqual([expect.objectContaining({ taskId: 'fix-it', title: 'Fix it' })]);
      await change({ takenBack: false });
      expect((await view()).takenBack).toBeUndefined();
      expect(await shown()).toMatchObject({ column: 'todo', assignee: 'ana' });
      expect((await team.supervisor().call('factory_status')).control.status).toBe('paused');
    });

    it('stay as they are once they are done: a new text makes a new task', async () => {
      await team.member('ana').call('factory_workflow', { action: 'claim', taskId: 'fix-it' });
      const { id } = await handIn('ana', 'fix-1');
      await team.member('rita').call('factory_review', { candidateId: id, accepted: true, rationale: 'Good.' });
      expect(await change({ text: 'Fix it on phones too' })).toMatchObject({ taskId: 'fix-it-2' });
      expect(await shown()).toMatchObject({ problem: 'Fix it', column: 'done' });
      expect(await shown('fix-it-2')).toMatchObject({ problem: 'Fix it on phones too', column: 'todo', assignee: 'ana', madeFrom: 'fix-it' });
      await expect(change({ takenBack: true })).rejects.toThrow('The task was not changed: ');
    });

    it('of the whole job only the text changes, and the team\'s goal with it', async () => {
      await changeUltrateamTask('team-1', { taskId: 'goal', text: 'A better tool' }, 'person');
      expect(await get('goal')).toMatchObject({ problem: 'A better tool', acceptance: 'The goal is met in full: A better tool', assignee: 'boss' });
      expect(record.goal).toBe('A better tool');
      await expect(changeUltrateamTask('team-1', { taskId: 'goal', name: 'ana' }, 'person')).rejects.toThrow('The whole job stays with the lead.');
      await expect(changeUltrateamTask('team-1', { taskId: 'goal', takenBack: true }, 'person')).rejects.toThrow('The whole job stays with the lead.');
    });

    it('leave the goal as it is once the whole job is accepted', async () => {
      await change({ takenBack: true });
      await team.member('boss').call('factory_workflow', { action: 'claim', taskId: 'goal' });
      const { id } = await team.member('boss').call('factory_submit_workspace', { taskId: 'goal', submissionId: 'goal-v1', summary: 'Done.', files: [{ path: 'tool.txt', content: 'x' }] });
      await team.member('rita').call('factory_review', { candidateId: id, accepted: true, rationale: 'Good.' });
      await expect(changeUltrateamTask('team-1', { taskId: 'goal', text: 'Something else' }, 'person')).rejects.toThrow('The whole job is done and accepted');
      expect(record.goal).toBe('A tool');
    });

    it('say what is wrong with a change that cannot be made', async () => {
      await expect(changeUltrateamTask('team-1', { taskId: 'nothing', text: 'x' }, 'person')).rejects.toThrow('There is no task nothing on the team\'s board.');
      await expect(change({ name: 'rita' })).rejects.toThrow('rita does not build.');
      await expect(change({ text: ' ' })).rejects.toThrow('text is what should be done');
      const call = jest.spyOn(BesideTeam.prototype, 'supervisor').mockReturnValue({ call: async () => { throw new Error('database is locked'); } } as never);
      await expect(change({ text: 'x' })).rejects.toThrow('database is locked');
      call.mockRestore();
      record.members[2].retired = true;
      await expect(change({ name: 'bea' })).rejects.toThrow('bea left the team.');
      record.status = 'finished';
      await expect(change({ text: 'x' })).rejects.toThrow();
    });
  });
});
