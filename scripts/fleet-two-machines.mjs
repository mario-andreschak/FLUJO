#!/usr/bin/env node
// Real check of Fleet's link (#1883) and of opening another FLUJO (#1884): starts two throwaway FLUJOs from this
// checkout, links them with an invite, calls one from the other through the fleet link and opens it through the
// view server. Prints one line per check and exits 1 when any check fails. Both instances are stopped and their
// temporary folders removed at the end, whatever happened. With --keep the last step (unlinking) is skipped and both
// stay running, linked, until this script is stopped (Ctrl+C), so the pair can be looked at in a browser.
//
//   node scripts/fleet-two-machines.mjs [--mode dev|start] [--proof-dir <folder>] [--ready-minutes 15] [--keep]
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  OWNER_WRITE, call, newSealSecret, pause, startInstance as startFleetInstance, stopInstance, stopOnSignal, waitReady as waitFleetReady,
} from './fleet-instances.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'dev');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const proofDir = path.resolve(option('proof-dir', path.join(os.tmpdir(), 'flujo-fleet-two-machines')));
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const sealSecret = newSealSecret();
const keep = process.argv.includes('--keep');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

const startInstance = (name, extraEnv) => startFleetInstance(name, { mode, proofDir, sealSecret, extraEnv });
const waitReady = (instance) => waitFleetReady(instance, readyMs);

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
  if (!check('the ticket becomes a cookie for the view', ticket.status === 200 && cookie.startsWith('flujo_fleet_open=') && ticket.text.includes('http-equiv="refresh"'), `${ticket.status}`)) return;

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

  if (keep) return;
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
    if (keep && results.every((result) => result.ok)) {
      stopOnSignal(instances);
      console.log(`\nKept running and linked: A at http://127.0.0.1:${instances[0].port}/fleet, B at http://127.0.0.1:${instances[1].port}/fleet. Press Ctrl+C to stop both.`);
      await new Promise(() => {});
    }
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
