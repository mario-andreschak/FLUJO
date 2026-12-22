#!/usr/bin/env node
// Real check of Fleet models (#1954): a model of another machine, used here with "Use here", runs on that machine
// as its agent with that machine's tools. Starts two throwaway FLUJOs from this checkout's production build. B gets a
// real Claude Haiku model and a real Codex model (seeded still encrypted from a FLUJO data folder of this computer;
// Codex uses this computer's ChatGPT login) and a filesystem tool server that may read only a folder with a marker
// file. A links B, uses both models with "Use here" and asks each, in a Quick Chat on A, for the marker: only B's
// tool can read it. Checks the answer, A's model list, the tool steps A shows, B's conversation with the tool call,
// and that a second turn continues the same conversation on B. Screenshots of A's model list and chats go to the
// proof folder. A Codex login refreshed during the check is copied back to ~/.codex/auth.json. Both FLUJOs and their
// data folders, and the marker folder, are removed at the end.
//
//   node scripts/fleet-use-model-real.mjs --seed-from <FLUJO data folder> --claude <model id> --codex <model id>
//        [--proof-dir <folder>] [--data-parent <folder>] [--mode start|dev] [--ready-minutes 15] [--answer-minutes 10]
//
// --mode start (the default) needs a production build of this checkout first (node scripts/run-next-build.mjs).
// The Claude entry is renamed claude-haiku-5-5 here: this check never runs another Claude model.
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
const WORKSPACE = 'default-workspace';
const B_NAME = 'machine B';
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

// ---------- B's data folder ----------

async function seedB(dataDir) {
  await seedCredentials(path.resolve(seedFrom), new Map([['anthropic', claudeId], ['codex', codexId]]), dataDir);
  const modelsFile = path.join(dataDir, 'workspaces', WORKSPACE, 'db', 'models.json');
  const models = JSON.parse(await readFile(modelsFile, 'utf8'));
  for (const model of models) {
    if (model.id === claudeId) Object.assign(model, { name: CLAUDE_NAME, displayName: CLAUDE_DISPLAY, reasoningEffort: 'low' });
    if (model.id === codexId) model.displayName = CODEX_DISPLAY;
  }
  await writeFile(modelsFile, JSON.stringify(models, null, 2));
  console.log(`seeded B with ${models.map((model) => `${model.displayName} [${model.provider}]`).join(', ')} (keys still encrypted)`);
}

async function skipFirstRun(instance) {
  await post(instance, '/api/storage', { key: 'speech_settings', value: { onboarding: { completed: true }, telemetry: { enabled: false } } }).catch(() => undefined);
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

async function link(a, b, cardB) {
  const invite = await post(b, '/api/fleet/invites', {}, { owner: true });
  if (!check('B creates an invite', invite.status === 201 && invite.json?.inviteLink, `${invite.status}`)) return false;
  const linked = await post(a, '/api/fleet/links', { invite: invite.json.inviteLink, name: B_NAME }, { owner: true });
  return check('A links B', linked.status === 201 && linked.json?.link?.machineId === cardB.machineId, `${linked.status} ${linked.text.slice(0, 160)}`);
}

async function makeUsableOnA(a, idB, modelId, label) {
  for (let attempt = 1; ; attempt += 1) {
    const used = await post(a, `/api/fleet/machines/${idB}/use`, { kind: 'model', id: modelId }, { owner: true });
    if (used.status === 201 || attempt === 3) {
      check(`A uses B's ${label} model with "Use here"`, used.status === 201 && used.json?.localId, `${used.status} ${used.json?.name ?? used.text.slice(0, 160)}`);
      return used.status === 201 ? used.json : undefined;
    }
    await pause(5_000);
  }
}

/** A Quick Chat on A with the model, as the chat page starts one. */
async function startQuickChat(a, localId) {
  const conversationId = randomUUID();
  const built = await post(a, '/api/flow/quick-chat', { conversationId, modelId: localId });
  if (built.status !== 200) return { problem: `${built.status} ${built.text.slice(0, 200)}` };
  const now = Date.now();
  const created = await post(a, '/v1/chat/conversations', {
    id: conversationId, title: 'Quick Chat', flowId: built.json.flow.id, flowSnapshot: built.json.flow, createdAt: now, updatedAt: now,
  });
  if (created.status >= 300) return { problem: `${created.status} ${created.text.slice(0, 200)}` };
  return { conversationId };
}

async function ask(a, conversationId, question) {
  const message = { role: 'user', content: question, id: randomUUID(), timestamp: Date.now() };
  const started = Date.now();
  const answer = await post(a, '/v1/chat/completions', {
    model: 'flow-Quick Chat', messages: [message], stream: false,
    metadata: { flujo: 'true', conversationId, compactToolPayloads: 'true', appendMessages: 'true' },
  }, { timeoutMs: answerMs });
  return { status: answer.status, text: textOf(answer.json?.choices?.[0]?.message?.content), raw: answer.text, seconds: Math.round((Date.now() - started) / 1000) };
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

/** A failed answer names no conversation on B, so keep B's newest ones beside A's to show what ran there. */
async function keepFailedChat(b, label, messagesA) {
  const listed = await call(b.port, '/v1/chat/conversations');
  const newest = (Array.isArray(listed.json) ? listed.json : [])
    .toSorted((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
    .slice(0, 2);
  const onB = await Promise.all(newest.map(async (item) => ({
    id: item.id,
    messages: (await conversation(b, item.id))?.messages,
    toolsSentToTheModel: await toolsSentToTheModel(b, item.id),
  })));
  await writeFile(path.join(proofDir, `${label.toLowerCase()}-failed-conversations.json`), `${JSON.stringify({ onA: messagesA, onB }, null, 2)}\n`);
}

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
  const stepsA = messagesA.filter((message) => message.role === 'assistant' && message.tool_calls?.length);
  const servers = stepsA.flatMap((message) => Object.values(message.mcpToolCalls ?? {}).map((call) => call.serverName));
  check(`A shows B's tool steps in the chat, named after B`, stepsA.length > 0 && servers.length >= stepsA.length && servers.every((name) => name === B_NAME || name.endsWith(`· ${B_NAME}`))
    && messagesA.some((message) => message.role === 'tool' && textOf(message.content).includes(marker)),
    `${stepsA.length} tool steps: ${[...new Set(servers)].join(', ')}`);

  if (!bConversation) {
    await keepFailedChat(b, label, messagesA);
    return { conversationId: chat.conversationId };
  }
  const onB = await conversation(b, bConversation);
  const messagesB = onB?.messages ?? [];
  const toolCallsB = messagesB.filter((message) => message.role === 'assistant' && message.tool_calls?.length);
  check(`B keeps the conversation with its tool call and the marker`, toolCallsB.length > 0 && messagesB.some((message) => message.role === 'tool' && textOf(message.content).includes(marker)),
    `${messagesB.length} messages, tools: ${toolCallsB.flatMap((message) => message.tool_calls.map((call) => call.function?.name)).join(', ')}`);

  const second = await ask(a, chat.conversationId, 'Which file did you read for that, and what was the code? One short line.');
  const againA = await conversation(a, chat.conversationId);
  const secondRun = [...(againA?.messages ?? [])].reverse().find((message) => message.role === 'assistant' && message.fleetRun)?.fleetRun;
  check(`a second turn with ${shown} answers`, second.status === 200 && second.text.includes(marker),
    `${second.status} after ${second.seconds} s: ${second.text.slice(0, 160) || second.raw.slice(0, 200)}`);
  const continuedB = await conversation(b, bConversation);
  const usersB = (continuedB?.messages ?? []).filter((message) => message.role === 'user').length;
  check(`the second turn continues the same conversation on B`, secondRun?.conversationId === bConversation && usersB >= 2,
    `B conversation ${secondRun?.conversationId === bConversation ? 'kept' : `changed to ${secondRun?.conversationId}`}, ${usersB} of the person's messages there`);
  await writeFile(path.join(proofDir, `${label.toLowerCase()}-conversations.json`), `${JSON.stringify({ onA: againA?.messages, onB: continuedB?.messages }, null, 2)}\n`);
  return { conversationId: chat.conversationId, bConversation };
}

async function screenshots(a, b, chats) {
  const browser = await loadChromium();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', colorScheme: 'dark' });
    const page = await context.newPage();
    await closeSharingNoticeWhenShown(page);
    const shoot = async (instance, pathname, name, waitText) => {
      await gotoWithRetry(page, `${instance.baseUrl}${pathname}`, console.log);
      await settle(page, console.log);
      if (waitText) await page.getByText(waitText).first().waitFor({ timeout: 120_000 }).catch(() => undefined);
      await page.waitForTimeout(1_500);
      const file = path.join(proofDir, `${name}.png`);
      await page.screenshot({ path: file, fullPage: false });
      console.log(`saved ${file}`);
      return file;
    };
    await shoot(a, '/models', 'a-model-list', `· ${B_NAME}`);
    const fleetNames = await page.getByText(`· ${B_NAME}`).count();
    check(`A's model list shows the Fleet models as "<model> · ${B_NAME}"`, fleetNames >= 2, `${fleetNames} shown`);
    for (const [label, chat] of Object.entries(chats)) {
      if (!chat?.conversationId) continue;
      await shoot(a, `/chat?conversation=${encodeURIComponent(chat.conversationId)}`, `a-chat-${label.toLowerCase()}`, `Open on ${B_NAME}`);
      const open = await page.getByRole('button', { name: `Open on ${B_NAME}` }).count();
      check(`A's chat with ${label} offers "Open on ${B_NAME}"`, open > 0, `${open} buttons`);
      if (chat.bConversation) await shoot(b, `/chat?conversation=${encodeURIComponent(chat.bConversation)}`, `b-chat-${label.toLowerCase()}`);
    }
    await context.close();
  } finally {
    await browser.close();
  }
}

async function run(a, b, marker, markerFile) {
  const [cardA, cardB] = await Promise.all([waitReady(a, readyMs), waitReady(b, readyMs)]);
  check('A and B are two machines', cardA.machineId !== cardB.machineId, `${cardA.machineId} / ${cardB.machineId}`);
  await Promise.all([skipFirstRun(a), skipFirstRun(b)]);
  const modelsB = listOf(await call(b.port, '/api/model'));
  check('B has the real Claude Haiku and Codex models', [claudeId, codexId].every((id) => modelsB.some((model) => model.id === id)),
    modelsB.map((model) => `${model.displayName || model.name} [${model.provider}]`).join(', '));
  const hasFilesystem = (answer) => Array.isArray(answer?.json) && answer.json.some((server) => server.name === 'filesystem' && !server.disabled);
  const serversB = await waitFor(() => call(b.port, '/api/mcp/servers'), hasFilesystem, 120_000);
  check('B has its filesystem tool server', hasFilesystem(serversB), Array.isArray(serversB?.json)
    ? serversB.json.map((server) => `${server.name}${server.disabled ? ' (off)' : ''}`).join(', ')
    : `${serversB?.status} ${serversB?.text?.slice(0, 160) ?? serversB?.error}`);
  if (!await link(a, b, cardB)) return;
  const idB = cardB.machineId;

  const claude = await makeUsableOnA(a, idB, claudeId, 'Claude');
  const codex = await makeUsableOnA(a, idB, codexId, 'Codex');
  const modelsA = listOf(await call(a.port, '/api/model'));
  const fleetModels = modelsA.filter((model) => model.provider === 'fleet');
  check(`A lists both as Fleet models named "<model> · ${B_NAME}"`, fleetModels.length === 2
    && fleetModels.some((model) => model.displayName === `${CLAUDE_DISPLAY} · ${B_NAME}`)
    && fleetModels.some((model) => model.displayName === `${CODEX_DISPLAY} · ${B_NAME}`),
    fleetModels.map((model) => `${model.displayName} [${model.provider}/${model.adapter}]`).join(', '));

  const chats = {};
  if (claude) chats.Claude = await chatWithModel(a, b, idB, claude, 'Claude', marker, markerFile);
  if (codex) chats.Codex = await chatWithModel(a, b, idB, codex, 'Codex', marker, markerFile);
  await screenshots(a, b, chats);
}

async function main() {
  await mkdir(proofDir, { recursive: true });
  await mkdir(dataParent, { recursive: true });
  console.log(`Fleet model check (${mode} mode), proof in ${proofDir}`);
  const marker = `FLEET-MARKER-${randomBytes(6).toString('hex').toUpperCase()}`;
  const filesDir = await mkdtemp(path.join(dataParent, 'flujo-fleet-check-files-'));
  const markerFile = path.join(filesDir, 'marker.txt');
  await writeFile(markerFile, `The code is ${marker}.\n`);
  const sealSecret = newSealSecret();
  const codexBefore = await lastRefresh(hostCodexAuth());
  const instances = [];
  let codexLogin;
  try {
    instances.push(await startInstance('a', { mode, proofDir, sealSecret, dataParent,
      extraEnv: (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}` }) }));
    instances.push(await startInstance('b', { mode, proofDir, sealSecret, dataParent, prepare: seedB,
      extraEnv: (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}`, FLUJO_FS_ROOTS: filesDir }) }));
    await run(instances[0], instances[1], marker, markerFile);
  } catch (error) {
    check('the check ran to the end', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
    if (error instanceof Error && error.stack) console.log(error.stack);
  } finally {
    if (instances[1]) codexLogin = await keepNewestCodexLogin(instances[1]).catch((error) => ({ problem: error.message }));
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => console.log(`! could not fully stop ${instance.name}: ${error.message}`))));
    await rm(filesDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), codexLogin: { before: codexBefore, ...codexLogin }, results }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
}

await main();
