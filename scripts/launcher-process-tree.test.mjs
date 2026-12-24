import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ProcessTree, endProcessTree } from '../bin/process-tree.mjs';

/** A tree of process 10 that sees these programs, one list per look: [id, parent, start time]. */
function treeOf(...lists) {
  const tree = new ProcessTree(10, async () => lists.shift().map(([pid, parent, started = 'then']) => ({ pid, parent, group: 1, started })));
  return async () => (await tree.look()).map(({ pid }) => pid);
}

test('the tree holds what a process started, directly or not, and nothing else', async () => {
  assert.deepEqual(await treeOf([[1, 0], [10, 1], [12, 11], [11, 10], [20, 1], [21, 20]])(), [10, 11, 12]);
  assert.deepEqual(await treeOf([[1, 0], [20, 1]])(), []);
});

test('a program stays in the tree when the one that started it has ended, and a later one with its id does not enter', async () => {
  const look = treeOf([[10, 1], [11, 10]], [[11, 1], [12, 11]], [[10, 1, 'later'], [11, 1, 'later'], [12, 1]], []);
  assert.deepEqual(await look(), [10, 11]);
  assert.deepEqual(await look(), [11, 12]);
  assert.deepEqual(await look(), [12]);
  assert.deepEqual(await look(), [12], 'a computer that cannot list its programs just now proves nothing');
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
  await endProcessTree(server.pid);
  await ended;
  while (runs(toolPid)) await delay(20);
});
