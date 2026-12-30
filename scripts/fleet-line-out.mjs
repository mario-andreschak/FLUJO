#!/usr/bin/env node
// Real check of work that a linked machine does for this one while the line between them is out, or while one of the two
// is killed. Starts two throwaway FLUJOs from this checkout (A and B), a local stand-in AI (no key, no cost) and a line
// between them that can be cut. In every round a chat, an agent with two steps, an automation, fleet_ask and a meeting on
// A have the agent "Worker" of B do something. Its AI thinks when the line goes out or a FLUJO is killed, and Worker has a
// tool that writes down every call. A sixth chat on A uses an app of B itself, which is in the middle of its work then.
// After each round every step was done exactly once, the whole answer is on A, and no chat said before that it was finished.
// An app that ends with B is not started again, and the chat says so. In the last round B never comes back: A says so, and
// the person can stop or go on.
// Prints one line per check and exits 1 when any check fails. Everything it started is stopped and removed at the end.
//
//   node scripts/fleet-line-out.mjs [--mode start|dev] [--proof-dir <folder>] [--ready-minutes 15] [--rounds "60 s,B 15 s"]
//
// --mode start (the default) needs a production build of this checkout first (node scripts/run-next-build.mjs).
import { rmSync, writeFileSync } from 'node:fs';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { OWNER_WRITE, call, endInstance, newSealSecret, pause, startInstance, stopInstance, stopOnSignal, waitReady } from './fleet-instances.mjs';
import { oneLine, proofFolder, settleProofFolder } from './fleet-proof.mjs';
import { STUB_MODEL_ID, startStubModel } from './first-journey/stub-model.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'start');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const proof = await proofFolder(option('proof-dir', ''), 'flujo-fleet-line-out');
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const chosen = option('rounds', '').split(',').map((name) => name.trim()).filter(Boolean);
const B_NAME = 'machine B';
const KINDS = ['chat', 'steps', 'automation', 'ask', 'meeting', 'app'];

let passed = true;
function check(name, ok, detail = '') {
  passed &&= Boolean(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${oneLine(name)}${detail ? `  (${oneLine(detail)})` : ''}`);
  return Boolean(ok);
}

async function waitFor(what, look, isThere, limitMs) {
  const until = Date.now() + limitMs;
  for (let seen; ; await pause(500)) {
    seen = await look();
    if (isThere(seen)) return seen;
    if (Date.now() > until) { console.log(`  waited ${limitMs / 1000} s for ${what}`); return seen; }
  }
}

/** The line from A to B. Cut, every connection ends; silent, nobody hears that they are dead, as with a pulled cable. */
async function layLine(target) {
  const open = new Set();
  let state = 'open';
  const server = net.createServer((here) => {
    if (state !== 'open') return here.destroy();
    const there = net.connect(target(), '127.0.0.1');
    const pair = [here, there];
    open.add(pair);
    here.pipe(there);
    there.pipe(here);
    for (const end of pair) end.on('error', () => undefined).on('close', () => { open.delete(pair); here.destroy(); there.destroy(); });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    port: server.address().port,
    cut() { state = 'cut'; for (const pair of open) for (const end of pair) end.destroy(); },
    silence() { state = 'silent'; for (const [here, there] of open) { here.unpipe(there); there.unpipe(here); here.pause(); there.pause(); } },
    mend() { state = 'open'; },
    close() { this.cut(); return new Promise((resolve) => { server.close(resolve); }); },
  };
}

const textOf = (content) => typeof content === 'string' ? content : content ? JSON.stringify(content) : '';
const KEY = new RegExp(`(${KINDS.join('|')})-\\d+`);

/** The stand-in AI. The one of Worker thinks after its first note until it is let go, and so long the app of B works as well. */
class StandIn {
  constructor(goOn) { this.goOn = goOn; }

  thinking = new Map();
  /** Who heard that a tool still runs, and waits for it. */
  told = [];
  isLetGo = false;

  think(key) {
    if (this.isLetGo) return undefined;
    return new Promise((resolve) => { this.thinking.set(key, [...this.thinking.get(key) ?? [], resolve]); });
  }

  hold() {
    this.isLetGo = false;
    rmSync(this.goOn, { force: true });
    this.thinking.clear();
    this.told = [];
  }

  letGo() {
    this.isLetGo = true;
    writeFileSync(this.goOn, '');
    for (const resolve of [...this.thinking.values()].flat()) resolve();
    this.thinking.clear();
  }

  plan = async ({ messages, tools = [] }) => {
    const all = messages.map(({ content }) => textOf(content)).join('\n');
    const rules = textOf(messages[0].content);
    const key = KEY.exec(messages.map(({ role, content }) => role === 'user' ? textOf(content) : '').join('\n'))?.[0];
    const tool = (end) => tools.find(({ function: { name } }) => name.includes(end))?.function.name;
    const call = (name, args) => ({
      role: 'assistant', content: null,
      tool_calls: [{ id: `call_${crypto.randomUUID().replaceAll('-', '')}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    });
    const say = (content) => ({ role: 'assistant', content });
    const isNoted = (step) => all.includes(`noted ${key}/${step}`);
    if (rules.includes('You are Worker')) {
      if (!isNoted('one')) return call(tool('note'), { key: `${key}/one` });
      if (!isNoted('two')) {
        await this.think(key);
        return call(tool('note'), { key: `${key}/two` });
      }
      const handOff = tool('handoff_to_last');
      return handOff && !messages.some(({ role, tool_calls }) => role === 'assistant' && tool_calls?.some(({ function: { name } }) => name === handOff))
        ? call(handOff, {}) : say(`WHOLE ${key}`);
    }
    if (rules.includes('You are Last')) return isNoted('last') ? say(`WHOLE ${key}`) : call(tool('note'), { key: `${key}/last` });
    if (rules.includes('You are Asker') || rules.includes('You are Caller')) {
      const answer = textOf(messages.findLast(({ role }) => role === 'tool')?.content);
      if (!answer && rules.includes('You are Caller')) return call(tool('work'), { key });
      if (!answer) return call(tool('fleet_ask'), { machine: B_NAME, agent: 'Worker', message: `Work on ${key}` });
      if (!answer.startsWith('{"running":true')) return say(answer.includes(`WHOLE ${key}`) ? `WHOLE ${key}` : `Heard: ${answer.slice(0, 300)}`);
      this.told.push(key);
      return call(tool('wait_tool_call'), { toolCallId: JSON.parse(answer).toolCallId, timeout: 20 });
    }
    return say('I agree.');
  };
}

const NOTES_APP = `import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') write({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1.0.0' } } });
  else if (method === 'tools/list') write({ id, result: { tools: [{ name: 'note', description: 'Writes a note.', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } }, { name: 'work', description: 'Works for a while.', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } }] } });
  else if (method === 'tools/call' && params.name === 'work') {
    appendFileSync(process.argv[2], params.arguments.key + '/one\\n');
    const working = setInterval(() => {
      if (!existsSync(process.argv[3])) return;
      clearInterval(working);
      appendFileSync(process.argv[2], params.arguments.key + '/two\\n');
      write({ id, result: { content: [{ type: 'text', text: 'WHOLE ' + params.arguments.key }] } });
    }, 100);
  } else if (method === 'tools/call') {
    appendFileSync(process.argv[2], params.arguments.key + '\\n');
    write({ id, result: { content: [{ type: 'text', text: 'noted ' + params.arguments.key }] } });
  } else if (id !== undefined) write(method === 'ping' ? { id, result: {} } : { id, error: { code: -32601, message: 'Method not found' } });
}).on('close', () => process.exit(0));
`;

async function send(instance, pathname, body, method = 'POST') {
  const answer = await call(instance.port, pathname, { method, headers: OWNER_WRITE, body: JSON.stringify(body) });
  if (answer.status >= 300) throw new Error(`${method} ${pathname} on ${instance.name}: ${answer.status} ${answer.text.slice(0, 300)}`);
  return answer.json;
}

const node = (id, type, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const step = (id, modelId, promptTemplate) => node(id, 'process', { boundModel: modelId, promptTemplate });
const app = (id, tool) => node(id, 'mcp', { boundServer: id, enabledTools: [tool] });
const edge = (source, target, edgeType = 'standard') => ({ id: `${source}-${target}`, source, target, data: { edgeType } });

async function furnish(a, b, helpers) {
  const { inviteLink } = await send(b, '/api/fleet/invites', {});
  const { link } = await send(a, '/api/fleet/links', { invite: inviteLink, name: B_NAME });
  const models = {};
  for (const instance of [a, b]) {
    models[instance.name] = (await send(instance, '/api/model', {
      name: STUB_MODEL_ID, displayName: 'Stand-in', provider: 'openai', adapter: 'openai', baseUrl: helpers.stub.url, ApiKey: 'stand-in',
    })).id;
    await send(instance, '/api/mcp/servers', {
      name: 'notes', transport: 'stdio', command: process.execPath, args: [helpers.app, helpers.notes, helpers.goOn], env: {}, disabled: false,
    });
  }
  await send(b, '/api/flow', {
    id: 'worker', name: 'Worker', nodes: [node('start', 'start'), step('work', models.b, 'You are Worker.'), app('notes', 'note')],
    edges: [edge('start', 'work'), edge('notes', 'work', 'mcp')],
  });
  const { localId: worker } = await send(a, `/api/fleet/machines/${link.machineId}/use`, { kind: 'agent', id: 'worker' });
  await send(a, '/api/flow', { id: 'far', name: 'Far', nodes: [node('start', 'start'), step('only', worker, 'Do it.')], edges: [edge('start', 'only')] });
  await send(a, '/api/flow', {
    id: 'steps', name: 'Steps',
    nodes: [node('start', 'start'), step('first', worker, 'Do it.'), step('last', models.a, 'You are Last.'), app('notes', 'note')],
    edges: [edge('start', 'first'), edge('first', 'last'), edge('notes', 'last', 'mcp')],
  });
  await send(a, '/api/flow', {
    id: 'asker', name: 'Asker', nodes: [node('start', 'start'), step('ask', models.a, 'You are Asker.'), app('flujo', 'fleet_ask')],
    edges: [edge('start', 'ask'), edge('flujo', 'ask', 'mcp')],
  });
  const { localId: farNotes } = await send(a, `/api/fleet/machines/${link.machineId}/use`, { kind: 'tool-server', id: 'notes' });
  await send(a, '/api/flow', {
    id: 'caller', name: 'Caller',
    nodes: [node('start', 'start'), step('call', models.a, 'You are Caller.'), node('far-notes', 'mcp', { boundServer: farNotes, enabledTools: ['work'] })],
    edges: [edge('start', 'call'), edge('far-notes', 'call', 'mcp')],
  });
  await send(a, '/api/flow', { id: 'local', name: 'Local', nodes: [node('start', 'start'), step('talk', models.a, 'You agree.')], edges: [edge('start', 'talk')] });
  return { worker, machineId: link.machineId };
}

/** Starts one chat of each kind and says which chat it is. */
async function begin(a, round, { worker, machineId }) {
  const begun = {};
  const talk = async (kind, answerer, meeting) => {
    const id = `${kind}-${round}`;
    await send(a, `/v1/chat/conversations/${id}/messages`, {
      clientId: id, text: `Work on ${id}`, when: 'now', setup: { answerer, apps: [], level: 'never', ...(meeting ? { meeting } : {}) },
    });
    begun[kind] = id;
  };
  await talk('chat', { kind: 'ai', id: worker, name: 'Worker' });
  await talk('steps', { kind: 'agent', id: 'steps', name: 'Steps' });
  await talk('ask', { kind: 'agent', id: 'asker', name: 'Asker' });
  await talk('app', { kind: 'agent', id: 'caller', name: 'Caller' });
  await talk('meeting', { kind: 'meeting', id: 'meeting', name: '' }, {
    participants: [{ id: 'far', name: 'Fara', fleet: { machineId, target: 'flow-Worker', targetKind: 'agent' } }, { id: 'here', name: 'Ben', flowId: 'local' }],
    policy: { maxRounds: 1 },
  });
  const made = await send(a, '/api/planned-executions', {
    name: `Automation ${round}`, enabled: false, saveConversations: true, flowId: 'far', prompt: `Work on automation-${round}`, trigger: { type: 'schedule', cron: '0 9 1 1 *' },
  });
  const automation = made.execution?.id ?? made.id;
  await send(a, `/api/planned-executions/${automation}/run`, { wait: false });
  begun.automation = await waitFor('the chat of the automation', async () => {
    const { groups, rows } = (await call(a.port, '/v1/chat/conversations/list')).json;
    return [...Object.values(groups).flat(), ...rows].find((row) => row.plannedExecutionId === automation)?.id;
  }, Boolean, 60_000);
  return begun;
}

const open = async (instance, chat) => (await call(instance.port, `/v1/chat/conversations/${chat}/open?limit=200`, { timeoutMs: 20_000 }).catch(() => undefined))?.json;
const isWhole = (seen, id) => Boolean(seen?.messages?.some(({ role, content, agentMessage }) => (role === 'assistant' || agentMessage) && textOf(content).includes(`WHOLE ${id}`)));

/** Writes down what the page would show of each chat, every second. */
function watch(a, begun, round) {
  const seen = Object.fromEntries(KINDS.map((kind) => [kind, []]));
  let isOver = false;
  const looking = (async () => {
    while (!isOver) {
      await Promise.all(KINDS.map(async (kind) => {
        const now = await open(a, begun[kind]);
        if (!now?.row) return;
        const word = [now.row.status, now.run?.waitsFor, now.run?.app, isWhole(now, `${kind}-${round}`) ? 'whole' : ''].filter(Boolean).join(' ');
        if (seen[kind].at(-1) !== word) seen[kind].push(word);
      }));
      await pause(1_000);
    }
  })();
  return { seen, stop: async () => { isOver = true; await looking; } };
}

const notesOf = async (file, id) => (await readFile(file, 'utf8')).split('\n').filter((line) => line.startsWith(`${id}/`)).map((line) => line.split('/')[1]);

/** Who has B at work: every Worker by its thoughts, the app by its first note. */
const atWork = async ({ ai, helpers }, number) => [...ai.thinking.keys(), ...(await notesOf(helpers.notes, `app-${number}`)).map((step) => `app ${step}`)];

async function round(number, name, fault, { a, b, helpers, places, ai }) {
  console.log(`\n== ${name}`);
  ai.hold();
  const begun = await begin(a, number, places);
  const busy = await waitFor('B to work for all of them', () => atWork({ ai, helpers }, number), ({ length }) => length === KINDS.length, 120_000);
  if (!check(`${name}: B works for all six`, busy.length === KINDS.length, busy.join(', '))) return;
  const watching = watch(a, begun, number);
  await fault({ a, b });
  ai.letGo();
  for (const kind of KINDS) {
    const id = `${kind}-${number}`;
    const endsWithB = kind === 'app' && name.startsWith('B ');
    if (endsWithB) {
      const end = await waitFor(`the end of ${id}`, () => open(a, begun[kind]), (now) => now?.row && !now.run && now.row.status !== 'running', 180_000);
      const words = textOf(end?.messages?.findLast(({ role }) => role === 'assistant')?.content);
      check(`${name}: app says that nobody knows how it ended`, words.startsWith('Heard: ') && !isWhole(end, id), words);
      const notes = await notesOf(helpers.notes, id);
      check(`${name}: app is not started again`, notes.join() === 'one', notes.join());
      continue;
    }
    const last = await waitFor(`the end of ${id}`, () => open(a, begun[kind]), (now) => now?.row && !now.run && isWhole(now, id), 180_000);
    check(`${name}: ${kind} has the whole answer`, isWhole(last, id) && last.row.status === 'completed',
      isWhole(last, id) ? last.row.status : `${last?.row?.status} ${last?.messages?.slice(-3).map(({ role, content }) => `${role}: ${textOf(content).slice(0, 160)}`).join(' | ')}`);
    const notes = await notesOf(helpers.notes, id);
    check(`${name}: ${kind} did every step exactly once`, notes.join() === (kind === 'steps' ? 'one,two,last' : 'one,two'), notes.join());
  }
  await pause(1_500);
  await watching.stop();
  for (const kind of KINDS.filter((one) => one !== 'app' || !name.startsWith('B '))) {
    const said = watching.seen[kind];
    check(`${name}: ${kind} never said that it was finished before`, said.every((word) => !word.startsWith('completed') || word.endsWith('whole')), said.join(' > '));
  }
  await appendFile(path.join(proof.dir, 'seen.txt'), `${name}\n${KINDS.map((kind) => `  ${kind}: ${watching.seen[kind].join(' > ')}`).join('\n')}\n`);
  return watching.seen;
}

/** The last round: B is gone and does not come back. */
async function goneForGood(number, { a, b, helpers, places, ai }) {
  const name = 'B gone for good';
  console.log(`\n== ${name}`);
  ai.hold();
  const begun = await begin(a, number, places);
  await waitFor('B to work for all of them', () => atWork({ ai, helpers }, number), ({ length }) => length === KINDS.length, 120_000);
  await endInstance(b);
  const waiting = await waitFor('A to say that B is away', () => Promise.all(['chat', 'steps', 'automation', 'ask', 'app'].map((kind) => open(a, begun[kind]))),
    (all) => all.every((now) => now?.run?.waitsFor === 'machine' && now.run.app === B_NAME), 60_000);
  check(`${name}: A says which machine is away`, waiting.every((now) => now?.run?.app === B_NAME), waiting.map((now) => `${now?.row?.status} ${now?.run?.waitsFor}`).join(', '));
  const { run } = await open(a, begun.steps);
  await send(a, `/v1/chat/conversations/${begun.steps}/stop`, { run: run.id, messages: [] });
  const stopped = await waitFor('the end after Stop', () => open(a, begun.steps), (now) => now && !now.run, 30_000);
  check(`${name}: Stop ends the wait at once`, stopped && !stopped.run, stopped?.row?.status);
  await call(a.port, `/api/fleet/links/${places.machineId}`, { method: 'DELETE', headers: OWNER_WRITE, body: '{}' });
  const ended = await waitFor('the end once B is no longer linked', () => open(a, begun.chat), (now) => now && !now.run, 90_000);
  check(`${name}: once B is taken out, the chat says so and offers to go on`, ended?.row?.status === 'error' && ended.matters?.length === 1,
    `${ended?.row?.status} ${JSON.stringify(ended?.matters?.[0]?.options ?? {}).slice(0, 300)}`);
  check(`${name}: nothing counts as finished`, ended?.row?.status !== 'completed' && !isWhole(ended, `chat-${number}`));
}

async function main() {
  console.log(`Fleet check with a line that goes out (${mode} mode), proof in ${proof.dir}`);
  const folder = await mkdtemp(path.join(os.tmpdir(), 'flujo-fleet-line-'));
  const helpers = { notes: path.join(folder, 'notes.txt'), app: path.join(folder, 'notes.mjs'), goOn: path.join(folder, 'go-on') };
  const ai = new StandIn(helpers.goOn);
  const instances = [];
  let line;
  try {
    await writeFile(helpers.notes, '');
    await writeFile(helpers.app, NOTES_APP);
    helpers.stub = await startStubModel({ plan: ai.plan });
    const sealSecret = newSealSecret();
    let portOfB;
    line = await layLine(() => portOfB);
    const start = async (name, address) => {
      const instance = await startInstance(name, { mode, proofDir: proof.dir, sealSecret, extraEnv: (port) => ({ FLUJO_FLEET_PUBLIC_URL: address ?? `http://127.0.0.1:${port}` }) });
      instances.push(instance);
      return instance;
    };
    stopOnSignal(instances);
    const [a, b] = await Promise.all([start('a'), start('b', `http://127.0.0.1:${line.port}`)]);
    portOfB = b.port;
    await Promise.all([waitReady(a, readyMs), waitReady(b, readyMs)]);
    const places = await furnish(a, b, helpers);
    const world = { a, b, helpers, places, ai };
    const restart = async (instance, seconds, meanwhile = () => undefined) => {
      await endInstance(instance);
      meanwhile();
      await pause(seconds * 1_000);
      await instance.launch();
      await waitReady(instance, readyMs);
    };
    const outFor = (seconds, break_) => async () => {
      break_();
      await pause(seconds * 500);
      ai.letGo();
      await pause(seconds * 500);
      line.mend();
    };
    const rounds = {
      '60 s': outFor(60, () => line.cut()),
      '200 s': outFor(200, () => line.cut()),
      'silent 60 s': outFor(60, () => line.silence()),
      'silent 200 s': outFor(200, () => line.silence()),
      'B 5 s': () => restart(b, 5),
      'B 15 s': () => restart(b, 15),
      'B 120 s': () => restart(b, 120),
      'A 15 s': () => restart(a, 15, () => ai.letGo()),
      'A 15 s after three minutes': async () => {
        await waitFor('the AI to hear that fleet_ask still runs', async () => ai.told.length, Boolean, 240_000);
        await restart(a, 15, () => ai.letGo());
      },
    };
    let number = 0;
    for (const [name, fault] of Object.entries(rounds)) {
      number += 1;
      if (chosen.length > 0 && !chosen.includes(name)) continue;
      const seen = await round(number, name, fault, world);
      if (seen && !name.startsWith('A ') && name !== 'silent 60 s') {
        const quiet = KINDS.filter((kind) => kind !== 'meeting' && !seen[kind].some((word) => word.includes(`machine ${B_NAME}`)));
        check(`${name}: every chat said meanwhile that ${B_NAME} is away`, quiet.length === 0, quiet.join(', '));
      }
    }
    if (chosen.length === 0 || chosen.includes('gone')) await goneForGood(number + 1, world);
  } catch (error) {
    check('the check ran to the end', false, error instanceof Error ? error.stack : String(error));
  } finally {
    ai.letGo();
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => console.log(`! could not fully stop ${instance.name}: ${oneLine(error.message)}`))));
    await line?.close();
    await helpers.stub?.close();
    await rm(folder, { recursive: true, force: true });
  }
  console.log(await settleProofFolder(proof, passed));
  process.exitCode = passed ? 0 : 1;
}

await main();
