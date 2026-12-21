#!/usr/bin/env node
// Real check of Fleet's link (#1883) and of opening another FLUJO (#1884): starts two throwaway FLUJOs from this
// checkout, links them with an invite, calls one from the other through the fleet link and opens it through the
// view server. Prints one line per check and exits 1 when any check fails. Both instances are stopped and their
// temporary folders removed at the end, whatever happened.
//
//   node scripts/fleet-two-machines.mjs [--mode dev|start] [--proof-dir <folder>] [--ready-minutes 15]
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, instanceEnv, waitForExit } from './flujo-drive.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER_WRITE = { 'content-type': 'application/json', 'x-flujo-owner-action': '1' };

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'dev');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const proofDir = path.resolve(option('proof-dir', path.join(os.tmpdir(), 'flujo-fleet-two-machines')));
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const sealSecret = randomBytes(32).toString('base64url');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One HTTP call with an explicit Host header (Node does not resolve *.localhost everywhere). */
function call(port, pathname, { method = 'GET', host, headers = {}, body, timeoutMs = 900_000 } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: { host: host ?? `127.0.0.1:${port}`, ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) },
      timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text, json });
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(`${method} ${pathname} on port ${port} took longer than ${timeoutMs / 1000} s`)));
    request.on('error', reject);
    request.end(body);
  });
}

async function startInstance(name, extraEnv) {
  const port = await freePort();
  const dataDir = await mkdtemp(path.join(os.tmpdir(), `flujo-fleet-check-${name}-`));
  const distDir = mode === 'dev' ? `.next-fleet-check-${name}-${port}` : undefined;
  const logFile = path.join(proofDir, `instance-${name}.log`);
  const log = await open(logFile, 'w');
  const env = {
    ...instanceEnv(process.env, { dataDir, port }, () => undefined),
    FLUJO_FLEET_SEAL_SECRET: sealSecret,
    NEXT_TELEMETRY_DISABLED: '1',
    ...(distDir ? { FLUJO_NEXT_DIST_DIR: distDir } : {}),
    ...extraEnv(port),
  };
  const nextArgs = mode === 'dev' ? ['dev', '--webpack', '-p', String(port), '-H', '127.0.0.1'] : ['start', '-p', String(port), '-H', '127.0.0.1'];
  const child = spawn(process.execPath, ['scripts/launch-next.mjs', ...nextArgs], {
    cwd: ROOT, env, detached: process.platform !== 'win32', stdio: ['ignore', log.fd, log.fd], windowsHide: true,
  });
  await log.close();
  console.log(`started ${name}: http://127.0.0.1:${port} (pid ${child.pid}, data ${dataDir}, log ${logFile})`);
  return { name, port, dataDir, distDir, pid: child.pid, child };
}

async function stopInstance(instance) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(instance.pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(-instance.pid, 'SIGTERM'); } catch { /* already gone */ }
  await waitForExit(instance.pid);
  await rm(instance.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  if (instance.distDir) await rm(path.join(ROOT, instance.distDir), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}

/** Waits until the instance answers its fleet card (the route compiles on first use in dev mode). */
async function waitReady(instance) {
  const started = Date.now();
  let last = '';
  while (Date.now() - started < readyMs) {
    if (instance.child.exitCode !== null) throw new Error(`${instance.name} stopped with exit code ${instance.child.exitCode}; see its log`);
    try {
      const answer = await call(instance.port, '/api/fleet/protocol/card', { timeoutMs: 120_000 });
      if (answer.status === 200 && answer.json?.card?.machineId) return answer.json.card;
      last = `${answer.status} ${answer.text.slice(0, 200)}`;
    } catch (error) {
      last = error.message;
    }
    await pause(2_000);
  }
  throw new Error(`${instance.name} did not answer within ${readyMs / 60_000} minutes: ${last}`);
}

/** Fleet answers that mean the other FLUJO was still busy (in dev mode: compiling the route the call reached). */
const BUSY = new Set(['PEER_TIMEOUT', 'PEER_UNREACHABLE']);

/** Runs `step` up to three times while its answer says the other FLUJO was busy, and returns the last answer. */
async function patiently(label, step) {
  let answer;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    answer = await step();
    if (!BUSY.has(answer.json?.problem?.code)) return answer;
    console.log(`  ${label}: the other FLUJO was busy (${answer.json.problem.detail ?? answer.json.problem.message}), trying again`);
    await pause(5_000);
  }
  return answer;
}

/**
 * Dev mode compiles a route on its first request and drops it again after a minute without requests once more
 * than five are loaded. A compile can take longer than a fleet call may wait (pairing waits 20 s), so every route
 * the check reaches is requested once first and, in dev mode, every 20 seconds while the check runs. Dev mode
 * also restarts itself near its memory limit; `--mode start` (after `npm run build`) avoids both.
 */
function keepWarm(routes) {
  let stopped = false;
  const touch = async () => {
    await Promise.all(routes.map(async ([instance, paths]) => {
      for (const warmPath of paths) {
        if (stopped) return;
        await call(instance.port, warmPath, { timeoutMs: 900_000 }).catch(() => undefined);
      }
    }));
  };
  const first = touch();
  const loop = (async () => {
    await first;
    while (!stopped && mode === 'dev') {
      await pause(20_000);
      if (!stopped) await touch();
    }
  })();
  return { ready: first, stop: async () => { stopped = true; await loop; } };
}

async function run(a, b) {
  const [cardA, cardB] = await Promise.all([waitReady(a), waitReady(b)]);
  const warm = keepWarm(routesOf(a, b, cardA.machineId, cardB.machineId));
  try {
    await warm.ready;
    await steps(a, b, cardA, cardB);
  } finally {
    await warm.stop();
  }
}

function routesOf(a, b, idA, idB) {
  return [
    [a, ['/api/fleet/protocol/card', '/api/fleet/protocol/rpc', '/api/fleet/links', `/api/fleet/links/${idB}`, '/api/fleet',
      `/api/fleet/machines/${idB}/resources`, `/api/fleet/machines/${idB}/open`]],
    [b, ['/api/fleet/protocol/card', '/api/fleet/invites', '/api/fleet/protocol/pair', '/api/fleet/protocol/rpc', '/api/fleet/links',
      `/api/fleet/links/${idA}`, '/v1/models', '/api/fleet/local/describe', '/']],
  ];
}

async function steps(a, b, cardA, cardB) {
  check('both FLUJOs have their own machine', cardA.machineId !== cardB.machineId, `${cardA.machineId} / ${cardB.machineId}`);
  check('B names its address', cardB.addresses?.[0] === `http://127.0.0.1:${b.port}`, cardB.addresses?.join(', '));

  let invite;
  const linked = await patiently('linking', async () => {
    invite = await call(b.port, '/api/fleet/invites', { method: 'POST', headers: OWNER_WRITE, body: '{}' });
    if (invite.status !== 201) return invite;
    return call(a.port, '/api/fleet/links', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({ invite: invite.json.inviteLink, name: 'machine B' }) });
  });
  if (!check('B creates an invite', invite.status === 201 && invite.json?.inviteLink, `${invite.status}`)) {
    console.log(invite.text.slice(0, 500));
    return;
  }
  if (!check('A links with B using the invite', linked.status === 201 && linked.json?.link?.machineId === cardB.machineId, `${linked.status}`)) {
    console.log(linked.text.slice(0, 500));
    return;
  }
  check('both sides show the same fingerprint', linked.json.inviteFingerprint === invite.json.fingerprint, linked.json.fingerprint);
  const reused = await call(a.port, '/api/fleet/links', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({ invite: invite.json.inviteLink }) });
  check('the invite works only once', reused.status === 409 && reused.json?.problem?.code === 'INVITE_USED', `${reused.status} ${reused.json?.problem?.code}`);

  const linksOnB = await call(b.port, '/api/fleet/links');
  check('B lists A as linked', linksOnB.json?.links?.some((link) => link.machineId === cardA.machineId));

  const resources = await patiently('reading B', () => call(a.port, `/api/fleet/machines/${cardB.machineId}/resources`));
  check('A reads B\'s description through the fleet link', resources.status === 200 && resources.json?.models !== undefined, `${resources.status} ${resources.text.slice(0, 160)}`);

  const overview = await call(a.port, '/api/fleet?refresh=1');
  const shown = overview.json?.machines?.find((machine) => machine.machineId === cardB.machineId);
  check('A\'s overview shows B', overview.status === 200 && Boolean(shown), shown ? `state ${shown.state}` : `${overview.status}`);

  const opened = await call(a.port, `/api/fleet/machines/${cardB.machineId}/open`, { method: 'POST', headers: OWNER_WRITE, body: '{}' });
  if (!check('A opens B', opened.status === 200 && opened.json?.url, `${opened.status} ${opened.text.slice(0, 160)}`)) return;
  const viewUrl = new URL(opened.json.url);
  const viewPort = Number(viewUrl.port);
  const viewHost = viewUrl.host;
  const wrongHost = await call(viewPort, '/', { host: `127.0.0.1:${viewPort}` });
  check('the view answers only on its own host name', wrongHost.status === 421, `${wrongHost.status}`);
  const noTicket = await call(viewPort, '/', { host: viewHost });
  check('the view refuses without its ticket', noTicket.status === 401, `${noTicket.status}`);
  const ticket = await call(viewPort, `${viewUrl.pathname}${viewUrl.search}`, { host: viewHost });
  const cookie = String(ticket.headers['set-cookie']?.[0] ?? '').split(';')[0];
  if (!check('the ticket becomes a cookie for the view', ticket.status === 303 && cookie.startsWith('flujo_fleet_open='), `${ticket.status}`)) return;

  const models = await patiently('models through the view', () => call(viewPort, '/v1/models', { host: viewHost, headers: { cookie } }));
  check('B\'s /v1/models answers through the view', models.status === 200 && models.json?.object === 'list', `${models.status} ${models.text.slice(0, 160)}`);
  const describe = await patiently('describe through the view', () => call(viewPort, '/api/fleet/local/describe', { host: viewHost, headers: { cookie } }));
  check('B\'s /api/fleet/local/describe answers through the view', describe.status === 200 && describe.json?.card?.machineId === cardB.machineId,
    `${describe.status} ${describe.text.slice(0, 160)}`);
  let homePath = '/';
  let home = await call(viewPort, homePath, { host: viewHost, headers: { cookie, accept: 'text/html' }, timeoutMs: 600_000 });
  for (let hop = 0; hop < 3 && home.status >= 300 && home.status < 400 && home.headers.location; hop += 1) {
    const next = new URL(home.headers.location, `http://${viewHost}`);
    if (next.host !== viewHost) break;
    homePath = `${next.pathname}${next.search}`;
    home = await call(viewPort, homePath, { host: viewHost, headers: { cookie, accept: 'text/html' }, timeoutMs: 600_000 });
  }
  const htmlOk = home.status === 200 && /<html/i.test(home.text);
  check('B\'s home page opens through the view', htmlOk, `${homePath}: ${home.status}, ${home.text.length} characters`);
  if (htmlOk) await writeFile(path.join(proofDir, 'b-home-through-view.html'), home.text);
  const asset = home.text.match(/\/_next\/static\/[^"'\s]+\.js/)?.[0];
  if (asset) {
    const script = await call(viewPort, asset, { host: viewHost, headers: { cookie } });
    check('B\'s page scripts load through the view', script.status === 200 && script.text.length > 0, `${asset} ${script.status}`);
  }

  const unlinked = await call(a.port, `/api/fleet/links/${cardB.machineId}`, { method: 'DELETE', headers: OWNER_WRITE });
  check('A unlinks B and tells it', unlinked.status === 200 && unlinked.json?.peerTold === true, `${unlinked.status} ${unlinked.text.slice(0, 160)}`);
  const linksAfter = await call(b.port, '/api/fleet/links');
  check('B no longer lists A', !linksAfter.json?.links?.some((link) => link.machineId === cardA.machineId));
}

async function main() {
  await mkdir(proofDir, { recursive: true });
  console.log(`Fleet two-machine check (${mode} mode), proof in ${proofDir}`);
  const instances = [];
  let crashed;
  try {
    instances.push(await startInstance('a', () => ({})));
    instances.push(await startInstance('b', (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}` })));
    await run(instances[0], instances[1]);
  } catch (error) {
    crashed = error;
    check('the check ran to the end', false, error instanceof Error ? error.message : String(error));
  } finally {
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => {
      console.log(`! could not fully stop ${instance.name}: ${error.message}`);
    })));
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), results }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (crashed instanceof Error && crashed.stack) console.log(crashed.stack);
  process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
}

await main();
