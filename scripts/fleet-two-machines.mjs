#!/usr/bin/env node
// Real check of Fleet between two FLUJOs (#1883, #1884, #1887, #1889, #1890): starts two throwaway FLUJOs from this
// checkout and a local stand-in AI (no key, no cost), links them with an invite, calls one from the other through
// the fleet link and opens it through the view server. Then the work across machines: A copies a model to B
// without and with its key, uses B's model here in a streamed Quick Chat (an app's direct call to it is refused,
// #1954), lists B's tool servers and uses one, starts a team on B, sees it on A's map, pauses it from there, changes its members from A (add, set, replace, retire)
// and its tasks (add, another text, another owner, take back, bring back; #1918), and resumes and stops it, and runs
// a team on A with one member on B until it finishes. A step that waits on B is answered on A, and whoever answers it
// on B afterwards reads that (#1914). An automation that fails on B stands in A's list, and once it was seen on A it counts as
// seen on B. Last, on A alone, the
// stand-in AI fails one member's agent three times: the seat gets a fresh agent, which claims and finishes the
// seat's task on the real FACTORY board (#1880). A also keeps an agent and an AI model up to date on B: a change arrives by itself, and
// one that was changed on both stays until it is replaced (#1892). Prints one line per check and exits 1 when any check fails. Both instances and
// the stand-in are stopped and their temporary folders removed at the end, whatever happened. With --keep the
// work across machines and the last step (unlinking) are skipped and both stay running, linked and with a step that
// waits on B, until this script is stopped (Ctrl+C), so the pair can be looked at in a browser.
//
//   node scripts/fleet-two-machines.mjs [--mode dev|start] [--proof-dir <folder>] [--ready-minutes 15] [--team-minutes 15] [--keep] [--b-root <folder>]
//
// --mode start needs a production build of this checkout first (node scripts/run-next-build.mjs). --b-root runs B from
// another FLUJO folder, for example of an earlier version, which then needs its own build.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  OWNER_WRITE, call, newSealSecret, pause, startInstance as startFleetInstance, stopInstance, stopOnSignal, waitReady as waitFleetReady,
} from './fleet-instances.mjs';
import { oneLine, proofFolder, settleProofFolder } from './fleet-proof.mjs';
import { STUB_MODEL_ID, startStubModel } from './first-journey/stub-model.mjs';
import { ANSWER, PARTS, QUESTION, TEAM, planTeamCompletion } from './team-journey/team-brain.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'dev');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const proof = await proofFolder(option('proof-dir', ''), 'flujo-fleet-two-machines');
const proofDir = proof.dir;
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const teamMs = Number(option('team-minutes', '15')) * 60_000;
const sealSecret = newSealSecret();
const keep = process.argv.includes('--keep');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${oneLine(name)}${detail ? `  (${oneLine(detail)})` : ''}`);
  return Boolean(ok);
}

const rootOfB = option('b-root', '');
const startInstance = (name, extraEnv) => startFleetInstance(name, { mode, proofDir, sealSecret, extraEnv, ...(name === 'b' && rootOfB ? { root: path.resolve(rootOfB) } : {}) });
const waitReady = (instance) => waitFleetReady(instance, readyMs);

/** Fleet answers that mean the other FLUJO was still busy (in dev mode: compiling the route the call reached). */
const BUSY = new Set(['PEER_TIMEOUT', 'PEER_UNREACHABLE']);

/** Runs `step` up to three times while its answer says the other FLUJO was busy, and returns the last answer. */
async function patiently(label, step) {
  let answer;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    answer = await step();
    if (!BUSY.has(answer.json?.problem?.code)) return answer;
    console.log(`  ${label}: the other FLUJO was busy (${oneLine(answer.json.problem.detail ?? answer.json.problem.message)}), trying again`);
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

async function run(a, b, helpers) {
  const [cardA, cardB] = await Promise.all([waitReady(a), waitReady(b)]);
  const warm = keepWarm(routesOf(a, b, cardA.machineId, cardB.machineId));
  try {
    await warm.ready;
    await steps(a, b, cardA, cardB, helpers);
  } finally {
    await warm.stop();
  }
}

function routesOf(a, b, idA, idB) {
  return [
    [a, ['/api/fleet/protocol/card', '/api/fleet/protocol/rpc', '/api/fleet/links', `/api/fleet/links/${idB}`, '/api/fleet',
      `/api/fleet/machines/${idB}/resources`, `/api/fleet/machines/${idB}/open`, '/api/model', `/api/fleet/machines/${idB}/copy`,
      `/api/fleet/machines/${idB}/use`, `/api/fleet/machines/${idB}/v1/models`, '/v1/models', '/api/mcp/servers',
      `/api/fleet/machines/${idB}/teams`, '/api/ultrateam', '/api/fleet/directory', `/api/fleet/machines/${idB}/in-step`, '/api/flow', '/api/needs-you']],
    [b, ['/api/fleet/protocol/card', '/api/fleet/invites', '/api/fleet/protocol/pair', '/api/fleet/protocol/rpc', '/api/fleet/links',
      `/api/fleet/links/${idA}`, '/v1/models', '/api/fleet/local/describe', '/', '/api/fleet/receive', '/api/fleet/receive/in-step', '/api/flow', '/api/fleet/changes', '/api/fleet/offers',
      '/api/model', '/api/mcp/servers', '/api/ultrateam', '/api/ultrateam/remote/turn', '/api/needs-you']],
  ];
}

async function steps(a, b, cardA, cardB, helpers) {
  check('both FLUJOs have their own machine', cardA.machineId !== cardB.machineId, `${cardA.machineId} / ${cardB.machineId}`);
  check('B names its address', cardB.addresses?.[0] === `http://127.0.0.1:${b.port}`, cardB.addresses?.join(', '));

  let invite;
  const linked = await patiently('linking', async () => {
    invite = await call(b.port, '/api/fleet/invites', { method: 'POST', headers: OWNER_WRITE, body: '{}' });
    if (invite.status !== 201) return invite;
    return call(a.port, '/api/fleet/links', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify({ invite: invite.json.inviteLink, name: 'machine B' }) });
  });
  if (!check('B creates an invite', invite.status === 201 && invite.json?.inviteLink, `${invite.status}`)) {
    console.log(oneLine(invite.text.slice(0, 500)));
    return;
  }
  if (!check('A links with B using the invite', linked.status === 201 && linked.json?.link?.machineId === cardB.machineId, `${linked.status}`)) {
    console.log(oneLine(linked.text.slice(0, 500)));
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

  if (keep) {
    await letAStepWaitOn(b);
    await letAnAutomationFailOn(b, helpers);
    return;
  }
  await keepsInStep(a, b, cardA, cardB);
  await answersFromA(a, b, cardA, cardB);
  await seesAFailedAutomationOfB(a, b, cardB, helpers);
  await workAcrossMachines(a, b, cardA, cardB, helpers);

  const unlinked = await call(a.port, `/api/fleet/links/${cardB.machineId}`, { method: 'DELETE', headers: OWNER_WRITE });
  check('A unlinks B and tells it', unlinked.status === 200 && unlinked.json?.peerTold === true, `${unlinked.status} ${unlinked.text.slice(0, 160)}`);
  const linksAfter = await call(b.port, '/api/fleet/links');
  check('B no longer lists A', !linksAfter.json?.links?.some((link) => link.machineId === cardA.machineId));
}

// ---------- Work across the two machines ----------

const MODEL_NAME = 'Fleet stand-in AI';
const REFUSING_AI = 'refusing-ai';
const JOB = 'Write a two-part guide for new bakers: why bread rises, and how to knead.';
const B_TEAM = { lead: 'quinn', builder: 'cleo', reviewer: 'remy' };

const json = (value) => JSON.stringify(value);

/** The first thing a member's agent was told: who it is, and whether it took over its seat from an earlier agent. */
function firstUserText(body) {
  const first = (Array.isArray(body?.messages) ? body.messages : []).find((message) => message.role === 'user')?.content;
  return Array.isArray(first) ? first.map((part) => part?.text ?? '').join('') : String(first ?? '');
}

/**
 * A stand-in AI (the team brain) behind a pass-through that remembers the key each request carried. While
 * `failing.seat` names a member, every request of that seat's first agent fails (HTTP 400); its fresh agent works.
 */
async function startHelpers() {
  const failing = { seat: null, failed: 0 };
  const stub = await startStubModel({ plan: (body) => {
    if (body.model === REFUSING_AI) throw new Error('This stand-in AI refuses on purpose.');
    const first = failing.seat ? firstUserText(body) : '';
    if (first.includes(`You are ${failing.seat}, one agent of a FACTORY team`) && !first.includes(`You take over the seat ${failing.seat}`)) {
      failing.failed += 1;
      throw new Error(`The stand-in AI fails ${failing.seat}'s agent on purpose (#1880 check).`);
    }
    return planTeamCompletion(body);
  } });
  const stubUrl = new URL(stub.url);
  const keys = [];
  const gate = http.createServer((request, response) => {
    keys.push(String(request.headers.authorization ?? ''));
    const upstream = http.request({
      host: stubUrl.hostname, port: stubUrl.port, path: request.url, method: request.method,
      headers: { ...request.headers, host: stubUrl.host },
    }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    upstream.on('error', (error) => { if (!response.headersSent) response.writeHead(502).end(String(error.message)); });
    request.pipe(upstream);
  });
  await new Promise((resolve, reject) => { gate.once('error', reject); gate.listen(0, '127.0.0.1', resolve); });
  const toolsDir = await mkdtemp(path.join(os.tmpdir(), 'flujo-fleet-check-tools-'));
  const echoServer = path.join(toolsDir, 'echo-server.mjs');
  await writeFile(echoServer, ECHO_SERVER);
  return {
    baseUrl: `http://127.0.0.1:${gate.address().port}/v1`,
    key: `fleet-check-${randomBytes(12).toString('hex')}`,
    keys,
    stub,
    failing,
    echoServer,
    async stop() {
      gate.closeAllConnections();
      await new Promise((resolve) => { gate.close(resolve); });
      await stub.close();
      await rm(toolsDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    },
  };
}

/** A tool server of one tool, `echo`, that names the machine it runs on: plain MCP over stdio, nothing to install. */
const ECHO_SERVER = `import readline from 'node:readline';
const machine = process.argv[2] ?? 'unknown';
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (request.id === undefined) return;
  if (request.method === 'initialize') {
    send({ id: request.id, result: { protocolVersion: request.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fleet-check-echo', version: '1.0.0' } } });
  } else if (request.method === 'tools/list') {
    send({ id: request.id, result: { tools: [{ name: 'echo', description: 'Answers with the text it got and the machine it runs on.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
  } else if (request.method === 'tools/call') {
    send({ id: request.id, result: { content: [{ type: 'text', text: 'echo on ' + machine + ': ' + (request.params?.arguments?.text ?? '') }] } });
  } else if (request.method === 'ping') {
    send({ id: request.id, result: {} });
  } else {
    send({ id: request.id, error: { code: -32601, message: 'Unknown method ' + request.method } });
  }
});
`;

async function postJson(instance, pathname, body, { owner = false, timeoutMs } = {}) {
  return call(instance.port, pathname, {
    method: 'POST', headers: owner ? OWNER_WRITE : { 'content-type': 'application/json' }, body: json(body), ...(timeoutMs ? { timeoutMs } : {}),
  });
}

/** The text of a streamed chat answer (`data:` lines of chat.completion.chunk) and how many pieces it came in. */
function streamedText(text) {
  const pieces = text.split('\n').filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]').map((line) => {
    try { return JSON.parse(line.slice(6)); } catch { return {}; }
  });
  return { pieces: pieces.length, content: pieces.map((piece) => piece.choices?.[0]?.delta?.content ?? '').join('') };
}

/** A Quick Chat on A with B's model, as the chat page starts one: B runs it and the answer streams back to A. */
async function streamedQuickChat(a, idB, localId) {
  const conversationId = randomUUID();
  const built = await postJson(a, '/api/flow/quick-chat', { conversationId, modelId: localId });
  if (!check('A starts a Quick Chat with B\'s model', built.status === 200 && built.json?.flow, `${built.status} ${built.text.slice(0, 160)}`)) return;
  const now = Date.now();
  await postJson(a, '/v1/chat/conversations', {
    id: conversationId, title: 'Quick Chat', flowId: built.json.flow.id, flowSnapshot: built.json.flow, createdAt: now, updatedAt: now,
  });
  const asked = await postJson(a, '/v1/chat/completions', {
    model: 'flow-Quick Chat', stream: true,
    messages: [{ role: 'user', content: 'Say hello from the other machine.', id: randomUUID(), timestamp: now }],
    metadata: { flujo: 'true', conversationId, appendMessages: 'true', requireApproval: 'false' },
  });
  const streamed = streamedText(asked.text);
  check('A chats with B\'s model, streamed through the fleet link', asked.status === 200 && String(asked.headers['content-type']).includes('text/event-stream')
    && streamed.pieces >= 2 && streamed.content.includes('Hello from the team stand-in.'), `${asked.status}, ${streamed.pieces} pieces: ${streamed.content.slice(0, 80) || asked.text.slice(0, 160)}`);
  const saved = await call(a.port, `/v1/chat/conversations/${encodeURIComponent(conversationId)}`);
  const run = [...(saved.json?.messages ?? [])].reverse().find((message) => message.role === 'assistant' && message.fleetRun)?.fleetRun;
  check('A\'s answer names B and the conversation B ran it in', run?.machineId === idB && run.conversationId, JSON.stringify(run ?? null));
}

async function teamOn(instance, teamId) {
  const answer = await call(instance.port, '/api/ultrateam');
  return answer.json?.teams?.find((team) => team.teamId === teamId);
}

async function waitFor(label, read, done, timeoutMs) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await read().catch((error) => ({ error: error.message }));
    if (done(last)) return last;
    await pause(2_000);
  }
  console.log(`  gave up waiting for ${label} after ${Math.round(timeoutMs / 1000)} s`);
  return last;
}

/** "Keep up to date there" (#1892): the saves of A reach B on their own, and never replace what was changed on B. */
async function keepsInStep(a, b, cardA, cardB) {
  const id = 'fleet-in-step-agent';
  const agent = (prompt) => ({
    id, name: 'Kept in step', edges: [{ id: 'e1', source: 's', target: 'p' }],
    nodes: [
      { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Begin', type: 'start', properties: {} } },
      { id: 'p', type: 'process', position: { x: 0, y: 200 }, data: { label: 'Write', type: 'process', properties: { promptTemplate: prompt } } },
    ],
  });
  const put = (instance, prompt) => call(instance.port, `/api/flow/${id}`, { method: 'PUT', headers: OWNER_WRITE, body: json(agent(prompt)) });
  const inStep = `/api/fleet/machines/${cardB.machineId}/in-step`;
  const patch = (body) => call(a.port, inStep, { method: 'PATCH', headers: OWNER_WRITE, body: json(body) });
  const promptOnB = async () => (await call(b.port, `/api/flow/${id}`)).json?.nodes?.find((node) => node.id === 'p')?.data?.properties?.promptTemplate;
  const arrives = async (name, prompt) => {
    const seen = await waitFor(name, promptOnB, (found) => found === prompt, 120_000);
    check(name, seen === prompt, String(seen));
  };

  await postJson(a, '/api/flow', agent('one'), { owner: true });
  const switchedOn = await patch({ kinds: ['flow'] });
  if (!check('A keeps its agents up to date on B', switchedOn.status === 200 && json(switchedOn.json?.kinds) === json(['flow']), `${switchedOn.status} ${switchedOn.text.slice(0, 200)}`)) return;
  await arrives('B gets the agent at once', 'one');
  for (let save = 1; save <= 5; save += 1) await put(a, `draft ${save}`);
  await arrives('B gets the newest of five quick saves by itself', 'draft 5');

  const noted = (await call(b.port, '/api/fleet/changes')).json?.changes ?? [];
  check('B lists it as changed by A', noted.some((change) => change.itemId === id && change.by?.some((entry) => entry.machineId === cardA.machineId)), json(noted.map((change) => change.name)));

  await put(b, 'written on B');
  await put(a, 'written on A');
  const left = await waitFor('the conflict', () => call(a.port, inStep), (answer) => answer.json?.leftAlone?.some((entry) => entry.item.id === id), 120_000);
  check('only the agent changed on both stays as it is on B', left?.json?.leftAlone?.length === 1 && left.json.leftAlone[0].why === 'changed' && await promptOnB() === 'written on B', left?.text?.slice(0, 200));
  await patch({ replace: [{ kind: 'flow', id }] });
  await arrives('"Replace there" brings A\'s agent to B', 'written on A');

  const model = { name: 'kept-model', displayName: 'Kept in step', provider: 'openai', adapter: 'openai', baseUrl: 'http://127.0.0.1:9/v1' };
  const made = await postJson(a, '/api/model', { ...model, ApiKey: 'sk-from-a' }, { owner: true });
  if (!check('A gets an AI model with a key', made.status < 300 && made.json?.id, `${made.status} ${made.text.slice(0, 160)}`)) return;
  const modelId = made.json.id;
  const modelOnB = async () => {
    const models = (await call(b.port, '/api/model')).json;
    return (Array.isArray(models) ? models : models?.models ?? []).find((entry) => entry.id === modelId);
  };
  const putModel = (instance, change) => call(instance.port, `/api/model/${modelId}`, { method: 'PUT', headers: OWNER_WRITE, body: json({ ...model, id: modelId, ...change }) });
  await patch({ kinds: ['model'] });
  const arrived = await waitFor('the AI model', modelOnB, Boolean, 120_000);
  check('B gets the AI model without its key', Boolean(arrived) && !arrived.ApiKey, json(arrived));
  const entered = await putModel(b, { ApiKey: 'sk-from-b' });
  check('the person enters a key on B', entered.status === 200 && Boolean(entered.json?.ApiKey), `${entered.status} ${entered.text.slice(0, 200)}`);
  await patch({ withKeys: true });
  const kept = await waitFor('the key entered on B', () => call(a.port, inStep), (answer) => answer.json?.leftAlone?.some((entry) => entry.item.id === modelId), 120_000);
  check('a key entered on B stays when keys are switched on', kept?.json?.leftAlone?.[0]?.why === 'changed', kept?.text?.slice(0, 200));
  await patch({ replace: [{ kind: 'model', id: modelId }] });
  const settled = await waitFor('the replaced key', () => call(a.port, inStep), (answer) => answer.json?.working === false && answer.json.leftAlone.length === 0, 120_000);
  check('"Replace there" settles the key', settled?.json?.waiting === 0 && settled.json.failed.length === 0, settled?.text?.slice(0, 200));
  await patch({ kinds: [] });
}

/** Starts a flow on B that stops at a Human step, and answers its chat. */
async function letAStepWaitOn(b) {
  const step = (id, type, properties, y) => ({ id, type, position: { x: 0, y }, data: { label: id, type, properties } });
  const flow = {
    id: 'fleet-human-step', name: 'Fleet human step',
    nodes: [step('s', 'start', {}, 0), step('review', 'human', { title: 'Review', mode: 'approval', prompt: 'May it be sent?' }, 200)],
    edges: [{ id: 'e1', source: 's', target: 'review' }],
  };
  await postJson(b, '/api/flow', flow, { owner: true });
  const conversationId = randomUUID();
  const now = Date.now();
  await postJson(b, '/v1/chat/conversations', { id: conversationId, title: 'Letter', flowId: flow.id, createdAt: now, updatedAt: now });
  void postJson(b, '/v1/chat/completions', {
    model: `flow-${flow.name}`, messages: [{ role: 'user', content: 'Go', id: randomUUID(), timestamp: now }],
    metadata: { flujo: 'true', conversationId, appendMessages: 'true' },
  }).catch(() => undefined);
  return conversationId;
}

/** What waits for the person on B stands in A's list and is answered there; an answer on B comes second (#1914). */
async function answersFromA(a, b, cardA, cardB) {
  const conversationId = await letAStepWaitOn(b);
  const matters = async (instance) => (await call(instance.port, '/api/needs-you')).json?.matters ?? [];
  const waiting = (found) => Array.isArray(found) && found.some((matter) => matter.chat.endsWith(conversationId));
  const onB = (await waitFor('the step on B', () => matters(b), waiting, 60_000)).find?.((matter) => matter.chat === conversationId);
  if (!check('a step on B waits for the person', onB?.kind === 'task', json(onB))) return;
  const onA = (await waitFor('the step of B on A', () => matters(a), waiting, 90_000)).find?.((matter) => matter.chat.endsWith(conversationId));
  if (!check('A lists it with the name of B and of the chat', onA?.id === `${cardB.machineId}~${onB.id}` && onA.machine?.name === 'machine B' && onA.chatTitle === 'Letter', json(onA))) return;

  const answer = { action: 'approve', digest: onB.options?.digest };
  const first = await patiently('answering on A', () => postJson(a, `/api/needs-you/${encodeURIComponent(onA.id)}`, answer, { owner: true }));
  check('A answers it, and nobody was faster', first.status === 200 && !first.json?.by, `${first.status} ${first.text.slice(0, 200)}`);
  check('it is gone from A at once', !waiting(await matters(a)));
  const second = await postJson(b, `/api/needs-you/${encodeURIComponent(onB.id)}`, { ...answer, action: 'reject' }, { owner: true });
  check('the second answer, on B, is told that A answered and what counts', second.status === 200 && second.json?.answer?.action === 'approve' && second.json.by === cardA.name,
    `${second.status} ${second.text.slice(0, 200)}`);
}

/** Runs an automation on B twice whose AI refuses every question. */
async function letAnAutomationFailOn(b, helpers) {
  const flowId = 'fleet-failing-agent';
  const ai = await postJson(b, '/api/model', { name: REFUSING_AI, displayName: 'Refusing AI', provider: 'openai', adapter: 'openai', baseUrl: helpers.baseUrl, ApiKey: helpers.key }, { owner: true });
  await postJson(b, '/api/flow', {
    id: flowId, name: 'Fleet failing agent', edges: [{ id: 'e1', source: 's', target: 'p' }],
    nodes: [
      { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Begin', type: 'start', properties: {} } },
      { id: 'p', type: 'process', position: { x: 0, y: 200 }, data: { label: 'Write', type: 'process', properties: { promptTemplate: 'Collect the news.', boundModel: ai.json?.id } } },
    ],
  }, { owner: true });
  const made = await postJson(b, '/api/planned-executions', {
    name: 'Morning news', enabled: false, saveConversations: true, flowId, prompt: 'Collect the news.', trigger: { type: 'schedule', cron: '0 8 * * *' },
  }, { owner: true });
  const automation = made.json?.execution?.id;
  const runs = [];
  for (let run = 0; run < 2; run += 1) {
    const ended = await patiently('the automation on B', () => postJson(b, `/api/planned-executions/${automation}/run`, {}, { owner: true, timeoutMs: 600_000 }));
    runs.push(ended.json?.record?.conversationId);
  }
  return { automation, runs };
}

/** An automation that failed on B is one entry of A's list, and once it was seen on A, B knows that (#1914). */
async function seesAFailedAutomationOfB(a, b, cardB, helpers) {
  const { automation, runs: [older, newest] } = await letAnAutomationFailOn(b, helpers);
  const seenOnB = async () => {
    const { rows, groups } = (await call(b.port, `/v1/chat/conversations/list?limit=50&automation=${automation}`)).json;
    return Object.fromEntries([...rows, ...Object.values(groups).flat()].filter(({ id }) => id === older || id === newest).map(({ id, seenAt }) => [id, seenAt]));
  };
  const entries = async () => ((await call(a.port, '/api/needs-you')).json?.matters ?? []).filter(({ chat }) => chat.endsWith(older) || chat.endsWith(newest));
  const listed = await waitFor('the failed automation of B on A', entries, (found) => Array.isArray(found) && found.length > 0, 90_000);
  const entry = listed?.[0];
  if (!check('A lists the failed automation of B once, with its name and machine',
    listed?.length === 1 && entry.chat === `${cardB.machineId}~${newest}` && entry.title === 'Morning news' && entry.machine?.name === 'machine B', json(listed))) return;
  const seenAt = Date.now();
  await call(a.port, '/v1/chat/conversations/marks', { method: 'PATCH', headers: OWNER_WRITE, body: json({ updates: [{ id: entry.chat, marks: { seenAt } }] }) });
  const isKnown = (seen) => seen?.[older] === seenAt && seen[newest] === seenAt;
  const known = await waitFor('B to know that it was seen', seenOnB, isKnown, 90_000);
  check('what was seen on A counts as seen on B, for both runs', isKnown(known), json(known));
}

async function workAcrossMachines(a, b, cardA, cardB, helpers) {
  const idB = cardB.machineId;
  const made = await postJson(a, '/api/model', { name: STUB_MODEL_ID, displayName: MODEL_NAME, provider: 'openai', adapter: 'openai', baseUrl: helpers.baseUrl, ApiKey: helpers.key });
  if (!check('A gets a model (the stand-in AI) with a key', made.status < 300 && made.json?.id, `${made.status} ${made.text.slice(0, 160)}`)) return;
  const modelId = made.json.id;

  const plainCopy = await postJson(a, `/api/fleet/machines/${idB}/copy`, { items: [{ kind: 'model', id: modelId }], withSecrets: false }, { owner: true });
  const plainResult = plainCopy.json?.results?.[0];
  check('A copies the model to B without its key', plainCopy.status === 200 && plainResult?.ok === true && plainResult.leftOut?.length > 0,
    `${plainCopy.status} left out: ${plainResult?.leftOut?.join(', ') ?? plainCopy.text.slice(0, 160)}`);
  const onB = await call(b.port, '/api/model');
  const modelsOnB = Array.isArray(onB.json) ? onB.json : onB.json?.models ?? [];
  check('B has the copied model under the same id', modelsOnB.some((model) => model.id === modelId), `${modelsOnB.length} models on B`);

  const fullCopy = await postJson(a, `/api/fleet/machines/${idB}/copy`, { items: [{ kind: 'model', id: modelId }], withSecrets: true }, { owner: true });
  const fullResult = fullCopy.json?.results?.[0];
  check('A copies the model to B with its key', fullCopy.status === 200 && fullResult?.ok === true && !(fullResult.leftOut?.length > 0),
    `${fullCopy.status} ${fullResult?.name ?? fullCopy.text.slice(0, 160)}`);
  const keysBefore = helpers.keys.length;
  const direct = await postJson(b, '/v1/chat/completions', { model: `model-${MODEL_NAME}`, messages: [{ role: 'user', content: 'Say hello.' }] });
  check('B calls the AI with the copied key', direct.status === 200 && helpers.keys.slice(keysBefore).includes(`Bearer ${helpers.key}`),
    `${direct.status} ${direct.json?.choices?.[0]?.message?.content ?? direct.text.slice(0, 160)}`);

  const used = await patiently('using B\'s model here', () => postJson(a, `/api/fleet/machines/${idB}/use`, { kind: 'model', id: modelId }, { owner: true }));
  if (check('A makes B\'s model usable here', used.status === 201 && used.json?.localId, `${used.status} ${used.json?.name ?? used.text.slice(0, 160)}`)) {
    const fromAnApp = await postJson(a, '/v1/chat/completions', {
      model: `model-${used.json.name}`, messages: [{ role: 'user', content: 'Say hello from the other machine.' }],
    });
    check('an app\'s direct call on A cannot reach B through B\'s model (#1954)', fromAnApp.status === 403,
      `${fromAnApp.status} ${fromAnApp.json?.error?.message?.slice(0, 120) ?? fromAnApp.text.slice(0, 160)}`);
    await streamedQuickChat(a, idB, used.json.localId);
  }

  const added = await postJson(b, '/api/mcp/servers', {
    name: 'fleet-check-echo', transport: 'stdio', command: process.execPath, args: [helpers.echoServer, 'machine B'], env: {}, disabled: false,
  });
  check('B gets a tool server', added.status < 300, `${added.status} ${added.text.slice(0, 160)}`);
  const listed = await waitFor('B\'s tool server on A\'s list', () => call(a.port, `/api/fleet/machines/${idB}/resources`),
    (answer) => answer?.json?.tools?.some((tool) => tool.name === 'fleet-check-echo' && tool.tools > 0), 60_000);
  check('A lists B\'s tool servers', listed?.json?.tools?.some((tool) => tool.name === 'fleet-check-echo'),
    (listed?.json?.tools ?? []).map((tool) => `${tool.name} (${tool.tools} tools, ${tool.status ?? '?'})`).join(', ') || listed?.text?.slice(0, 160));
  const usedTools = await patiently('using B\'s tool server here', () => postJson(a, `/api/fleet/machines/${idB}/use`, { kind: 'tool-server', id: 'fleet-check-echo' }, { owner: true }));
  if (check('A makes B\'s tool server usable here', usedTools.status === 201 && usedTools.json?.localId, `${usedTools.status} ${usedTools.json?.localId ?? usedTools.text.slice(0, 160)}`)) {
    const server = encodeURIComponent(usedTools.json.localId);
    const echoed = await waitFor('the echo tool through the fleet link', () => postJson(a, `/api/mcp/servers/${server}/tools/echo`, { args: { text: 'hello from A' } }),
      (answer) => answer?.status === 200 && answer.text.includes('echo on machine B: hello from A'), 60_000);
    check('A runs B\'s tool and B answers', echoed?.status === 200 && echoed.text.includes('echo on machine B: hello from A'), `${echoed?.status} ${echoed?.text?.slice(0, 160)}`);
  }

  await teamOnB(a, b, idB, modelId, cardA.machineId);
  await teamWithMemberOnB(a, b, idB, modelId);
  await failedSeatGetsFreshAgent(a, modelId, helpers);
}

async function teamOnB(a, b, idB, modelId, idA) {
  const started = await postJson(a, `/api/fleet/machines/${idB}/teams`, {
    goal: 'Fleet check: a team on machine B that A pauses, resumes and stops.',
    members: [
      { name: B_TEAM.lead, role: 'lead', model: modelId }, { name: B_TEAM.builder, role: 'builder', model: modelId },
      { name: B_TEAM.reviewer, role: 'reviewer', model: modelId },
    ],
  }, { owner: true });
  if (!check('A starts a team on B', started.status === 201 && started.json?.teamId && started.json.machineId === idB, `${started.status} ${started.text.slice(0, 200)}`)) return;
  const teamId = started.json.teamId;
  const seen = await waitFor('the team on A\'s map', () => call(a.port, '/api/fleet?refresh=1'),
    (answer) => answer?.json?.swarms?.some((swarm) => swarm.swarmId === teamId), 60_000);
  const summary = seen?.json?.swarms?.find((swarm) => swarm.swarmId === teamId);
  check('A\'s map shows the team on B', summary?.machineId === idB, summary ? `${summary.kind} ${summary.status}, ${summary.members.length} members` : `${seen?.status}`);

  const act = async (action, wanted) => {
    const acted = await postJson(a, `/api/fleet/swarms/${teamId}/action`, { machineId: idB, action }, { owner: true });
    const state = await waitFor(`the team to be ${wanted}`, () => teamOn(b, teamId), (team) => team?.status === wanted, 30_000);
    check(`A ${action}s the team on B from the map`, acted.status === 200 && acted.json?.ok === true && state?.status === wanted,
      `${acted.status} ${acted.json?.status ?? acted.text.slice(0, 160)}; B says ${state?.status}`);
  };
  await act('pause', 'paused');
  await changeMembersOnB(a, b, idB, teamId, modelId, idA);
  await changeTasksOnB(a, b, idB, teamId);
  await act('resume', 'working');
  await act('stop', 'stopped');
}

/** A changes the members of B's team through its own Fleet route, with the same changes as on B itself (#1894). */
async function changeMembersOnB(a, b, idB, teamId, modelId, idA) {
  const route = `/api/fleet/machines/${idB}/teams/${teamId}`;
  const change = (body) => call(a.port, route, { method: 'PATCH', headers: OWNER_WRITE, body: json(body) });
  const member = (team, name) => team?.members?.find((entry) => entry.name === name);
  const read = await call(a.port, route);
  check('A reads B\'s team in full through the Fleet', read.status === 200 && read.json?.team?.teamId === teamId,
    `${read.status} ${read.json?.team?.members?.map((entry) => entry.name).join(', ') ?? read.text.slice(0, 160)}`);
  const events = await call(a.port, `${route}/events?limit=50`);
  check('A reads the board history of B\'s team through the Fleet', events.status === 200 && Array.isArray(events.json?.events),
    `${events.status} ${events.json?.events?.length ?? events.text.slice(0, 160)} events`);
  const unmarked = await call(a.port, route, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: json({ action: 'retire-member', name: B_TEAM.builder }) });
  check('A refuses a member change that is not the person\'s own (no owner mark)', unmarked.status === 403, `${unmarked.status}`);

  const added = await change({ action: 'add-member', member: { name: 'nova', role: 'builder', model: modelId, instructions: 'Help with the second part.' } });
  const onB = await teamOn(b, teamId);
  check('A adds a builder to B\'s team', added.status === 200 && member(onB, 'nova')?.role === 'builder', `${added.status} ${added.json?.problem?.message ?? ''} B has ${onB?.members?.map((entry) => entry.name).join(', ')}`);
  await placementOfALinkWithoutTheWholeScreen(a, b, idA, route, change);
  const set = await change({ action: 'set-member', name: 'nova', instructions: 'Check every fact twice.' });
  const afterSet = await teamOn(b, teamId);
  check('A changes a member\'s instructions on B', set.status === 200 && member(afterSet, 'nova')?.instructions === 'Check every fact twice.',
    `${set.status} ${set.json?.problem?.message ?? ''} ${member(afterSet, 'nova')?.instructions ?? ''}`);
  const replaced = await change({ action: 'replace-member', name: B_TEAM.builder });
  const afterReplace = await teamOn(b, teamId);
  check('A gives a seat on B a fresh agent', replaced.status === 200 && member(afterReplace, B_TEAM.builder)?.formerOccupants?.at(-1)?.reason === 'replaced',
    `${replaced.status} ${replaced.json?.problem?.message ?? ''} ${json(member(afterReplace, B_TEAM.builder)?.formerOccupants ?? [])}`);
  const retired = await change({ action: 'retire-member', name: 'nova' });
  const afterRetire = await teamOn(b, teamId);
  check('A lets a builder on B leave the team', retired.status === 200 && member(afterRetire, 'nova')?.state === 'retired',
    `${retired.status} ${retired.json?.problem?.message ?? ''} ${member(afterRetire, 'nova')?.state}`);
  await writeFile(path.join(proofDir, 'team-on-b-after-member-changes.json'), `${json(afterRetire ?? null)}\n`);
}

/** A changes a task of B's team through its own Fleet route, with the same rules as on B's board (#1918). */
async function changeTasksOnB(a, b, idB, teamId) {
  const change = (body) => call(a.port, `/api/fleet/machines/${idB}/teams/${teamId}`, { method: 'PATCH', headers: OWNER_WRITE, body: json(body) });
  const [first, second] = ['Draw a loaf for the cover', 'Draw a warm loaf for the cover'];
  const added = await change({ action: 'add-task', name: B_TEAM.builder, text: first });
  const taskId = added.json?.team?.tasks?.find((task) => task.title === first)?.taskId;
  if (!check('A gives a builder on B a further task', added.status === 200 && Boolean(taskId), `${added.status} ${added.text.slice(0, 160)}`)) return;
  const changes = [
    ['A changes the text of a task on B', { text: second }, (team) => team.tasks.some((task) => task.taskId === taskId && task.title === second)],
    ['A gives a task on B to another member', { name: B_TEAM.lead }, (team) => team.tasks.some((task) => task.taskId === taskId && task.assignee === B_TEAM.lead)],
    ['A takes a task on B back', { takenBack: true }, (team) => !team.tasks.some((task) => task.taskId === taskId) && team.takenBack?.some((task) => task.taskId === taskId)],
    ['A brings it back', { takenBack: false }, (team) => team.tasks.some((task) => task.taskId === taskId && task.title === second && task.assignee === B_TEAM.lead)],
  ];
  for (const [name, fields, holds] of changes) {
    const changed = await change({ action: 'change-task', taskId, ...fields });
    const team = await teamOn(b, teamId);
    check(name, changed.status === 200 && Boolean(team && holds(team)), `${changed.status} ${changed.json?.problem?.message ?? ''} ${json([...team?.tasks ?? [], ...team?.takenBack ?? []].find((task) => task.taskId === taskId) ?? null).slice(0, 300)}`);
  }
  const read = await call(a.port, `/api/fleet/machines/${idB}/teams/${teamId}?changesOf=${taskId}`);
  const made = read.json?.team?.tasks?.find((task) => task.taskId === taskId)?.changes;
  check('A sees every change of the task, its first text, and that A made them', made?.length === changes.length && made.at(-1).before?.problem === first && made.every(({ by }) => by?.kind === 'machine' && by.name),
    json(made ?? read.text.slice(0, 200)));
}

/**
 * A link that cannot open B's whole screen works there as the linked machine's own work (#1894): B offers it only
 * itself as a machine for members and refuses placing one anywhere else. A link that can open it acts as the person.
 */
async function placementOfALinkWithoutTheWholeScreen(a, b, idA, route, change) {
  const links = await call(b.port, '/api/fleet/links');
  const granted = links.json?.links?.find((link) => link.machineId === idA)?.scopesGranted ?? [];
  const grant = (scopesGranted) => call(b.port, `/api/fleet/links/${idA}`, { method: 'PATCH', headers: OWNER_WRITE, body: json({ scopesGranted }) });
  const narrowed = await grant(granted.filter((scope) => scope !== 'impersonate'));
  check('B takes "open the whole screen" away from A for a moment', narrowed.status === 200 && !narrowed.json?.link?.scopesGranted?.includes('impersonate'),
    `${narrowed.status} ${json(narrowed.json?.link?.scopesGranted ?? narrowed.text.slice(0, 160))}`);
  try {
    const read = await call(a.port, route);
    check('B offers A only A itself as a machine for its members (#1894)', json(read.json?.machines?.map((entry) => entry.machineId) ?? null) === json([idA]),
      json(read.json?.machines ?? read.json?.machinesProblem ?? read.text.slice(0, 160)));
    const elsewhere = await change({ action: 'set-member', name: 'nova', machineId: `m_${'x'.repeat(26)}` });
    check('B refuses A placing a member on a machine other than B or A (#1894)', elsewhere.status >= 400 && /can place members only on the team's machine or on itself/.test(elsewhere.text),
      `${elsewhere.status} ${elsewhere.text.slice(0, 200)}`);
  } finally {
    const restored = await grant(granted);
    check('B gives A its scopes back', restored.status === 200 && json(restored.json?.link?.scopesGranted) === json(granted), `${restored.status}`);
  }
}

/** #1880 on the real board: a member whose agent fails three times gets a fresh agent, which finishes the seat's task. */
async function failedSeatGetsFreshAgent(a, modelId, helpers) {
  const seat = TEAM.builders[1];
  helpers.failing.seat = seat;
  helpers.failing.failed = 0;
  try {
    const started = await postJson(a, '/api/ultrateam', {
      goal: JOB,
      members: [
        { name: TEAM.lead, role: 'lead', model: modelId }, { name: TEAM.builders[0], role: 'builder', model: modelId },
        { name: seat, role: 'builder', model: modelId }, { name: TEAM.reviewer, role: 'reviewer', model: modelId },
      ],
    });
    if (!check(`A starts a team whose ${seat} fails at first (#1880)`, started.status === 201 && started.json?.teamId, `${started.status} ${started.text.slice(0, 200)}`)) return;
    const teamId = started.json.teamId;
    const team = await waitFor('the team with a failing seat to finish', () => teamOn(a, teamId), (found) => ['finished', 'failed', 'stopped'].includes(found?.status), teamMs);
    await writeFile(path.join(proofDir, 'failed-seat-fresh-agent.json'), `${json(team ?? null)}\n`);
    const member = team?.members?.find((entry) => entry.name === seat);
    const former = member?.formerOccupants?.at(-1);
    check(`${seat}'s first agent failed three times and the seat got a fresh agent`, helpers.failing.failed >= 3 && former?.reason === 'failed',
      `${helpers.failing.failed} failed requests; earlier agents: ${json(member?.formerOccupants ?? [])}`);
    const part = team?.tasks?.find((task) => task.taskId === PARTS[1].taskId);
    check(`the fresh agent claimed and finished ${seat}'s task on the real board`,
      part?.assignee === seat && part?.column === 'done' && Boolean(former) && member?.childConversationId !== former.childConversationId,
      `${part?.assignee}: ${part?.status}; agent ${member?.childConversationId} after ${former?.childConversationId}`);
    check('the team with the replaced seat finishes', team?.status === 'finished', `${team?.status}`);
  } finally {
    helpers.failing.seat = null;
  }
}

async function teamWithMemberOnB(a, b, idB, modelId) {
  const started = await postJson(a, '/api/ultrateam', {
    goal: JOB,
    members: [
      { name: TEAM.lead, role: 'lead', model: modelId, instructions: 'Split the guide into two parts, one per builder, then put them together.' },
      { name: TEAM.builders[0], role: 'builder', model: modelId, instructions: 'Write part one.' },
      { name: TEAM.builders[1], role: 'builder', model: modelId, machineId: idB, instructions: 'Write part two.' },
      { name: TEAM.reviewer, role: 'reviewer', model: modelId, instructions: 'Every part needs a title.' },
    ],
    checklist: ['Part one', 'Part two'],
  });
  if (!check(`A starts a team with ${TEAM.builders[1]} on B`, started.status === 201 && started.json?.teamId, `${started.status} ${started.text.slice(0, 200)}`)) return;
  const teamId = started.json.teamId;
  const team = await waitFor('the team to finish', () => teamOn(a, teamId), (found) => ['finished', 'failed', 'stopped'].includes(found?.status), teamMs);
  await writeFile(path.join(proofDir, 'team-with-member-on-b.json'), `${json(team ?? null)}\n`);
  check('the team finishes', team?.status === 'finished', `${team?.status} after ${team?.members?.map((member) => `${member.name}: ${member.turns ?? 0} turns`).join(', ')}`);
  const remote = team?.members?.find((member) => member.name === TEAM.builders[1]);
  check(`${TEAM.builders[1]} worked on B`, remote?.machineId === idB && (remote.turns ?? 0) > 0, `machine ${remote?.machineId}, ${remote?.turns ?? 0} turns`);
  const part = team?.tasks?.find((task) => task.taskId === PARTS[1].taskId);
  check(`${TEAM.builders[1]}'s part was handed in from B and accepted`, part?.column === 'done', `${part?.status} round ${part?.round ?? 1}`);
  const history = (await call(a.port, `/api/ultrateam/${teamId}/events?limit=1000`)).json?.events ?? [];
  const said = (from, to, text) => history.some((message) => message.from === from && message.to === to && message.text === text);
  check(`${TEAM.builders[0]} and ${TEAM.builders[1]} talked across the machines`, said(TEAM.builders[0], TEAM.builders[1], QUESTION) && said(TEAM.builders[1], TEAM.builders[0], ANSWER));
  if (remote?.childConversationId) {
    const path = `/chat?conversation=${encodeURIComponent(remote.childConversationId)}`;
    const opened = await postJson(a, `/api/fleet/machines/${idB}/open`, { path }, { owner: true });
    check(`"Open chat" for ${TEAM.builders[1]} opens its chat on B`, opened.status === 200 && typeof opened.json?.url === 'string' && opened.json.url.includes('localhost'),
      `${opened.status} ${opened.json?.problem?.message ?? (opened.json?.url ? 'an address with a one-time ticket' : opened.text.slice(0, 160))}`);
  }
}

async function main() {
  console.log(`Fleet two-machine check (${mode} mode), proof in ${proofDir}`);
  const instances = [];
  let crashed;
  let helpers;
  try {
    helpers = await startHelpers();
    const ownAddress = (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}` });
    instances.push(await startInstance('a', ownAddress));
    instances.push(await startInstance('b', ownAddress));
    await run(instances[0], instances[1], helpers);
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
      console.log(`! could not fully stop ${instance.name}: ${oneLine(error.message)}`);
    })));
    await helpers?.stop().catch((error) => { console.log(`! could not fully stop the stand-in AI: ${oneLine(error.message)}`); });
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), results }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (crashed instanceof Error && crashed.stack) for (const line of crashed.stack.split('\n')) console.log(oneLine(line));
  const passed = failed.length === 0 && results.length > 0;
  console.log(await settleProofFolder(proof, passed));
  process.exitCode = passed ? 0 : 1;
}

await main();
