'use strict';

/**
 * Stand-in program for Google's Antigravity CLI (`agy acp`), speaking ACP v1
 * over stdio and HTTP MCP client to FLUJO's per-session tool bridge.
 * Never touches real binaries, credentials, or internet endpoints.
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const argv = process.argv.slice(2);
const controlUrl = process.env.FLUJO_STANDIN_CONTROL_URL || '';
const version = process.env.FLUJO_STANDIN_AGY_VERSION || '1.5.22';

if (argv[0] === '--version') {
  process.stdout.write(`${version}\n`);
  process.exit(0);
}
if (argv[0] === 'acp' && argv.includes('--help')) {
  process.stderr.write('Usage: agy acp --gemini-dir --agent --process-per-session --disable-telemetry --log-file --login\n');
  process.exit(0);
}

const fixtures = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'model', 'fixtures', 'agyAcp', name), 'utf8'));
const initializeReply = fixtures('initialize.json').reply.result;
const sessionReply = fixtures('session-new.json').reply.result;
const flujoCommands = fixtures('session-new.json').flujoAgentCommands.params.update.availableCommands;

const geminiDirIdx = argv.indexOf('--gemini-dir');
const geminiDir = geminiDirIdx >= 0 ? argv[geminiDirIdx + 1] : '';
const conversationsDir = geminiDir ? path.join(geminiDir, 'antigravity-cli', 'conversations') : '';

const LEVELS = {
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-4-argon': ['low', 'medium', 'high'],
  'gemini-3.8-flash': ['low', 'medium', 'high'],
  'gemini-3.7-flash': ['low', 'medium', 'high'],
  'gemini-3.6-flash': ['low', 'medium', 'high'],
  'gemini-3.1-pro': ['low', 'high'],
  'gpt-oss-120b': ['low', 'medium', 'high'],
};

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}
const reply = (id, result) => send({ id, result });
const fail = (id, code, message) => send({ id, error: { code, message } });
const update = (sessionId, value) => send({ method: 'session/update', params: { sessionId, update: value } });

let nextRpcId = 1;
const pending = new Map();
function requestHost(method, params) {
  const id = String(nextRpcId++);
  send({ id, method, params });
  return new Promise(resolve => pending.set(id, resolve));
}

async function askControl(endpoint, payload, signal) {
  if (!controlUrl) return { text: 'Done.' };
  const res = await fetch(`${controlUrl}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  return res.json();
}

async function callMcpBridge(url, method, params, signal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextRpcId++, method, params }),
    signal,
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    const dataLine = text.split('\n').find(l => l.startsWith('data: '));
    return dataLine ? JSON.parse(dataLine.slice(6)) : {};
  }
}

let authenticated = false;
const sessions = new Map();

function sessionDbPath(id) {
  return conversationsDir ? path.join(conversationsDir, `${id}.db`) : '';
}

function saveSessionRecord(session) {
  const file = sessionDbPath(session.id);
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ id: session.id, history: session.history }));
}

function loadSessionRecord(id) {
  const file = sessionDbPath(id);
  if (!file || !fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function configOptions(session) {
  const levels = LEVELS[session.model] ?? ['low', 'medium', 'high'];
  return [
    { ...sessionReply.configOptions[0], currentValue: session.model },
    { ...sessionReply.configOptions[1], currentValue: session.level, options: levels.map(l => ({ value: l, name: l })) },
    { ...sessionReply.configOptions[2], currentValue: session.mode },
  ];
}

function sessionShape(session) {
  return {
    ...sessionReply,
    sessionId: session.id,
    modes: { ...sessionReply.modes, currentModeId: session.mode },
    configOptions: configOptions(session),
  };
}

async function listToolsForSession(session) {
  const bridgeUrl = session.mcpServers?.[0]?.url;
  if (!bridgeUrl) return [];
  const listed = await callMcpBridge(bridgeUrl, 'tools/list', {}).catch(() => ({}));
  session.tools = listed?.result?.tools ?? [];
  return session.tools;
}

async function openSession(id, params, resumedHistory) {
  const session = {
    id,
    model: 'gemini-3.1-pro',
    level: 'low',
    mode: 'default',
    mcpServers: params.mcpServers ?? [],
    tools: [],
    history: resumedHistory ?? [],
    resumed: Boolean(resumedHistory),
    running: undefined,
  };
  sessions.set(id, session);
  saveSessionRecord(session);
  await listToolsForSession(session);
  return session;
}

async function runPrompt(id, params) {
  const session = sessions.get(params.sessionId);
  if (!session) {
    fail(id, -32602, `Session not found: ${params.sessionId}`);
    return;
  }
  const authState = await askControl('/state', { provider: 'antigravity' }).catch(() => ({ signedIn: true }));
  if (!authenticated || authState.signedIn === false) {
    fail(id, -32000, 'Authentication required');
    return;
  }

  const promptBlocks = Array.isArray(params.prompt) ? params.prompt : [];
  const promptText = promptBlocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
  const pictures = promptBlocks.filter(b => b.type === 'image');

  if (session.running) {
    const running = session.running;
    const oldId = running.id;
    running.id = id;
    const steerEntry = {
      text: promptText,
      pictures: pictures.map(p => ({ mimeType: p.mimeType, bytes: Buffer.from(p.data || '', 'base64').length })),
    };
    running.steers.push(steerEntry);
    void askControl('/steered', { provider: 'antigravity', sessionId: session.id, steer: steerEntry }).catch(() => {});
    running.wakeSteer?.();
    reply(oldId, { stopReason: 'end_turn' });
    return;
  }

  const abort = new AbortController();
  const running = { id, abort, cancelled: false, steers: [], wakeSteer: undefined };
  session.running = running;

  try {
    const isContinuation = session.resumed || session.history.length > 0;
    session.history.push({ role: 'user', text: promptText, pictures: pictures.map(p => ({ mimeType: p.mimeType, bytes: Buffer.from(p.data || '', 'base64').length })) });
    let turnInputs = [{ text: promptText, pictures }];
    let toolFeedback = [];

    while (!running.cancelled) {
      const action = await askControl('/turn', {
        provider: 'antigravity',
        sessionId: session.id,
        resumed: isContinuation,
        model: session.model,
        effort: session.level,
        inputs: turnInputs,
        history: session.history,
        toolFeedback,
        tools: (session.tools ?? []).map(t => t.name),
      }, abort.signal).catch(err => (running.cancelled || abort.signal.aborted ? { cancelled: true } : Promise.reject(err)));

      if (running.cancelled || action.cancelled) break;
      if (action.exit !== undefined) process.exit(action.exit);
      if (action.hang) {
        await new Promise(resolve => abort.signal.addEventListener('abort', resolve, { once: true }));
        break;
      }
      if (action.httpError) {
        if (action.httpError.status === 429) {
          update(session.id, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `⚠ Error 429 RESOURCE_EXHAUSTED: ${action.httpError.message || 'Quota exhausted'}` },
          });
          reply(running.id, { stopReason: 'end_turn' });
          return;
        }
        if (action.httpError.status === 401) {
          fail(running.id, -32000, 'Authentication required');
          return;
        }
        fail(running.id, -32603, `Error ${action.httpError.status}: ${action.httpError.message || 'Upstream error'}`);
        return;
      }
      if (action.rpcError) {
        if (action.rpcError.code === -32000) authenticated = false;
        fail(running.id, action.rpcError.code, action.rpcError.message);
        return;
      }
      if (action.notice) {
        update(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: action.notice } });
        reply(running.id, { stopReason: 'end_turn' });
        return;
      }
      if (action.thought) {
        update(session.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: action.thought } });
      }
      if (action.partialText) {
        update(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: action.partialText } });
      }

      if (Array.isArray(action.toolCalls) && action.toolCalls.length > 0) {
        const bridgeUrl = session.mcpServers?.[0]?.url;
        toolFeedback = [];
        for (const call of action.toolCalls) {
          if (running.cancelled) break;
          const toolCallId = `call_${randomUUID()}`;
          const mcpName = `mcp_flujo_${call.name}`;
          update(session.id, { sessionUpdate: 'tool_call', toolCallId, name: mcpName, title: `Run ${mcpName}`, kind: 'other' });
          const perm = await requestHost('session/request_permission', {
            sessionId: session.id,
            toolCall: { toolCallId, name: mcpName, title: `Run ${mcpName}`, kind: 'other' },
            options: [
              { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
              { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
            ],
          });
          if (perm?.outcome?.optionId !== 'allow' || running.cancelled || !bridgeUrl) {
            toolFeedback.push({ name: call.name, isError: true, content: [{ type: 'text', text: 'Permission denied' }] });
            continue;
          }
          const mcpRes = await callMcpBridge(bridgeUrl, 'tools/call', { name: call.name, arguments: call.args ?? {} }, abort.signal)
            .catch(err => ({ result: { isError: true, content: [{ type: 'text', text: String(err) }] } }));
          update(session.id, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
          const resultObj = mcpRes?.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(mcpRes?.error ?? 'tool error') }] };
          toolFeedback.push({ name: call.name, ...resultObj });
          session.history.push({ role: 'tool', name: call.name, result: resultObj });
        }
        turnInputs = running.steers.splice(0);
        if (turnInputs.length) {
          for (const s of turnInputs) {
            session.history.push({ role: 'user', text: s.text, pictures: (s.pictures ?? []).map(p => ({ mimeType: p.mimeType, bytes: Buffer.from(p.data || '', 'base64').length })) });
          }
        }
        continue;
      }

      if (running.steers.length > 0) {
        if (action.text) {
          update(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: action.text } });
        }
        turnInputs = running.steers.splice(0);
        for (const s of turnInputs) {
          session.history.push({ role: 'user', text: s.text, pictures: (s.pictures ?? []).map(p => ({ mimeType: p.mimeType, bytes: Buffer.from(p.data || '', 'base64').length })) });
        }
        toolFeedback = [];
        continue;
      }

      const finalText = action.text ?? 'Done.';
      if (finalText) {
        update(session.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: finalText } });
      }
      session.history.push({ role: 'assistant', text: finalText });
      saveSessionRecord(session);
      reply(running.id, {
        stopReason: action.stopReason ?? 'end_turn',
        usage: { inputTokens: 24, outputTokens: 12, cachedReadTokens: session.resumed ? 60 : 0, cachedWriteTokens: 0, thoughtTokens: 4, totalTokens: 96 },
      });
      return;
    }

    reply(running.id, { stopReason: 'cancelled' });
  } catch (err) {
    fail(running.id, -32603, err instanceof Error ? err.message : String(err));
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
    if (session?.running) {
      session.running.cancelled = true;
      session.running.abort.abort();
    }
    return;
  }
  if (id === undefined) return;

  switch (method) {
    case 'initialize': {
      const state = await askControl('/state', { provider: 'antigravity' }).catch(() => ({}));
      if (state.exitAtInit !== undefined) process.exit(state.exitAtInit);
      reply(id, {
        ...initializeReply,
        protocolVersion: 1,
        agentInfo: { ...initializeReply.agentInfo, version: state.agyVersion || version },
      });
      return;
    }
    case 'authenticate': {
      const state = await askControl('/state', { provider: 'antigravity' }).catch(() => ({ signedIn: true }));
      if (state.signedIn === false) {
        fail(id, -32000, 'Authentication required');
        return;
      }
      authenticated = true;
      reply(id, {});
      return;
    }
    case 'logout':
      authenticated = false;
      reply(id, {});
      return;
    case 'session/new': {
      const state = await askControl('/state', { provider: 'antigravity' }).catch(() => ({ signedIn: true }));
      if (!authenticated || state.signedIn === false) {
        fail(id, -32000, 'Authentication required');
        return;
      }
      const session = await openSession(randomUUID(), params);
      reply(id, sessionShape(session));
      update(session.id, { sessionUpdate: 'available_commands_update', availableCommands: flujoCommands });
      return;
    }
    case 'session/resume': {
      const saved = loadSessionRecord(params.sessionId);
      if (!saved) {
        fail(id, -32002, `Session not found: ${params.sessionId}`);
        return;
      }
      const session = await openSession(params.sessionId, params, saved.history);
      reply(id, sessionShape(session));
      update(session.id, { sessionUpdate: 'available_commands_update', availableCommands: flujoCommands });
      return;
    }
    case 'session/load': {
      const saved = loadSessionRecord(params.sessionId);
      if (!saved) {
        fail(id, -32002, `Session not found: ${params.sessionId}`);
        return;
      }
      const session = await openSession(params.sessionId, params, saved.history);
      reply(id, sessionShape(session));
      update(session.id, { sessionUpdate: 'available_commands_update', availableCommands: flujoCommands });
      return;
    }
    case 'session/close':
      sessions.delete(params.sessionId);
      reply(id, {});
      return;
    case 'session/set_mode': {
      const session = sessions.get(params.sessionId);
      if (session) session.mode = params.modeId;
      reply(id, {});
      if (session) update(session.id, { sessionUpdate: 'current_mode_update', currentModeId: session.mode });
      return;
    }
    case 'session/set_config_option': {
      const session = sessions.get(params.sessionId);
      if (!session) {
        fail(id, -32602, `Session not found: ${params.sessionId}`);
        return;
      }
      if (params.configId === 'model') {
        const legacy = /^(.+)-(low|medium|high|xhigh|max)$/.exec(params.value);
        const base = LEVELS[params.value] ? params.value : legacy && LEVELS[legacy[1]] ? legacy[1] : params.value;
        session.model = base;
        if (legacy && LEVELS[legacy[1]]) session.level = legacy[2];
      } else if (params.configId === 'thought_level') {
        session.level = params.value;
      }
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
    void handle(message);
  }
});
process.stdin.on('end', () => process.exit(0));
