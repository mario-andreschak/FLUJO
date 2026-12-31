/** @jest-environment node */
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BesideTeam } from 'flujo-factory/team';
import type { GatedTask } from '@/backend/services/ultrateam/teamGates';
import { isRunning } from '../helpers/isRunning';
import { waitUntil } from '../helpers/waitFor';

let requireApproval = false;
const mockSaved: { testAnswers?: object } = {};
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  loadUltrateam: async () => ({ status: 'working', conversationId: 'chat-1', members: [{ name: 'boss', role: 'lead' }], ...mockSaved }),
  mutateUltrateam: async (_id: string, change: (record: object) => object) => { Object.assign(mockSaved, change(mockSaved)); },
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: async (conversationId: string) => ({ conversationId, requireApproval, flowSnapshot: {} }) }));
jest.mock('@/backend/execution/flow/helperAgents/helperFlow', () => ({ findParentStep: () => ({ nodeId: 'chat', servers: [{ name: 'shell' }] }) }));
const mockMayStart = jest.fn(async () => true);
jest.mock('@/backend/services/accounts/hostAccess', () => ({ mayStartHostProgram: () => mockMayStart() }));
jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: async () => null } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [{ name: 'shell', transport: 'stdio', source: { type: 'marketplace', id: '@mario.andreschak/mcp-bash' } }] } }));

import { clearPendingApprovals, listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { TeamGates } from '@/backend/services/ultrateam/teamGates';
import { callMemberBoardTool } from '@/backend/services/ultrateam/teamRunner';

jest.setTimeout(180_000);

/** The tests of a task on FACTORY's real board, in real processes: what a stand-in board cannot show (#1965). */
describe('a team\'s tests on the real board (#1965)', () => {
  let folder: string;
  let team: BesideTeam;
  let gates: TeamGates;
  const task = async (): Promise<GatedTask> => team.supervisor().call('factory_workflow', { action: 'get', taskId: 'part-1' });
  const mail = async (agent: string): Promise<string> => (await team.member(agent).call('factory_inbox', { markRead: false })).messages.map((message: { text: string }) => message.text).join('\n');
  const statusBecomes = (status: string) => waitUntil(async () => (await task()).status === status, { waitingFor: `the task to be ${status}` });
  const hears = (agent: string, text: string) => waitUntil(async () => (await mail(agent)).includes(text), { waitingFor: `${agent} to hear "${text}"` });

  /** Gives out a task, hands `source` in as test.mjs and has the reviewer accept it. */
  const handIn = async (source: string, gate: Record<string, unknown> = {}) => {
    await team.member('boss').call('factory_assign', {
      taskId: 'part-1', assignee: 'ana', problem: 'Write it', acceptance: 'It works', verificationPolicy: { mode: 'objective' },
      // eslint-disable-next-line flujo/test-waits-without-times -- callMemberBoardTool requires a numeric timeoutMs on every gate
      gates: [{ id: 'unit', command: '$node', args: ['test.mjs'], adapter: 'exit-code', scope: 'development', timeoutMs: 180_000, ...gate }],
    });
    await team.member('ana').call('factory_workflow', { action: 'claim', taskId: 'part-1' });
    await submit('part-1-v1', source);
  };
  const submit = async (submissionId: string, source: string) => {
    await team.member('ana').call('factory_submit_workspace', { taskId: 'part-1', submissionId, summary: 'Done.', files: [{ path: 'test.mjs', content: source }] });
    await team.member('rita').call('factory_review', { candidateId: submissionId, accepted: true, rationale: 'Fine.' });
  };
  const change = async (to: Record<string, unknown>) => {
    await team.supervisor().call('factory_change_task', { taskId: 'part-1', ...to });
    gates.look();
  };

  beforeEach(async () => {
    mockSaved.testAnswers = undefined;
    folder = await mkdtemp(path.join(tmpdir(), 'team-gates-'));
    team = new BesideTeam(path.join(folder, 'board.sqlite'));
    await team.create({ mission: 'A tool', agents: [{ id: 'boss', role: 'coordinator' }, { id: 'ana', parentId: 'boss' }, { id: 'bea', parentId: 'boss' }, { id: 'rita', role: 'verifier', parentId: 'boss' }] });
    gates = new TeamGates({ teamId: 'team-1' }, team, async () => undefined);
  });
  afterEach(async () => {
    gates.stop();
    await team.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('accept the task when they pass', async () => {
    await handIn('process.exit(0)');
    gates.look();
    await statusBecomes('accepted');
  });

  it('are ended with what they started when that keeps running, and the builder hears that they took too long', async () => {
    const pidFile = path.join(folder, 'pids');
    await handIn(`
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
      writeFileSync(${JSON.stringify(pidFile)}, process.pid + ' ' + helper.pid);
      setInterval(() => {}, 1000);
    `, {
      // eslint-disable-next-line flujo/test-waits-without-times -- ending a gate that exceeds its timeoutMs is what is tested here
      timeoutMs: 1_500,
    });
    gates.look();
    await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').includes(' '), { waitingFor: 'the test to start its helper' });
    const [test, helper] = readFileSync(pidFile, 'utf8').split(' ').map(Number);
    await waitUntil(() => !isRunning(test) && !isRunning(helper), { waitingFor: 'the time limit to end the test and its helper' });
    await statusBecomes('revision_required');
    expect((await task()).verifications).toEqual([expect.objectContaining({ outcome: 'timed_out' })]);
    await hears('ana', 'took too long');
  });

  it('are over soon after their time limit, also when a helper outside of their reach keeps the output open', async () => {
    const pidFile = path.join(folder, 'pids');
    await handIn(`
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true });
      writeFileSync(${JSON.stringify(pidFile)}, String(helper.pid));
      setInterval(() => {}, 1000);
    `, {
      // eslint-disable-next-line flujo/test-waits-without-times -- ending a gate soon after its timeoutMs is what is tested here
      timeoutMs: 1_500,
    });
    gates.look();
    try {
      await statusBecomes('revision_required');
      const [{ startedAt, completedAt, reason }] = (await task()).verifications as unknown as Array<{ startedAt: number; completedAt: number; reason: string }>;
      expect(reason).toContain('exceeded its explicit timeout');
      expect(completedAt - startedAt).toBeLessThan(15_000);
    } finally {
      const helper = Number(readFileSync(pidFile, 'utf8'));
      if (isRunning(helper)) process.kill(helper);
    }
  });

  it('on a Git commit send the task back, and the builder is told to hand in files', async () => {
    const commit = 'a'.repeat(40);
    const boss = team.member('boss');
    const ana = team.member('ana');
    await boss.call('factory_assign', {
      taskId: 'part-1', assignee: 'ana', problem: 'Write it', acceptance: 'It works', baseline: commit, verificationPolicy: { mode: 'objective' },
      gates: [{ id: 'unit', command: '$node', args: ['test.mjs'], adapter: 'exit-code', scope: 'development' }],
    });
    await ana.call('factory_workflow', { action: 'claim', taskId: 'part-1' });
    const { ref } = await ana.call('factory_artifact', { action: 'put', data: Buffer.from('source').toString('base64') });
    await ana.call('factory_workflow', { action: 'submit', taskId: 'part-1', input: {
      submissionId: 'part-1-v1', summary: 'Done.', source: { repository: 'tool', commit, tree: commit, baseline: commit }, artifacts: [{ ref, name: 'source.tar', kind: 'git-archive' }],
    } });
    await team.member('rita').call('factory_review', { candidateId: 'part-1-v1', accepted: true, rationale: 'Fine.' });
    gates.look();
    await statusBecomes('revision_required');
    await hears('ana', 'Hand in the files with factory_submit_workspace');
  });

  it('wait for a program that is not on this computer, and only the lead is told', async () => {
    await handIn('', { command: 'no-such-program' });
    gates.look();
    await hears('boss', 'no program "no-such-program"');
    expect((await task()).status).toBe('verification');
    expect(await mail('ana')).toBe('');
    gates.stop();
    const before = await mail('boss');
    const told = jest.spyOn(Object.getPrototypeOf(team.member('boss')) as { call: (name: string) => Promise<unknown> }, 'call');
    gates = new TeamGates({ teamId: 'team-1' }, team, async () => undefined);
    gates.look();
    await waitUntil(() => told.mock.calls.some(([name]) => name === 'factory_message'), { waitingFor: 'the lead to be told again' });
    await Promise.all(told.mock.results.map((result) => result.value));
    told.mockRestore();
    expect(await mail('boss')).toBe(before);
  });

  it('wait for the right of the person the team works for, and the lead can go on without them', async () => {
    const ran = path.join(folder, 'ran');
    mockMayStart.mockResolvedValue(false);
    try {
      await handIn(`import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(ran)}, '');`);
      gates.look();
      await hears('boss', 'may not run programs');
      expect((await task()).status).toBe('verification');
      await team.member('boss').call('factory_change_task', { taskId: 'part-1', gates: [], reason: 'The review counts alone.' });
      gates.look();
      await statusBecomes('accepted');
      expect(existsSync(ran)).toBe(false);
    } finally { mockMayStart.mockResolvedValue(true); }
  });

  it('go on after a restart of FLUJO in the middle of a run', async () => {
    const started = path.join(folder, 'started');
    const finish = path.join(folder, 'finish');
    await handIn(`
      import { appendFileSync, existsSync } from 'node:fs';
      appendFileSync(${JSON.stringify(started)}, 'x');
      setInterval(() => { if (existsSync(${JSON.stringify(finish)})) process.exit(0); }, 50);
    `);
    gates.look();
    await waitUntil(() => existsSync(started), { waitingFor: 'the test to start' });
    gates.stop();
    gates = new TeamGates({ teamId: 'team-1' }, team, async () => undefined);
    gates.look();
    await writeFile(finish, '');
    await statusBecomes('accepted');
    expect(await readFile(started, 'utf8')).toBe('x');
  });

  it('that the person did not allow are asked about again when the team goes on right after a restart of FLUJO', async () => {
    const asked = () => listPendingToolCalls('chat-1');
    requireApproval = true;
    try {
      await handIn('process.exit(0)');
      gates.look();
      await waitUntil(() => asked().length === 1, { waitingFor: 'the question about the test' });
      resolvePendingApproval('chat-1', asked()[0].id, { approved: false });
      await hears('boss', 'did not allow');
      gates.stop();
      gates = new TeamGates({ teamId: 'team-1' }, team, async () => undefined);
      gates.lookAgain();
      await waitUntil(() => asked().length === 1, { waitingFor: 'the question to come back' });
      resolvePendingApproval('chat-1', asked()[0].id, { approved: true });
      await statusBecomes('accepted');
    } finally {
      requireApproval = false;
      clearPendingApprovals('chat-1');
    }
  });

  describe('when the task changes meanwhile (#1918)', () => {
    const newText = { problem: 'Write it better', acceptance: 'It works well' };
    const asked = () => listPendingToolCalls('chat-1');
    /** FACTORY takes no hand-in made for the earlier text: the first one brings the new text instead. */
    const passForNewText = async () => {
      await expect(submit('part-1-old', 'process.exit(0)')).rejects.toThrow(newText.problem);
      await submit('part-1-v2', 'process.exit(0)');
    };
    afterEach(() => { requireApproval = false; clearPendingApprovals('chat-1'); });

    it('do not keep asking the person about work that no longer counts, and ask about the new one', async () => {
      requireApproval = true;
      await handIn('process.exit(1)');
      gates.look();
      await waitUntil(() => asked().length === 1, { waitingFor: 'the question about the first hand-in' });
      const [first] = asked();
      await change(newText);
      await waitUntil(() => asked().length === 0, { waitingFor: 'the question to be withdrawn' });
      await passForNewText();
      gates.look();
      await waitUntil(() => asked().length === 1, { waitingFor: 'the question about the new hand-in' });
      expect(asked()[0].id).not.toBe(first.id);
      await change({ takenBack: true });
      await waitUntil(() => asked().length === 0, { waitingFor: 'the question to be withdrawn again' });
      await change({ takenBack: false });
      await waitUntil(() => asked().length === 1, { waitingFor: 'the question to come back with the task' });
      resolvePendingApproval('chat-1', asked()[0].id, { approved: true });
      await statusBecomes('accepted');
      expect(await mail('boss')).not.toContain('did not allow');
    });

    it('are ended with everything they started, and the new hand-in is tested at once', async () => {
      const pidFile = path.join(folder, 'pid');
      await handIn(`
        import { writeFileSync } from 'node:fs';
        writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
        setInterval(() => {}, 1000);
      `);
      gates.look();
      await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '', { waitingFor: 'the test to start' });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      await change(newText);
      await passForNewText();
      gates.look();
      await statusBecomes('accepted');
      await waitUntil(() => !isRunning(pid), { waitingFor: 'the outdated test to end' });
      expect(await mail('ana')).not.toContain('its test "unit"');
      expect(await mail('boss')).not.toContain('without a result');
    });

    it('that cannot start here are replaced by the lead alone: the hand-in and its review stay, and the person hears nothing', async () => {
      await handIn('process.exit(0)', { command: 'no-such-program' });
      gates.look();
      await hears('boss', 'You can solve this yourself');
      expect(await mail('boss')).toMatch(/factory_change_task \{taskId:"part-1", gates, reason\}[\s\S]*Only when the work cannot be checked without "no-such-program", tell the person \(recipient root\)/);
      const [test] = (await task()).gates!;
      await callMemberBoardTool('team-1', team.member('boss'), 'factory_change_task', { taskId: 'part-1', gates: [{ ...test, command: '$node' }], reason: 'It starts here.' });
      gates.look();
      await statusBecomes('accepted');
      expect(await mail('root')).toBe('');
    });

    it('that are replaced while they run are ended, and the new ones run on the same hand-in', async () => {
      const started = path.join(folder, 'started');
      await handIn(`
        import { writeFileSync } from 'node:fs';
        if (process.argv[2]) process.exit(0);
        writeFileSync(${JSON.stringify(started)}, '');
        setInterval(() => {}, 1000);
      `);
      gates.look();
      await waitUntil(() => existsSync(started), { waitingFor: 'the first test to start' });
      const [test] = (await task()).gates!;
      await change({ gates: [{ ...test, args: ['test.mjs', 'quick'] }] });
      await statusBecomes('accepted');
      expect(await mail('ana')).not.toContain('its test "unit"');
    });

    it('that the person did not allow are not asked about again when the lead adds another test', async () => {
      requireApproval = true;
      await handIn('process.exit(0)');
      gates.look();
      await waitUntil(() => asked().length === 1, { waitingFor: 'the question about the first test' });
      resolvePendingApproval('chat-1', asked()[0].id, { approved: false });
      await hears('boss', 'did not allow');
      const [test] = (await task()).gates!;
      await change({ gates: [test, { ...test, id: 'second', args: ['test.mjs', 'second'] }] });
      await waitUntil(() => asked().length === 1, { waitingFor: 'the question about the added test' });
      expect(asked()[0].function.arguments).toContain('node test.mjs second');
      resolvePendingApproval('chat-1', asked()[0].id, { approved: true });
      await waitUntil(async () => (await task()).verifications?.length === 1, { waitingFor: 'the added test to pass' });
      gates.look();
      await waitUntil(async () => gates.stateOf(await task()) === 'declined', { waitingFor: 'the first test to stay declined' });
      expect(asked()).toEqual([]);
    });

    it('start again when the first text comes back while they run', async () => {
      const started = path.join(folder, 'started');
      await handIn(`
        import { existsSync, writeFileSync } from 'node:fs';
        if (existsSync(${JSON.stringify(started)})) process.exit(0);
        writeFileSync(${JSON.stringify(started)}, String(process.pid));
        setInterval(() => {}, 1000);
      `);
      gates.look();
      await waitUntil(() => existsSync(started) && readFileSync(started, 'utf8') !== '', { waitingFor: 'the test to start' });
      await change(newText);
      await waitUntil(() => !isRunning(Number(readFileSync(started, 'utf8'))), { waitingFor: 'the outdated test to end' });
      await change({ problem: 'Write it', acceptance: 'It works' });
      await statusBecomes('accepted');
      expect((await task()).candidate!.id).toBe('part-1-v1');
      expect(await mail('boss')).not.toContain('without a result');
    });

    it('go on with the first hand-in and its review when the first text comes back', async () => {
      await handIn('process.exit(0)');
      await change(newText);
      await change({ problem: 'Write it', acceptance: 'It works' });
      await statusBecomes('accepted');
      expect((await task()).candidate!.id).toBe('part-1-v1');
    });

    it('tell a failure to whoever has the task by then', async () => {
      const started = path.join(folder, 'started');
      const finish = path.join(folder, 'finish');
      await handIn(`
        import { existsSync, writeFileSync } from 'node:fs';
        writeFileSync(${JSON.stringify(started)}, '');
        setInterval(() => { if (existsSync(${JSON.stringify(finish)})) process.exit(1); }, 50);
      `);
      gates.look();
      await waitUntil(() => existsSync(started), { waitingFor: 'the test to start' });
      await change({ assignee: 'bea' });
      await writeFile(finish, '');
      await hears('bea', 'its test "unit" failed');
      expect(await mail('ana')).not.toContain('its test "unit"');
    });
  });
});
