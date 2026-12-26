#!/usr/bin/env node
// Ultracode (#1706) as one repeatable browser check: with free local stand-in AIs, begin a chat,
// type "ultracode …" (highlighted in the message box), allow the plan, watch three helpers in the
// details, read the answer; stop a second workflow and continue it from its run log; see the
// helpers in the map of connected chats; and use /workflows, /ultracode and a saved command.
// It drives a throwaway FLUJO (`npm run drive -- launch`) like a user. How to run it:
// docs/feature-map/talk.md ("Ultracode").
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_DIR, gotoWithRetry, loadChromium, parseArgs, parseViewport, readState, routeUrl, save, settle,
} from '../flujo-drive.mjs';
import {
  chooseHowMuchItMayDo, closeDetails, detailsPanel, messageBox, question, sendMessage, showEverything, visible,
} from '../chat-page.mjs';

const WAIT = 240_000;
export const FIRST_WORKFLOW = 'Three checks';
export const SECOND_WORKFLOW = 'Slow checks';
export const HELPERS = ['alpha', 'beta', 'gamma'];
export const STOPPED_HELPERS = ['slow one', 'slow two'];

export const USAGE = `Usage: node scripts/first-journey/ultracode-check.mjs [--viewport WxH] [--base-url URL] [--out FOLDER]

Runs Ultracode workflows in a chat on a throwaway FLUJO started with "npm run drive -- launch"
(fresh data folder, never port 4200) with a local stand-in AI it starts itself. Screenshots and
accessibility snapshots of every stage, plus report.json, are saved under
${path.join(EVIDENCE_DIR, 'ultracode-check')}. Exit code 0 means every stage passed.`;

const firstScript = `export const meta = { name: '${FIRST_WORKFLOW}', description: 'Checks three things at once.', phases: [{ title: 'Check' }, { title: 'Sum up' }] };
phase('Check');
const results = await parallel(${JSON.stringify(HELPERS)}.map((name) => () => agent('Check ' + name, { label: name })));
phase('Sum up');
log('all three answered');
return results.join(' | ');`;

const secondScript = `export const meta = { name: '${SECOND_WORKFLOW}', phases: [{ title: 'Quick' }, { title: 'Slow' }] };
phase('Quick');
const quick = await agent('Check quick', { label: 'quick' });
phase('Slow');
const slow = await parallel([() => agent('Check slow one', { label: 'slow one' }), () => agent('Check slow two', { label: 'slow two' })]);
return [quick, ...slow].join(' | ');`;

const text = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : '';
const call = (name, args) => ({ id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });

/** The stand-in AI: the chat writes workflows when asked; helpers answer their checks. */
export async function planUltracode(body, { slowHelpers }) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const tools = (body?.tools ?? []).map((tool) => tool?.function ?? tool).filter((tool) => tool?.name);
  const lastUserIndex = messages.map((message) => message.role).lastIndexOf('user');
  const userText = lastUserIndex >= 0 ? text(messages[lastUserIndex].content) : '';
  const since = lastUserIndex >= 0 ? messages.slice(lastUserIndex + 1) : [];
  const toolResult = since.filter((message) => message.role === 'tool').at(-1);
  const check = /^Check (.+)$/.exec(userText.trim().split(/\r?\n/)[0]);
  if (check) {
    const name = check[1];
    if (/slow/.test(name) && slowHelpers.has(name)) await new Promise((resolve) => setTimeout(resolve, 45_000));
    else await new Promise((resolve) => setTimeout(resolve, 1_500));
    return { role: 'assistant', content: `${name} is fine` };
  }
  if (userText.startsWith('[Agent result from Workflow')) {
    return { role: 'assistant', content: `The workflow answered: ${userText.split('\n').slice(2).join(' ').slice(0, 200)}` };
  }
  if (/\bultracode\b/i.test(userText) && tools.some((tool) => tool.name === 'run_workflow') && !toolResult) {
    return { role: 'assistant', content: null, tool_calls: [call('run_workflow', { script: /slow/i.test(userText) ? secondScript : firstScript })] };
  }
  if (toolResult) return { role: 'assistant', content: 'The workflow is running; its result will arrive here.' };
  return { role: 'assistant', content: 'Hello from the Ultracode stand-in.' };
}

function startStub() {
  const slowHelpers = new Set(['slow one', 'slow two']);
  const events = [];
  return new Promise((resolve) => {
    const server = createServer(async (request, response) => {
      try {
        const route = new URL(request.url, 'http://stub').pathname.replace(/\/+$/, '');
        if (request.method === 'GET' && route.endsWith('/models')) {
          response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'ultracode-stub', object: 'model' }] }));
          return;
        }
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const message = await planUltracode(body, { slowHelpers });
        events.push({ calledTools: message.tool_calls?.map((item) => item.function.name) ?? [], answered: typeof message.content === 'string' });
        const identity = { id: `chatcmpl-${randomUUID()}`, created: Math.floor(Date.now() / 1000), model: body.model };
        const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };
        const finish = message.tool_calls ? 'tool_calls' : 'stop';
        if (body.stream) {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const emit = (chunk) => response.write(`data: ${JSON.stringify({ ...identity, object: 'chat.completion.chunk', ...chunk })}\n\n`);
          const delta = message.tool_calls
            ? { role: 'assistant', content: null, tool_calls: message.tool_calls.map((item, index) => ({ ...item, index })) }
            : { role: 'assistant', content: message.content };
          emit({ choices: [{ index: 0, delta, finish_reason: null }] });
          emit({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
          if (body.stream_options?.include_usage) emit({ choices: [], usage });
          response.end('data: [DONE]\n\n');
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ ...identity, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage }));
      } catch (error) {
        response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: String(error) } }));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}/v1`, events, slowHelpers, close: () => server.close(),
    }));
  });
}

const seeText = (page, value, timeout = WAIT) => page.getByText(value).filter({ visible: true }).first().waitFor({ timeout });
const openWorkflow = (page, name) => showEverything(page, `Workflow: ${name}`);
const plan = (page) => question(page, 'Start this workflow with several helpers?');

async function postJson(baseUrl, route, body) {
  const response = await fetch(routeUrl(baseUrl, route), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(WAIT),
  });
  const payload = await response.text();
  if (!response.ok) throw new Error(`POST ${route}: ${response.status} ${payload.slice(0, 300)}`);
  return JSON.parse(payload);
}

export const STAGES = [
  {
    id: 'new-chat',
    title: 'Connect the stand-in AI and begin a chat with it that asks first',
    async run({ page, baseUrl, log, stub, notes }) {
      const run = randomUUID().slice(0, 6);
      // A stand-in AI of an earlier run points at a server that is gone.
      const listed = await fetch(routeUrl(baseUrl, 'api/model'), { signal: AbortSignal.timeout(WAIT) }).then((response) => response.json());
      for (const old of (Array.isArray(listed) ? listed : listed.models ?? []).filter((item) => item.name === 'ultracode-stub')) {
        await fetch(routeUrl(baseUrl, `api/model/${old.id}`), { method: 'DELETE', signal: AbortSignal.timeout(WAIT) }).catch(() => undefined);
      }
      const model = await postJson(baseUrl, 'api/model', { name: 'ultracode-stub', displayName: `Stand-in AI ${run}`, provider: 'ollama', baseUrl: stub.url, ApiKey: 'ollama' });
      notes.modelId = model.id;
      await gotoWithRetry(page, routeUrl(baseUrl, `?ai=${encodeURIComponent(model.id)}`), log);
      await settle(page, log);
      await visible(page.getByRole('button', { name: `Who answers: Stand-in AI ${run}` })).waitFor({ timeout: WAIT });
      await chooseHowMuchItMayDo(page, 'Ask first');
    },
  },
  {
    id: 'typed-word',
    title: 'Type "ultracode" in a message: the word is highlighted',
    async run({ page }) {
      await messageBox(page).fill(`ultracode: check ${HELPERS.join(', ')}`);
      await page.locator('mark').filter({ hasText: 'ultracode' }).first().waitFor({ state: 'attached', timeout: WAIT });
      await page.keyboard.press('Enter');
    },
  },
  {
    id: 'plan-card',
    title: 'The question shows the planned phases and the whole script on demand; "Allow" starts the workflow',
    async run({ page }) {
      await plan(page).getByText(FIRST_WORKFLOW, { exact: true }).waitFor({ timeout: WAIT });
      await plan(page).getByText('Sum up').first().waitFor({ timeout: WAIT });
      await plan(page).getByRole('button', { name: 'Show the whole request' }).click();
      await plan(page).getByText("phase('Check')", { exact: false }).waitFor({ timeout: WAIT });
      await plan(page).getByRole('button', { name: 'Allow', exact: true }).click();
      await seeText(page, 'The workflow is running; its result will arrive here.');
    },
  },
  {
    id: 'live-card',
    title: 'The details show the phases and the three helpers with state, time and tokens',
    async run({ page, notes }) {
      const panel = await openWorkflow(page, FIRST_WORKFLOW);
      for (const helper of HELPERS) await panel.getByText(helper, { exact: true }).first().waitFor({ timeout: WAIT });
      await panel.getByText(/^Done/).first().waitFor({ timeout: WAIT });
      await panel.getByText('all three answered').waitFor({ timeout: WAIT });
      notes.firstWorkflow = (await panel.innerText()).replace(/\s+/g, ' ').slice(0, 400);
      await closeDetails(page);
    },
  },
  {
    id: 'answer',
    title: 'The result reaches the chat and the AI answers with it',
    async run({ page }) {
      await seeText(page, 'Result from Workflow: Three checks');
      await seeText(page, 'The workflow answered:');
      await seeText(page, 'alpha is fine | beta is fine | gamma is fine', WAIT).catch(async () => {
        await seeText(page, 'alpha is fine');
      });
    },
  },
  {
    id: 'stop-continue',
    title: 'Stop a second workflow while two helpers are slow, then continue it from its run log',
    async run({ page, stub }) {
      await sendMessage(page, 'ultracode: slow checks please');
      await plan(page).getByText(SECOND_WORKFLOW, { exact: true }).waitFor({ timeout: WAIT });
      await plan(page).getByRole('button', { name: 'Allow', exact: true }).click();
      const panel = await openWorkflow(page, SECOND_WORKFLOW);
      await panel.getByText('slow one', { exact: true }).first().waitFor({ timeout: WAIT });
      await panel.getByText('slow two', { exact: true }).first().waitFor({ timeout: WAIT });
      await panel.getByRole('button', { name: 'Stop everything' }).click();
      await panel.getByText(/^Stopped/).first().waitFor({ timeout: WAIT });
      stub.slowHelpers.clear();
      await panel.getByRole('button', { name: 'Continue' }).click();
      await panel.getByText(/^Done/).first().waitFor({ timeout: WAIT });
      await panel.getByText('from the run log').first().waitFor({ timeout: WAIT });
      await closeDetails(page);
      await seeText(page, 'Result from Workflow: Slow checks');
    },
  },
  {
    id: 'reload-run-log',
    title: 'After the page reloads, the workflow still says which helpers came from the run log',
    async run({ page }) {
      await page.reload();
      await settle(page);
      const panel = await openWorkflow(page, SECOND_WORKFLOW);
      await panel.getByText(/^Done/).first().waitFor({ timeout: WAIT });
      await panel.getByText('from the run log').first().waitFor({ timeout: WAIT });
    },
  },
  {
    id: 'commands',
    title: '/workflows lists the runs, /ultracode on shows in /status, and a saved command runs',
    async run({ page }) {
      const panel = detailsPanel(page);
      await panel.getByRole('button', { name: 'Save as command' }).click();
      await panel.getByRole('textbox', { name: 'Command name' }).fill('slow-checks');
      await panel.getByRole('button', { name: 'Save', exact: true }).click();
      await panel.getByText('Saved. Type /slow-checks', { exact: false }).waitFor({ timeout: WAIT });
      await closeDetails(page);
      await sendMessage(page, '/workflows');
      await seeText(page, 'Workflows of this chat');
      await seeText(page, `${FIRST_WORKFLOW}: finished`);
      await sendMessage(page, '/ultracode on');
      await seeText(page, 'Ultracode is on for this chat.');
      await sendMessage(page, '/status');
      await seeText(page, 'Ultracode is on: the AI may run workflows with many helpers.');
      await page.reload();
      await settle(page);
      await sendMessage(page, '/slow-checks go');
      await seeText(page, `The workflow "${SECOND_WORKFLOW}" started.`);
    },
  },
  {
    id: 'connected-chats',
    title: 'The helpers show in the map of connected chats, and a stopped helper is not called failed',
    async run({ page, baseUrl, log }) {
      const map = new URL(page.url());
      map.searchParams.set('details', 'map');
      await gotoWithRetry(page, routeUrl(baseUrl, 'chain-chat'), log);
      await seeText(page, 'Connected chats');
      await gotoWithRetry(page, map.href, log);
      await settle(page, log);
      const panel = detailsPanel(page);
      for (const helper of HELPERS) await panel.getByRole('button', { name: new RegExp(`\\b${helper}\\b`) }).first().waitFor({ timeout: WAIT });
      for (const helper of STOPPED_HELPERS) {
        for (const state of ['Stopped', 'Done']) {
          await panel.getByRole('button', { name: new RegExp(`${helper}.*${state}$`) }).first().waitFor({ timeout: WAIT });
        }
      }
      const failed = await panel.getByText('Failed').count();
      if (failed > 0) throw new Error(`Expected no helper to be called failed after stopping and continuing, but found ${failed}.`);
    },
  },
];

export async function runUltracodeCheck({ baseUrl, viewport, out, log = console.log }) {
  const stub = await startStub();
  const evidence = path.join('ultracode-check', out);
  const report = { startedAt: new Date().toISOString(), baseUrl, viewport, stubModel: stub.url, stages: [], notes: {}, problems: [] };
  const browser = await loadChromium();
  let failed = false;
  try {
    const context = await browser.newContext({ viewport, locale: 'en-US' });
    await context.addInitScript(() => { try { localStorage.setItem('flujo.locale', 'en'); } catch { /* storage blocked */ } });
    const page = await context.newPage();
    page.on('pageerror', (error) => report.problems.push(`page error: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') report.problems.push(`console error: ${message.text().slice(0, 300)}`);
    });
    for (const stage of STAGES) {
      const started = Date.now();
      try {
        await stage.run({ page, baseUrl, log, stub, notes: report.notes });
        await save(page, 'shot', path.join(evidence, `${stage.id}.png`), log);
        await save(page, 'aria', path.join(evidence, `${stage.id}.yml`), log);
        report.stages.push({ id: stage.id, ok: true, seconds: (Date.now() - started) / 1000 });
        log(`✓ ${stage.title} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
      } catch (error) {
        failed = true;
        report.stages.push({ id: stage.id, ok: false, seconds: (Date.now() - started) / 1000, error: error.message.split('\n')[0] });
        log(`✗ ${stage.title}: ${error.message.split('\n')[0]}`);
        await save(page, 'shot', path.join(evidence, `${stage.id}-failed.png`), log).catch(() => undefined);
        await save(page, 'aria', path.join(evidence, `${stage.id}-failed.yml`), log).catch(() => undefined);
        break;
      }
    }
  } finally {
    await browser.close();
    report.stubCalls = stub.events.slice(-100);
    stub.close();
    const target = path.join(EVIDENCE_DIR, evidence, 'report.json');
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify({ ...report, finishedAt: new Date().toISOString(), passed: !failed }, null, 2)}\n`);
    log(`Report: ${target}`);
  }
  for (const problem of report.problems.slice(0, 20)) log(`! ${problem}`);
  return failed ? 1 : 0;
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
  return runUltracodeCheck({ baseUrl, viewport, out, log });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
