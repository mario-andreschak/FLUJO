import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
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

/** Replaces one function of node:fs/promises, also for the modules that already imported it. */
function replaceFs(t, name, replacement) {
  const { mock } = t.mock.method(fs, name, replacement);
  syncBuiltinESMExports();
  t.after(() => { mock.restore(); syncBuiltinESMExports(); });
  return mock;
}

const onLinux = { skip: process.platform !== 'linux' && 'only Linux has /proc' };

test('a look reads what runs at once, also while an earlier one still reads', async () => {
  const reads = [];
  const tree = new ProcessTree(10, () => new Promise((resolve) => { reads.push(resolve); }));
  const looks = [tree.look(), tree.look()];
  assert.equal(reads.length, 2);
  reads[1]([{ pid: 10, group: 1, started: 'then' }, { pid: 11, parent: 10, group: 1, started: 'then' }]);
  reads[0]([{ pid: 10, group: 1, started: 'then' }]);
  assert.deepEqual((await Promise.all(looks)).map((found) => found.map(({ pid }) => pid)), [[10], [10, 11]]);
});

test('a program that cannot be looked at just now stays in the tree', onLinux, async (t) => {
  const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => program.kill('SIGKILL'));
  const tree = new ProcessTree(program.pid);
  const [known] = await tree.look();
  assert.equal(known.pid, program.pid);
  const { readFile } = fs;
  replaceFs(t, 'readFile', async (path, ...options) => {
    if (path === `/proc/${program.pid}/stat`) throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
    return readFile(path, ...options);
  });
  assert.deepEqual(await tree.look(), [known]);
});

test('trees that look at the same time share one listing, and none gets one that began before it asked', onLinux, async (t) => {
  const { readdir } = fs;
  const listings = replaceFs(t, 'readdir', (...args) => readdir(...args));
  const trees = Array.from({ length: 30 }, () => new ProcessTree(process.pid));
  await Promise.all(trees.map((tree) => tree.look()));
  assert.equal(listings.callCount(), 1);
  const running = trees[0].look();
  while (listings.callCount() < 2) await null;
  await Promise.all([running, ...trees.slice(1).map((tree) => tree.look())]);
  assert.equal(listings.callCount(), 3);
});

test('a new time zone or language of the computer keeps the tree', { skip: process.platform === 'win32' }, async (t) => {
  const { platform, env } = process;
  const before = { TZ: env.TZ, LC_ALL: env.LC_ALL };
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  t.after(() => {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete env[name]; else env[name] = value;
  });
  const { ProcessTree: TreeOnMac } = await import('../bin/process-tree.mjs?on-mac')
    .finally(() => Object.defineProperty(process, 'platform', { value: platform }));
  const tree = new TreeOnMac(process.pid);
  Object.assign(env, { TZ: 'Europe/Berlin', LC_ALL: 'C' });
  assert.ok((await tree.look()).some(({ pid, started }) => pid === process.pid && started));
  Object.assign(env, { TZ: 'Asia/Tokyo', LC_ALL: 'de_DE.UTF-8' });
  assert.ok((await tree.look()).some(({ pid }) => pid === process.pid));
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
