/** @jest-environment node */
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FactoryTeam } from 'flujo-factory/team';
import type { GatedTask } from '@/backend/services/ultrateam/teamGates';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  loadUltrateam: async () => ({ status: 'working', conversationId: 'chat-1', members: [{ name: 'boss', role: 'lead' }] }),
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: async (conversationId: string) => ({ conversationId, flowSnapshot: {} }) }));
jest.mock('@/backend/execution/flow/helperAgents/helperFlow', () => ({ findParentStep: () => ({ nodeId: 'chat', servers: [{ name: 'shell' }] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: async () => null } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [{ name: 'shell', transport: 'stdio', source: { type: 'marketplace', id: '@mario.andreschak/mcp-bash' } }] } }));

import { TeamGates } from '@/backend/services/ultrateam/teamGates';

/** The tests of a task on FACTORY's real board, in real processes: what a stand-in board cannot show (#1965). */
describe('a team\'s tests on the real board (#1965)', () => {
  let folder: string;
  let team: FactoryTeam;
  let gates: TeamGates;
  const task = async (): Promise<GatedTask> => team.supervisor().call('factory_workflow', { action: 'get', taskId: 'part-1' });
  const mail = async (agent: string): Promise<string> => (await team.member(agent).call('factory_inbox', { markRead: false })).messages.map((message: { text: string }) => message.text).join('\n');
  const statusBecomes = (status: string) => waitUntil(async () => (await task()).status === status, { waitingFor: `the task to be ${status}` });
  const hears = (agent: string, text: string) => waitUntil(async () => (await mail(agent)).includes(text), { waitingFor: `${agent} to hear "${text}"` });
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  /** Gives out a task, hands `source` in as test.mjs and has the reviewer accept it. */
  const handIn = async (source: string, gate: Record<string, unknown> = {}) => {
    await team.member('boss').call('factory_assign', {
      taskId: 'part-1', assignee: 'ana', problem: 'Write it', acceptance: 'It works', verificationPolicy: { mode: 'objective' },
      gates: [{ id: 'unit', command: '$node', args: ['test.mjs'], adapter: 'exit-code', scope: 'development', timeoutMs: 1_500, ...gate }],
    });
    await team.member('ana').call('factory_workflow', { action: 'claim', taskId: 'part-1' });
    await team.member('ana').call('factory_submit_workspace', { taskId: 'part-1', submissionId: 'part-1-v1', summary: 'Done.', files: [{ path: 'test.mjs', content: source }] });
    await team.member('rita').call('factory_review', { candidateId: 'part-1-v1', accepted: true, rationale: 'Fine.' });
  };

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'team-gates-'));
    team = new FactoryTeam(path.join(folder, 'board.sqlite'));
    team.create({ mission: 'A tool', agents: [{ id: 'boss', role: 'coordinator' }, { id: 'ana', parentId: 'boss' }, { id: 'rita', role: 'verifier', parentId: 'boss' }] });
    gates = new TeamGates('team-1', team, async () => undefined);
  });
  afterEach(async () => {
    gates.stop();
    team.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('accept the task when they pass', async () => {
    await handIn('process.exit(0)');
    gates.look();
    await statusBecomes('accepted');
  }, 60_000);

  it('are ended with what they started when that keeps running, and the builder hears that they took too long', async () => {
    const pidFile = path.join(folder, 'pids');
    await handIn(`
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
      writeFileSync(${JSON.stringify(pidFile)}, process.pid + ' ' + helper.pid);
      setInterval(() => {}, 1000);
    `);
    gates.look();
    await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').includes(' '), { waitingFor: 'the test to start its helper' });
    const [test, helper] = readFileSync(pidFile, 'utf8').split(' ').map(Number);
    await waitUntil(() => !alive(test), { waitingFor: 'the time limit to end the test itself' });
    expect(alive(helper)).toBe(true);
    const now = Date.now;
    const later = jest.spyOn(Date, 'now').mockImplementation(() => now() + 60_000);
    await statusBecomes('revision_required').finally(() => later.mockRestore());
    expect((await task()).verifications).toEqual([expect.objectContaining({ outcome: 'timed_out' })]);
    await waitUntil(() => !alive(helper), { waitingFor: 'the helper to end' });
    await hears('ana', 'took too long');
  }, 120_000);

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
  }, 60_000);

  it('wait for a program that is not on this computer, and only the lead is told', async () => {
    await handIn('', { command: 'no-such-program' });
    gates.look();
    await hears('boss', 'no program "no-such-program"');
    expect((await task()).status).toBe('verification');
    expect(await mail('ana')).toBe('');
    gates.stop();
    const before = await mail('boss');
    const told = jest.spyOn(Object.getPrototypeOf(team.member('boss')) as { call: (name: string) => Promise<unknown> }, 'call');
    gates = new TeamGates('team-1', team, async () => undefined);
    gates.look();
    await waitUntil(() => told.mock.calls.some(([name]) => name === 'factory_message'), { waitingFor: 'the lead to be told again' });
    await Promise.all(told.mock.results.map((result) => result.value));
    told.mockRestore();
    expect(await mail('boss')).toBe(before);
  }, 60_000);

  it('go on after a restart of FLUJO in the middle of a run', async () => {
    const started = path.join(folder, 'started');
    const finish = path.join(folder, 'finish');
    await handIn(`
      import { appendFileSync, existsSync } from 'node:fs';
      appendFileSync(${JSON.stringify(started)}, 'x');
      setInterval(() => { if (existsSync(${JSON.stringify(finish)})) process.exit(0); }, 50);
    `, { timeoutMs: 60_000 });
    gates.look();
    await waitUntil(() => existsSync(started), { waitingFor: 'the test to start' });
    gates.stop();
    gates = new TeamGates('team-1', team, async () => undefined);
    gates.look();
    await writeFile(finish, '');
    await statusBecomes('accepted');
    expect(await readFile(started, 'utf8')).toBe('x');
  }, 60_000);
});
