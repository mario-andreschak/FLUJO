#!/usr/bin/env node
// Who answers in a chat as one repeatable browser check: choose an AI, change it and its settings
// in the setup of the chat, and read in the request the stand-in AI received that the change
// reached it. It drives a throwaway FLUJO (`npm run drive -- launch`) like a user. How to run it:
// docs/feature-map/talk.md ("Who answers, and how").
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_DIR, gotoWithRetry, loadChromium, parseArgs, parseViewport, readState, routeUrl, save, settle,
} from '../flujo-drive.mjs';
import { messageBox, openSetup, sendMessage, visible } from '../chat-page.mjs';
import { startStubModel } from './stub-model.mjs';

const WAIT = 30_000;
const SLOW_REPLY_MS = 6_000;
const SLOW_REQUEST_MS = 3_000;
/** Both stand-ins have an effort setting; only the second has Creativity. */
const STAND_INS = [
  { name: 'gpt-5', label: 'Thinking stand-in', provider: 'openai' },
  { name: 'chat-model-plain', label: 'Plain stand-in', provider: 'ollama' },
];

export const USAGE = `Usage: node scripts/first-journey/chat-model-check.mjs [--viewport WxH] [--base-url URL] [--out FOLDER]

Chooses who answers in the chats of a throwaway FLUJO started with "npm run drive -- launch" (never
port 4200), changes the AI, how hard it thinks and its other settings, and checks that the next message
uses them, that a reload keeps them, and that other chats and the saved AI stay as they were. It starts its own free stand-in AI. Screenshots, accessibility snapshots and report.json are saved
under ${path.join(EVIDENCE_DIR, 'chat-model')}. Exit code 0 means every stage passed.`;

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

/** Opens the setup of the chat, acts in it and closes it again. */
async function inSetup({ page }, act) {
  const sheet = await openSetup(page);
  await act(sheet);
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached', timeout: WAIT });
}

const whoAnswers = ({ page }, name) => visible(page.getByRole('button', { name: `Who answers: ${name}` })).waitFor({ timeout: WAIT });

async function chooseWhoAnswers(view, name) {
  await inSetup(view, async (sheet) => {
    await sheet.getByRole('button', { name: /^Who answers/ }).click();
    await picture(view, 'who-answers');
    await sheet.getByRole('button', { name: new RegExp(`^${name}`) }).click({ timeout: WAIT });
    await sheet.getByRole('button', { name: new RegExp(`^Who answers ${name}`) }).waitFor({ timeout: WAIT });
  });
  await whoAnswers(view, name);
}

const HOW_HARD = 'How hard it thinks';
const LONGEST = 'Longest answer (tokens)';
const CREATIVITY = 'Creativity';

async function chooseHowHardItThinks(view, level) {
  await inSetup(view, async (sheet) => {
    await sheet.getByRole('combobox', { name: HOW_HARD }).click({ timeout: WAIT });
    await view.page.getByRole('option', { name: level, exact: true }).click();
    await sheet.getByRole('combobox', { name: HOW_HARD }).filter({ hasText: level }).waitFor({ timeout: WAIT });
    await picture(view, 'how-hard');
  });
}

const write = (view, field, value) => inSetup(view, async (sheet) => {
  await sheet.getByRole('textbox', { name: field }).fill(value, { timeout: WAIT });
  await sheet.getByRole('textbox', { name: field }).blur();
});

/** What the setup shows for these fields. */
const expectSetup = (view, expected) => inSetup(view, async (sheet) => {
  for (const [field, value] of Object.entries(expected)) {
    const control = field === HOW_HARD
      ? sheet.getByRole('combobox', { name: field }).filter({ hasText: value })
      : sheet.getByRole('textbox', { name: field });
    await control.waitFor({ timeout: WAIT });
    if (field !== HOW_HARD) expectEqual(await control.inputValue(), value, field);
  }
});

/** Sends a message, waits for its answer, and returns what the stand-in AI was asked for it. */
async function ask(view, text) {
  const { page, received } = view;
  const number = received.length + 1;
  await sendMessage(page, text);
  await visible(page.getByText(`Answer number ${number}.`, { exact: true })).waitFor({ timeout: WAIT });
  const { model, reasoning_effort: effort, max_tokens: maxTokens, temperature } = received[number - 1];
  return { model, effort, maxTokens, temperature };
}

async function openChat(view, id) {
  await gotoWithRetry(view.page, routeUrl(view.baseUrl, `chat?conversation=${encodeURIComponent(id)}`), view.log);
  await settle(view.page, view.log);
  await messageBox(view.page).waitFor({ timeout: WAIT });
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

async function allowChatsWithoutAgent(view, allowed) {
  await gotoWithRetry(view.page, routeUrl(view.baseUrl, 'settings?section=modelAccess'), view.log);
  await settle(view.page, view.log);
  const allow = visible(view.page.getByRole('switch', { name: 'Chats may use an AI without an agent' }));
  await allow.waitFor({ timeout: WAIT });
  if ((await allow.isChecked()) !== allowed) await allow.click();
  await visible(view.page.getByRole('switch', { name: 'Chats may use an AI without an agent', checked: allowed })).waitFor({ timeout: WAIT });
  await settle(view.page, view.log);
  const deadline = Date.now() + WAIT;
  while (((await request(view.baseUrl, 'api/storage?key=speech_settings')).value?.modelAccess?.quickChat !== false) !== allowed) {
    if (Date.now() > deadline) throw new Error('The switch was not saved.');
    await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
}

/** Each stage acts like a user and checks what a user sees, and what reached the AI. */
export const STAGES = [
  {
    id: 'first-ai',
    title: 'A new chat begins with the AI one chooses',
    async run(view) {
      const { baseUrl, log, page, stub, names } = view;
      for (const [index, { name, provider }] of STAND_INS.entries()) {
        await request(baseUrl, 'api/model', 'POST', {
          name, displayName: names[index], provider, adapter: 'openai', baseUrl: stub.url, ApiKey: 'stand-in',
        });
      }
      view.savedBefore = await savedModels(view);
      await allowChatsWithoutAgent(view, true);
      await gotoWithRetry(page, routeUrl(baseUrl, ''), log);
      await settle(page, log);
      await chooseWhoAnswers(view, names[0]);
      expectEqual(await ask(view, 'Hello.'), { model: STAND_INS[0].name }, 'Before any change');
      const tools = (view.received[0].tools ?? []).map((tool) => tool.function?.name ?? tool.name);
      if (!tools.some((name) => name.endsWith('discover_capabilities'))) throw new Error(`No tool discovery was offered: ${tools.join(', ')}`);
      view.firstChat = await newestChat(view);
    },
  },
  {
    id: 'settings',
    title: 'How hard it thinks and the longest answer reach the AI with the next message',
    async run(view) {
      await chooseHowHardItThinks(view, 'High');
      expectEqual(await ask(view, 'Think harder.'), { model: STAND_INS[0].name, effort: 'high' }, 'After choosing how hard it thinks');
      await write(view, LONGEST, '1234');
      expectEqual(await ask(view, 'Shorter.'), { model: STAND_INS[0].name, effort: 'high', maxTokens: 1234 }, 'After choosing the length');
    },
  },
  {
    id: 'reload',
    title: 'The settings are still there after a reload, and still reach the AI',
    async run(view) {
      await openChat(view, view.firstChat);
      await expectSetup(view, { [HOW_HARD]: 'High', [LONGEST]: '1234' });
      expectEqual(await ask(view, 'Again.'), { model: STAND_INS[0].name, effort: 'high', maxTokens: 1234 }, 'After the reload');
    },
  },
  {
    id: 'another-ai',
    title: 'Another AI takes over in the same chat and gets only the settings it has',
    async run(view) {
      const { names } = view;
      await chooseWhoAnswers(view, names[1]);
      await write(view, CREATIVITY, '0.7');
      expectEqual(await ask(view, 'Who are you now?'), { model: STAND_INS[1].name, effort: 'high', maxTokens: 1234, temperature: 0.7 }, 'After the change');
      expectEqual(await newestChat(view), view.firstChat, 'The change stays in the same chat');
      await chooseWhoAnswers(view, names[0]);
      expectEqual(await ask(view, 'And back.'), { model: STAND_INS[0].name, effort: 'high', maxTokens: 1234 }, 'After changing back');
      await chooseWhoAnswers(view, names[1]);
      await write(view, CREATIVITY, '0.7');
    },
  },
  {
    id: 'while-answering',
    title: 'While an answer is written the setup can be changed, and it counts from the next message',
    async run(view) {
      const { page } = view;
      view.slow = true;
      await sendMessage(page, 'Take your time.');
      await visible(page.getByRole('button', { name: 'Stop', exact: true })).waitFor({ timeout: WAIT });
      await write(view, CREATIVITY, '0.8');
      await visible(page.getByText(`Answer number ${view.received.length}.`, { exact: true })).waitFor({ timeout: WAIT });
      view.slow = false;
      expectEqual(view.received.at(-1).temperature, 0.7, 'The answer that was being written');
      expectEqual(await ask(view, 'And now?'), { model: STAND_INS[1].name, effort: 'high', maxTokens: 1234, temperature: 0.8 }, 'The next message');
    },
  },
  {
    id: 'copy',
    title: '/fork copies the chat with its setup; a change in the copy stays there',
    async run(view) {
      const { page, names } = view;
      const inCopy = { model: STAND_INS[1].name, effort: 'high', maxTokens: 1234, temperature: 1.5 };
      await sendMessage(page, '/fork');
      await visible(page.getByText(/This is a copy of/)).waitFor({ timeout: WAIT });
      await whoAnswers(view, names[1]);
      await write(view, CREATIVITY, '1.5');
      expectEqual(await ask(view, 'Go on in the copy.'), inCopy, 'In the copy');
      await openChat(view, await newestChat(view));
      await expectSetup(view, { [CREATIVITY]: '1.5' });
      expectEqual(await ask(view, 'Still the copy.'), inCopy, 'In the copy after a reload');
      await openChat(view, view.firstChat);
      await expectSetup(view, { [CREATIVITY]: '0.8' });
    },
  },
  {
    id: 'agent-to-ai',
    title: 'A chat with an agent goes on with an AI and its saved settings; nothing leaked into the saved AIs',
    async run(view) {
      const { baseUrl, names } = view;
      const agentChat = await openAgentChat(view);
      await whoAnswers(view, view.agentName);
      await chooseWhoAnswers(view, names[0]);
      expectEqual(await ask(view, 'Go on without the agent.'), { model: STAND_INS[0].name }, 'After the agent');
      expectEqual(await newestChat(view), agentChat, 'The change stays in the same chat');
      expectEqual(await savedModels(view), view.savedBefore, 'The saved AIs');
    },
  },
  {
    id: 'agents-only',
    title: 'When every chat needs an agent, only agents can be chosen, and the page says where to change that',
    async run(view) {
      const { page, names } = view;
      await allowChatsWithoutAgent(view, false);
      try {
        await openChat(view, view.firstChat);
        await visible(page.getByRole('button', { name: /^Who answers: / })).click();
        const chooser = visible(page.getByRole('dialog', { name: 'Who answers' }));
        await chooser.getByRole('button', { name: new RegExp(`^${view.agentName}`) }).waitFor({ timeout: WAIT });
        await chooser.getByText('Here every chat needs an agent.').waitFor({ timeout: WAIT });
        expectEqual(await chooser.getByRole('button', { name: new RegExp(`^${names[0]}`) }).count(), 0, 'AIs to choose');
        await picture(view, 'agents-only');
        await page.keyboard.press('Escape');
      } finally {
        await allowChatsWithoutAgent(view, true);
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
    baseUrl, log, received, evidence: path.join('chat-model', out),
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
