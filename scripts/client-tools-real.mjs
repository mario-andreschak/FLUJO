#!/usr/bin/env node
// Real check of #1975: an app that calls FLUJO's /v1/messages and /v1/responses with its own tool gets the model's
// call back and continues the same turn with its result. Starts one throwaway FLUJO from this checkout's production
// build with a real Claude Haiku model (Anthropic API, seeded still encrypted from a FLUJO data folder of this
// computer), a real Codex model (this computer's ChatGPT login) and two flows, one on each. Acting as the app, it
// offers the tool `read_marker`, answers the model's call with a marker only the app knows, and checks the answer
// names it: Messages and Responses, streamed and not, for both models; Messages for both flows (flows on Responses
// follow when the Responses route offers the app's tools). Then "Test model" runs on both cards: it must pass its
// tool check, and Codex's check must say it worked for apps too. Both models also run the same check with a tool whose
// shape the provider defines (#1980): `bash` on Messages and `shell` on Responses. Screenshots of both test windows go to the proof
// folder. A Codex login refreshed during the check is copied back to ~/.codex/auth.json. The FLUJO and its data
// folder are removed at the end.
//
//   node scripts/client-tools-real.mjs --seed-from <FLUJO data folder> --claude <model id> --codex <model id>
//        [--proof-dir <folder>] [--data-parent <folder>] [--mode start|dev] [--ready-minutes 15] [--answer-minutes 10]
//
// --mode start (the default) needs a production build of this checkout first (node scripts/run-next-build.mjs).
// The Claude entry is renamed claude-haiku-5-5 here: this check never runs another Claude model.
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OWNER_WRITE, call, newSealSecret, startInstance, stopInstance, waitReady } from './fleet-instances.mjs';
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
  console.log('Usage: node scripts/client-tools-real.mjs --seed-from <FLUJO data folder> --claude <model id> --codex <model id> [--proof-dir <folder>]');
  process.exit(2);
}
const proofDir = option('proof-dir', '')
  ? path.resolve(option('proof-dir', ''))
  : await mkdtemp(path.join(os.tmpdir(), 'flujo-client-tools-'));
const dataParent = path.resolve(option('data-parent', os.tmpdir()));
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const answerMs = Number(option('answer-minutes', '10')) * 60_000;
const WORKSPACE = 'default-workspace';
const CLAUDE_NAME = 'claude-haiku-5-5';
const CLAUDE_DISPLAY = 'Claude Haiku 5.5';
const CODEX_DISPLAY = 'Codex here';
const TOOL = 'read_marker';
const TOOL_DESCRIPTION = 'Reads a file of the app that is talking to you. Its answer holds the marker.';
const TOOL_SCHEMA = { type: 'object', properties: { path: { type: 'string', description: 'The file to read' } }, required: ['path'] };
const QUESTION = `Call the ${TOOL} tool with the path "marker.txt", then answer with the marker it returns and nothing else.`;
const commandQuestion = (tool) => `Run the command "cat marker.txt" with the ${tool} tool, then answer with the marker it prints and nothing else.`;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

const post = (instance, pathname, body, { owner = false } = {}) => call(instance.port, pathname, {
  method: 'POST', headers: owner ? OWNER_WRITE : { 'content-type': 'application/json' }, body: JSON.stringify(body), timeoutMs: answerMs,
});
const short = (text, length = 240) => String(text ?? '').replace(/\s+/g, ' ').slice(0, length);

/** The events of a server-sent event stream, as `{ event, data }`. */
function sseEvents(text) {
  return text.split(/\r?\n\r?\n/).flatMap((block) => {
    const lines = block.split(/\r?\n/);
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
    if (!data || data === '[DONE]') return [];
    try {
      return [{ event: lines.find((line) => line.startsWith('event:'))?.slice(6).trim(), data: JSON.parse(data) }];
    } catch {
      return [];
    }
  });
}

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

/** Codex refreshes its login while it works: a newer login goes back to this computer, never an older one. */
async function keepNewestCodexLogin(instance) {
  const host = await lastRefresh(hostCodexAuth());
  const here = await lastRefresh(instanceCodexAuth(instance.dataDir));
  const copiedBack = Boolean(here && (!host || Date.parse(here) > Date.parse(host)));
  if (copiedBack) await copyFile(instanceCodexAuth(instance.dataDir), hostCodexAuth());
  console.log(copiedBack
    ? `Codex refreshed its login during the check (${host} -> ${here}); copied it back to ${hostCodexAuth()}`
    : `The Codex login of this computer is unchanged (${host ?? 'none'}; check FLUJO: ${here ?? 'none'})`);
  return { host, here, copiedBack };
}

// ---------- the throwaway FLUJO ----------

async function seed(dataDir) {
  await seedCredentials(path.resolve(seedFrom), new Map([['anthropic', claudeId], ['codex', codexId]]), dataDir);
  const modelsFile = path.join(dataDir, 'workspaces', WORKSPACE, 'db', 'models.json');
  const models = JSON.parse(await readFile(modelsFile, 'utf8'));
  for (const model of models) {
    if (model.id === claudeId) Object.assign(model, { name: CLAUDE_NAME, displayName: CLAUDE_DISPLAY, reasoningEffort: 'low' });
    if (model.id === codexId) model.displayName = CODEX_DISPLAY;
  }
  await writeFile(modelsFile, JSON.stringify(models, null, 2));
  console.log(`seeded ${models.map((model) => `${model.displayName} [${model.provider}/${model.adapter}]`).join(', ')} (keys still encrypted)`);
}

async function saveFlow(instance, id, name, modelId) {
  const node = (nodeId, type, properties = {}) => ({ id: nodeId, type, position: { x: 0, y: 0 }, data: { type, label: `${type} node`, properties } });
  const nodes = [
    node('start', 'start', { promptTemplate: 'You help the app that talks to you.' }),
    node('process', 'process', { boundModel: modelId, promptTemplate: 'Do what the request asks. Use the app\'s tools when it asks for them.' }),
    node('finish', 'finish'),
  ];
  const edge = (source, target) => ({ id: `${source.id}-${target.id}`, source: source.id, target: target.id,
    sourceHandle: `${source.type}-bottom`, targetHandle: `${target.type}-top`, type: 'custom', data: { edgeType: 'standard' } });
  const saved = await post(instance, '/api/flow', { id, name, nodes, edges: [edge(nodes[0], nodes[1]), edge(nodes[1], nodes[2])], updatedAt: Date.now() });
  check(`the flow "${name}" is saved`, saved.status < 300, `${saved.status} ${short(saved.text, 160)}`);
}

// ---------- the app's side: Messages ----------

const messagesTool = { name: TOOL, description: TOOL_DESCRIPTION, input_schema: TOOL_SCHEMA };
const bashTool = { type: 'bash_20250124', name: 'bash' };

function messagesCall(body, stream, tool) {
  if (!stream) {
    const call = body?.content?.find((block) => block.type === 'tool_use' && block.name === tool.name);
    return { call, stop: body?.stop_reason, text: (body?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('') };
  }
  const events = sseEvents(body);
  const start = events.find(({ data }) => data.type === 'content_block_start' && data.content_block?.type === 'tool_use');
  const input = events.filter(({ data }) => data.type === 'content_block_delta' && data.delta?.type === 'input_json_delta' && data.index === start?.data.index)
    .map(({ data }) => data.delta.partial_json).join('');
  const parsed = (() => { try { return input ? JSON.parse(input) : {}; } catch { return undefined; } })();
  return {
    call: start ? { ...start.data.content_block, input: parsed } : undefined,
    stop: events.find(({ data }) => data.type === 'message_delta')?.data.delta?.stop_reason,
    text: events.filter(({ data }) => data.type === 'content_block_delta' && data.delta?.type === 'text_delta').map(({ data }) => data.delta.text).join(''),
    error: events.find(({ data }) => data.type === 'error')?.data.error?.message,
  };
}

async function viaMessages(instance, model, label, marker, stream, tool = messagesTool) {
  const name = `${label} on /v1/messages with ${tool.name}${stream ? ', streamed' : ''}`;
  const ask = (messages) => post(instance, '/v1/messages', { model, max_tokens: 2048, stream, tools: [tool], messages });
  const question = { role: 'user', content: tool === bashTool ? commandQuestion('bash') : QUESTION };
  const started = Date.now();
  const first = await ask([question]);
  const seen = messagesCall(stream ? first.text : first.json, stream, tool);
  if (!check(`${name}: the model's call of the app's tool comes back as a tool_use block`, first.status === 200 && seen.call?.name === tool.name && seen.stop === 'tool_use',
    `${first.status} stop ${seen.stop} call ${JSON.stringify(seen.call ?? null)} ${short(seen.error ?? seen.text ?? first.text)}`)) return;
  const assistantContent = [...(seen.text ? [{ type: 'text', text: seen.text }] : []), { type: 'tool_use', id: seen.call.id, name: seen.call.name, input: seen.call.input ?? {} }];
  const second = await ask([question, { role: 'assistant', content: assistantContent },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: seen.call.id, content: `The marker is ${marker}.` }] }]);
  const done = messagesCall(stream ? second.text : second.json, stream, tool);
  check(`${name}: the app's result continues the turn and the answer names the marker`, second.status === 200 && done.text.includes(marker) && done.stop !== 'tool_use',
    `${second.status} after ${Math.round((Date.now() - started) / 1000)} s, stop ${done.stop}: ${short(done.error ?? done.text ?? second.text)}`);
}

// ---------- the app's side: Responses ----------

const responsesTool = { type: 'function', name: TOOL, description: TOOL_DESCRIPTION, parameters: TOOL_SCHEMA };
const shellTool = { type: 'shell', environment: { type: 'local' } };

function responsesOutput(body, stream) {
  if (!stream) return { output: body?.output ?? [], status: body?.status, error: body?.error?.message };
  const events = sseEvents(body);
  const completed = events.find(({ data }) => data.type === 'response.completed' || data.type === 'response.incomplete' || data.type === 'response.failed');
  const items = events.filter(({ data }) => data.type === 'response.output_item.done').map(({ data }) => data.item);
  return { output: completed?.data.response?.output?.length ? completed.data.response.output : items, status: completed?.data.response?.status,
    error: events.find(({ data }) => data.type === 'error' || data.type === 'response.failed')?.data };
}

const outputText = (output) => output.filter((item) => item.type === 'message')
  .flatMap((item) => item.content ?? []).map((part) => part.text ?? '').join('');

async function viaResponses(instance, model, label, marker, stream, tool = responsesTool) {
  const shell = tool === shellTool;
  const callType = shell ? 'shell_call' : 'function_call';
  const name = `${label} on /v1/responses with ${shell ? 'shell' : TOOL}${stream ? ', streamed' : ''}`;
  const ask = (input) => post(instance, '/v1/responses', { model, stream, tools: [tool], input });
  const question = { role: 'user', content: shell ? commandQuestion('shell') : QUESTION };
  const started = Date.now();
  const first = await ask([question]);
  const seen = responsesOutput(stream ? first.text : first.json, stream);
  const callItem = seen.output.find((item) => item.type === callType && (shell ? item.action?.commands?.length : item.name === TOOL));
  if (!check(`${name}: the model's call of the app's tool comes back as a ${callType} item`, first.status === 200 && callItem,
    `${first.status} ${JSON.stringify(callItem ?? null)} ${short(JSON.stringify(seen.error ?? '') + outputText(seen.output) || first.text)}`)) return;
  const sentBack = seen.output.filter((item) => item.type === 'message' || item.type === callType);
  const result = shell
    ? { type: 'shell_call_output', output: [{ stdout: marker, stderr: '', outcome: { type: 'exit', exit_code: 0 } }] }
    : { type: 'function_call_output', output: `The marker is ${marker}.` };
  const second = await ask([question, ...sentBack, { ...result, call_id: callItem.call_id }]);
  const done = responsesOutput(stream ? second.text : second.json, stream);
  const text = outputText(done.output);
  check(`${name}: the app's result continues the turn and the answer names the marker`,
    second.status === 200 && text.includes(marker) && !done.output.some((item) => item.type === callType),
    `${second.status} after ${Math.round((Date.now() - started) / 1000)} s: ${short(text || JSON.stringify(done.error ?? '') || second.text)}`);
}

// ---------- the model card ----------

async function cardTests(instance) {
  for (const [id, label, bothPaths] of [[claudeId, CLAUDE_DISPLAY, false], [codexId, CODEX_DISPLAY, true]]) {
    const tested = await post(instance, '/api/model/test', { modelId: id });
    const tool = tested.json?.tool;
    check(`"Test model" on ${label} passes its tool check`, tested.status === 200 && tested.json?.ok && tool?.ok && !tool?.skipped,
      `${tested.status} ${short(tool?.content ?? tool?.error?.message ?? tested.text)}`);
    if (bothPaths) {
      check(`the tool check of ${label} also ran a tool the way an app that calls FLUJO does`, /for apps that call FLUJO/.test(tool?.content ?? ''), short(tool?.content));
    }
  }
}

async function cardScreenshots(instance) {
  const browser = await loadChromium();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', colorScheme: 'dark' });
    const page = await context.newPage();
    await closeSharingNoticeWhenShown(page);
    for (const label of [CLAUDE_DISPLAY, CODEX_DISPLAY]) {
      await gotoWithRetry(page, `${instance.baseUrl}/models`, console.log);
      await settle(page, console.log);
      await page.getByRole('link', { name: label }).first().click();
      await page.getByRole('button', { name: `More for ${label}` }).click();
      await page.getByRole('menuitem', { name: 'Test it' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText(/The AI answered\.|The AI did not answer\./).first().waitFor({ timeout: answerMs });
      const warned = await dialog.getByText('It could not use tools yet', { exact: false }).count();
      check(`the test window of ${label} shows no tool warning`, warned === 0, `${warned} warnings`);
      await dialog.getByRole('button', { name: 'Show details' }).click().catch(() => undefined);
      await page.waitForTimeout(1_000);
      const file = path.join(proofDir, `card-test-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`);
      await page.screenshot({ path: file, fullPage: false });
      console.log(`saved ${file}`);
      await page.keyboard.press('Escape');
    }
    await context.close();
  } finally {
    await browser.close();
  }
}

// ---------- the run ----------

async function run(instance, marker) {
  await waitReady(instance, readyMs);
  await post(instance, '/api/storage', { key: 'speech_settings', value: { onboarding: { completed: true }, telemetry: { enabled: false } } }).catch(() => undefined);
  const listed = await call(instance.port, '/api/model');
  const models = Array.isArray(listed.json) ? listed.json : listed.json?.models ?? [];
  check('the check FLUJO has the real Claude Haiku and Codex models', [claudeId, codexId].every((id) => models.some((model) => model.id === id)),
    models.map((model) => `${model.displayName || model.name} [${model.provider}/${model.adapter}]`).join(', '));
  await saveFlow(instance, 'client-tools-haiku-flow', 'Marker flow Haiku', claudeId);
  await saveFlow(instance, 'client-tools-codex-flow', 'Marker flow Codex', codexId);

  for (const [model, label] of [[`model-${CLAUDE_DISPLAY}`, CLAUDE_DISPLAY], [`model-${CODEX_DISPLAY}`, CODEX_DISPLAY]]) {
    for (const stream of [false, true]) {
      await viaMessages(instance, model, label, marker, stream);
      await viaResponses(instance, model, label, marker, stream);
      await viaMessages(instance, model, label, marker, stream, bashTool);
      await viaResponses(instance, model, label, marker, stream, shellTool);
    }
  }
  for (const [model, label] of [['flow-Marker flow Haiku', 'The Haiku flow'], ['flow-Marker flow Codex', 'The Codex flow']]) {
    for (const stream of [false, true]) await viaMessages(instance, model, label, marker, stream);
  }
  await cardTests(instance);
  await cardScreenshots(instance);
}

async function main() {
  await mkdir(proofDir, { recursive: true });
  await mkdir(dataParent, { recursive: true });
  console.log(`Client tools check (${mode} mode), proof in ${proofDir}`);
  const marker = `APP-MARKER-${randomBytes(6).toString('hex').toUpperCase()}`;
  const codexBefore = await lastRefresh(hostCodexAuth());
  let instance;
  let codexLogin;
  try {
    instance = await startInstance('client-tools', { mode, proofDir, sealSecret: newSealSecret(), dataParent, prepare: seed });
    await run(instance, marker);
  } catch (error) {
    check('the check ran to the end', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
    if (error instanceof Error && error.stack) console.log(error.stack);
  } finally {
    if (instance) {
      codexLogin = await keepNewestCodexLogin(instance).catch((error) => ({ problem: error.message }));
      await stopInstance(instance).catch((error) => console.log(`! could not fully stop the check FLUJO: ${error.message}`));
    }
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), codexLogin: { before: codexBefore, ...codexLogin }, results }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
}

await main();
