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
  if (globalThis.brokenData) response.statusCode = 500;
  response.end(${JSON.stringify(version)});
  if (request.url === '/again') setTimeout(() => process.exit(75), 20);
  if (request.url === '/end') setTimeout(() => process.exit(3), 20);
}).listen(process.argv[process.argv.indexOf('--port') + 1]);
`;

const FULL_DISK = `
import fs from 'node:fs/promises';
fs.writeFile = async () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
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
async function startKeeper({ how, isDiskFull = false, environment = {} } = {}) {
  await fs.writeFile(path.join(root, 'installed.mjs'), standIn('installed', how));
  if (isDiskFull) await fs.writeFile(path.join(root, 'full-disk.mjs'), FULL_DISK);
  await fs.writeFile(path.join(root, 'keeper.mjs'), `
    const { module, installed, place } = JSON.parse(process.argv[2]);
    const { keep } = await import(module);
    const { code } = await keep({ opensPage: false, installed, environment: process.env, where: async () => place });
    process.exit(code);
  `);
  const facts = JSON.stringify({
    module: KEEPER, installed: { version: '1.0.0', build: 'one', by: 'npm', command: [path.join(root, 'installed.mjs')] }, place: { dataRoot: root, port: String(port) },
  });
  output = '';
  keeper = spawn(process.execPath, [...(isDiskFull ? ['--import', pathToFileURL(path.join(root, 'full-disk.mjs')).href] : []), path.join(root, 'keeper.mjs'), facts], { env: { ...process.env, ...environment }, stdio: ['ignore', 'pipe', 'pipe'] });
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

test('every version gets the real place of the data, also when the person named a link to it', async () => {
  await addVersion('1.1.0-a', 'console.log(`works with ${process.env.FLUJO_DATA_DIR}.`);');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' } });
  await startKeeper({ environment: { FLUJO_DATA_DIR: path.join(root, 'a link') } });
  await untilAnswers('1.1.0-a');
  assert.ok(output.includes(`works with ${root}.`), output);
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

test('a new version gets another try without a chosen value, and still makes way when that was not the reason', async () => {
  await addVersion('1.1.0-a', `
    const fs = await import('node:fs');
    const isTriedAgain = fs.existsSync(${JSON.stringify(path.join(root, 'tried'))});
    fs.appendFileSync(${JSON.stringify(path.join(root, 'tried'))}, '.');
    process.exit(isTriedAgain ? 1 : 76);
  `);
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 20_000 } });
  await startKeeper();
  await untilAnswers('installed');
  assert.equal(await fs.readFile(path.join(root, 'tried'), 'utf8'), '..');
  assert.equal((await readChoice(root)).failed.version, '1.1.0');
});

test('a version that stays silent is stopped, and the one before starts', async () => {
  await addVersion('1.1.0-a', 'setInterval(() => {}, 1000); await new Promise(() => {});');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 1_500 } });
  await startKeeper();
  await untilAnswers('installed');
  assert.equal((await readChoice(root)).failed.version, '1.1.0');
});

test('a version that cannot read its data makes way at once, not when the patience is over', async () => {
  await addVersion('1.1.0-a', 'globalThis.brokenData = true;');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 600_000 } });
  await startKeeper();
  await until('waited for the version before', async () => await ask() === 'installed' && !(await readChoice(root)).isNew);
  assert.deepEqual((await readChoice(root)).failed, { version: '1.1.0', detail: '1.1.0-a' });
});

test('a way back that does not work leads to the version the person came from, and can be tried again', async () => {
  const came = { version: '1.1.0', place: '1.1.0-a' };
  await addVersion(came.place);
  await writeChoice(root, { installed: 'one', use: { version: '1.0.0' }, other: came, isNew: { patienceMs: 20_000, isBack: true } });
  await startKeeper({ how: 'process.exit(1);' });
  await untilAnswers('1.1.0-a');
  assert.deepEqual(await readChoice(root), { installed: 'one', use: came, other: { version: '1.0.0' }, failed: { version: '1.0.0', detail: '', isBack: true } });
});

test('a new version that does not start makes way also when the disk does not take the choice', async () => {
  await addVersion('1.1.0-a', 'process.exit(1);');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 20_000 } });
  await startKeeper({ isDiskFull: true });
  await untilAnswers('installed');
  assert.match(output, /could not be saved: ENOSPC/);
  assert.equal((await readChoice(root)).use.version, '1.1.0');
});

test('a new version that works goes on when the disk does not take the choice', async () => {
  await addVersion('1.1.0-a');
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 20_000 } });
  await startKeeper({ isDiskFull: true });
  await until('waited for the line about the disk', () => /could not be saved: ENOSPC/.test(output));
  assert.equal(await ask(), '1.1.0-a');
  assert.equal(keeper.exitCode, null);
});

test('FLUJO that the person ends while a silent version is stopped does not start again', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
  await addVersion('1.1.0-a', `
    process.removeAllListeners('message');
    process.on('message', () => { console.error('asked to stop'); setTimeout(() => process.exit(0), 1_500); });
    process.on('SIGINT', () => {});
    await new Promise(() => {});
  `);
  await writeChoice(root, { installed: 'one', use: { version: '1.1.0', place: '1.1.0-a' }, other: { version: '1.0.0' }, isNew: { patienceMs: 500 } });
  await startKeeper();
  await until('waited until the silent version is stopped', () => output.includes('asked to stop'));
  keeper.kill('SIGINT');
  await once(keeper, 'exit');
  assert.equal(await ask(), undefined);
  assert.doesNotMatch(output, /starts again/);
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
  assert.deepEqual(await starts({ version: '0.9.0', build: 'zero' }), { version: '0.9.0' }, 'the person wanted an older one');
  assert.deepEqual(await starts({ version: '1.1.0', build: 'two' }), { version: '1.1.0' }, 'the person installed it again, because its files are damaged');
  assert.deepEqual(await starts({ version: '1.2.0', build: 'two' }), { version: '1.2.0' });
  assert.deepEqual(await starts({ version: '1.0.0', build: 'two', by: 'git' }), { version: '1.0.0' }, 'the person built their copy again');
  await writeChoice(root, { ...choice, installed: 'two', use: { version: '1.0.0' }, other: choice.use });
  assert.deepEqual(await starts({ version: '1.2.0', build: 'two' }), { version: '1.2.0' });
});

test('a plain npx fetches the newest package by itself, and the version the person chose starts all the same', async () => {
  const before = { version: '1.1.0', place: '1.1.0-a' };
  await addVersion(before.place);
  await writeChoice(root, { installed: 'one', use: before, other: { version: '1.2.0', place: '1.2.0-b' } });
  const starts = async (version, isLeftToNpx) => (await versionToStart({ dataRoot: root, installed: { by: 'npx', version, build: 'two', isLeftToNpx } })).version;
  assert.deepEqual(await starts('1.2.0', true), before);
  assert.deepEqual(await starts('1.0.0', true), before, 'a stored copy');
  assert.deepEqual(await starts('1.3.0', true), { version: '1.3.0' });
  assert.deepEqual(await starts('1.0.0', false), { version: '1.0.0' }, 'npx flujo-ai@1.0.0');
});
