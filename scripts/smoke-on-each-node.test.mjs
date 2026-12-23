import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { environmentWith, nodeFolder, smokeOnEachNode } from './smoke-on-each-node.mjs';

const folderOf = (version) => path.join('/tools', version);
const pathOf = (env) => env[Object.keys(env).find((name) => name.toUpperCase() === 'PATH')];

test('both Node versions run at the same time, each checked and used from its own folder', async () => {
  const running = new Set();
  let together = 0;
  const seen = [];
  const failed = await smokeOnEachNode(['22.23.4', '24.22.1'], { folderOf, log: () => {}, run: async (command, { env, label }) => {
    running.add(label);
    together = Math.max(together, running.size);
    seen.push([label, command, pathOf(env).split(path.delimiter)[0]]);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    running.delete(label);
    return 0;
  } });
  assert.deepEqual(failed, []);
  assert.equal(together, 2);
  for (const version of ['22.23.4', '24.22.1']) {
    assert.deepEqual(seen.filter(([label]) => label === `Node ${version}`), [
      [`Node ${version}`, `node scripts/verify-ci-node.mjs ${version} --binary-only`, folderOf(version)],
      [`Node ${version}`, 'npm run smoke:mcp-artifacts', folderOf(version)],
    ]);
  }
});

test('a version that fails is named, and the other one still finishes', async () => {
  const finished = [];
  const failed = await smokeOnEachNode(['22.23.4', '24.22.1'], { folderOf, log: () => {}, run: async (command, { label }) => {
    if (label === 'Node 22.23.4' && command.startsWith('npm')) return 1;
    if (command.startsWith('npm')) { await new Promise((resolve) => { setTimeout(resolve, 5); }); finished.push(label); }
    return 0;
  } });
  assert.deepEqual(failed, ['22.23.4']);
  assert.deepEqual(finished, ['Node 24.22.1']);
});

test('a Node binary that is not the official one never reaches the smoke', async () => {
  const commands = [];
  assert.deepEqual(await smokeOnEachNode(['22.23.4'], { folderOf, log: () => {}, run: async (command) => { commands.push(command); return 1; } }), ['22.23.4']);
  assert.equal(commands.length, 1);
});

test('versions that are missing, repeated or not exact are refused', async () => {
  for (const versions of [[], ['22.23.4', '22.23.4'], ['22'], ['latest']]) await assert.rejects(smokeOnEachNode(versions, { folderOf }), /exact Node version once/);
  assert.throws(() => nodeFolder('22.23.4', { toolCache: '' }), /RUNNER_TOOL_CACHE is not set/);
  assert.throws(() => nodeFolder('22.23.4', { toolCache: '/tools', arch: 'x64', exists: () => false }), /is not installed in .*Select it with actions\/setup-node first/);
  assert.match(nodeFolder('22.23.4', { toolCache: '/tools', arch: 'x64', exists: () => true }), /node[\\/]22\.23\.4[\\/]x64/);
});

test('the chosen Node comes first on the path the machine already has', () => {
  assert.deepEqual(environmentWith('/chosen', { Path: '/old', OTHER: '1' }), { Path: `/chosen${path.delimiter}/old`, OTHER: '1' });
});
