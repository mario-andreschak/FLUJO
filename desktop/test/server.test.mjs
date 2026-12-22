import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FlujoServer, answers } from '../src/server.mjs';

const launcher = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'launcher.mjs');
const QUICK = { pollMs: 20, watchMs: 30, watchMisses: 2, restartWaitsMs: [10, 10, 10], stopMs: 500 };

async function playing(t, play, { timing, ...extra } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flujo-desktop-test-'));
  const starts = path.join(directory, 'starts');
  await writeFile(starts, '');
  const environment = { ...process.env, PLAY: play, STARTS: starts, ...extra };
  const logFile = path.join(directory, 'logs', 'server.log');
  const server = new FlujoServer({ node: process.execPath, launcher, environment, logFile, timing: { ...QUICK, ...timing } });
  const seen = [];
  server.on('state', (state) => seen.push(state));
  t.after(async () => { await server.stop(); await rm(directory, { recursive: true, force: true, maxRetries: 10 }); });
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

test('says so when FLUJO keeps ending, and tries again when asked', async (t) => {
  const { server, reach, environment, starts } = await playing(t, 'broken');
  server.start();
  assert.deepEqual(await reach('failed'), { name: 'failed', code: 3 });
  assert.equal(await starts(), 'xxxx');
  environment.PLAY = 'good';
  server.start();
  await reach('ready');
});

test('ends a FLUJO that does not react to the stop message', async (t) => {
  const { server, reach } = await playing(t, 'deaf');
  server.start();
  const { url } = await reach('ready');
  await server.stop();
  assert.equal(await answers(url), false);
});

test('force-stop terminates spawned child processes before stop resolves', async (t) => {
  const childPidDir = await mkdtemp(path.join(os.tmpdir(), 'flujo-desktop-tree-'));
  t.after(async () => { await rm(childPidDir, { recursive: true, force: true, maxRetries: 10 }); });
  const childPidFile = path.join(childPidDir, 'grandchild.pid');
  const { server, reach } = await playing(t, 'deaf-tree', { CHILD_PID_FILE: childPidFile });
  server.start();
  const { url } = await reach('ready');
  const grandchildPid = Number((await readFile(childPidFile, 'utf8')).trim());
  assert.equal(Number.isInteger(grandchildPid) && grandchildPid > 0, true);
  await server.stop();
  assert.equal(await answers(url), false);
  let alive = false;
  try {
    process.kill(grandchildPid, 0);
    alive = true;
  } catch (error) {
    alive = error?.code === 'EPERM';
  }
  assert.equal(alive, false);
});

test('a locked or signed-out FLUJO answers; one that is still starting does not', async () => {
  const replying = (status) => () => Promise.resolve(new Response(null, { status }));
  assert.equal(await answers('http://localhost', replying(302)), true);
  assert.equal(await answers('http://localhost', replying(401)), true);
  assert.equal(await answers('http://localhost', replying(503)), false);
  assert.equal(await answers('http://localhost', () => Promise.reject(new Error('refused'))), false);
});
