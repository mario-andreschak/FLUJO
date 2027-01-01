import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { START_AGAIN, TRY_AGAIN } from '../../bin/versions.mjs';
import { ASKS_FOR_A_START, FlujoServer, answers, endTree } from '../src/server.mjs';
import { removeFolder } from '../../bin/remove-folder.mjs';

const launcher = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'launcher.mjs');
const QUICK = { pollMs: 20, watchMs: 30, watchMisses: 2, restartWaitsMs: [10, 10, 10], stopMs: 500 };

async function playing(t, play, { timing, startWithComputer, end, ...extra } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flujo-desktop-test-'));
  const starts = path.join(directory, 'starts');
  await writeFile(starts, '');
  const environment = { ...process.env, PLAY: play, STARTS: starts, ...extra };
  const logFile = path.join(directory, 'logs', 'server.log');
  const server = new FlujoServer({ node: process.execPath, launcher, environment, logFile, startWithComputer, end, timing: { ...QUICK, ...timing } });
  const seen = [];
  server.on('state', (state) => seen.push(state));
  t.after(async () => { await server.stop(); await removeFolder(directory); });
  const reach = async (name, count = 1) => {
    while (seen.filter((state) => state.name === name).length < count) await new Promise((resolve) => server.once('state', resolve));
    return seen.filter((state) => state.name === name)[count - 1];
  };
  return { server, seen, reach, environment, logFile, starts: () => readFile(starts, 'utf8') };
}

test('starts FLUJO, says where it answers and lets it finish on stop', async (t) => {
  const { server, reach, seen, starts, logFile } = await playing(t, 'good');
  server.start();
  const { url, shared } = await reach('ready');
  assert.equal(shared, false);
  assert.equal(await answers(url), true);
  await server.stop();
  assert.equal(await answers(url), false);
  assert.equal(await starts(), 'xs');
  assert.deepEqual(seen.map(({ name }) => name), ['starting', 'ready', 'stopped']);
  assert.match(await readFile(logFile, 'utf8'), /launched good/);
});

test('shows a FLUJO that already runs with the same data, and starts its own once that one is closed', async (t) => {
  const other = http.createServer((_request, response) => response.end('FLUJO'));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  const SHARED_URL = `http://127.0.0.1:${other.address().port}`;
  const { server, reach, environment, starts } = await playing(t, 'shared', { SHARED_URL });
  server.start();
  assert.deepEqual(await reach('ready'), { name: 'ready', url: SHARED_URL, shared: true });
  environment.PLAY = 'good';
  other.closeAllConnections();
  await new Promise((resolve) => other.close(resolve));
  const own = await reach('ready', 2);
  assert.equal(own.shared, false);
  assert.equal(await starts(), 'xx');
});

test('closing the app leaves a shared FLUJO running', async (t) => {
  const other = http.createServer((_request, response) => response.end('FLUJO'));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  t.after(() => { other.closeAllConnections(); other.close(); });
  const SHARED_URL = `http://127.0.0.1:${other.address().port}`;
  const { server, reach } = await playing(t, 'shared', { SHARED_URL });
  server.start();
  await reach('ready');
  await server.stop();
  assert.equal(await answers(SHARED_URL), true);
});

test('starts FLUJO again when it ends by itself', async (t) => {
  const { server, reach, logFile } = await playing(t, 'good');
  server.start();
  await reach('ready');
  process.kill(Number(/launched good as (\d+)/.exec(await readFile(logFile, 'utf8'))[1]), 'SIGKILL');
  assert.deepEqual(await reach('restarting'), { name: 'restarting', attempt: 1 });
  const second = await reach('ready', 2);
  assert.equal(await answers(second.url), true);
});

test('starts FLUJO again at once, as often as somebody asks for it, and never calls that unexpected', async (t) => {
  assert.deepEqual(ASKS_FOR_A_START, [START_AGAIN, TRY_AGAIN]);
  for (const ENDS_WITH of ASKS_FOR_A_START) {
    const { server, reach, seen, starts } = await playing(t, 'asks for a start', { ENDS_WITH, timing: { restartWaitsMs: [] } });
    server.start();
    await reach('ready');
    assert.equal(await starts(), 'xxxxxxx');
    assert.deepEqual(new Set(seen.map(({ name }) => name)), new Set(['starting', 'ready']));
  }
});

test('says so when FLUJO keeps ending, and tries again when asked', async (t) => {
  const { server, reach, environment, starts } = await playing(t, 'broken');
  server.start();
  assert.deepEqual(await reach('failed'), { name: 'failed', code: 3 });
  assert.equal(await starts(), 'xxxx');
  environment.PLAY = 'good';
  server.start();
  await reach('ready');
});

test('says which link to the data leads nowhere, after waiting for the disk behind it', async (t) => {
  const { server, reach, starts } = await playing(t, 'link to nowhere');
  server.start();
  assert.deepEqual((await reach('failed')).broken, { link: '/home/me/.flujo', target: '/media/disk/flujo' });
  assert.equal(await starts(), 'xxxx');
});

test('ends a FLUJO that does not react to the stop message, with the tools it started', async (t) => {
  const { server, reach, logFile } = await playing(t, 'deaf');
  server.start();
  const { url } = await reach('ready');
  const tool = Number(/started tool (\d+)/.exec(await readFile(logFile, 'utf8'))[1]);
  const toolRuns = () => { try { return process.kill(tool, 0); } catch { return false; } };
  assert.equal(toolRuns(), true);
  await server.stop();
  assert.equal(await answers(url), false);
  while (toolRuns()) await delay(20);
});

test('gives up a FLUJO the system cannot end, instead of never closing', { timeout: 20_000 }, async (t) => {
  let tries = 0;
  const { server, reach, logFile } = await playing(t, 'deaf', { timing: { stopMs: 50, forceMs: 50 }, end: () => { tries += 1; return new Promise(() => {}); } });
  server.start();
  await reach('ready');
  await server.stop();
  assert.equal(tries, 2);
  const [, pid] = /launched deaf as (\d+)/.exec(await readFile(logFile, 'utf8'));
  assert.deepEqual(server.state, { name: 'stopped', left: Number(pid) });
  await endTree({ pid: Number(pid) }, { group: true });
});

test('says that a start takes long, again and again, and is ready all the same once FLUJO answers', async (t) => {
  const { server, reach, seen, environment } = await playing(t, 'never answers', { timing: { lateMs: 200 } });
  server.start();
  await reach('late', 2);
  await server.stop();
  const late = seen.length;
  await delay(500);
  assert.equal(seen.length, late);
  environment.PLAY = 'answers late';
  server.start();
  await reach('late', 3);
  await reach('ready');
});

test('knows what FLUJO could not save yet, and lets it try again', async (t) => {
  const { server, reach } = await playing(t, 'full disk');
  server.start();
  await reach('ready');
  while (!server.notSaved) await once(server, 'saving');
  assert.deepEqual(server.notSaved, ['a chat']);
  await server.saveNow();
  assert.deepEqual(server.notSaved, ['a chat']);
  await server.saveNow();
  assert.equal(server.notSaved, undefined);
});

test('tells FLUJO whether the app starts with the computer, and lets it change that', async (t) => {
  let starts = false;
  const { server, reach, logFile } = await playing(t, 'starts with the computer', { startWithComputer: (wanted) => (starts = wanted ?? starts) });
  server.start();
  await reach('ready');
  while (!(await readFile(logFile, 'utf8')).includes('starts true')) await delay(20);
  assert.match(await readFile(logFile, 'utf8'), /starts false\r?\n(.*\n)*starts true/);
  assert.equal(starts, true);
});

test('nothing waits any more for a FLUJO that is gone', async (t) => {
  const { server, reach } = await playing(t, 'full disk');
  server.start();
  await reach('ready');
  while (!server.notSaved) await once(server, 'saving');
  await server.stop();
  assert.equal(server.notSaved, undefined);
  await server.saveNow();
});

test('a locked or signed-out FLUJO answers; one that is still starting does not', async () => {
  const replying = (status) => () => Promise.resolve(new Response(null, { status }));
  assert.equal(await answers('http://localhost', replying(302)), true);
  assert.equal(await answers('http://localhost', replying(401)), true);
  assert.equal(await answers('http://localhost', replying(503)), false);
  assert.equal(await answers('http://localhost', () => Promise.reject(new Error('refused'))), false);
});
