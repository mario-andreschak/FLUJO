import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from '../bin/remove-folder.mjs';

const isThere = (folder) => stat(folder).then(() => true, () => false);

async function folderInUse(t) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'flujo-remove-folder-'));
  const deep = path.join(folder, 'one', 'two', 'three', 'four');
  await mkdir(deep, { recursive: true });
  await writeFile(path.join(deep, 'notes.txt'), 'notes');
  const program = spawn(process.execPath, ['-e', 'console.log("here"); setInterval(() => {}, 1000)'], { cwd: deep, stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = new Promise((resolve) => { program.once('close', resolve); });
  const end = async () => { program.kill(); await ended; };
  t.after(async () => { await end(); await removeFolder(folder); });
  await new Promise((resolve) => { program.stdout.once('data', resolve); });
  return { folder, end };
}

test('a folder goes with everything in it, and one that is gone already is fine', async (t) => {
  const { folder, end } = await folderInUse(t);
  await end();
  await removeFolder(folder);
  assert.equal(await isThere(folder), false);
  await removeFolder(folder);
});

test('on Windows a program that works deep inside is waited for, but never longer than was asked for', { skip: process.platform !== 'win32' }, async (t) => {
  const { folder, end } = await folderInUse(t);
  const began = performance.now();
  await assert.rejects(removeFolder(folder, { patienceMs: 1_000 }), { code: 'EBUSY' });
  assert.ok(performance.now() - began < 10_000);
  const removed = removeFolder(folder);
  await end();
  await removed;
  assert.equal(await isThere(folder), false);
});
