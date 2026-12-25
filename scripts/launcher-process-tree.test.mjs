import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ProcessTree, endProcessTree, endWindowsListings, windowsPrograms, windowsTime } from '../bin/process-tree.mjs';

/** A tree of process 10 that sees these programs, one list per look: [id, parent, start time]. */
function treeOf(...lists) {
  const tree = new ProcessTree(10, { list: async () => lists.shift().map(([pid, parent, started = 'then']) => ({ pid, parent, group: 1, started })) });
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

const SECOND = 10_000_000;

/** As above on Windows, where a program names the one that started it also after that has ended: [id, parent, started after this many seconds, group]. */
function treeOnWindows({ startedAt, list }) {
  const zero = windowsTime(Date.now());
  const tree = new ProcessTree(10, { startedAt, list: async () => list().map(([pid, parent, second, group]) => ({ pid, parent, started: zero + second * SECOND, group })) });
  return { tree, look: async () => (await tree.look()).map(({ pid }) => pid) };
}

test('on Windows a starter that ended before the first look still leads to what it left running', async () => {
  const { tree, look } = treeOnWindows({ startedAt: Date.now() - 60_000, list: () => [[11, 10, -30], [12, 11, 0], [13, 10, -90], [14, 10, 30], [15, 1, -30]] });
  tree.rootHasEnded();
  assert.deepEqual(await look(), [11, 12], 'older or younger programs belong to others that had the same number');
});

test('on Windows a program that got the number of an ended one is not part of the tree, nor what it starts', async () => {
  const lists = [[[10, 1, -60], [11, 10, -50]], [[10, 1, -60], [11, 1, 40], [12, 11, 50], [13, 11, -40]]];
  const { look } = treeOnWindows({ list: () => lists.shift() });
  assert.deepEqual(await look(), [10, 11]);
  assert.deepEqual(await look(), [10, 13]);
});

test('on Windows a program with a window of its own, and what it starts, stands apart from the tool', async () => {
  const { tree } = treeOnWindows({ list: () => [[10, 1, -60], [11, 10, -50], [12, 10, -50, 12], [13, 12, -40]] });
  assert.deepEqual((await tree.look()).filter(({ group }) => group === tree.group).map(({ pid }) => pid), [10, 11]);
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
  const tree = new ProcessTree(10, { list: () => new Promise((resolve) => { reads.push(resolve); }) });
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

test('on Windows a look at what runs never holds the folder of FLUJO, and can be ended before it is through', { skip: process.platform !== 'win32' }, async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-look-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const before = process.cwd();
  process.chdir(folder);
  const looks = [windowsPrograms(), windowsPrograms()];
  process.chdir(before);
  const refused = Promise.all(looks.map((look) => assert.rejects(look, { killed: true })));
  await fs.rmdir(folder);
  await endWindowsListings();
  await refused;
  await endWindowsListings();
  assert.ok((await windowsPrograms({ parent: process.pid })).length > 0, 'the next look works as before');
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

test('ends what a starter left running that has already ended', async (t) => {
  // On Windows Node.js ends its children when it ends, except detached ones; other starters never do.
  const starter = `const { pid } = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: process.platform === "win32", stdio: "ignore", windowsHide: true }); console.log(pid); process.stdin.resume().once('end', () => process.exit());`;
  const startedAt = Date.now();
  const server = spawn(process.execPath, ['-e', starter], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const tree = new ProcessTree(server.pid, { startedAt });
  server.once('exit', () => { tree.rootHasEnded(); });
  const left = Number((await once(server.stdout, 'data'))[0]);
  t.after(() => { if (runs(left)) process.kill(left, 'SIGKILL'); });
  if (process.platform !== 'win32') await tree.look();
  server.stdin.end();
  await once(server, 'exit');
  assert.ok(runs(left));
  await tree.kill();
  while (runs(left)) await delay(20);
});
