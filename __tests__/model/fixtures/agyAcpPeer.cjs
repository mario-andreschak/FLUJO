'use strict';

/**
 * A scripted stand-in for `agy acp` (ACP v1 over stdio), built from the
 * recorded agy exchanges in ./agyAcp. Tests start it through FLUJO's
 * real launch path and describe its behaviour in the ACP_PEER_SCENARIO
 * environment variable (JSON). Every message it receives, and every answer it
 * gets to its own requests, is appended to the ACP_PEER_LOG file (JSON lines).
 *
 * A slow agy is scripted with holds, never with a fixed delay: `holds` names a
 * method and the call from which agy keeps its answer back, and `holdCommands`
 * keeps the command list back. The test lets them go by creating the file
 * `release-<name>` next to the log (see `releaseName`).
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const fixtures = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'agyAcp', name), 'utf8'));
const scenario = JSON.parse(process.env.ACP_PEER_SCENARIO_FILE ? fs.readFileSync(process.env.ACP_PEER_SCENARIO_FILE, 'utf8') : process.env.ACP_PEER_SCENARIO || '{}');
const logFile = process.env.ACP_PEER_LOG;
const initializeReply = fixtures('initialize.json').reply.result;
const sessionReply = fixtures('session-new.json').reply.result;
const flujoCommands = fixtures('session-new.json').flujoAgentCommands.params.update.availableCommands;
const defaultCommands = fixtures('session-new.json').defaultAgentCommands.params.update.availableCommands;

const LEVELS = {
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'], 'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'], 'gemini-4-argon': ['low', 'medium', 'high'],
  'gemini-3.8-flash': ['low', 'medium', 'high'], 'gemini-3.7-flash': ['low', 'medium', 'high'], 'gemini-3.6-flash': ['low', 'medium', 'high'],
  'gemini-3.1-pro': ['low', 'high'],
};
const NAMES = Object.fromEntries(sessionReply.configOptions[0].options.map(option => [option.value, option.name]));

function log(entry) {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
}
function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}
const reply = (id, result) => send({ id, result });
const fail = (id, code, message) => send({ id, error: { code, message } });
const update = (sessionId, value) => send({ method: 'session/update', params: { sessionId, update: value } });

/** The file name that lets a held answer go: `release-session-close` for `session/close`. */
const releaseName = name => `release-${name.replace(/[^a-z0-9]+/gi, '-')}`;
/** Resolve once the test has created the release file for `name`. */
function released(name) {
  const folder = path.dirname(logFile);
  const file = path.join(folder, releaseName(name));
  return new Promise(resolve => {
    let watcher;
    const check = () => {
      if (!fs.existsSync(file)) return;
      watcher?.close();
      resolve();
    };
    watcher = fs.watch(folder, check);
    check();
  });
}
const calls = new Map();
/** Hold the answer to this call of `method` when the scenario says so, until the test releases it. */
async function holdIfScripted(method) {
  const from = scenario.holds?.[method];
  const call = (calls.get(method) ?? 0) + 1;
  calls.set(method, call);
  if (from !== undefined && call >= from) await released(method);
}

/** Wake whatever waits for this session to be cancelled or steered. */
function changed(session) {
  for (const waiter of session.waiters.splice(0)) waiter();
}
const until = (session, reached) => new Promise(resolve => {
  const check = () => (reached() ? resolve() : session.waiters.push(check));
  check();
});

let authenticated = false;
let sessionsOpened = 0;
const sessions = new Map();
let nextRequest = 1;
const pending = new Map();
let promptIndex = 0;

function request(method, params) {
  const id = String(nextRequest++);
  send({ id, method, params });
  return new Promise(resolve => pending.set(id, resolve));
}

/** The thinking levels agy offers for a model; a scenario may change them per model. */
const levelsOf = model => scenario.levels?.[model] ?? LEVELS[model] ?? [];

function configOptions(session) {
  const levels = levelsOf(session.model);
  return [
    { ...sessionReply.configOptions[0], currentValue: session.model },
    ...(levels.length ? [{ ...sessionReply.configOptions[1], currentValue: session.level, options: levels.map(level => ({ value: level, name: level })) }] : []),
    { ...sessionReply.configOptions[2], currentValue: session.mode },
  ];
}

function sessionShape(session) {
  return { ...sessionReply, sessionId: session.id, modes: { ...sessionReply.modes, currentModeId: session.mode }, configOptions: configOptions(session),
    ...(scenario.models === false ? { models: undefined } : {}) };
}

/** The commands agy's own agent takes from the profile; FLUJO's agent does not. */
function profileCommands() {
  const skills = path.join(process.argv[process.argv.indexOf('--gemini-dir') + 1], 'config', 'skills');
  return fs.readdirSync(skills).map(name => ({ name, description: '' }));
}

async function announce(session) {
  if (scenario.noCommands) return;
  if (scenario.holdCommands) await released('commands');
  update(session.id, { sessionUpdate: 'available_commands_update', availableCommands: scenario.defaultAgent ? [...defaultCommands, ...profileCommands()] : flujoCommands });
}

function openSession(id, params) {
  const session = { id, model: 'gemini-3.1-pro', level: 'low', mode: scenario.mode ?? 'default', running: undefined, cancelled: false,
    waiters: [], mcpServers: params.mcpServers };
  sessions.set(id, session);
  return session;
}

async function runPrompt(id, params) {
  const session = sessions.get(params.sessionId);
  if (!session) { fail(id, -32602, `Session not found: ${params.sessionId}`); return; }
  if (!authenticated) { fail(id, -32000, 'Authentication required'); return; }
  if (session.running) {
    // A second prompt while one runs: agy ends the first early and folds the text into the running turn.
    const first = session.running;
    first.replyTo = id;
    reply(first.id, { stopReason: 'end_turn' });
    first.id = id;
    first.steered = true;
    changed(session);
    return;
  }
  const script = (scenario.prompts ?? [])[promptIndex++] ?? { steps: [{ text: 'Hello' }] };
  const running = { id, steered: false };
  session.running = running;
  session.cancelled = false;
  try {
    for (const step of script.steps ?? []) {
      if (session.cancelled) break;
      if (step.text !== undefined) update(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.text } });
      if (step.update) update(session.id, step.update);
      if (step.permission) {
        const outcome = await request('session/request_permission', { sessionId: session.id, ...step.permission });
        log({ event: 'permission-outcome', outcome });
      }
      if (step.waitForCancel) await until(session, () => session.cancelled);
      if (step.waitForSteer) await until(session, () => running.steered || session.cancelled);
      if (step.exit !== undefined) process.exit(step.exit);
      if (step.hang) await new Promise(() => {});
    }
    if (session.cancelled && !scenario.ignoreCancel) { reply(running.id, { stopReason: 'cancelled' }); return; }
    reply(running.id, script.response ?? { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 10, cachedReadTokens: 80, cachedWriteTokens: 0, thoughtTokens: 4, totalTokens: 110 } });
  } finally {
    session.running = undefined;
  }
}

async function handle(message) {
  const { id, method, params = {} } = message;
  if (method === undefined) {
    const resolve = pending.get(String(id));
    pending.delete(String(id));
    resolve?.(message.result ?? message.error);
    return;
  }
  if (method === 'session/cancel') {
    const session = sessions.get(params.sessionId);
    if (session) {
      session.cancelled = true;
      changed(session);
    }
    return;
  }
  if (id === undefined) return;
  if (scenario.silent?.includes(method)) return;
  await holdIfScripted(method);
  switch (method) {
    case 'initialize': {
      const capabilities = { ...initializeReply.agentCapabilities, ...(scenario.capabilities ?? {}) };
      reply(id, { ...initializeReply, protocolVersion: scenario.protocolVersion ?? 1, agentCapabilities: capabilities,
        agentInfo: { ...initializeReply.agentInfo, version: scenario.version ?? '1.5.22' },
        authMethods: scenario.authMethods ?? initializeReply.authMethods });
      return;
    }
    case 'authenticate':
      if (scenario.authenticate?.error) { fail(id, scenario.authenticate.error.code, scenario.authenticate.error.message); return; }
      if (scenario.authenticate?.printLink) process.stdout.write('Visit https://accounts.google.com/o/oauth2/auth?state=x to sign in\n');
      // agy waits for a sign-in in the browser and does not answer meanwhile.
      if (scenario.authenticate?.wait) return;
      authenticated = true;
      reply(id, {});
      return;
    case 'logout':
      authenticated = false;
      reply(id, {});
      return;
    case 'session/new': {
      if (!authenticated) { fail(id, -32000, 'Authentication required'); return; }
      const session = openSession(randomUUID(), params);
      if (scenario.commandsBeforeReply) void announce(session);
      if (scenario.strayDuringNew) {
        // A worker of a session nobody opened goes on with a cut turn while this one opens.
        update(scenario.strayDuringNew, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Resuming on my own.' } });
      }
      reply(id, sessionShape(session));
      if (!scenario.commandsBeforeReply) void announce(session);
      // Signed out elsewhere: from now on this agy answers "Authentication required".
      if (scenario.signedOutAfterSessions !== undefined && ++sessionsOpened >= scenario.signedOutAfterSessions) authenticated = false;
      return;
    }
    case 'session/resume': {
      if (scenario.resume === 'retry-load' || !scenario.resume) { fail(id, -32603, `Failed to read session ${params.sessionId}; retry, or load it with session/load`); return; }
      if (scenario.resume === 'not-found') { fail(id, -32002, `Session not found: ${params.sessionId}`); return; }
      const session = openSession(params.sessionId, params);
      reply(id, sessionShape(session));
      // agy goes on with the cut turn before it lists its commands.
      if (scenario.autoRunAfterResume) update(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Resuming on my own.' } });
      void announce(session);
      return;
    }
    case 'session/load': {
      if (scenario.load !== 'ok') { fail(id, -32002, `Session not found: ${params.sessionId}`); return; }
      const session = openSession(params.sessionId, params);
      update(session.id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Earlier question' } });
      update(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Earlier answer' } });
      update(session.id, { sessionUpdate: 'tool_call', toolCallId: 'replayed', title: 'Run read_file', name: 'read_file', status: 'completed' });
      reply(id, sessionShape(session));
      void announce(session);
      return;
    }
    case 'session/close':
      sessions.delete(params.sessionId);
      reply(id, {});
      return;
    case 'session/set_mode': {
      const session = sessions.get(params.sessionId);
      if (scenario.refuseMode) { fail(id, -32602, `Unknown mode: ${params.modeId}`); return; }
      session.mode = params.modeId;
      reply(id, {});
      update(session.id, { sessionUpdate: 'current_mode_update', currentModeId: params.modeId });
      return;
    }
    case 'session/set_config_option': {
      const session = sessions.get(params.sessionId);
      if (!session) { fail(id, -32602, `Session not found: ${params.sessionId}`); return; }
      if (params.configId === 'model') {
        const legacy = /^(.+)-(low|medium|high|xhigh|max)$/.exec(params.value);
        const base = LEVELS[params.value] ? params.value : legacy && LEVELS[legacy[1]] ? legacy[1] : undefined;
        if (!base) { fail(id, -32602, `Unknown model ID: ${params.value}`); return; }
        session.model = base;
        const levels = levelsOf(base);
        if (legacy && LEVELS[legacy[1]]) session.level = legacy[2];
        // agy lowers a level the new model does not have.
        else if (!levels.includes(session.level)) session.level = levels.filter(level => ['low', 'medium', 'high'].includes(level)).at(-1);
        if (scenario.silentlyLowerTo) session.level = scenario.silentlyLowerTo;
      } else if (params.configId === 'thought_level') {
        const levels = levelsOf(session.model);
        if (!levels.includes(params.value)) { fail(id, -32602, `Thinking level "${params.value}" is not offered for model "${NAMES[session.model]}"`); return; }
        session.level = params.value;
      } else { fail(id, -32602, `Unknown config option: ${params.configId}`); return; }
      reply(id, { configOptions: configOptions(session) });
      return;
    }
    case 'session/prompt':
      await runPrompt(id, params);
      return;
    default:
      fail(id, -32601, `Method not found: ${method}`);
  }
}

for (const line of scenario.noise ?? []) process.stdout.write(`${line}\n`);
for (const line of scenario.stderr ?? []) process.stderr.write(`${line}\n`);
if (scenario.oversizedLineBytes) process.stdout.write(`${'x'.repeat(scenario.oversizedLineBytes)}\n`);
if (scenario.invalidUtf8) process.stdout.write(Buffer.from([0xff, 0xfe, 0x0a]));
if (scenario.exitAtStart !== undefined) process.exit(scenario.exitAtStart);
log({ event: 'start', argv: process.argv.slice(2), pid: process.pid, cwd: process.cwd(),
  env: { GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? null, AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null } });

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    log({ event: 'received', message });
    void handle(message);
  }
});
process.stdin.on('end', () => {
  log({ event: 'stdin-end' });
  process.exit(0);
});
