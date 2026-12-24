import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { endProcessTree, processTree } from '../bin/process-tree.mjs';

test('the tree holds what a process started, directly or not, and nothing else', () => {
  const parents = new Map([[1, 0], [10, 1], [11, 10], [12, 11], [20, 1], [21, 20]]);
  assert.deepEqual(processTree(10, parents), [10, 11, 12]);
  assert.deepEqual(processTree(99, parents), [99]);
});

const runs = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('ends a busy process with the tools it started, also one that leads a process group of its own', async () => {
  const deaf = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);';
  const tool = `const { pid } = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(deaf)}], {
    detached: process.platform !== "win32", stdio: "ignore", windowsHide: true }); console.log(pid);`;
  const server = spawn(process.execPath, ['-e', tool + deaf], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const [printed] = await once(server.stdout, 'data');
  const toolPid = Number(printed);
  assert.ok(runs(server.pid) && runs(toolPid));
  const ended = once(server, 'exit');
  endProcessTree(server.pid);
  await ended;
  while (runs(toolPid)) await delay(20);
});
