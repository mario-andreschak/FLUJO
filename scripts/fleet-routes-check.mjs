#!/usr/bin/env node
// Real check of the routes between machines (#1894): starts two throwaway FLUJOs from this checkout without
// FLUJO_FLEET_PUBLIC_URL. With default settings B's invite carries no address and A is told to turn on the
// home-network setting on B; once B lets FLUJOs on the home network reach it, B's plain invite carries a
// home-network address of a real adapter and A links with it. Then a signed call, a streamed chat answer, a copy with
// a key and B's own screens over the home network, all of it encrypted; with --cloudflared, B opens a Cloudflare
// quick tunnel and closes the home-network door, and A finds B through the tunnel: a signed call, the copy with keys,
// a fleet event stream and a chat stream. Prints one line per check and exits 1 when any check fails. Both FLUJOs (and cloudflared with them) are stopped and their
// temporary folders removed at the end, whatever happened.
//
//   node scripts/fleet-routes-check.mjs [--mode start|dev] [--cloudflared <path>] [--proof-dir <folder>]
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, instanceEnv, waitForExit } from './flujo-drive.mjs';
import { oneLine, proofFolder, settleProofFolder } from './fleet-proof.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER_WRITE = { 'content-type': 'application/json', 'x-flujo-owner-action': '1' };
const STUB_MODEL = 'routes-check-stub';
const STUB_PIECES = 5;
const STUB_GAP_MS = 1_500;
const COPY_MODEL = 'routes-check-copy';
/** Switches that only reach this computer's own virtual machines, as listener.ts leaves them out. */
const INTERNAL_SWITCH = /^vEthernet \((?:Default Switch|WSL\b.*)\)$|^(?:docker\d*|br-[0-9a-f]+|virbr\d+|veth\w*|vboxnet\d+|vmnet\d+)$|VirtualBox Host-Only|VMware Network Adapter/i;

/** The name of the network adapter of this computer that holds the host of `address`. */
function adapterOf(address) {
  const host = new URL(address).hostname;
  return Object.entries(os.networkInterfaces()).find(([, entries]) => (entries ?? []).some((entry) => entry.address === host))?.[0] ?? 'unknown';
}

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'start');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const proof = await proofFolder(option('proof-dir', ''), 'flujo-fleet-routes-check');
const proofDir = proof.dir;
const cloudflared = option('cloudflared', undefined);
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const sealSecret = randomBytes(32).toString('base64url');

const results = [];
const notes = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${oneLine(name)}${detail ? `  (${oneLine(detail)})` : ''}`);
  return Boolean(ok);
}
function note(text) {
  notes.push(text);
  console.log(`  ${oneLine(text)}`);
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One HTTP call to a FLUJO on this computer, with an explicit Host header. */
function call(port, pathname, { method = 'GET', host, headers = {}, body, timeoutMs = 300_000, hostname = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: hostname, port, path: pathname, method,
      headers: { host: host ?? `${hostname}:${port}`, ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) },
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

/**
 * Reads a streamed answer and notes when each piece arrived (ms after the request was sent). Stops after `untilMs`,
 * or when `enough(text)` says the stream showed what was needed.
 */
function stream(port, pathname, { method = 'GET', host, headers = {}, body, untilMs = 60_000, enough = () => false } = {}) {
  return new Promise((resolve, reject) => {
    const sent = Date.now();
    const pieces = [];
    let text = '';
    let finished = false;
    const request = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: { host: host ?? `127.0.0.1:${port}`, ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) },
    }, (response) => {
      const done = (why) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        request.destroy();
        resolve({ status: response.statusCode ?? 0, headers: response.headers, pieces, text, why, headAfterMs: headAt - sent });
      };
      const headAt = Date.now();
      const timer = setTimeout(() => done('time'), untilMs);
      response.on('data', (chunk) => {
        const piece = String(chunk);
        pieces.push({ atMs: Date.now() - sent, bytes: chunk.length, text: piece });
        text += piece;
        if (enough(text)) done('enough');
      });
      response.on('end', () => done('end'));
      response.on('error', (error) => { if (!finished) reject(error); });
    });
    request.on('error', (error) => { if (!finished) reject(error); });
    request.end(body);
  });
}

/** A local stand-in for an AI model that answers in STUB_PIECES pieces, STUB_GAP_MS apart. */
async function startSlowModel() {
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = new URL(request.url ?? '/', 'http://stub.invalid');
    if (request.method === 'GET' && url.pathname.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ object: 'list', data: [{ id: STUB_MODEL, object: 'model', created: 0, owned_by: 'routes-check' }] }));
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const identity = { id: `chatcmpl-${randomBytes(6).toString('hex')}`, created: Math.floor(Date.now() / 1000), model: STUB_MODEL };
    if (!body.stream) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ...identity, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'piece 1 piece 2' }, finish_reason: 'stop' }] }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const emit = (chunk) => response.write(`data: ${JSON.stringify({ ...identity, object: 'chat.completion.chunk', ...chunk })}\n\n`);
    for (let piece = 1; piece <= STUB_PIECES; piece += 1) {
      emit({ choices: [{ index: 0, delta: { ...(piece === 1 ? { role: 'assistant' } : {}), content: `piece ${piece} ` }, finish_reason: null }] });
      if (piece < STUB_PIECES) await pause(STUB_GAP_MS);
    }
    emit({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    response.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

async function startInstance(name) {
  const port = await freePort();
  const dataDir = await mkdtemp(path.join(os.tmpdir(), `flujo-fleet-routes-${name}-`));
  const distDir = mode === 'dev' ? `.next-fleet-routes-${name}-${port}` : undefined;
  const logFile = path.join(proofDir, `instance-${name}.log`);
  const log = await open(logFile, 'w');
  const env = {
    ...instanceEnv(process.env, { dataDir, port }, () => undefined),
    FLUJO_FLEET_SEAL_SECRET: sealSecret,
    NEXT_TELEMETRY_DISABLED: '1',
    ...(distDir ? { FLUJO_NEXT_DIST_DIR: distDir } : {}),
  };
  delete env.FLUJO_FLEET_PUBLIC_URL;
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

/** The cloudflared processes running on this computer (to prove FLUJO stopped the one it started). */
function cloudflaredPids() {
  if (process.platform !== 'win32') {
    const found = spawnSync('pgrep', ['-x', 'cloudflared'], { encoding: 'utf8' });
    return new Set(found.stdout.split(/\s+/).filter(Boolean).map(Number));
  }
  const found = spawnSync('tasklist', ['/FI', 'IMAGENAME eq cloudflared.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  return new Set([...found.stdout.matchAll(/"cloudflared\.exe","(\d+)"/gi)].map((match) => Number(match[1])));
}

async function waitFor(label, read, ok, timeoutMs) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await read().catch((error) => ({ error: error.message }));
    if (ok(last)) return { value: last, ms: Date.now() - started };
    await pause(2_000);
  }
  note(`${label}: gave up after ${Math.round(timeoutMs / 1000)} s; last answer ${JSON.stringify(last).slice(0, 400)}`);
  return { value: last, ms: Date.now() - started, timedOut: true };
}

/** Saves what A and B say about the route when the tunnel part fails, and what the tunnel answers from outside. */
async function diagnose(a, b, cardB, tunnelAddress, seen) {
  const outside = async (pathname, headers = {}) => {
    try {
      const response = await fetch(`${tunnelAddress}${pathname}`, { headers, signal: AbortSignal.timeout(30_000) });
      return { status: response.status, headers: Object.fromEntries(response.headers), text: (await response.text()).slice(0, 2000) };
    } catch (error) {
      return { error: String(error), cause: String(error?.cause ?? '') };
    }
  };
  const nonce = randomBytes(18).toString('base64url');
  const report = {
    ...seen,
    reachOnB: (await call(b.port, '/api/fleet/reach')).json,
    linksOnA: (await call(a.port, '/api/fleet/links')).json,
    overviewOnA: (await call(a.port, '/api/fleet')).json?.machines?.find((machine) => machine.machineId === cardB.machineId),
    plainCard: await outside('/api/fleet/protocol/card'),
    challengedCard: await outside(`/api/fleet/protocol/card?challenge=${nonce}&address=${encodeURIComponent(tunnelAddress)}`),
    pulledCard: await outside(`/api/fleet/protocol/card?challenge=${nonce}&address=${encodeURIComponent(tunnelAddress)}`, { 'x-flujo-fleet-pull': '1' }),
  };
  await writeFile(path.join(proofDir, 'diagnosis.json'), `${JSON.stringify(report, null, 2)}\n`);
  note(`diagnosis saved to ${path.join(proofDir, 'diagnosis.json')}`);
}

async function openView(a, idB) {
  const opened = await call(a.port, `/api/fleet/machines/${idB}/open`, { method: 'POST', headers: OWNER_WRITE, body: '{}' });
  if (opened.status !== 200 || !opened.json?.url) return { problem: `${opened.status} ${opened.text.slice(0, 200)}` };
  const viewUrl = new URL(opened.json.url);
  const viewPort = Number(viewUrl.port);
  const ticket = await call(viewPort, `${viewUrl.pathname}${viewUrl.search}`, { host: viewUrl.host });
  const cookie = String(ticket.headers['set-cookie']?.[0] ?? '').split(';')[0];
  return { viewPort, host: viewUrl.host, cookie };
}

function contentOf(text) {
  let content = '';
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
    try { content += JSON.parse(line.slice(6)).choices?.[0]?.delta?.content ?? ''; } catch { /* a partial line */ }
  }
  return content;
}

/** A chat answer streamed from B's model through A's view of B: each piece should arrive while the next is made. */
async function chatThroughView(view, label) {
  const body = JSON.stringify({ model: `model-${STUB_MODEL}`, stream: true, messages: [{ role: 'user', content: `Say hello (${label}).` }] });
  const answer = await stream(view.viewPort, '/v1/chat/completions', {
    method: 'POST', host: view.host, headers: { cookie: view.cookie, 'content-type': 'application/json' }, body, untilMs: 120_000,
    enough: (text) => text.includes('[DONE]'),
  });
  const firsts = [];
  let seen = '';
  for (const piece of answer.pieces) {
    seen += piece.text;
    const content = contentOf(seen);
    for (let index = 1; index <= STUB_PIECES; index += 1) {
      if (!firsts[index] && content.includes(`piece ${index} `)) firsts[index] = piece.atMs;
    }
  }
  const content = contentOf(answer.text);
  const spread = (firsts[STUB_PIECES] ?? 0) - (firsts[1] ?? 0);
  return { status: answer.status, content, firsts: firsts.slice(1), spreadMs: spread, headAfterMs: answer.headAfterMs, pieces: answer.pieces.length };
}

/** A copy of A's model to B, with or without its key. */
function copyModel(a, idB, withSecrets) {
  return call(a.port, `/api/fleet/machines/${idB}/copy`, {
    method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({ items: [{ kind: 'model', id: COPY_MODEL }], withSecrets }), timeoutMs: 180_000,
  });
}

async function steps(a, b, cardA, cardB, stub) {
  check('both FLUJOs have their own machine', cardA.machineId !== cardB.machineId);
  check('B starts with no address of its own', (cardB.addresses ?? []).length === 0, (cardB.addresses ?? []).join(', '));

  const bare = await call(b.port, '/api/fleet/invites', { method: 'POST', headers: OWNER_WRITE, body: '{}' });
  check('with default settings B\'s invite says it carries no address', bare.status === 201 && bare.json?.inviteLink && !bare.json.address,
    `${bare.status} address ${bare.json?.address ?? 'none'}`);
  const refusedLink = await call(a.port, '/api/fleet/links', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({ invite: bare.json?.inviteLink, name: 'machine B' }) });
  const refusedProblem = refusedLink.json?.problem;
  check('A cannot link with it and is told to turn on the home-network setting on B, then make a new invite',
    refusedLink.status >= 400 && refusedProblem?.code === 'PEER_UNREACHABLE' && /"Let FLUJOs on my network reach this one"/.test(refusedProblem?.action ?? '')
      && /new invite/.test(refusedProblem?.action ?? ''), `${refusedLink.status} ${refusedProblem?.action ?? refusedLink.text.slice(0, 300)}`);

  const network = await call(b.port, '/api/fleet/reach', { method: 'PATCH', headers: OWNER_WRITE, body: JSON.stringify({ network: true }) });
  const encryptedLan = network.json?.addresses?.find((entry) => entry.kind === 'network')?.address;
  let lan = encryptedLan?.replace(/^https:/, 'http:');
  if (!check('B lets FLUJOs on the home network reach it', network.status === 200 && network.json?.listener?.state === 'on' && lan,
    `${network.status} listener ${network.json?.listener?.state} on port ${network.json?.listener?.port}, ${lan ?? 'no home-network address'}`)) {
    note(network.text.slice(0, 500));
    return;
  }
  check('B shows its home-network addresses as encrypted ones', encryptedLan.startsWith('https:'), encryptedLan);
  const lanUrl = new URL(lan);
  const lanCall = (pathname, options = {}) => call(Number(lanUrl.port), pathname, { ...options, hostname: lanUrl.hostname, host: lanUrl.host });
  const nonce = randomBytes(18).toString('base64url');
  const challenged = await lanCall(`/api/fleet/protocol/card?challenge=${nonce}&address=${encodeURIComponent(lan)}`);
  check('B answers the address check at its home-network address', challenged.json?.card?.machineId === cardB.machineId
    && challenged.json?.challenge?.nonce === nonce && challenged.json?.challenge?.address === lan, `${challenged.status}`);
  const refusedUi = await lanCall('/');
  const refusedApi = await lanCall('/api/fleet');
  check('the home-network door refuses everything but fleet calls', refusedUi.status === 404 && refusedApi.status === 404,
    `/ ${refusedUi.status}, /api/fleet ${refusedApi.status}`);

  const offered = (network.json?.addresses ?? []).filter((entry) => entry.kind === 'network').map((entry) => entry.address);
  note(`B's home-network addresses: ${offered.map((address) => `${address} (${adapterOf(address)})`).join(', ')}`);
  const realAdapters = Object.keys(os.networkInterfaces()).some((name) => !INTERNAL_SWITCH.test(name) && (os.networkInterfaces()[name] ?? [])
    .some((entry) => (entry.family === 'IPv4' || entry.family === 4) && !entry.internal && /^(10|172|192)\./.test(entry.address)));
  check('B offers no address of a switch that only reaches this computer\'s own virtual machines',
    !realAdapters || offered.every((address) => !INTERNAL_SWITCH.test(adapterOf(address))), offered.map(adapterOf).join(', '));

  const invite = await call(b.port, '/api/fleet/invites', { method: 'POST', headers: OWNER_WRITE, body: '{}' });
  const carried = invite.json?.address;
  if (!check('B\'s invite with default settings now carries a home-network address (no FLUJO_FLEET_PUBLIC_URL)',
    invite.status === 201 && invite.json?.inviteLink && /^http:\/\/(10|172|192)\./.test(carried ?? ''),
    `${invite.status} ${carried ? `${carried} (${adapterOf(carried)})` : invite.text.slice(0, 200)}`)) return;
  check('the invite names a real adapter first', !realAdapters || !INTERNAL_SWITCH.test(adapterOf(carried)), adapterOf(carried));
  lan = carried;
  const linked = await call(a.port, '/api/fleet/links', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({ invite: invite.json.inviteLink, name: 'machine B' }) });
  if (!check('A links with B over the home network', linked.status === 201 && linked.json?.link?.machineId === cardB.machineId, `${linked.status} ${linked.text.slice(0, 300)}`)) return;
  const linkAddresses = [linked.json.link.address, ...(linked.json.link.card?.addresses ?? [])].filter(Boolean);
  check('A knows B only by its home-network addresses', linkAddresses.every((address) => /^http:\/\/(10|172|192)\./.test(address)), linkAddresses.join(', '));

  const described = await call(a.port, `/api/fleet/machines/${cardB.machineId}/resources`);
  check('a signed call reaches B over the home network', described.status === 200, `${described.status} ${described.text.slice(0, 160)}`);
  const seenByA = (await call(a.port, '/api/fleet')).json?.machines?.find((machine) => machine.machineId === cardB.machineId);
  const routes = (seenByA?.routes ?? []).filter((route) => route.kind === 'network');
  check('A calls B at its encrypted home-network addresses only', routes.some((route) => route.answeredAt && route.address.startsWith('https:'))
    && routes.every((route) => route.address.startsWith('https:')) && !seenByA.homeNetworkNotEncrypted, routes.map((route) => `${route.address} ${route.state}`).join(', '));

  const model = await call(b.port, '/api/model', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({
    id: STUB_MODEL, name: STUB_MODEL, displayName: 'Routes check stand-in', provider: 'openai', adapter: 'openai',
    ApiKey: 'stand-in-key-not-a-secret', baseUrl: stub.url,
  }) });
  check('B gets a local stand-in model that answers in pieces', model.status === 201, `${model.status} ${model.text.slice(0, 160)}`);
  const viewLan = await openView(a, cardB.machineId);
  if (!check('A opens B', viewLan.cookie?.startsWith('flujo_fleet_open='), viewLan.problem ?? '')) return;
  const secretScreen = await call(viewLan.viewPort, '/api/env', { host: viewLan.host, headers: { cookie: viewLan.cookie } });
  check('A reads B\'s settings screen over the home network, which only travels encrypted', secretScreen.status === 200, `${secretScreen.status} ${secretScreen.status === 200 ? '' : secretScreen.text.slice(0, 200)}`);
  const chatLan = await chatThroughView(viewLan, 'home network');
  check('a chat answer streams from B over the home network, piece by piece',
    chatLan.status === 200 && chatLan.content.includes(`piece ${STUB_PIECES}`) && chatLan.spreadMs >= (STUB_PIECES - 2) * STUB_GAP_MS,
    `first pieces at ${chatLan.firsts.join(', ')} ms`);

  const copyModelMade = await call(a.port, '/api/model', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({
    id: COPY_MODEL, name: COPY_MODEL, displayName: 'Routes check copy', provider: 'openai', adapter: 'openai',
    ApiKey: 'stand-in-key-not-a-secret', baseUrl: stub.url,
  }) });
  check('A gets a model with a key to copy', copyModelMade.status === 201, `${copyModelMade.status} ${copyModelMade.text.slice(0, 160)}`);
  const keyedCopy = await copyModel(a, cardB.machineId, true);
  const keyedResult = keyedCopy.json?.results?.[0];
  check('the copy with its key goes over the home network, encrypted', keyedCopy.status === 200 && keyedResult?.ok === true && !keyedResult.leftOut?.length,
    `${keyedCopy.status} ${keyedResult?.ok ? `left out: ${keyedResult.leftOut?.join(', ') || 'nothing'}` : JSON.stringify(keyedResult?.problem ?? keyedCopy.text.slice(0, 300))}`);

  if (!cloudflared) {
    note('No --cloudflared given: the Cloudflare tunnel part was not checked.');
    return;
  }
  const before = cloudflaredPids();
  const tunnelOn = await call(b.port, '/api/fleet/reach', { method: 'PATCH', headers: OWNER_WRITE,
    body: JSON.stringify({ cloudflare: { enabled: true, mode: 'quick', program: cloudflared } }), timeoutMs: 120_000 });
  check('B starts a quick tunnel', tunnelOn.status === 200 && tunnelOn.json?.settings?.cloudflare?.enabled === true, `${tunnelOn.status} ${tunnelOn.json?.cloudflare?.state}`);
  const tunnel = await waitFor('the tunnel address', () => call(b.port, '/api/fleet/reach'), (answer) => answer?.json?.cloudflare?.state === 'on' && answer.json.cloudflare.address, 90_000);
  const tunnelAddress = tunnel.value?.json?.cloudflare?.address;
  if (!check('the tunnel connects and its address goes on B\'s card', Boolean(tunnelAddress) && tunnel.value.json.addresses.some((entry) => entry.address === tunnelAddress),
    `${tunnelAddress ?? tunnel.value?.json?.cloudflare?.problem?.detail ?? 'none'} after ${Math.round(tunnel.ms / 1000)} s`)) return;
  const started = [...cloudflaredPids()].filter((pid) => !before.has(pid));
  note(`cloudflared started by B: ${started.join(', ') || 'not found'}`);

  const outside = await waitFor('B through the tunnel', async () => {
    const response = await fetch(`${tunnelAddress}/api/fleet/protocol/card`, { signal: AbortSignal.timeout(20_000) });
    return { status: response.status, json: await response.json().catch(() => undefined) };
  }, (answer) => answer?.json?.card?.machineId === cardB.machineId, 90_000);
  check('B\'s card answers through the tunnel', outside.value?.json?.card?.machineId === cardB.machineId, `${outside.value?.status} after ${Math.round(outside.ms / 1000)} s`);
  const outsideUi = await fetch(`${tunnelAddress}/api/fleet`, { signal: AbortSignal.timeout(20_000) }).then((response) => response.status).catch((error) => error.message);
  check('the tunnel refuses everything but fleet calls', outsideUi === 404, `/api/fleet ${outsideUi}`);

  const cardOnA = () => call(a.port, '/api/fleet/links').then((answer) => answer.json?.links?.find((link) => link.machineId === cardB.machineId)?.card?.addresses ?? []);
  const told = await waitFor('A hearing about B\'s tunnel address', cardOnA, (addresses) => Array.isArray(addresses) && addresses.includes(tunnelAddress), 180_000);
  check('A hears about B\'s new address from B', !told.timedOut, `after ${Math.round(told.ms / 1000)} s: ${JSON.stringify(told.value)}`);

  const networkOff = await call(b.port, '/api/fleet/reach', { method: 'PATCH', headers: OWNER_WRITE, body: JSON.stringify({ network: false }) });
  const lanGone = await lanCall('/api/fleet/protocol/card', { timeoutMs: 5_000 }).then((answer) => `${answer.status}`).catch((error) => error.code ?? error.message);
  check('B closes its home-network door (the tunnel keeps a door on 127.0.0.1)', networkOff.json?.listener?.reach === 'loopback' && !/^2/.test(lanGone),
    `listener ${networkOff.json?.listener?.reach}, home-network address answers ${lanGone}`);
  const readB = () => call(a.port, `/api/fleet/machines/${cardB.machineId}/resources`, { timeoutMs: 120_000 });
  const throughTunnel = await readB();
  if (throughTunnel.status !== 200) await diagnose(a, b, cardB, tunnelAddress, { networkOff: networkOff.json, throughTunnel: throughTunnel.json ?? throughTunnel.text });
  const reached = throughTunnel.status === 200 ? { value: throughTunnel, ms: 0 } : await waitFor('a signed call through the tunnel', readB, (answer) => answer?.status === 200, 180_000);
  check('a signed call reaches B through the tunnel', reached.value?.status === 200, throughTunnel.status === 200 ? 'on the first try'
    : `after ${Math.round(reached.ms / 1000)} s more; the first try answered ${throughTunnel.status} ${throughTunnel.json?.problem?.detail ?? throughTunnel.text.slice(0, 300)}`);
  const tunnelCopy = await copyModel(a, cardB.machineId, true);
  const tunnelResult = tunnelCopy.json?.results?.[0];
  check('the copy with its key goes through the tunnel, which is encrypted', tunnelCopy.status === 200 && tunnelResult?.ok === true,
    `${tunnelCopy.status} ${tunnelResult?.ok ? tunnelResult.name : JSON.stringify(tunnelResult?.problem ?? tunnelCopy.text.slice(0, 300))}`);

  const forgot = await waitFor('A dropping B\'s home-network address', cardOnA,
    (addresses) => Array.isArray(addresses) && addresses.includes(tunnelAddress) && !addresses.includes(lan), 240_000);
  check('A forgets B\'s home-network address once B tells it (now through the tunnel)', !forgot.timedOut,
    `after ${Math.round(forgot.ms / 1000)} s: ${JSON.stringify(forgot.value)}`);

  const viewTunnel = await openView(a, cardB.machineId);
  if (!check('A opens B through the tunnel', viewTunnel.cookie?.startsWith('flujo_fleet_open='), viewTunnel.problem ?? '')) return;
  const events = await stream(viewTunnel.viewPort, '/api/fleet/events', { host: viewTunnel.host, headers: { cookie: viewTunnel.cookie, accept: 'text/event-stream' },
    untilMs: 45_000, enough: (text) => /: ping/.test(text) });
  check('B\'s fleet event stream arrives through the tunnel while it stays open', events.status === 200 && events.pieces.length > 0 && events.why !== 'end',
    `${events.status}, ${events.pieces.length} pieces at ${events.pieces.map((piece) => piece.atMs).slice(0, 6).join(', ')} ms, ${events.why}`);
  const chatTunnel = await chatThroughView(viewTunnel, 'quick tunnel');
  check('a chat answer streams from B through the quick tunnel, piece by piece',
    chatTunnel.status === 200 && chatTunnel.content.includes(`piece ${STUB_PIECES}`) && chatTunnel.spreadMs >= (STUB_PIECES - 2) * STUB_GAP_MS,
    `first pieces at ${chatTunnel.firsts.join(', ')} ms`);
  await writeFile(path.join(proofDir, 'streams.json'), `${JSON.stringify({ chatLan, chatTunnel, events: { status: events.status, why: events.why, pieces: events.pieces } }, null, 2)}\n`);

  const tunnelOff = await call(b.port, '/api/fleet/reach', { method: 'PATCH', headers: OWNER_WRITE, body: JSON.stringify({ cloudflare: { enabled: false } }), timeoutMs: 60_000 });
  const stopped = await waitFor('cloudflared to stop', async () => started.filter((pid) => cloudflaredPids().has(pid)), (left) => Array.isArray(left) && left.length === 0, 30_000);
  check('turning the tunnel off stops cloudflared and the listener', tunnelOff.json?.cloudflare?.state === 'off' && tunnelOff.json?.listener?.state === 'off' && !stopped.timedOut,
    `tunnel ${tunnelOff.json?.cloudflare?.state}, listener ${tunnelOff.json?.listener?.state}, cloudflared left: ${JSON.stringify(stopped.value)}`);
}

async function main() {
  console.log(`Fleet routes check (${mode} mode), proof in ${proofDir}`);
  const instances = [];
  let stub;
  let crashed;
  try {
    stub = await startSlowModel();
    instances.push(await startInstance('a'));
    instances.push(await startInstance('b'));
    const [cardA, cardB] = await Promise.all(instances.map(waitReady));
    await steps(instances[0], instances[1], cardA, cardB, stub);
  } catch (error) {
    crashed = error;
    check('the check ran to the end', false, error instanceof Error ? error.message : String(error));
  } finally {
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => {
      console.log(`! could not fully stop ${instance.name}: ${oneLine(error.message)}`);
    })));
    await stub?.close();
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), results, notes }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (crashed instanceof Error && crashed.stack) for (const line of crashed.stack.split('\n')) console.log(oneLine(line));
  const passed = failed.length === 0 && results.length > 0;
  console.log(await settleProofFolder(proof, passed));
  process.exitCode = passed ? 0 : 1;
}

await main();
