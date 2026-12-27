/** @jest-environment node */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BesideTeam } from 'flujo-factory/team';
import type { VerificationGate } from 'flujo-factory/workflows';
import { waitUntil } from '../helpers/waitFor';

it('looks for the program of a test and sends a hand-in back also while the board is being written, without holding up FLUJO', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'busy-board-'));
  const team = new BesideTeam(path.join(folder, 'board.sqlite'));
  try {
    const gate: VerificationGate = { id: 'unit', command: '$node', args: ['-e', ''], adapter: 'exit-code', scope: 'development' };
    await team.create({ mission: 'A tool', agents: [{ id: 'boss', role: 'coordinator' }, { id: 'ana', parentId: 'boss' }, { id: 'rita', role: 'verifier', parentId: 'boss' }] });
    await team.member('boss').call('factory_assign', { taskId: 'part', assignee: 'ana', problem: 'Write it', acceptance: 'It works', gates: [gate] });
    await team.member('ana').call('factory_workflow', { action: 'claim', taskId: 'part' });
    await team.member('ana').call('factory_submit_workspace', { taskId: 'part', submissionId: 'v1', summary: 'Done.', files: [{ path: 'a.txt', content: 'a' }] });
    await team.supervisor().call('factory_verification', { action: 'start', candidateId: 'v1', gateId: 'unit', runId: 'run-1' });

    const writer = new DatabaseSync(team.database);
    writer.exec('BEGIN IMMEDIATE');
    let beats = 0;
    const beat = setInterval(() => { beats += 1; }, 10);
    const runner = await team.testRun('run-1');
    const sentBack = team.recordFailedTest({ candidateId: 'v1', gate, runId: 'run-2', reason: 'It cannot start here.' });
    beats = 0;
    await waitUntil(() => beats >= 50, { waitingFor: 'everything else to go on for a while' });
    clearInterval(beat);
    writer.exec('COMMIT');
    writer.close();
    expect(runner?.pid).toBeGreaterThan(0);
    expect(await sentBack).toMatchObject({ outcome: 'failed', reason: 'It cannot start here.' });
    expect((await team.overview()).tasks[0].verifications).toMatchObject([{ runId: 'run-2', outcome: 'failed' }]);
  } finally {
    await team.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
