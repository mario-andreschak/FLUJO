import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { runnerOf } from '@/backend/services/ultrateam/testRuns';

const WRITER = `
  const { parentPort, workerData } = require('node:worker_threads');
  const board = new (require('node:sqlite').DatabaseSync)(workerData);
  board.exec('BEGIN EXCLUSIVE');
  parentPort.postMessage('writes');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  board.exec('COMMIT');
  board.close();
`;

it('finds the program of a test also while the board is being written, without holding up FLUJO', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'busy-board-'));
  try {
    const file = path.join(folder, 'board.sqlite');
    const board = new DatabaseSync(file);
    board.exec('CREATE TABLE workflow_runs(id TEXT, body TEXT)');
    board.prepare('INSERT INTO workflow_runs VALUES(?,?)').run('run-1', JSON.stringify({ pid: 4711, startedAt: Date.now() }));
    board.close();
    const writer = new Worker(WRITER, { eval: true, workerData: file });
    const ended = once(writer, 'exit');
    await once(writer, 'message');
    let isAnswered = false;
    const runner = runnerOf(file, 'run-1').finally(() => { isAnswered = true; });
    await setTimeout(50);
    expect(isAnswered).toBe(false);
    expect(await runner).toBe(4711);
    await ended;
  } finally { await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
