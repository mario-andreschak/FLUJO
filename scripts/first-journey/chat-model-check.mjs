#!/usr/bin/env node
// Chatting with a model from the agent picker as one repeatable browser check: choose a model in
// the "Models" tab, change the model and its settings under the message box, and read in the
// request the stand-in AI received that the change reached it. It drives a throwaway FLUJO
// (`npm run drive -- launch`) like a user. How to run it: docs/feature-map/talk.md ("Model and settings of a chat").
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_DIR, gotoWithRetry, closeSharingNoticeWhenShown, loadChromium, parseArgs, parseViewport, readState, routeUrl, save, settle,
} from '../flujo-drive.mjs';
import { startStubModel } from './stub-model.mjs';

const WAIT = 30_000;
const PHONE_WIDTH = 600;
const SLOW_REPLY_MS = 6_000;
const SLOW_REQUEST_MS = 3_000;
/** The first stand-in has an effort setting, as a thinking model; the second has Creativity instead. */
const STAND_INS = [
  { name: 'gpt-5', label: 'Thinking stand-in', provider: 'openai' },
  { name: 'chat-model-plain', label: 'Plain stand-in', provider: 'ollama' },
];

export const USAGE = `Usage: node scripts/first-journey/chat-model-check.mjs [--viewport WxH] [--base-url URL] [--out FOLDER]

Chooses a model in the agent picker of a throwaway FLUJO started with "npm run drive -- launch" (never
port 4200), changes the model, its effort and its parameters under the message box, and checks that the
next message uses them, that a reload keeps them, and that other chats and the saved model stay as they
were. It starts its own free stand-in AI. Screenshots, accessibility snapshots and report.json are saved
under ${path.join(EVIDENCE_DIR, 'chat-model')}. Exit code 0 means every stage passed.`;

const visible = (locator) => locator.filter({ visible: true }).first();

async function request(baseUrl, route, method = 'GET', body) {
  const response = await fetch(routeUrl(baseUrl, route), {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(WAIT),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : undefined;
}

const savedModels = async ({ baseUrl }) => {
  const listed = await request(baseUrl, 'api/model');
  return Array.isArray(listed) ? listed : listed.models ?? [];
};

function expectEqual(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

/** A full-page picture resizes the page to 1x1 for a moment, which closes an open menu; this one does not. */
const picture = (view, name) => view.page.screenshot({ path: path.join(EVIDENCE_DIR, view.evidence, `${name}.png`), animations: 'disabled' });

/** Opens the settings under the message box: a sheet on a phone, always in sight on a wide screen. */
async function withSettings(view, act) {
  const { page, phone } = view;
  if (!phone) return act(page);
  await visible(page.getByRole('button', { name: 'Run options' })).click();
  const sheet = visible(page.getByRole('presentation').filter({ hasText: 'Model & parameters' }));
  await sheet.waitFor({ timeout: WAIT });
  const result = await act(sheet);
  await page.keyboard.press('Escape');
  await page.getByText('Model & parameters').filter({ visible: true }).waitFor({ state: 'detached', timeout: WAIT });
  return result;
}

/** The picker button at the top carries the AI's name too; the one under the message box comes last. */
const chip = (area, name) => area.getByRole('button', { name }).filter({ visible: true }).last();
const seeChip = (view, name) => withSettings(view, (area) => chip(area, name).waitFor({ timeout: WAIT }));

async function chooseEffort(view, level) {
  await withSettings(view, async (area) => {
    await chip(area, /^Effort: /).click();
    await view.page.getByRole('menuitem', { name: level, exact: true }).click();
    await chip(area, `Effort: ${level}`).waitFor({ timeout: WAIT });
    await picture(view, 'changed-effort');
  });
}

async function setParameters(view, fields) {
  await withSettings(view, async (area) => {
    await chip(area, /^(Parameters|Creativity: |Max output tokens: )/).click();
    const form = visible(view.page.getByRole('dialog', { name: 'Parameters' }));
    for (const [label, value] of Object.entries(fields)) await form.getByRole('textbox', { name: label }).fill(value);
    await picture(view, 'open-parameters');
    await form.getByRole('button', { name: 'Apply' }).click();
    await form.waitFor({ state: 'detached', timeout: WAIT });
  });
}

async function pickModel(view, button, name) {
  await visible(view.page.getByRole('button', { name: button, exact: true })).click();
  const dialog = view.page.getByRole('dialog').filter({ has: view.page.getByRole('tab', { name: 'Models' }) });
  await dialog.getByRole('tab', { name: 'Models' }).click();
  const card = dialog.getByText(name, { exact: true });
  await card.waitFor({ timeout: WAIT });
  await picture(view, 'open-picker');
  await card.click({ timeout: WAIT });
  await dialog.waitFor({ state: 'detached', timeout: WAIT });
}

/** Sends a message, waits for its answer, and returns what the stand-in AI was asked for it. */
async function ask(view, text) {
  const { page, received } = view;
  const number = received.length + 1;
  await visible(page.getByRole('textbox', { name: 'Message' })).fill(text);
  await page.keyboard.press('Enter');
  await visible(page.getByText(`Answer number ${number}.`, { exact: true })).waitFor({ timeout: WAIT });
  const { model, reasoning_effort: effort, max_tokens: maxTokens, temperature } = received[number - 1];
  return { model, effort, maxTokens, temperature };
}

async function openChat(view, id) {
  await gotoWithRetry(view.page, routeUrl(view.baseUrl, `chat?conversation=${encodeURIComponent(id)}`), view.log);
  await settle(view.page, view.log);
  await visible(view.page.getByRole('textbox', { name: 'Message' })).waitFor({ timeout: WAIT });
}

async function savedChats({ baseUrl }) {
  const listed = await request(baseUrl, 'v1/chat/conversations');
  return Array.isArray(listed) ? listed : listed.conversations;
}

const newestChat = async (view) => (await savedChats(view))
  .reduce((newest, chat) => (chat.createdAt > newest.createdAt ? chat : newest)).id;

async function openAgentChat(view) {
  const [id, now] = [randomUUID(), Date.now()];
  await request(view.baseUrl, 'v1/chat/conversations', 'POST', { id, title: 'Agent chat', flowId: view.agentId, createdAt: now, updatedAt: now });
  await openChat(view, id);
  return id;
}

async function allowQuickChat(view, allowed) {
  await gotoWithRetry(view.page, routeUrl(view.baseUrl, 'settings?section=modelAccess'), view.log);
  await settle(view.page, view.log);
  const allow = visible(view.page.getByRole('switch', { name: 'Allow Quick Chat' }));
  await allow.waitFor({ timeout: WAIT });
  if ((await allow.isChecked()) !== allowed) await allow.click();
  await visible(view.page.getByRole('switch', { name: 'Allow Quick Chat', checked: allowed })).waitFor({ timeout: WAIT });
  await settle(view.page, view.log);
  const deadline = Date.now() + WAIT;
  while (((await request(view.baseUrl, 'api/storage?key=speech_settings')).value?.modelAccess?.quickChat !== false) !== allowed) {
    if (Date.now() > deadline) throw new Error('The Quick Chat switch was not saved.');
    await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
}

/** Each stage acts like a user and checks what a user sees, and what reached the AI. */
export const STAGES = [
  {
    id: 'models-tab',
    title: 'The picker lists the connected AIs in its "Models" tab, and choosing one starts a chat with it',
    async run(view) {
      const { page, baseUrl, log, stub, names } = view;
      for (const [index, { name, provider }] of STAND_INS.entries()) {
        await request(baseUrl, 'api/model', 'POST', {
          name, displayName: names[index], provider, adapter: 'openai', baseUrl: stub.url, ApiKey: 'stand-in',
        });
      }
      view.savedBefore = await savedModels(view);
      await allowQuickChat(view, true);
      if ((await savedChats(view)).length === 0) {
        await gotoWithRetry(page, routeUrl(baseUrl, 'chat'), log);
        await settle(page, log);
        await pickModel(view, 'Select an agent, Persona or model', names[0]);
      } else {
        await openAgentChat(view);
        await pickModel(view, view.agentName, names[0]);
      }
      await visible(page.getByRole('textbox', { name: 'Message' })).waitFor({ timeout: WAIT });
      await seeChip(view, names[0]);
      await seeChip(view, 'Effort: Default');
      view.firstChat = await newestChat(view);
    },
  },
  {
    id: 'settings',
    title: 'A new effort and answer length reach the AI with the next message, together with the tool discovery',
    async run(view) {
      expectEqual(await ask(view, 'Hello.'), { model: STAND_INS[0].name }, 'Before any change');
      const tools = (view.received[0].tools ?? []).map((tool) => tool.function?.name ?? tool.name);
      if (!tools.some((name) => name.endsWith('discover_capabilities'))) throw new Error(`No tool discovery was offered: ${tools.join(', ')}`);
      await chooseEffort(view, 'High');
      expectEqual(await ask(view, 'Think harder.'), { model: STAND_INS[0].name, effort: 'high' }, 'After choosing the effort');
      await setParameters(view, { 'Max output tokens': '1234' });
      expectEqual(await ask(view, 'Shorter.'), { model: STAND_INS[0].name, effort: 'high', maxTokens: 1234 }, 'After choosing the length');
    },
  },
  {
    id: 'reload',
    title: 'The settings are still there after a reload, and still reach the AI',
    async run(view) {
      await openChat(view, view.firstChat);
      await seeChip(view, 'Effort: High');
      await seeChip(view, 'Max output tokens: 1234');
      expectEqual(await ask(view, 'Again.'), { model: STAND_INS[0].name, effort: 'high', maxTokens: 1234 }, 'After the reload');
    },
  },
  {
    id: 'switch-model',
    title: 'Another AI takes over in the same chat and gets only the settings it has',
    async run(view) {
      const { page, names } = view;
      await withSettings(view, async (area) => {
        await chip(area, names[0]).click();
        const dialog = page.getByRole('dialog', { name: 'Choose AI' });
        await dialog.getByText(names[1], { exact: true }).click({ timeout: WAIT });
        await dialog.waitFor({ state: 'detached', timeout: WAIT });
        await chip(area, names[1]).waitFor({ timeout: WAIT });
        await area.getByRole('button', { name: /^Effort: / }).waitFor({ state: 'detached', timeout: WAIT });
      });
      await setParameters(view, { Creativity: '0.7' });
      expectEqual(await ask(view, 'Who are you now?'), { model: STAND_INS[1].name, maxTokens: 1234, temperature: 0.7 }, 'After the switch');
      expectEqual(await newestChat(view), view.firstChat, 'The switch stays in the same chat');
      await pickModel(view, names[1], names[0]);
      expectEqual(await ask(view, 'And back.'), { model: STAND_INS[0].name, maxTokens: 1234 }, 'After switching back in the picker');
      await pickModel(view, names[0], names[1]);
      await setParameters(view, { Creativity: '0.7' });
    },
  },
  {
    id: 'while-answering',
    title: 'While a reply runs the settings wait, and afterwards they can be changed again',
    async run(view) {
      const { page, names } = view;
      view.slow = true;
      await visible(page.getByRole('textbox', { name: 'Message' })).fill('Take your time.');
      await page.keyboard.press('Enter');
      await withSettings(view, async (area) => {
        const locked = chip(area, names[1]);
        await locked.waitFor({ timeout: WAIT });
        await page.waitForFunction((element) => element.getAttribute('aria-disabled') === 'true', await locked.elementHandle(), { timeout: SLOW_REPLY_MS });
      });
      await visible(page.getByText(`Answer number ${view.received.length}.`, { exact: true })).waitFor({ timeout: WAIT });
      view.slow = false;
      await settle(page, view.log);
      await setParameters(view, { Creativity: '0.8' });
      await seeChip(view, /^Creativity: 0\.8/);
    },
  },
  {
    id: 'copy',
    title: '/fork copies the chat with its AI and settings; a change in the copy stays there',
    async run(view) {
      const { page, names } = view;
      await visible(page.getByRole('textbox', { name: 'Message' })).fill('/fork');
      await page.keyboard.press('Enter');
      await visible(page.getByText(/This is a copy of/)).waitFor({ timeout: WAIT });
      await seeChip(view, names[1]);
      await setParameters(view, { Creativity: '1.5' });
      expectEqual(await ask(view, 'Go on in the copy.'), { model: STAND_INS[1].name, maxTokens: 1234, temperature: 1.5 }, 'In the copy');
      const copy = await newestChat(view);
      await openChat(view, copy);
      await seeChip(view, /^Creativity: 1\.5/);
      expectEqual(await ask(view, 'Still the copy.'), { model: STAND_INS[1].name, maxTokens: 1234, temperature: 1.5 }, 'In the copy after a reload');
      await openChat(view, view.firstChat);
      await seeChip(view, /^Creativity: 0\.8/);
    },
  },
  {
    id: 'other-chats',
    title: 'From an agent chat the same AI starts a fresh chat with its saved settings; nothing leaked into the saved AIs',
    async run(view) {
      const { baseUrl, names } = view;
      const agentChat = await openAgentChat(view);
      await pickModel(view, view.agentName, names[0]);
      await seeChip(view, 'Effort: Default');
      expectEqual(await ask(view, 'A fresh chat.'), { model: STAND_INS[0].name }, 'In a fresh chat');
      if ((await newestChat(view)) === agentChat) throw new Error('Choosing an AI in an agent chat did not start a new chat.');
      expectEqual((await request(baseUrl, `v1/chat/conversations/${agentChat}`)).flowId, view.agentId, 'The agent chat keeps its agent');
      expectEqual(await savedModels(view), view.savedBefore, 'The saved AIs');
    },
  },
  {
    id: 'switched-off',
    title: 'With Quick Chat switched off the picker has no "Models" tab and the message box no settings',
    async run(view) {
      const { page, names } = view;
      await allowQuickChat(view, false);
      try {
        await openChat(view, view.firstChat);
        await visible(page.getByRole('button', { name: names[1] })).click();
        const dialog = page.getByRole('dialog', { name: 'Select an agent or Persona' });
        await dialog.getByRole('tab', { name: 'Agents' }).waitFor({ timeout: WAIT });
        expectEqual(await dialog.getByRole('tab', { name: 'Models' }).count(), 0, 'Models tabs');
        await page.keyboard.press('Escape');
        expectEqual(await page.getByRole('button', { name: /^(Parameters|Creativity: |Effort: )/ }).count(), 0, 'Settings under the message box');
        await save(page, 'shot', path.join(view.evidence, 'switched-off-chat.png'), view.log);
      } finally {
        await allowQuickChat(view, true);
      }
    },
  },
];

async function runStages({ view, evidence, report, log }) {
  for (const stage of STAGES) {
    const started = Date.now();
    const seconds = () => Number(((Date.now() - started) / 1000).toFixed(1));
    try {
      await stage.run(view);
      await save(view.page, 'shot', path.join(evidence, `${stage.id}.png`), log);
      await save(view.page, 'aria', path.join(evidence, `${stage.id}.yml`), log);
      report.stages.push({ id: stage.id, ok: true, seconds: seconds() });
      log(`✓ ${stage.title} (${seconds()}s)`);
    } catch (error) {
      report.stages.push({ id: stage.id, ok: false, seconds: seconds(), error: error.message.split('\n')[0] });
      log(`✗ ${stage.title}: ${error.message.split('\n').slice(0, 4).join(' | ')}`);
      await save(view.page, 'shot', path.join(evidence, `${stage.id}-failed.png`), log).catch(() => undefined);
      await save(view.page, 'aria', path.join(evidence, `${stage.id}-failed.yml`), log).catch(() => undefined);
      return false;
    }
  }
  return true;
}

export async function runChatModelCheck({ baseUrl, viewport, out, log = console.log }) {
  const received = [];
  const run = randomUUID().slice(0, 6);
  const view = {
    baseUrl, log, received, evidence: path.join('chat-model', out), phone: viewport.width < PHONE_WIDTH,
    names: STAND_INS.map(({ label }) => `${label} ${run}`),
  };
  view.stub = await startStubModel({
    async plan(body) {
      received.push(body);
      const number = received.length;
      if (view.slow) await new Promise((resolve) => { setTimeout(resolve, SLOW_REPLY_MS); });
      return { role: 'assistant', content: `Answer number ${number}.` };
    },
  });
  const report = { startedAt: new Date().toISOString(), baseUrl, viewport, stages: [], problems: [] };
  const browser = await loadChromium();
  let passed = false;
  try {
    const agents = await request(baseUrl, 'api/flow');
    const agent = (Array.isArray(agents) ? agents : agents.flows).find((flow) => flow.name === 'FLUJO');
    Object.assign(view, { agentId: agent?.id, agentName: agent?.name });
    const context = await browser.newContext({ viewport, locale: 'en-US' });
    await context.addInitScript(() => { try { localStorage.setItem('flujo.locale', 'en'); } catch { /* storage blocked */ } });
    view.page = await context.newPage();
    await closeSharingNoticeWhenShown(view.page);
    view.page.on('pageerror', (error) => report.problems.push(`page error: ${error.message}`));
    view.page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) report.problems.push(`console error: ${message.text().slice(0, 300)}`);
    });
    view.page.on('response', (response) => {
      if (response.status() >= 400) report.problems.push(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`);
    });
    view.page.on('requestfinished', (finished) => {
      const { responseStart } = finished.timing();
      if (responseStart > SLOW_REQUEST_MS) report.problems.push(`slow answer (${Math.round(responseStart)} ms): ${finished.method()} ${new URL(finished.url()).pathname}`);
    });
    passed = await runStages({ view, evidence: view.evidence, report, log });
  } finally {
    await browser.close();
    await view.stub.close();
    report.requests = received.map(({ model, reasoning_effort, max_tokens, temperature, tools }) => ({ model, reasoning_effort, max_tokens, temperature, tools: tools?.length ?? 0 }));
    const target = path.join(EVIDENCE_DIR, view.evidence, 'report.json');
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify({ ...report, finishedAt: new Date().toISOString(), passed }, null, 2)}\n`);
    log(`Report: ${target}`);
  }
  for (const problem of report.problems.slice(0, 20)) log(`! ${problem}`);
  return passed ? 0 : 1;
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const { command: name, options } = parseArgs(['run', ...argv]);
  if (name !== 'run' || options.help) {
    log(USAGE);
    return options.help ? 0 : 1;
  }
  const baseUrl = options['base-url'] || readState()?.baseUrl;
  if (!baseUrl) throw new Error('No instance to drive. Run "npm run drive -- launch" first, or pass --base-url.');
  if (new URL(baseUrl).port === '4200') throw new Error('Refusing to drive port 4200: it is the everyday FLUJO with real data.');
  const viewport = parseViewport(options.viewport);
  const out = typeof options.out === 'string' ? options.out : `${viewport.width}x${viewport.height}`;
  return runChatModelCheck({ baseUrl, viewport, out, log });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
