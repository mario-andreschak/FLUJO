#!/usr/bin/env node
// The tool result size limit (#1226, #1491) checked the way a person uses it, in a browser on a
// throwaway FLUJO from the production build with a local stand-in model: a new workspace sends an
// agent's 110 KB tool result whole and only once, the Settings slider moves to 32 KB and stays there, the same run
// then gets the result behind a flujo://run/ link, and the agent's AI step with its own "Keep results
// in full" gets the whole result again. Screenshots, page snapshots and report.json are saved per stage.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVIDENCE_DIR, gotoWithRetry, loadChromium, parseArgs, routeUrl, save, settle } from './flujo-drive.mjs';
import { startProductionFlujo } from './first-journey/production.mjs';
import { STUB_MODEL_ID, planCompletion, startStubModel } from './first-journey/stub-model.mjs';

export const USAGE = `Usage: node scripts/tool-result-limit-check.mjs [--out FOLDER]

Starts its own FLUJO from the production build ("npm run build" first) with an empty data folder and
a local stand-in model, then checks the tool result size limit in the browser: the default that
sends results whole, the Settings slider, a run whose big tool result is moved, and an agent step
that keeps results in full. Proof is saved under ${path.join(EVIDENCE_DIR, 'tool-result-limit')}.
Exit code 0 means every stage passed.`;

export const BIG_FILE = 'big-log.txt';
export const END_MARKER = 'END OF THE BIG LOG 1226';
export const NAMES = Object.freeze({
  ai: 'Limit check AI',
  agent: 'Big log reader',
  app: 'filesystem',
  goal: `Use the connected app to read ${BIG_FILE} and say how it ends.`,
  question: `Read ${BIG_FILE} with read_file and tell me how it ends.`,
});
/** The log's first line names a Windows folder, so the model's copy shows how often it was escaped. */
export const LOG_FOLDER = 'C:\\logs';
/**
 * About 105 KB of text. The filesystem app answers with it as JSON text and again as structured data;
 * the model gets that JSON text once (#1863), about 110 KB, like a long command output: far over the
 * 32 KB the check sets, and under the 256 KB safety net of a model that does not state its context
 * window, so the default sends it whole.
 */
export function bigLog() {
  const lines = Array.from({ length: 2600 },(_, index) => `log line ${String(index).padStart(4, '0')}: everything is fine so far`);
  return `written to ${LOG_FOLDER}\\${BIG_FILE}\n${lines.join('\n')}\n${END_MARKER}\n`;
}
export const MOVED_REPLY = 'The result was moved to';
export const ONCE_REPLY = 'It came once, escaped once.';

const times = (count) => (count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`);

/** How many copies of the log reached the model, and how many JSON layers its folder name went through. */
export function describeArrival(resultText) {
  const copies = resultText.split(END_MARKER).length - 1;
  const slashes = /C:(\\+)logs/.exec(resultText)?.[1].length ?? 0;
  return `It came ${times(copies)}, escaped ${times(Math.round(Math.log2(Math.max(1, slashes))))}.`;
}
/** The filesystem app reads a file over 100 KB whole only with this reserved pattern. */
export const READ_WHOLE_FILE = '*';
export const FULL_REPLY = 'The whole result arrived:';
const WAIT = 120_000;

function text(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : JSON.stringify(content ?? '');
}

/**
 * The stand-in model: asked about the big log, it reads the file with the app's read tool, then says
 * whether the result reached it moved (quoting the flujo://run/ link) or whole (quoting its last line).
 * Everything else is the first-use journey's stub.
 */
export function planLimitCompletion(body, folder) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const lastUser = messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === 'user').at(-1);
  if (!lastUser || !text(lastUser.message.content).includes(BIG_FILE)) return planCompletion(body);
  const tools = (Array.isArray(body?.tools) ? body.tools : []).map((tool) => tool?.function ?? tool).filter((tool) => tool?.name);
  const reader = tools.find((tool) => /(?:^|_)read_(?:text_)?file$/.test(tool.name));
  const result = messages.slice(lastUser.index + 1).filter((message) => message.role === 'tool').at(-1);
  if (!result && reader) {
    return {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: `call_${Date.now()}`, type: 'function', function: { name: reader.name, arguments: JSON.stringify({ path: path.join(folder, BIG_FILE), pattern: READ_WHOLE_FILE }) } }],
    };
  }
  const resultText = text(result?.content);
  const link = /flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/.exec(resultText)?.[0];
  if (link) return { role: 'assistant', content: `${MOVED_REPLY} \`${link}\`` };
  if (resultText.includes(END_MARKER)) {
    return { role: 'assistant', content: `${FULL_REPLY} ${resultText.length} characters ending with "${END_MARKER}". ${describeArrival(resultText)}` };
  }
  return { role: 'assistant', content: `I could not read ${BIG_FILE}.` };
}

const visible = (locator) => locator.filter({ visible: true }).first();
const button = (page, name, exact = false) => visible(page.getByRole('button', { name, exact }));

async function seeText(page, wanted, timeout = WAIT) {
  await page.getByText(wanted).filter({ visible: true }).first().waitFor({ timeout });
}

async function openRunningAndLimits(page, baseUrl, log) {
  await gotoWithRetry(page, routeUrl(baseUrl, 'settings'), log);
  await settle(page, log);
  await button(page, 'Running and limits', true).click();
  await visible(page.getByRole('slider', { name: 'Move large tool results to a resource' })).waitFor({ timeout: WAIT });
}

async function ask(page, question, reply) {
  await visible(page.getByRole('textbox', { name: 'Message' })).fill(question);
  await button(page, 'Send message', true).click();
  await seeText(page, reply);
}

/** Finds the agent with the search box, as a person with several agents would, and presses a button on its card. */
async function openAgentCard(page, action) {
  await visible(page.getByRole('textbox', { name: 'Search agents…' })).fill(NAMES.agent);
  await visible(page.getByText('1 of 2 agents')).waitFor({ timeout: WAIT });
  await button(page, action, true).click();
}

async function openStepSettings(page, baseUrl, log, notes) {
  await gotoWithRetry(page, routeUrl(baseUrl, 'flows'), log);
  await settle(page, log);
  await openAgentCard(page, 'Edit');
  await settle(page, log);
  const expert = visible(page.getByRole('switch', { name: 'Expert view' }));
  if (!(await expert.isChecked())) await expert.click();
  await settle(page, log);
  // Canvas steps have no names of their own; the AI step is the node that shows the agent's goal step.
  const steps = page.getByRole('group').filter({ has: page.locator('[aria-roledescription="node"]') }).or(page.locator('[aria-roledescription="node"]'));
  const aiStep = visible(steps.filter({ hasText: /AI|goal|Goal/ }));
  notes.aiStepText = (await aiStep.innerText()).replace(/\s+/g, ' ').slice(0, 120);
  await aiStep.click();
  await button(page, /Full settings/).click();
  await visible(page.getByRole('tab', { name: 'Input / output' })).click();
}

const SLIDER = 'Move large tool results to a resource';

async function sliderText(page) {
  return visible(page.getByRole('slider', { name: SLIDER })).getAttribute('aria-valuetext');
}

/**
 * Moves the slider up with the keyboard, as a person can: each arrow is one stop and saves.
 * Waits until the server has the choice, so a reload right after cannot beat the save.
 */
async function chooseStop(page, stepsUp, wanted, stored) {
  const slider = visible(page.getByRole('slider', { name: SLIDER }));
  await slider.focus();
  for (let step = 0; step < stepsUp; step++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(async (want) => {
    const response = await fetch('/api/tool-result-limit');
    const { settings } = await response.json();
    return Object.entries(want).every(([key, value]) => settings?.[key] === value);
  }, stored, { timeout: WAIT, polling: 500 });
  await seeText(page, 'Saved. The next tool call uses the new setting.');
  const shown = await sliderText(page);
  if (shown !== wanted) throw new Error(`The slider shows "${shown}" instead of "${wanted}".`);
}

/** Each stage acts like a person and checks what a person would see. */
export const STAGES = [
  {
    id: 'default-off',
    title: 'Settings: a new workspace sends tool results whole (the slider is at "Off")',
    async run({ page, baseUrl, log }) {
      await openRunningAndLimits(page, baseUrl, log);
      const shown = await sliderText(page);
      if (shown !== 'Off') throw new Error(`A new workspace shows "${shown}"; the limit must be off by default.`);
      await seeText(page, 'Off: every tool result goes to the model whole.');
      await seeText(page, 'Safety net, always on');
    },
  },
  {
    id: 'connect-ai',
    title: 'Connect the local stand-in AI',
    async run({ page, baseUrl, log, model }) {
      await gotoWithRetry(page, baseUrl, log);
      await settle(page, log);
      const close = button(page, 'Close tour', true);
      if (await close.isVisible().catch(() => false)) await close.click();
      await visible(page.getByRole('link', { name: 'Connect AI' })).click();
      await settle(page, log);
      await visible(page.getByRole('dialog', { name: 'Add an AI' })).waitFor({ timeout: WAIT });
      await button(page, 'Another provider or address').click();
      await visible(page.getByLabel('Name', { exact: true })).fill(NAMES.ai);
      await visible(page.getByRole('combobox', { name: 'Service' })).click();
      await visible(page.getByRole('option', { name: 'Ollama', exact: true })).click();
      await visible(page.getByLabel('Address', { exact: true })).fill(model.url);
      await visible(page.getByLabel('Model at this service')).fill(STUB_MODEL_ID);
      await button(page, /^Connect$/).click();
      await visible(page.getByRole('heading', { name: NAMES.ai })).waitFor({ timeout: WAIT });
      await seeText(page, NAMES.ai);
      await settle(page, log);
    },
  },
  {
    id: 'big-result-whole-by-default',
    title: 'Run an agent whose tool returns about 110 KB: with the default the model gets all of it, once',
    async run({ page, baseUrl, log }) {
      await gotoWithRetry(page, routeUrl(baseUrl, 'flows'), log);
      await settle(page, log);
      await button(page, 'Start simple').click();
      await seeText(page, 'Build it like a simple recipe.');
      await button(page, 'No, I’ll build it myself').click();
      await visible(page.getByLabel('Workflow goal')).fill(NAMES.goal);
      await button(page, 'Create goal step').click();
      await button(page, 'Add an app').click();
      await visible(page.getByRole('dialog', { name: 'Choose an app' }).getByRole('button', { name: new RegExp(`^${NAMES.app}\\b`) })).click();
      await visible(page.getByLabel('Agent name')).fill(NAMES.agent);
      await button(page, 'Try my agent').click();
      await page.waitForURL(/\/chat/, { timeout: WAIT });
      await settle(page, log);
      await ask(page, NAMES.question, FULL_REPLY);
      await seeText(page, END_MARKER);
      await seeText(page, ONCE_REPLY);
    },
  },
  {
    id: 'settings-limit',
    title: 'Settings: slide to "Automatic", then to 32 KB, and keep it after a reload',
    async run({ page, baseUrl, log }) {
      await openRunningAndLimits(page, baseUrl, log);
      await chooseStop(page, 1, 'Automatic (based on the model)', { toolResultTruncationEnabled: true, toolResultLimitMode: 'auto' });
      await seeText(page, 'Between 16 KB and 64 KB');
      await chooseStop(page, 1, '32 KB', { toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 });
      await seeText(page, 'Results larger than 32 KB are moved to a resource.');
      await openRunningAndLimits(page, baseUrl, log);
      const kept = await sliderText(page);
      if (kept !== '32 KB') throw new Error(`After a reload the slider shows "${kept}".`);
    },
  },
  {
    id: 'big-result-moved',
    title: 'Run the agent again: the model now gets a flujo://run/ link instead of the 110 KB',
    async run({ page, baseUrl, log }) {
      await gotoWithRetry(page, routeUrl(baseUrl, 'flows'), log);
      await settle(page, log);
      await openAgentCard(page, 'Use');
      await page.waitForURL(/\/chat/, { timeout: WAIT });
      await settle(page, log);
      await ask(page, NAMES.question, MOVED_REPLY);
      await seeText(page, 'flujo://run/');
    },
  },
  {
    id: 'step-keeps-full',
    title: 'Give the agent\'s AI step "Keep results in full": the next run gets the whole result',
    async run({ page, baseUrl, log, notes }) {
      await openStepSettings(page, baseUrl, log, notes);
      const limit = visible(page.getByRole('combobox', { name: 'Tool result size limit' }));
      await limit.click();
      await visible(page.getByRole('option', { name: 'Custom size' })).click();
      const size = visible(page.getByRole('spinbutton', { name: 'Size limit for this step (KB)' }));
      await size.fill('0');
      await seeText(page, 'Enter a whole number of kilobytes from 1 to 102,400.');
      if (await button(page, 'Save changes', true).isEnabled()) throw new Error('"Save changes" stayed enabled for 0 KB.');
      await limit.click();
      await visible(page.getByRole('option', { name: 'Keep results in full' })).click();
      await button(page, 'Save changes', true).click();
      await button(page, 'Save agent', true).click();
      await seeText(page, 'Agent saved.');
      await openStepSettings(page, baseUrl, log, notes);
      const shown = (await visible(page.getByRole('combobox', { name: 'Tool result size limit' })).innerText()).trim();
      if (shown !== 'Keep results in full') throw new Error(`After saving, the step shows "${shown}".`);
      await page.keyboard.press('Escape');
      await gotoWithRetry(page, routeUrl(baseUrl, 'flows'), log);
      await settle(page, log);
      await openAgentCard(page, 'Use');
      await page.waitForURL(/\/chat/, { timeout: WAIT });
      await settle(page, log);
      await ask(page, NAMES.question, FULL_REPLY);
      await seeText(page, END_MARKER);
      await seeText(page, ONCE_REPLY);
    },
  },
  {
    id: 'settings-after-reload',
    title: 'Reopen Settings: the slider still shows 32 KB',
    async run({ page, baseUrl, log }) {
      await openRunningAndLimits(page, baseUrl, log);
      const shown = await sliderText(page);
      if (shown !== '32 KB') throw new Error(`After reopening Settings the slider shows "${shown}".`);
    },
  },
];

export async function runCheck({ baseUrl, folder, out, log = console.log }) {
  const model = await startStubModel({ plan: (body) => planLimitCompletion(body, folder) });
  const evidence = path.join('tool-result-limit', out);
  const report = { startedAt: new Date().toISOString(), baseUrl, stages: [], notes: {}, problems: [] };
  const browser = await loadChromium();
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: 'en-US' });
    await context.addInitScript(() => { try { localStorage.setItem('flujo.locale', 'en'); } catch { /* storage blocked */ } });
    const page = await context.newPage();
    page.on('pageerror', (error) => report.problems.push(`page error: ${error.message}`));
    for (const stage of STAGES) {
      const started = Date.now();
      try {
        await stage.run({ page, baseUrl, log, model, notes: report.notes });
        await save(page, 'shot', path.join(evidence, `${stage.id}.png`), log);
        await save(page, 'aria', path.join(evidence, `${stage.id}.yml`), log);
        report.stages.push({ id: stage.id, ok: true, seconds: (Date.now() - started) / 1000 });
        log(`✓ ${stage.title}`);
      } catch (error) {
        report.stages.push({ id: stage.id, ok: false, seconds: (Date.now() - started) / 1000, error: error.message.split('\n')[0] });
        log(`✗ ${stage.title}: ${error.message.split('\n')[0]}`);
        await save(page, 'shot', path.join(evidence, `${stage.id}-failed.png`), log).catch(() => undefined);
        await save(page, 'aria', path.join(evidence, `${stage.id}-failed.yml`), log).catch(() => undefined);
        break;
      }
    }
  } finally {
    await browser.close();
    report.modelCalls = model.events.map(({ kind, calledTools, answered }) => ({ kind, calledTools, answered }));
    await model.close();
  }
  const passed = report.stages.length === STAGES.length && report.stages.every((stage) => stage.ok)
    && !report.problems.some((problem) => problem.startsWith('page error:'));
  const target = path.join(EVIDENCE_DIR, evidence, 'report.json');
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify({ ...report, finishedAt: new Date().toISOString(), passed }, null, 2)}\n`);
  for (const problem of report.problems.slice(0, 20)) log(`! ${problem}`);
  log(`Report: ${target}`);
  log(passed ? 'The tool result size limit check passed.' : 'The tool result size limit check failed.');
  return passed ? 0 : 1;
}

export async function main(argv = process.argv.slice(2), log = console.log, { start = startProductionFlujo } = {}) {
  const { command, options } = parseArgs(['run', ...argv]);
  if (command !== 'run' || options.help) {
    log(USAGE);
    return options.help ? 0 : 1;
  }
  const out = typeof options.out === 'string' ? options.out : 'desktop';
  if (!/^[\w-][\w.-]*$/.test(out) || out.includes('..')) throw new Error(`--out must be a plain folder name such as "desktop", got "${out}".`);
  rmSync(path.join(EVIDENCE_DIR, 'tool-result-limit', out), { recursive: true, force: true });
  const folder = mkdtempSync(path.join(os.tmpdir(), 'flujo-tool-result-limit-'));
  writeFileSync(path.join(folder, BIG_FILE), bigLog());
  try {
    const instance = await start({ logFile: path.join(EVIDENCE_DIR, 'tool-result-limit', out, 'flujo.log'), log, env: { FLUJO_FS_ROOTS: folder } });
    try {
      return await runCheck({ baseUrl: instance.baseUrl, folder, out, log });
    } finally {
      await instance.stop();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
