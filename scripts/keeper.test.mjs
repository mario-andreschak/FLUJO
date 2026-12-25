import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareVersions, readChoice, versionToStart, writeChoice } from '../bin/versions.mjs';

const KEEPER = pathToFileURL(fileURLToPath(new URL('../bin/keeper.mjs', import.meta.url))).href;

/** A FLUJO as small as the keeper needs it: it says its version, and does what its page is told. */
const standIn = (version, how = '') => `
import http from 'node:http';
process.on('message', (message) => { if (message.type === 'flujo:stop') process.exit(0); });
${how}
http.createServer((request, response) => {
  response.end(${JSON.stringify(version)});
  if (request.url === '/again') setTimeout(() => process.exit(75), 20);
  if (request.url === '/end') setTimeout(() => process.exit(3), 20);
}).listen(process.argv[process.argv.indexOf('--port') + 1]);
`;

let root;
let port;
let keeper;
let output;

async function freePort() {
  const server = net.createServer().listen(0);
  await once(server, 'listening');
  const { port: free } = server.address();
  await new Promise((resolve) => { server.close(resolve); });
  return free;
}

async function addVersion(place, how) {
  await fs.mkdir(path.join(root, 'versions', place, 'bin'), { recursive: true });
  await fs.writeFile(path.join(root, 'versions', place, 'bin', 'flujo.mjs'), standIn(place, how));
}

/** Starts a keeper for an installed version 1.0.0 whose build is "one". */
async function startKeeper(installed = {}) {
  await fs.writeFile(path.join(root, 'installed.mjs'), standIn('installed'));
  await fs.writeFile(path.join(root, 'keeper.mjs'), `
    import { keep } from ${JSON.stringify(KEEPER)};
    const { code } = await keep(${JSON.stringify({
      dataRoot: root, port: String(port), opensPage: false,
      installed: { version: '1.0.0', build: 'one', by: 'npm', command: [path.join(root, 'installed.mjs'), '--port', String(port)], ...installed },
    }).slice(0, -1)}, environment: process.env });
    process.exit(code);
  `);
  output = '';
  keeper = spawn(process.execPath, [path.join(root, 'keeper.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  keeper.stdout.on('data', (chunk) => { output += chunk; });
  keeper.stderr.on('data', (chunk) => { output += chunk; });
}

const ask = (where = '/') => fetch(`http://localhost:${port}${where}`, { signal: AbortSignal.timeout(2_000) }).then((answer) => answer.text(), () => undefined);

async function until(what, isTrue) {
  for (const end = Date.now() + 30_000; Date.now() < end; await delay(50)) if (await isTrue()) return;
  assert.fail(`${what}: ${await ask()} answers; the keeper said: ${output}`);
}
const untilAnswers = (version) => until(`waited for ${version}`, async () => await ask() === version);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-keeper-'));
  port = await freePort();
});

afterEach(async () => {
  if (keeper?.exitCode === null) {
    void ask('/end');
    await once(keeper, 'exit');
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('versions are compared by their numbers, and a trial version comes before its release', () => {
  assert.ok(compareVersions('3.52.0', '3.51.14') > 0);
  assert.ok(compareVersions('3.52.0-beta.2', '3.52.0') < 0);
  assert.ok(compareVersions('3.52.0-beta.10', '3.52.0-beta.2') > 0);
  assert.equal(compareVersions('3.52.0+a', '3.52.0'), 0);
});

test('FLUJO starts again as the version chosen while it ran', async () => {
  await startKeeper();
  await untilAnswers('installed');
  await addVersion('1.1.0-a');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 20_000 } });
  await ask('/again');
  await untilAnswers('1.1.0-a');
  await until('the choice still says the version is new', async () => !(await readChoice(root)).isNew);
  await ask('/end');
  assert.deepEqual(await once(keeper, 'exit'), [3, null]);
});

test('a version that ends before its first answer makes way for the one before, with what it said', async () => {
  await addVersion('1.1.0-a');
  await addVersion('1.2.0-b', 'console.error("the disk is broken"); process.exit(1);');
  await writeChoice(root, {
    installed: 'one', use: { version: '1.2.0', place: '1.2.0-b' }, other: { version: '1.1.0', place: '1.1.0-a' }, isNew: { patienceMs: 20_000 },
  });
  await startKeeper();
  await untilAnswers('1.1.0-a');
  const choice = await readChoice(root);
  assert.deepEqual(choice.use, { version: '1.1.0', place: '1.1.0-a' });
  assert.deepEqual(choice.failed, { version: '1.2.0', detail: 'the disk is broken' });
});

test('the person can go back while a new version is still on trial', async () => {
  const choice = { installed: 'one', use: { version: '1.0.0' }, other: { version: '1.1.0', place: '1.1.0-a' } };
  await addVersion('1.1.0-a', `
    (await import('node:fs')).writeFileSync(${JSON.stringify(path.join(root, 'versions', 'start.json'))}, ${JSON.stringify(JSON.stringify(choice))});
    process.exit(75);
  `);
  await writeChoice(root, { installed: 'one', use: choice.other, other: choice.use, isNew: { patienceMs: 60_000 } });
  await startKeeper();
  await untilAnswers('installed');
  assert.deepEqual(await readChoice(root), choice);
});

test('a version that stays silent is stopped, and the one before starts', async () => {
  await addVersion('1.1.0-a', 'setInterval(() => {}, 1000); await new Promise(() => {});');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 1_500 } });
  await startKeeper();
  await untilAnswers('installed');
  assert.equal((await readChoice(root)).failed.version, '1.1.0');
});

test('a version that answered once is not replaced when it ends later', async () => {
  await addVersion('1.1.0-a');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' } });
  await startKeeper();
  await untilAnswers('1.1.0-a');
  await ask('/end');
  assert.deepEqual(await once(keeper, 'exit'), [3, null]);
});

test('what the person installs themselves wins over an older choice, and a version that is gone is never started', async () => {
  const choice = { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' } };
  const starts = async (installed) => (await versionToStart({ dataRoot: root, installed: { by: 'npm', version: '1.0.0', build: 'one', ...installed } })).version;
  assert.deepEqual(await starts({}), { version: '1.0.0' });
  await writeChoice(root, choice);
  assert.deepEqual(await starts({}), { version: '1.0.0' }, 'its files are gone');
  await addVersion('1.1.0-a');
  assert.deepEqual(await starts({}), choice.use);
  assert.deepEqual(await starts({ version: '0.9.0', build: 'zero' }), choice.use, 'npx starts an older stored copy');
  assert.deepEqual(await starts({ version: '1.2.0', build: 'two' }), { version: '1.2.0' });
  assert.deepEqual(await starts({ version: '1.0.0', build: 'two', by: 'git' }), { version: '1.0.0' }, 'the person built their copy again');
  await writeChoice(root, { ...choice, installed: 'two', use: { version: '1.0.0' }, other: choice.use });
  assert.deepEqual(await starts({ version: '1.2.0', build: 'two' }), { version: '1.2.0' });
});

test('npx fetches the newest package by itself, and the version the person went back to starts all the same', async () => {
  const before = { version: '1.1.0', place: '1.1.0-a' };
  await addVersion(before.place);
  await writeChoice(root, { installed: 'one', use: before, other: { version: '1.2.0', place: '1.2.0-b' } });
  const starts = async (version, by) => (await versionToStart({ dataRoot: root, installed: { by, version, build: 'two' } })).version;
  assert.deepEqual(await starts('1.2.0', 'npx'), before);
  assert.deepEqual(await starts('1.3.0', 'npx'), { version: '1.3.0' });
  assert.deepEqual(await starts('1.2.0', 'setup'), { version: '1.2.0' }, 'the person installed it again');
});
