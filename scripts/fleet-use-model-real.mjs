#!/usr/bin/env node
// Real check of Fleet models (#1954): a model of another machine, used here with "Use here", runs on that machine
// as its agent with that machine's tools and the tools this chat offers, over the Responses API. Starts two throwaway
// FLUJOs from this checkout's production build. B gets a real Claude Haiku model and a real Codex model (seeded still
// encrypted from a FLUJO data folder of this computer; Codex uses this computer's ChatGPT login) and a filesystem tool
// server that may read only a folder with marker B. A's filesystem tool server may read only a folder with marker A.
// Every call from A to B goes through a small recording relay, so the check sees which endpoints B was asked.
// Checks:
// - the model card Test (the tool round trip) passes on A for both models;
// - a Quick Chat on A reads marker B with B's tool, A shows B's tool steps "<server> · machine B" and the tokens B
//   used, B keeps the conversation and a second turn continues it, and B was asked over /v1/responses only;
// - a Quick Chat on A with A's filesystem tool server reads marker A: the model on B calls A's tool, it runs on A;
// - with "Require tool approvals" on, B's tool step asks in A's chat, and the run goes on once A approves;
// - Stop on A while B's run waits for A stops the run on B, as does Stop while B's run calls its tools;
// - a machine C started from a published FLUJO older than FLEET_CALLER_TOOLS_SINCE fails the card Test saying it
//   needs an update for tools, instead of answering without them (--older-version, --skip-older).
// Screenshots of A's model list and chats (one with a tool step opened) go to the proof folder. A Codex login
// refreshed during the check is copied back to ~/.codex/auth.json. All FLUJOs, their data folders, the installed
// older FLUJO and the marker folders are removed at the end.
//
//   node scripts/fleet-use-model-real.mjs --seed-from <FLUJO data folder> --claude <model id> --codex <model id>
//        [--proof-dir <folder>] [--data-parent <folder>] [--mode start|dev] [--ready-minutes 15] [--answer-minutes 10]
//        [--older-version 3.51.1] [--skip-older]
//
// --mode start (the default) needs a production build of this checkout first (node scripts/run-next-build.mjs).
// The Claude entry is renamed claude-haiku-5-5 here: this check never runs another Claude model.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { OWNER_WRITE, call, newSealSecret, pause, startInstance, stopInstance, waitReady } from './fleet-instances.mjs';
import { closeSharingNoticeWhenShown, gotoWithRetry, loadChromium, settle } from './flujo-drive.mjs';
import { seedCredentials } from './harness-eval/run.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'start');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const seedFrom = option('seed-from');
const claudeId = option('claude');
const codexId = option('codex');
if (!seedFrom || !claudeId || !codexId) {
  console.log('Usage: node scripts/fleet-use-model-real.mjs --seed-from <FLUJO data folder> --claude <model id> --codex <model id> [--proof-dir <folder>]');
  process.exit(2);
}
const proofDir = option('proof-dir', '')
  ? path.resolve(option('proof-dir', ''))
  : await mkdtemp(path.join(os.tmpdir(), 'flujo-fleet-use-model-'));
const dataParent = path.resolve(option('data-parent', os.tmpdir()));
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const answerMs = Number(option('answer-minutes', '10')) * 60_000;
const olderVersion = option('older-version', '3.51.1');
const skipOlder = process.argv.includes('--skip-older');
const onlyOlder = process.argv.includes('--only-older');
const WORKSPACE = 'default-workspace';
const B_NAME = 'machine B';
const C_NAME = 'machine C';
const CLAUDE_NAME = 'claude-haiku-5-5';
const CLAUDE_DISPLAY = 'Claude Haiku 5.5';
const CODEX_DISPLAY = 'Codex on B';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

const post = (instance, pathname, body, { owner = false, timeoutMs } = {}) => call(instance.port, pathname, {
  method: 'POST', headers: owner ? OWNER_WRITE : { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(timeoutMs ? { timeoutMs } : {}),
});
const listOf = (answer) => (Array.isArray(answer.json) ? answer.json : answer.json?.models ?? []);
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : '');

// ---------- Codex login of this computer ----------

const hostCodexAuth = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json');
const instanceCodexAuth = (dataDir) => path.join(dataDir, 'workspaces', WORKSPACE, 'db', 'codex-runtime', 'auth.json');

async function lastRefresh(file) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8')).last_refresh;
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Codex refreshes its login while it works: a newer login on B goes back to this computer, never an older one. */
async function keepNewestCodexLogin(b) {
  const host = await lastRefresh(hostCodexAuth());
  const onB = await lastRefresh(instanceCodexAuth(b.dataDir));
  const copiedBack = Boolean(onB && (!host || Date.parse(onB) > Date.parse(host)));
  if (copiedBack) await copyFile(instanceCodexAuth(b.dataDir), hostCodexAuth());
  console.log(copiedBack
    ? `Codex refreshed its login during the check (${host} -> ${onB}); copied it back to ${hostCodexAuth()}`
    : `The Codex login of this computer is unchanged (${host ?? 'none'}; B: ${onB ?? 'none'})`);
  return { host, onB, copiedBack };
}

// ---------- data folders ----------

async function seedModels(dataDir, credentials) {
  await seedCredentials(path.resolve(seedFrom), credentials, dataDir);
  const modelsFile = path.join(dataDir, 'workspaces', WORKSPACE, 'db', 'models.json');
  const models = JSON.parse(await readFile(modelsFile, 'utf8'));
  for (const model of models) {
    if (model.id === claudeId) Object.assign(model, { name: CLAUDE_NAME, displayName: CLAUDE_DISPLAY, reasoningEffort: 'low' });
    if (model.id === codexId) model.displayName = CODEX_DISPLAY;
  }
  await writeFile(modelsFile, JSON.stringify(models, null, 2));
  console.log(`seeded ${dataDir} with ${models.map((model) => `${model.displayName} [${model.provider}]`).join(', ')} (keys still encrypted)`);
}

const seedB = (dataDir) => seedModels(dataDir, new Map([['anthropic', claudeId], ['codex', codexId]]));
const seedC = (dataDir) => seedModels(dataDir, new Map([['anthropic', claudeId]]));

async function skipFirstRun(instance) {
  await post(instance, '/api/storage', { key: 'speech_settings', value: { onboarding: { completed: true }, telemetry: { enabled: false } } }).catch(() => undefined);
}

// ---------- the relay that records what B is asked ----------

/**
 * Passes every request on to `target.port` unchanged (fleet calls are signed without the host) and keeps what it asked
 * for: the path, and for a fleet call (one JSON envelope posted to the fleet protocol) the method and path inside it.
 */
async function startRecordingRelay() {
  const relay = { target: { port: 0 }, asked: [] };
  relay.server = http.createServer((request, response) => {
    relay.asked.push(`${request.method} ${request.url}`);
    const chunks = [];
    request.on('data', (chunk) => { if (chunks.length < 64) chunks.push(chunk); });
    request.on('end', () => {
      try {
        const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof envelope?.path === 'string') relay.asked.push(`${envelope.method} ${envelope.path} (fleet call)`);
      } catch { /* not a fleet call */ }
    });
    const onward = http.request({ host: '127.0.0.1', port: relay.target.port, path: request.url, method: request.method, headers: request.headers }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    onward.on('error', (error) => {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
      response.end(error.message);
    });
    response.on('close', () => onward.destroy());
    request.pipe(onward);
  });
  await new Promise((resolve) => { relay.server.listen(0, '127.0.0.1', resolve); });
  relay.url = `http://127.0.0.1:${relay.server.address().port}`;
  return relay;
}

// ---------- the check ----------

async function waitFor(read, done, timeoutMs) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await read().catch((error) => ({ error: error.message }));
    if (done(last)) return last;
    await pause(2_000);
  }
  return last;
}

async function link(a, other, card, name) {
  const invite = await post(other, '/api/fleet/invites', {}, { owner: true });
  if (!check(`${name} creates an invite`, invite.status === 201 && invite.json?.inviteLink, `${invite.status}`)) return false;
  const linked = await post(a, '/api/fleet/links', { invite: invite.json.inviteLink, name }, { owner: true });
  return check(`A links ${name}`, linked.status === 201 && linked.json?.link?.machineId === card.machineId, `${linked.status} ${linked.text.slice(0, 160)}`);
}

async function makeUsableOnA(a, machineId, modelId, label, machineName = B_NAME) {
  for (let attempt = 1; ; attempt += 1) {
    const used = await post(a, `/api/fleet/machines/${machineId}/use`, { kind: 'model', id: modelId }, { owner: true });
    if (used.status === 201 || attempt === 3) {
      check(`A uses ${machineName}'s ${label} model with "Use here"`, used.status === 201 && used.json?.localId, `${used.status} ${used.json?.name ?? used.text.slice(0, 160)}`);
      return used.status === 201 ? used.json : undefined;
    }
    await pause(5_000);
  }
}

/** The model card's Test on A: a connection check and the FLUJO tool round trip. */
async function cardTest(a, used, shown) {
  const tested = await post(a, '/api/model/test', { modelId: used.localId }, { timeoutMs: answerMs });
  const tool = tested.json?.tool;
  return { tested, tool, detail: `${tested.status}: ${tool?.ok ? tool.content : tool?.error?.message ?? tested.json?.diagnosis ?? tested.text.slice(0, 200)}`, shown };
}

/** A Quick Chat on A with the model, as the chat page starts one; `servers` adds A's tool servers. */
async function startQuickChat(a, localId, servers) {
  const conversationId = randomUUID();
  const built = await post(a, '/api/flow/quick-chat', { conversationId, modelId: localId, ...(servers ? { servers } : {}) });
  if (built.status !== 200) return { problem: `${built.status} ${built.text.slice(0, 200)}` };
  const now = Date.now();
  const created = await post(a, '/v1/chat/conversations', {
    id: conversationId, title: 'Quick Chat', flowId: built.json.flow.id, flowSnapshot: built.json.flow, createdAt: now, updatedAt: now,
  });
  if (created.status >= 300) return { problem: `${created.status} ${created.text.slice(0, 200)}` };
  return { conversationId };
}

async function ask(a, conversationId, question, { requireApproval = false } = {}) {
  const message = { role: 'user', content: question, id: randomUUID(), timestamp: Date.now() };
  const started = Date.now();
  const answer = await post(a, '/v1/chat/completions', {
    model: 'flow-Quick Chat', messages: [message], stream: false,
    metadata: { flujo: 'true', conversationId, compactToolPayloads: 'true', appendMessages: 'true', requireApproval: requireApproval ? 'true' : 'false' },
  }, { timeoutMs: answerMs });
  return {
    status: answer.status, text: textOf(answer.json?.choices?.[0]?.message?.content), raw: answer.text,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

async function conversation(instance, conversationId) {
  const answer = await call(instance.port, `/v1/chat/conversations/${encodeURIComponent(conversationId)}`);
  return answer.status === 200 ? answer.json : undefined;
}

/** The tool names of each model request B kept for a conversation, oldest first. */
async function toolsSentToTheModel(b, conversationId) {
  const folder = path.join(b.dataDir, 'workspaces', 'default-workspace', 'db', 'model-turns', conversationId);
  const files = (await readdir(folder).catch(() => [])).filter((file) => file.endsWith('.json.gz'));
  const requests = await Promise.all(files.map(async (file) => {
    const archived = JSON.parse(gunzipSync(await readFile(path.join(folder, file))).toString('utf8'));
    const request = archived.sdkRequest ?? {};
    const names = (request.tools ?? request.params?.tools ?? request.body?.tools ?? []).map((tool) => tool.name ?? tool.function?.name);
    return { file, at: archived.entry?.timestamp, names, repeated: names.filter((name, index) => names.indexOf(name) !== index) };
  }));
  return requests.toSorted((left, right) => (left.at ?? 0) - (right.at ?? 0));
}

/** B's conversations, newest first. */
async function conversationsOn(instance) {
  const listed = await call(instance.port, '/v1/chat/conversations');
  return (Array.isArray(listed.json) ? listed.json : []).toSorted((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
}

/** A failed answer names no conversation on B, so keep B's newest ones beside A's to show what ran there. */
async function keepFailedChat(b, label, messagesA) {
  const newest = (await conversationsOn(b)).slice(0, 2);
  const onB = await Promise.all(newest.map(async (item) => ({
    id: item.id,
    messages: (await conversation(b, item.id))?.messages,
    toolsSentToTheModel: await toolsSentToTheModel(b, item.id),
  })));
  await writeFile(path.join(proofDir, `${label.toLowerCase()}-failed-conversations.json`), `${JSON.stringify({ onA: messagesA, onB }, null, 2)}\n`);
}

const fleetRunOf = (messages) => [...(messages ?? [])].reverse().find((message) => message.role === 'assistant' && message.fleetRun)?.fleetRun;
const ranOnB = (destination) => destination?.machine === B_NAME && (destination.serverName === B_NAME || destination.serverName.endsWith(`· ${B_NAME}`));

async function chatWithModel(a, b, idB, used, label, marker, markerFile) {
  const shown = `${label} (${used.name})`;
  const chat = await startQuickChat(a, used.localId);
  if (!check(`A starts a Quick Chat with ${shown}`, chat.conversationId, chat.problem ?? chat.conversationId)) return undefined;
  const question = `Use your filesystem tools to read the file ${markerFile} and tell me the code written in it. Answer with the code only.`;
  const first = await ask(a, chat.conversationId, question);
  check(`${shown} answers with the marker only B's tool can read`, first.status === 200 && first.text.includes(marker),
    `${first.status} after ${first.seconds} s: ${first.text.slice(0, 160) || first.raw.slice(0, 200)}`);

  const onA = await conversation(a, chat.conversationId);
  const messagesA = onA?.messages ?? [];
  const answerA = [...messagesA].reverse().find((message) => message.role === 'assistant' && message.fleetRun);
  const bConversation = answerA?.fleetRun?.conversationId;
  check(`A's answer says which machine ran it and its conversation there`, answerA?.fleetRun?.machineId === idB && bConversation && !answerA.fleetRun.notice,
    JSON.stringify(answerA?.fleetRun ?? null));
  // The model there may also call a tool of A's chat (A's own read_resource, for one): that step ran here and shows as A's.
  const stepsA = messagesA.filter((message) => message.role === 'assistant' && message.tool_calls?.length);
  const stepsOnB = stepsA.filter((message) => Object.values(message.mcpToolCalls ?? {}).some((destination) => destination?.machine));
  const destinations = stepsOnB.flatMap((message) => message.tool_calls.map((toolCall) => message.mcpToolCalls?.[toolCall.id]));
  check(`A shows B's tool steps in the chat, named "<server> · ${B_NAME}"`, stepsOnB.length > 0 && destinations.every(ranOnB)
    && messagesA.some((message) => message.role === 'tool' && textOf(message.content).includes(marker)),
    `${stepsOnB.length} tool steps on B: ${[...new Set(destinations.map((destination) => destination?.serverName))].join(', ')}`
      + `; ${stepsA.length - stepsOnB.length} of A's own`);
  const usage = messagesA.filter((message) => message.role === 'assistant' && message.usage).map((message) => message.usage);
  const tokens = usage.reduce((sum, item) => sum + (item.totalTokens ?? 0), 0);
  check(`A records the tokens B used for ${shown}`, tokens > 0, `${tokens} tokens over ${usage.length} answer(s)`);

  if (!bConversation) {
    await keepFailedChat(b, label, messagesA);
    return { conversationId: chat.conversationId };
  }
  const onB = await conversation(b, bConversation);
  const messagesB = onB?.messages ?? [];
  const toolCallsB = messagesB.filter((message) => message.role === 'assistant' && message.tool_calls?.length);
  check(`B keeps the conversation with its tool call and the marker`, toolCallsB.length > 0 && messagesB.some((message) => message.role === 'tool' && textOf(message.content).includes(marker)),
    `${messagesB.length} messages, tools: ${toolCallsB.flatMap((message) => message.tool_calls.map((toolCall) => toolCall.function?.name)).join(', ')}`);

  const second = await ask(a, chat.conversationId, 'Which file did you read for that, and what was the code? One short line.');
  const againA = await conversation(a, chat.conversationId);
  const secondRun = fleetRunOf(againA?.messages);
  check(`a second turn with ${shown} answers`, second.status === 200 && second.text.includes(marker),
    `${second.status} after ${second.seconds} s: ${second.text.slice(0, 160) || second.raw.slice(0, 200)}`);
  const continuedB = await conversation(b, bConversation);
  const usersB = (continuedB?.messages ?? []).filter((message) => message.role === 'user').length;
  check(`the second turn continues the same conversation on B`, secondRun?.conversationId === bConversation && usersB >= 2,
    `B conversation ${secondRun?.conversationId === bConversation ? 'kept' : `changed to ${secondRun?.conversationId}`}, ${usersB} of the person's messages there`);
  await writeFile(path.join(proofDir, `${label.toLowerCase()}-conversations.json`), `${JSON.stringify({ onA: againA?.messages, onB: continuedB?.messages }, null, 2)}\n`);
  return { conversationId: chat.conversationId, bConversation };
}

/** The model on B calls a tool of A's own tool server: the call comes back to A, runs there, and the result goes to B. */
async function callerToolsRunHere(a, b, used, label, markerA, markerFileA) {
  const chat = await startQuickChat(a, used.localId, [{ name: 'filesystem' }]);
  if (!check(`A starts a Quick Chat with ${label} and A's filesystem tool server`, chat.conversationId, chat.problem ?? chat.conversationId)) return undefined;
  const asked = await ask(a, chat.conversationId, `The file ${markerFileA} is on the machine I chat from, not on yours. Read it with the `
    + 'tool that runs on the machine the person chats from (its description says so) and answer with the code written in it only.');
  check(`${label} on B reads marker A with A's tool`, asked.status === 200 && asked.text.includes(markerA),
    `${asked.status} after ${asked.seconds} s: ${asked.text.slice(0, 160) || asked.raw.slice(0, 200)}`);
  const messagesA = (await conversation(a, chat.conversationId))?.messages ?? [];
  const hereSteps = messagesA.filter((message) => message.role === 'assistant' && message.tool_calls?.some((toolCall) => !message.mcpToolCalls?.[toolCall.id]?.machine));
  const resultHere = messagesA.some((message) => message.role === 'tool' && textOf(message.content).includes(markerA));
  check(`the call of A's tool ran on A and its result is in A's chat`, hereSteps.length > 0 && resultHere,
    `${hereSteps.length} steps here: ${hereSteps.flatMap((message) => message.tool_calls.map((toolCall) => toolCall.function?.name)).join(', ')}`);
  const run = fleetRunOf(messagesA);
  if (run?.conversationId) {
    const messagesB = (await conversation(b, run.conversationId))?.messages ?? [];
    check(`B's conversation holds the result of A's tool`, messagesB.some((message) => message.role === 'tool' && textOf(message.content).includes(markerA)),
      `${messagesB.length} messages on B`);
  }
  await writeFile(path.join(proofDir, `${label.toLowerCase()}-caller-tools-conversation.json`), `${JSON.stringify({ onA: messagesA }, null, 2)}\n`);
  return { conversationId: chat.conversationId };
}

/** The approval A's chat waits on while B's run waits for it, or undefined. */
const approveOnA = (a, conversationId, toolCallId) => post(a, `/v1/chat/conversations/${encodeURIComponent(conversationId)}/respond`, { action: 'approve', toolCallId });
const isBsApproval = (call) => (call?.function?.name ?? '').endsWith(`· ${B_NAME}`);

/**
 * B's tool step that waits for approval in A's chat. The model on B may call a tool of A's chat too, which asks under
 * A's own setting: the person approves those as they come, and they are listed in `approvedHere`.
 */
async function pendingApprovalOnA(a, conversationId, timeoutMs, approvedHere) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await waitFor(() => conversation(a, conversationId), (value) => value?.pendingInputs?.toolCalls?.length > 0, deadline - Date.now());
    const calls = state?.pendingInputs?.toolCalls ?? [];
    const onB = calls.find(isBsApproval);
    if (onB || !calls.length) return onB;
    for (const call of calls) {
      approvedHere.push(call.function?.name);
      await approveOnA(a, conversationId, call.id);
    }
  }
  return undefined;
}

/** Approves each tool step that asks in A's chat while `settled` is pending (B's next steps too), as the person would. */
async function approveAsTheyAskUntil(a, conversationId, settled, approvedHere) {
  let done = false;
  const end = () => { done = true; };
  settled.then(end, end);
  while (!done) {
    const calls = (await conversation(a, conversationId).catch(() => undefined))?.pendingInputs?.toolCalls ?? [];
    for (const call of calls) {
      approvedHere.push(call.function?.name);
      await approveOnA(a, conversationId, call.id);
    }
    await pause(2_000);
  }
}

const wasStopped = (state) => state?.status === 'stopped'
  || (state?.status === 'error' && (state.isCancelled === true || state.recovery?.classification === 'cancelled'));

/** With "Require tool approvals" on in A's chat, B's tool step asks in A's chat, and runs once A approves. */
async function approvalsAskInTheChat(a, b, used, marker, markerFile) {
  const chat = await startQuickChat(a, used.localId);
  if (!check('A starts a Quick Chat that requires tool approvals', chat.conversationId, chat.problem ?? chat.conversationId)) return undefined;
  const before = new Set((await conversationsOn(b)).map((item) => item.id));
  const asking = ask(a, chat.conversationId, `Use your filesystem tools to read the file ${markerFile} and tell me the code written in it.`, { requireApproval: true });
  const approvedHere = [];
  const pending = await pendingApprovalOnA(a, chat.conversationId, 180_000, approvedHere);
  const name = pending?.function?.name ?? '';
  check(`B's tool step asks for approval in A's chat, named "<tool> · ${B_NAME}"`, pending && name.endsWith(`· ${B_NAME}`),
    `${name || 'no approval of B in A\'s chat'}${approvedHere.length ? `; approved A's own first: ${approvedHere.join(', ')}` : ''}`);
  if (!pending) { await asking; return { conversationId: chat.conversationId }; }
  const running = (await conversationsOn(b)).find((item) => !before.has(item.id));
  const waitingB = running ? await conversation(b, running.id) : undefined;
  check('B has not run the tool while A\'s chat waits', waitingB && !(waitingB.messages ?? []).some((message) => message.role === 'tool' && textOf(message.content).includes(marker)),
    `B status ${waitingB?.status}`);
  await screenshotOf(a, `/chat?conversation=${encodeURIComponent(chat.conversationId)}`, 'a-chat-approval', 'Tool approval required');
  const approved = await approveOnA(a, chat.conversationId, pending.id);
  const approving = approveAsTheyAskUntil(a, chat.conversationId, asking, approvedHere);
  const answer = await asking;
  await approving;
  check('once A approves, B runs the tool and the answer has the marker', approved.status < 300 && answer.status === 200 && answer.text.includes(marker),
    `approve ${approved.status}; ${answer.status} after ${answer.seconds} s: ${answer.text.slice(0, 160) || answer.raw.slice(0, 200)}`
      + (approvedHere.length ? `; also approved: ${approvedHere.join(', ')}` : ''));
  return { conversationId: chat.conversationId };
}

/** Stop in A's chat while B's run waits for A (an approval here) stops that run on B. */
async function stopWhileTheOtherMachineWaits(a, b, used, markerFile) {
  const chat = await startQuickChat(a, used.localId);
  if (!check('A starts a Quick Chat to stop while B waits', chat.conversationId, chat.problem ?? chat.conversationId)) return;
  const before = new Set((await conversationsOn(b)).map((item) => item.id));
  const asking = ask(a, chat.conversationId, `Use your filesystem tools to read the file ${markerFile} and tell me the code written in it.`, { requireApproval: true });
  const pending = await pendingApprovalOnA(a, chat.conversationId, 180_000, []);
  const waiting = (await conversationsOn(b)).find((item) => !before.has(item.id));
  if (!check('B\'s run waits for A', pending && waiting, waiting?.id ?? 'no waiting run on B')) { await asking; return; }
  const stopped = await post(a, `/v1/chat/conversations/${encodeURIComponent(chat.conversationId)}/cancel`, {});
  const stoppedAt = Date.now();
  await asking;
  const ended = await waitFor(() => conversation(b, waiting.id), (state) => wasStopped(state), 60_000);
  check('Stop on A while B waits for A stops the run on B', stopped.status < 300 && wasStopped(ended),
    `A stop ${stopped.status}; B ${ended?.status}${ended?.recovery?.classification ? ` (${ended.recovery.classification})` : ''} `
    + `${Math.round((Date.now() - stoppedAt) / 1000)} s after Stop`);
}

/** Stop in A's chat while B's run calls its tools stops that run on B, and B keeps what it did. */
async function stopReachesTheOtherMachine(a, b, used, markerFile) {
  const chat = await startQuickChat(a, used.localId);
  if (!check('A starts a Quick Chat to stop mid-run', chat.conversationId, chat.problem ?? chat.conversationId)) return;
  const before = new Set((await conversationsOn(b)).map((item) => item.id));
  const question = `Read the file ${markerFile} five times, one tool call after the other, and after each read write one `
    + 'sentence saying which read it was. Then answer with the code.';
  const asking = ask(a, chat.conversationId, question);
  let running;
  for (const started = Date.now(); !running && Date.now() - started < 120_000;) {
    running = (await conversationsOn(b).catch(() => [])).find((item) => !before.has(item.id) && item.status === 'running');
    if (!running) await pause(250);
  }
  if (!check('B starts the run for A', running, running?.id ?? 'no running conversation on B')) { await asking; return; }
  const stopped = await post(a, `/v1/chat/conversations/${encodeURIComponent(chat.conversationId)}/cancel`, {});
  const stoppedAt = Date.now();
  await asking;
  const ended = await waitFor(() => conversation(b, running.id), (state) => state && state.status !== 'running', 60_000);
  const reads = (ended?.messages ?? []).filter((message) => message.role === 'tool').length;
  check('Stop on A stops the run on B, and B keeps what it did', stopped.status < 300 && wasStopped(ended),
    `A stop ${stopped.status}; B ${ended?.status}${ended?.recovery?.classification ? ` (${ended.recovery.classification})` : ''} `
    + `${Math.round((Date.now() - stoppedAt) / 1000)} s after Stop, ${reads} tool results kept`);
}

/** B was asked for its models over /v1/responses only, never Chat Completions. */
function askedOverResponsesOnly(relay, when) {
  const modelCalls = relay.asked.filter((asked) => /\/v1\/(responses|chat\/completions)/.test(asked));
  const counts = modelCalls.reduce((all, asked) => {
    const key = asked.replace(/resp_[\w-]+/, 'resp_…');
    return { ...all, [key]: (all[key] ?? 0) + 1 };
  }, {});
  check(`B is asked over /v1/responses only, never Chat Completions (${when})`, modelCalls.some((asked) => asked.startsWith('POST /v1/responses'))
    && !modelCalls.some((asked) => asked.includes('/v1/chat/completions')), `${JSON.stringify(counts)} of ${relay.asked.length} calls through the relay`);
}

// ---------- an older machine ----------

/** Installs a published FLUJO into its own folder, so a machine C can run it. */
async function installPublished(version) {
  const folder = await mkdtemp(path.join(dataParent, 'flujo-fleet-check-older-'));
  const installed = spawnSync('npx', ['--yes', 'npm@11.21.0', 'install', `flujo-ai@${version}`, '--prefix', folder, '--no-audit', '--no-fund', '--omit=dev'], {
    encoding: 'utf8', shell: process.platform === 'win32', timeout: 20 * 60_000, windowsHide: true,
  });
  if (installed.status !== 0) {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    throw new Error(`could not install flujo-ai@${version}: ${(installed.stderr || installed.stdout || '').slice(-400)}`);
  }
  return { folder, root: path.join(folder, 'node_modules', 'flujo-ai') };
}

async function olderMachineSaysSo(a, sealSecret, instances) {
  let install;
  try {
    install = await installPublished(olderVersion);
    const c = await startInstance('c', { mode: 'start', proofDir, sealSecret, dataParent, prepare: seedC, root: install.root,
      extraEnv: (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}` }) });
    instances.push(c);
    const cardC = await waitReady(c, readyMs);
    check(`C runs the published FLUJO ${olderVersion}`, cardC.flujoVersion === olderVersion, cardC.flujoVersion);
    await skipFirstRun(c);
    if (!await link(a, c, cardC, C_NAME)) return;
    const claudeC = await makeUsableOnA(a, cardC.machineId, claudeId, 'Claude', C_NAME);
    if (!claudeC) return;
    const tested = await cardTest(a, claudeC, `Claude on ${C_NAME}`);
    const message = tested.tool?.error?.message ?? '';
    check(`the card Test of C's model tells what really happens: the tool round trip works there, or ${C_NAME} needs an update for tools`,
      tested.tool?.ok === true || (message.includes(`${C_NAME} needs FLUJO`) && message.includes('or newer for tools')), tested.detail);
    const chat = await startQuickChat(a, claudeC.localId);
    if (!check(`A starts a Quick Chat with Claude on ${C_NAME}`, chat.conversationId, chat.problem ?? chat.conversationId)) return;
    const answer = await ask(a, chat.conversationId, 'Say hello in one word.');
    const run = fleetRunOf((await conversation(a, chat.conversationId))?.messages);
    check(`a chat with C's model answers and says ${C_NAME} runs an older FLUJO, so the model works without its tools`,
      answer.status === 200 && answer.text.trim() && run?.notice === 'older-machine',
      `${answer.status} after ${answer.seconds} s: ${answer.text.slice(0, 80) || answer.raw.slice(0, 160)}; ${JSON.stringify(run ?? null)}`);
  } finally {
    if (install) {
      const c = instances.find((instance) => instance.name === 'c');
      if (c) {
        await stopInstance(c).catch((error) => console.log(`! could not fully stop c: ${error.message}`));
        instances.splice(instances.indexOf(c), 1);
      }
      await rm(install.folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    }
  }
}

// ---------- screenshots ----------

let browser;
let page;

async function screenshotOf(instance, pathname, name, waitText) {
  if (!browser) {
    browser = await loadChromium();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', colorScheme: 'dark' });
    page = await context.newPage();
    await closeSharingNoticeWhenShown(page);
  }
  await gotoWithRetry(page, `${instance.baseUrl}${pathname}`, console.log);
  await settle(page, console.log);
  if (waitText) await page.getByText(waitText).first().waitFor({ timeout: 120_000 }).catch(() => undefined);
  await page.waitForTimeout(1_500);
  const file = path.join(proofDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log(`saved ${file}`);
  return file;
}

async function screenshots(a, b, chats) {
  await screenshotOf(a, '/models', 'a-model-list', `· ${B_NAME}`);
  const fleetNames = await page.getByText(`· ${B_NAME}`).count();
  check(`A's model list shows the Fleet models as "<model> · ${B_NAME}"`, fleetNames >= 2, `${fleetNames} shown`);
  for (const [label, chat] of Object.entries(chats)) {
    if (!chat?.conversationId) continue;
    await screenshotOf(a, `/chat?conversation=${encodeURIComponent(chat.conversationId)}`, `a-chat-${label.toLowerCase()}`, `Open on ${B_NAME}`);
    const open = await page.getByRole('button', { name: `Open on ${B_NAME}` }).count();
    check(`A's chat with ${label} offers "Open on ${B_NAME}"`, open > 0, `${open} buttons`);
    const unreported = await page.getByText('Tokens not reported').count();
    check(`A's chat header with ${label} shows the tokens, not "Tokens not reported"`, unreported === 0, `${unreported} "Tokens not reported"`);
    if (label === 'Claude') {
      // The model may also use a tool of A's chat, whose step shows as A's: open a step that ran on B.
      const onA = (await conversation(a, chat.conversationId))?.messages ?? [];
      const toolsOnB = new Set(onA.flatMap((message) => Object.values(message.mcpToolCalls ?? {}))
        .filter((destination) => destination?.machine === B_NAME).map((destination) => destination.toolName));
      const steps = page.getByRole('button', { name: 'Show call and result' });
      let opened = false;
      for (let index = 0; index < await steps.count() && !opened; index++) {
        if (!toolsOnB.has((await steps.nth(index).innerText()).trim())) continue;
        opened = await steps.nth(index).click().then(() => true, () => false);
      }
      if (!opened) await steps.first().click().catch(() => undefined);
      await page.waitForTimeout(1_000);
      const where = await page.getByLabel(new RegExp(`^Where this tool ran: .*${B_NAME}$`)).count();
      check(`an opened tool step of B names where it ran ("<server> · ${B_NAME}")`, where > 0, `${where} shown`);
      const file = path.join(proofDir, 'a-chat-claude-step-opened.png');
      await page.screenshot({ path: file, fullPage: false });
      console.log(`saved ${file}`);
    }
    if (chat.bConversation) await screenshotOf(b, `/chat?conversation=${encodeURIComponent(chat.bConversation)}`, `b-chat-${label.toLowerCase()}`);
  }
}

// ---------- the run ----------

async function run(a, b, relay, markers, sealSecret, instances) {
  const [cardA, cardB] = await Promise.all([waitReady(a, readyMs), waitReady(b, readyMs)]);
  check('A and B are two machines', cardA.machineId !== cardB.machineId, `${cardA.machineId} / ${cardB.machineId}`);
  await Promise.all([skipFirstRun(a), skipFirstRun(b)]);
  const modelsB = listOf(await call(b.port, '/api/model'));
  check('B has the real Claude Haiku and Codex models', [claudeId, codexId].every((id) => modelsB.some((model) => model.id === id)),
    modelsB.map((model) => `${model.displayName || model.name} [${model.provider}]`).join(', '));
  const hasFilesystem = (answer) => Array.isArray(answer?.json) && answer.json.some((server) => server.name === 'filesystem' && !server.disabled);
  for (const [instance, name] of [[b, 'B'], [a, 'A']]) {
    const servers = await waitFor(() => call(instance.port, '/api/mcp/servers'), hasFilesystem, 120_000);
    check(`${name} has its filesystem tool server`, hasFilesystem(servers), Array.isArray(servers?.json)
      ? servers.json.map((server) => `${server.name}${server.disabled ? ' (off)' : ''}`).join(', ')
      : `${servers?.status} ${servers?.text?.slice(0, 160) ?? servers?.error}`);
  }
  if (onlyOlder) {
    await olderMachineSaysSo(a, sealSecret, instances);
    return;
  }
  if (!await link(a, b, cardB, B_NAME)) return;
  const idB = cardB.machineId;

  const claude = await makeUsableOnA(a, idB, claudeId, 'Claude');
  const codex = await makeUsableOnA(a, idB, codexId, 'Codex');
  const modelsA = listOf(await call(a.port, '/api/model'));
  const fleetModels = modelsA.filter((model) => model.provider === 'fleet');
  check(`A lists both as Fleet models named "<model> · ${B_NAME}"`, fleetModels.length === 2
    && fleetModels.some((model) => model.displayName === `${CLAUDE_DISPLAY} · ${B_NAME}`)
    && fleetModels.some((model) => model.displayName === `${CODEX_DISPLAY} · ${B_NAME}`),
    fleetModels.map((model) => `${model.displayName} [${model.provider}/${model.adapter}]`).join(', '));

  for (const [label, used] of [['Claude', claude], ['Codex', codex]]) {
    if (!used) continue;
    const tested = await cardTest(a, used, label);
    check(`the card Test of ${label} on A passes, tool round trip included`, tested.tested.json?.ok === true && tested.tool?.ok === true, tested.detail);
  }

  const chats = {};
  if (claude) chats.Claude = await chatWithModel(a, b, idB, claude, 'Claude', markers.b, markers.bFile);
  if (codex) chats.Codex = await chatWithModel(a, b, idB, codex, 'Codex', markers.b, markers.bFile);
  askedOverResponsesOnly(relay, 'after the Quick Chats');
  if (claude) chats['Claude-with-A-tools'] = await callerToolsRunHere(a, b, claude, 'Claude', markers.a, markers.aFile);
  if (codex) chats['Codex-with-A-tools'] = await callerToolsRunHere(a, b, codex, 'Codex', markers.a, markers.aFile);
  if (claude) {
    chats['Claude-approval'] = await approvalsAskInTheChat(a, b, claude, markers.b, markers.bFile);
    await stopWhileTheOtherMachineWaits(a, b, claude, markers.bFile);
    await stopReachesTheOtherMachine(a, b, claude, markers.bFile);
  }
  askedOverResponsesOnly(relay, 'after tools, approvals and Stop');
  try {
    await screenshots(a, b, Object.fromEntries(Object.entries(chats).filter(([label]) => ['Claude', 'Codex'].includes(label))));
  } catch (error) {
    check('the screenshots are taken', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
  }
  if (!skipOlder) await olderMachineSaysSo(a, sealSecret, instances);
}

async function main() {
  await mkdir(proofDir, { recursive: true });
  await mkdir(dataParent, { recursive: true });
  console.log(`Fleet model check (${mode} mode), proof in ${proofDir}`);
  const markerB = `FLEET-MARKER-B-${randomBytes(6).toString('hex').toUpperCase()}`;
  const markerA = `FLEET-MARKER-A-${randomBytes(6).toString('hex').toUpperCase()}`;
  const filesDirB = await mkdtemp(path.join(dataParent, 'flujo-fleet-check-files-b-'));
  const filesDirA = await mkdtemp(path.join(dataParent, 'flujo-fleet-check-files-a-'));
  const markers = { b: markerB, bFile: path.join(filesDirB, 'marker.txt'), a: markerA, aFile: path.join(filesDirA, 'marker-here.txt') };
  await writeFile(markers.bFile, `The code is ${markerB}.\n`);
  await writeFile(markers.aFile, `The code is ${markerA}.\n`);
  const sealSecret = newSealSecret();
  const codexBefore = await lastRefresh(hostCodexAuth());
  const relay = await startRecordingRelay();
  const instances = [];
  let codexLogin;
  try {
    instances.push(await startInstance('a', { mode, proofDir, sealSecret, dataParent,
      extraEnv: (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}`, FLUJO_FS_ROOTS: filesDirA }) }));
    instances.push(await startInstance('b', { mode, proofDir, sealSecret, dataParent, prepare: seedB,
      extraEnv: (port) => { relay.target.port = port; return { FLUJO_FLEET_PUBLIC_URL: relay.url, FLUJO_FS_ROOTS: filesDirB }; } }));
    await run(instances[0], instances[1], relay, markers, sealSecret, instances);
  } catch (error) {
    check('the check ran to the end', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
    if (error instanceof Error && error.stack) console.log(error.stack);
  } finally {
    await browser?.close().catch(() => undefined);
    await writeFile(path.join(proofDir, 'b-asked.json'), `${JSON.stringify(relay.asked, null, 2)}\n`).catch(() => undefined);
    if (instances[1]) codexLogin = await keepNewestCodexLogin(instances[1]).catch((error) => ({ problem: error.message }));
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => console.log(`! could not fully stop ${instance.name}: ${error.message}`))));
    await new Promise((resolve) => { relay.server.close(resolve); relay.server.closeAllConnections?.(); });
    for (const folder of [filesDirA, filesDirB]) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), codexLogin: { before: codexBefore, ...codexLogin }, results }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
}

await main();
