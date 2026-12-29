'use strict';

/**
 * Stand-in program for OpenAI's Codex CLI (`codex --version` and `codex ... app-server`),
 * speaking Codex's stdio JSON-RPC protocol and HTTP MCP client to FLUJO's tool bridge.
 * Persists threads inside CODEX_HOME so thread/resume and thread/fork work across processes.
 * Never touches real binaries, credentials, or internet endpoints.
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const argv = process.argv.slice(2);
const controlUrl = process.env.FLUJO_STANDIN_CONTROL_URL || '';
const version = process.env.FLUJO_STANDIN_CODEX_VERSION || '0.180.0';

if (argv.includes('--version')) {
  process.stdout.write(`codex-cli ${version}\n`);
  process.exit(0);
}
if (argv.includes('--help')) {
  process.stdout.write('Usage: codex exec\n');
  process.exit(0);
}

const codexHome = process.env.CODEX_HOME || '';
const threadsFile = codexHome ? path.join(codexHome, 'standin-threads.json') : '';

function loadThreads() {
  if (!threadsFile || !fs.existsSync(threadsFile)) return {};
  try {
    return JSON.parse(fs.readFileSync(threadsFile, 'utf8'));
  } catch {
    return {};
  }
}

function saveThreads(threads) {
  if (!threadsFile) return;
  fs.mkdirSync(path.dirname(threadsFile), { recursive: true });
  fs.writeFileSync(threadsFile, JSON.stringify(threads));
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
const reply = (id, result) => send({ id, result });
const fail = (id, code, message) => send({ id, error: { code, message } });
const notify = (method, params) => send({ method, params });

let nextRpcId = 1000;
const pending = new Map();
function requestHost(method, params) {
  const id = `srv_${nextRpcId++}`;
  send({ id, method, params });
  return new Promise(resolve => pending.set(String(id), resolve));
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

function readInputItems(items) {
  const texts = [];
  const pictures = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.type === 'text' && typeof item.text === 'string') {
      texts.push(item.text);
    } else if ((item?.type === 'localImage' || item?.type === 'local_image') && typeof item.path === 'string') {
      const exists = fs.existsSync(item.path);
      const bytes = exists ? fs.readFileSync(item.path) : Buffer.alloc(0);
      pictures.push({
        path: item.path,
        exists,
        bytes: bytes.length,
        data: bytes.toString('base64'),
        ext: path.extname(item.path).replace(/^\./, ''),
      });
    }
  }
  return { text: texts.join('\n'), pictures };
}

const activeThreads = new Map();

async function executeTurn(thread, turn, initialInput, clientUserMessageId, effort, outputSchema) {
  const abort = turn.abort;
  try {
    const authPath = codexHome ? path.join(codexHome, 'auth.json') : '';
    const hasAuthFile = authPath ? fs.existsSync(authPath) : true;
    const state = await askControl('/state', { provider: 'codex' }).catch(() => ({ signedIn: true }));
    if (!hasAuthFile || state.signedIn === false) {
      notify('error', {
        threadId: thread.id,
        turnId: turn.id,
        willRetry: false,
        error: { message: 'Authentication expired', codexErrorInfo: 'unauthorized' },
      });
      notify('turn/completed', {
        threadId: thread.id,
        turn: { id: turn.id, status: 'failed', error: { message: 'Authentication expired', codexErrorInfo: 'unauthorized' } },
      });
      return;
    }

    const parsedInitial = readInputItems(initialInput);
    const bridgeUrl = thread.config?.mcp_servers?.flujo?.url;
    let bridgeTools = [];
    if (bridgeUrl) {
      const listed = await callMcpBridge(bridgeUrl, 'tools/list', {}, abort.signal).catch(() => ({}));
      bridgeTools = listed?.result?.tools ?? [];
    }

    const turnRecord = {
      id: turn.id,
      status: 'inProgress',
      error: null,
      items: [{ type: 'userMessage', clientId: clientUserMessageId }],
    };
    thread.turns.push(turnRecord);
    thread.history.push({
      role: 'user',
      text: parsedInitial.text,
      pictures: parsedInitial.pictures.map(p => ({ ext: p.ext, bytes: p.bytes, exists: p.exists })),
    });

    let turnInputs = [parsedInitial];
    let toolFeedback = [];

    while (!turn.interrupted) {
      const action = await askControl('/turn', {
        provider: 'codex',
        sessionId: thread.id,
        resumed: Boolean(thread.resumed || thread.turns.length > 1),
        forked: thread.forked,
        model: thread.model,
        effort,
        developerInstructions: thread.developerInstructions,
        outputSchema,
        inputs: turnInputs,
        history: thread.history,
        toolFeedback,
        tools: bridgeTools.map(t => t.name),
      }, abort.signal).catch(err => (turn.interrupted || abort.signal.aborted ? { cancelled: true } : Promise.reject(err)));

      if (turn.interrupted || action.cancelled) break;
      if (action.exit !== undefined) process.exit(action.exit);
      if (action.hang) {
        await new Promise(resolve => abort.signal.addEventListener('abort', resolve, { once: true }));
        break;
      }
      const effectiveCodexError = action.codexError ?? (action.httpError
        ? {
            kind: action.httpError.status === 429 ? 'usageLimitExceeded' : action.httpError.status === 401 ? 'unauthorized' : 'internalServerError',
            message: action.httpError.message || `HTTP ${action.httpError.status}`,
          }
        : null);
      if (effectiveCodexError) {
        const errObj = {
          message: effectiveCodexError.message || 'Codex error',
          codexErrorInfo: effectiveCodexError.kind || 'internalServerError',
        };
        turnRecord.status = 'failed';
        turnRecord.error = errObj;
        const all = loadThreads();
        all[thread.id] = thread.persistable();
        saveThreads(all);
        notify('error', { threadId: thread.id, turnId: turn.id, willRetry: false, error: errObj });
        notify('turn/completed', { threadId: thread.id, turn: { id: turn.id, status: 'failed', error: errObj } });
        return;
      }

      if (action.thought) {
        const rId = `reason_${randomUUID()}`;
        notify('item/started', { threadId: thread.id, turnId: turn.id, item: { id: rId, type: 'reasoning' } });
        notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { id: rId, type: 'reasoning' } });
      }

      if (action.partialText) {
        const pId = `msg_partial_${randomUUID()}`;
        notify('item/started', { threadId: thread.id, turnId: turn.id, item: { id: pId, type: 'agentMessage', text: '', phase: 'commentary' } });
        notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: pId, delta: action.partialText });
        notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { id: pId, type: 'agentMessage', text: action.partialText, phase: 'commentary' } });
        turnRecord.items.push({ id: pId, type: 'agentMessage', text: action.partialText, phase: 'commentary' });
      }

      if (action.compact) {
        const cId = `compact_${randomUUID()}`;
        notify('item/started', { threadId: thread.id, turnId: turn.id, item: { id: cId, type: 'contextCompaction' } });
        await new Promise(resolve => setImmediate(resolve));
        notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { id: cId, type: 'contextCompaction' } });
      }

      if (action.requestUserInput) {
        const userAns = await requestHost('item/tool/requestUserInput', {
          threadId: thread.id,
          turnId: turn.id,
          questions: action.requestUserInput,
        });
        toolFeedback = [{ name: 'request_user_input', content: [{ type: 'text', text: JSON.stringify(userAns) }] }];
        turnInputs = turn.steers.splice(0);
        continue;
      }

      if (Array.isArray(action.toolCalls) && action.toolCalls.length > 0) {
        toolFeedback = [];
        for (const call of action.toolCalls) {
          if (turn.interrupted) break;
          const itemId = `mcp_${randomUUID()}`;
          notify('item/started', {
            threadId: thread.id,
            turnId: turn.id,
            item: { id: itemId, type: 'mcpToolCall', server: 'flujo', tool: call.name, arguments: call.args ?? {}, status: 'inProgress' },
          });
          let resultObj = { isError: true, content: [{ type: 'text', text: 'No bridge URL' }] };
          if (bridgeUrl) {
            const mcpRes = await callMcpBridge(bridgeUrl, 'tools/call', {
              name: call.name,
              arguments: call.args ?? {},
              _meta: { callId: itemId, threadId: thread.id },
            }, abort.signal).catch(err => ({ result: { isError: true, content: [{ type: 'text', text: String(err) }] } }));
            resultObj = mcpRes?.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(mcpRes?.error ?? 'tool error') }] };
          }
          notify('item/completed', {
            threadId: thread.id,
            turnId: turn.id,
            item: { id: itemId, type: 'mcpToolCall', server: 'flujo', tool: call.name, status: resultObj.isError ? 'failed' : 'completed' },
          });
          toolFeedback.push({ name: call.name, ...resultObj });
          thread.history.push({ role: 'tool', name: call.name, result: resultObj });
        }
        turnInputs = turn.steers.splice(0);
        continue;
      }

      if (turn.steers.length > 0) {
        if (action.text) {
          const mId = `msg_${randomUUID()}`;
          notify('item/started', { threadId: thread.id, turnId: turn.id, item: { id: mId, type: 'agentMessage', text: '', phase: 'commentary' } });
          notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: mId, delta: action.text });
          notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { id: mId, type: 'agentMessage', text: action.text, phase: 'commentary' } });
          turnRecord.items.push({ id: mId, type: 'agentMessage', text: action.text, phase: 'commentary' });
        }
        turnInputs = turn.steers.splice(0);
        toolFeedback = [];
        continue;
      }

      const finalText = outputSchema && !action.rawText
        ? JSON.stringify({ answer: action.text ?? 'Done.' })
        : (action.text ?? 'Done.');
      const msgId = `msg_${randomUUID()}`;
      notify('item/started', { threadId: thread.id, turnId: turn.id, item: { id: msgId, type: 'agentMessage', text: '', phase: 'final_answer' } });
      if (finalText) {
        notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: msgId, delta: finalText });
      }
      notify('item/completed', { threadId: thread.id, turnId: turn.id, item: { id: msgId, type: 'agentMessage', text: finalText, phase: 'final_answer' } });

      turnRecord.items.push({ id: msgId, type: 'agentMessage', text: finalText, phase: 'final_answer' });
      turnRecord.status = 'completed';
      thread.history.push({ role: 'assistant', text: finalText });
      thread.totalInputTokens += 24;
      thread.totalOutputTokens += 12;

      const all = loadThreads();
      all[thread.id] = thread.persistable();
      saveThreads(all);

      notify('thread/tokenUsage/updated', {
        threadId: thread.id,
        turnId: turn.id,
        tokenUsage: {
          total: {
            inputTokens: thread.totalInputTokens,
            outputTokens: thread.totalOutputTokens,
            cachedInputTokens: thread.resumed ? 12 : 0,
            reasoningOutputTokens: 4,
          },
          last: { inputTokens: 24, outputTokens: 12 },
          modelContextWindow: 200000,
        },
      });
      notify('turn/completed', { threadId: thread.id, turn: { id: turn.id, status: 'completed' } });
      return;
    }

    turnRecord.status = 'interrupted';
    const all = loadThreads();
    all[thread.id] = thread.persistable();
    saveThreads(all);
    notify('turn/completed', { threadId: thread.id, turn: { id: turn.id, status: 'interrupted' } });
  } finally {
    if (thread.activeTurn === turn) thread.activeTurn = undefined;
  }
}

function makeThreadState(base) {
  const obj = {
    id: base.id,
    sessionId: base.sessionId || base.id,
    forkedFromId: base.forkedFromId,
    model: base.model || 'gpt-5.4-codex',
    cwd: base.cwd || process.cwd(),
    config: base.config || {},
    developerInstructions: base.developerInstructions || '',
    turns: base.turns || [],
    history: base.history || [],
    totalInputTokens: base.totalInputTokens || 0,
    totalOutputTokens: base.totalOutputTokens || 0,
    resumed: Boolean(base.resumed),
    forked: Boolean(base.forked),
    activeTurn: undefined,
    persistable() {
      return {
        id: obj.id,
        sessionId: obj.sessionId,
        forkedFromId: obj.forkedFromId,
        model: obj.model,
        cwd: obj.cwd,
        turns: obj.turns,
        history: obj.history,
        totalInputTokens: obj.totalInputTokens,
        totalOutputTokens: obj.totalOutputTokens,
      };
    },
  };
  return obj;
}

async function handle(message) {
  const { id, method, params = {} } = message;
  if (method === undefined) {
    const resolve = pending.get(String(id));
    pending.delete(String(id));
    resolve?.(message.result ?? message.error);
    return;
  }
  if (id === undefined) return;

  switch (method) {
    case 'initialize': {
      const state = await askControl('/state', { provider: 'codex' }).catch(() => ({}));
      if (state.exitAtInit !== undefined) process.exit(state.exitAtInit);
      const reportedVersion = state.codexVersion || version;
      reply(id, { userAgent: `codex_app_server/${reportedVersion}` });
      return;
    }
    case 'model/list':
      reply(id, {
        data: [
          { id: 'gpt-5.4-codex', displayName: 'GPT-5.4 Codex', description: 'Everyday coding model', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
        ],
        nextCursor: null,
      });
      return;
    case 'account/rateLimits/read':
      reply(id, { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1893456000 } } });
      return;
    case 'thread/start': {
      const threadId = `thr_${randomUUID()}`;
      const thread = makeThreadState({
        id: threadId,
        sessionId: threadId,
        model: params.model,
        cwd: params.cwd,
        config: params.config,
        developerInstructions: params.developerInstructions,
      });
      activeThreads.set(threadId, thread);
      const all = loadThreads();
      all[threadId] = thread.persistable();
      saveThreads(all);
      reply(id, {
        thread: { id: threadId, sessionId: threadId },
        model: params.model,
        cwd: params.cwd,
        approvalPolicy: 'never',
        sandbox: { type: 'readOnly' },
      });
      return;
    }
    case 'thread/resume': {
      const all = loadThreads();
      const saved = all[params.threadId];
      if (!saved) {
        fail(id, -32002, `Thread not found: ${params.threadId}`);
        return;
      }
      const thread = makeThreadState({
        ...saved,
        model: params.model || saved.model,
        cwd: params.cwd || saved.cwd,
        config: params.config,
        developerInstructions: params.developerInstructions,
        resumed: true,
      });
      activeThreads.set(thread.id, thread);
      reply(id, {
        thread: { id: thread.id, sessionId: thread.sessionId },
        model: thread.model,
      });
      return;
    }
    case 'thread/fork': {
      const all = loadThreads();
      const parent = all[params.threadId];
      if (!parent) {
        fail(id, -32002, `Parent thread not found: ${params.threadId}`);
        return;
      }
      const boundaryIdx = (parent.turns || []).findIndex(t => t.id === params.lastTurnId);
      if (boundaryIdx < 0) {
        fail(id, -32602, `Turn not found: ${params.lastTurnId}`);
        return;
      }
      const newId = `thr_fork_${randomUUID()}`;
      const keptTurns = parent.turns.slice(0, boundaryIdx + 1);
      const thread = makeThreadState({
        id: newId,
        sessionId: parent.sessionId || parent.id,
        forkedFromId: parent.id,
        model: params.model || parent.model,
        cwd: params.cwd || parent.cwd,
        config: params.config,
        developerInstructions: params.developerInstructions,
        turns: keptTurns,
        history: (parent.history || []).slice(),
        totalInputTokens: parent.totalInputTokens || 0,
        totalOutputTokens: parent.totalOutputTokens || 0,
        forked: true,
      });
      activeThreads.set(newId, thread);
      all[newId] = thread.persistable();
      saveThreads(all);
      reply(id, {
        thread: { id: newId, sessionId: thread.sessionId, forkedFromId: parent.id },
        model: thread.model,
        cwd: thread.cwd,
        approvalPolicy: 'never',
        sandbox: { type: 'readOnly' },
      });
      return;
    }
    case 'thread/turns/list': {
      const thread = activeThreads.get(params.threadId) || loadThreads()[params.threadId];
      const turns = thread?.turns ?? [];
      const limit = Number(params.limit ?? 4);
      const data = turns.slice(-limit).reverse();
      reply(id, { data, nextCursor: null, backwardsCursor: null });
      return;
    }
    case 'turn/start': {
      const thread = activeThreads.get(params.threadId);
      if (!thread) {
        fail(id, -32602, `Thread not open: ${params.threadId}`);
        return;
      }
      const turnId = `turn_${randomUUID()}`;
      const turn = { id: turnId, abort: new AbortController(), interrupted: false, steers: [] };
      thread.activeTurn = turn;
      reply(id, { turn: { id: turnId, status: 'inProgress' } });
      void executeTurn(thread, turn, params.input, params.clientUserMessageId, params.effort, params.outputSchema);
      return;
    }
    case 'turn/steer': {
      const thread = activeThreads.get(params.threadId);
      const turn = thread?.activeTurn;
      if (!thread || !turn || turn.id !== params.expectedTurnId || turn.interrupted) {
        fail(id, -32600, 'No matching active turn to steer');
        return;
      }
      const parsed = readInputItems(params.input);
      turn.steers.push(parsed);
      void askControl('/steered', { provider: 'codex', sessionId: thread.id, steer: parsed }).catch(() => {});
      const turnRecord = thread.turns.find(t => t.id === turn.id);
      if (turnRecord && params.clientUserMessageId) {
        turnRecord.items.push({ type: 'userMessage', clientId: params.clientUserMessageId });
      }
      thread.history.push({
        role: 'user',
        text: parsed.text,
        pictures: parsed.pictures.map(p => ({ ext: p.ext, bytes: p.bytes, exists: p.exists })),
      });
      reply(id, { turnId: turn.id });
      if (params.clientUserMessageId) {
        const uId = `user_${randomUUID()}`;
        notify('item/started', {
          threadId: thread.id,
          turnId: turn.id,
          item: { id: uId, type: 'userMessage', clientId: params.clientUserMessageId },
        });
        notify('item/completed', {
          threadId: thread.id,
          turnId: turn.id,
          item: { id: uId, type: 'userMessage', clientId: params.clientUserMessageId },
        });
      }
      return;
    }
    case 'turn/interrupt': {
      const thread = activeThreads.get(params.threadId);
      const turn = thread?.activeTurn;
      if (turn && (!params.turnId || turn.id === params.turnId)) {
        turn.interrupted = true;
        turn.abort.abort();
      }
      reply(id, {});
      return;
    }
    case 'thread/compact/start': {
      const cTurnId = `compact_turn_${randomUUID()}`;
      const cItemId = `compact_item_${randomUUID()}`;
      reply(id, {});
      notify('item/started', { threadId: params.threadId, turnId: cTurnId, item: { id: cItemId, type: 'contextCompaction' } });
      notify('item/completed', { threadId: params.threadId, turnId: cTurnId, item: { id: cItemId, type: 'contextCompaction' } });
      notify('turn/completed', { threadId: params.threadId, turn: { id: cTurnId, status: 'completed' } });
      return;
    }
    default:
      reply(id, {});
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
