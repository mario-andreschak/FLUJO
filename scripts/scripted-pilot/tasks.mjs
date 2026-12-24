// The tester guide's day-one tasks (docs/pilots/product-fit/tester-guide.md), each played like a
// first-time user and each with a fixed time limit and the result that must be visible.
import { gotoWithRetry, routeUrl, settle } from '../flujo-drive.mjs';
import { STUB_MODEL_ID } from '../first-journey/stub-model.mjs';
import { ANSWER_PREFIX, COULD_NOT_READ, PRACTICE_FILE, PRACTICE_PHRASE } from './pilot-model.mjs';
import { checkPulse } from './pulse-collector.mjs';
import { checkDiagnosticReport } from './result.mjs';

export const NAMES = Object.freeze({
  ai: 'Pilot local AI',
  agent: 'Practice note reader',
  app: 'filesystem',
  readTool: 'read_file',
  goal: `Use the connected app to read ${PRACTICE_FILE} and tell me its receipt phrase. Don't guess.`,
  question: `Read the practice note (${PRACTICE_FILE}) using the connected tool. What is its receipt phrase?`,
});

/** Tasks 1 to 3 are the first run the pilot plan times. */
export const FIRST_RUN_TASKS = Object.freeze(['connect-ai', 'app-tool', 'build-agent']);
export const FIRST_RUN_LIMIT_SECONDS = 15 * 60;

const WAIT = 90_000;
const visible = (locator) => locator.filter({ visible: true }).first();
const button = (page, name, exact = false) => visible(page.getByRole('button', { name, exact }));
const link = (page, name, exact = false) => visible(page.getByRole('link', { name, exact }));

async function seeText(page, text, timeout = WAIT) {
  await page.getByText(text).filter({ visible: true }).first().waitFor({ timeout });
}

async function isShown(locator) {
  return locator.isVisible().catch(() => false);
}

/** Opens a page from the top navigation, through the menu button on narrow screens, as a person would. */
async function navigate(page, name, log) {
  const direct = link(page, name, true);
  const menu = button(page, 'Open navigation menu', true);
  const more = visible(page.getByRole('link', { name: 'More', exact: true }).or(page.getByRole('button', { name: /^More/ })));
  // A window that is still closing hides the rest of the page for a moment.
  await visible(direct.or(menu).or(more)).waitFor({ timeout: WAIT });
  if (!(await isShown(direct))) {
    if (await isShown(menu)) await menu.click();
    else {
      await more.click();
      await settle(page, log);
    }
  }
  const target = visible(page.getByRole('link', { name, exact: true }).or(page.getByRole('tab', { name, exact: true })));
  await target.click();
  await settle(page, log);
}

/** Opens the files app from its row; its details are the answer. */
async function openApp(page) {
  await visible(page.getByRole('main').getByRole('link', { name: NAMES.app })).click();
  const app = visible(page.getByRole('region', { name: NAMES.app, exact: true }));
  await app.waitFor({ timeout: WAIT });
  return app;
}

async function closeTour(page) {
  const close = button(page, 'Close tour', true);
  if (await isShown(close)) await close.click();
}

async function openRunOptions(page) {
  const approvals = page.getByRole('checkbox', { name: 'Require tool approvals' });
  if (!(await isShown(visible(approvals)))) await button(page, 'Run options', true).click();
  await visible(approvals).waitFor({ timeout: WAIT });
  return approvals;
}

/**
 * A new chat can draw its message box again while it finishes opening, which
 * drops what was typed (seen on the phone-size screen). A person sees the empty
 * box and types the question again; so does the pilot, then sends once it can.
 */
export async function ask(page, question) {
  const box = visible(page.getByRole('textbox', { name: 'Message' }));
  const send = button(page, 'Send message', true);
  const typed = () => box.evaluate(element => element.value ?? element.textContent ?? '');
  const until = Date.now() + WAIT;
  for (;;) {
    if (!(await typed()).includes(question)) await box.fill(question);
    try {
      await send.click({ timeout: 1_000 });
      return;
    } catch (error) {
      if (Date.now() > until) throw error;
    }
  }
}

/**
 * Whether a reply containing `needle` shows after the newest copy of `question`. The chat only
 * keeps the messages near the bottom on screen, so counting replies over the whole chat misleads.
 */
function repliedAfterQuestion({ question, needle }) {
  const leaves = [...document.querySelectorAll('p, span, div')].filter((element) => element.childElementCount === 0 && element.getClientRects().length);
  const asked = leaves.map((element) => element.textContent.trim()).lastIndexOf(question);
  return asked >= 0 && leaves.slice(asked + 1).some((element) => element.textContent.includes(needle));
}

async function hasReply(page, question, needle) {
  return page.evaluate(repliedAfterQuestion, { question, needle });
}

/** Whether text containing `needle` shows after the newest text containing `anchor`. */
function shownAfter({ anchor, needle }) {
  const leaves = [...document.querySelectorAll('p, span, div')].filter((element) => element.childElementCount === 0 && element.getClientRects().length);
  const last = leaves.map((element) => element.textContent.includes(anchor)).lastIndexOf(true);
  return last >= 0 && leaves.slice(last + 1).some((element) => element.textContent.includes(needle));
}

async function waitForReply(page, question, needle, timeout = WAIT) {
  await page.waitForFunction(repliedAfterQuestion, { question, needle }, { timeout }).catch(() => {
    throw new Error(`No reply with "${needle}" showed after the question within ${timeout / 1000}s.`);
  });
}

/** Below MUI's `lg` width the chat has no docked debugger, so "Debugger armed" shows only from here up. */
const DOCKED_DEBUGGER_MIN_WIDTH = 1200;

/** The stop the debugger shows, such as "B3: After tool call → Before model call", or null when it shows none. */
export function debuggerStop() {
  return document.querySelector('[data-testid="debug-boundary-row"]')?.textContent.trim() ?? null;
}

/**
 * Whether the debugger moved past the stop `before`: it shows another stop with its controls on,
 * or, with `orClosed`, it closed because the run ended. Lit buttons alone prove nothing: they
 * light up on the live pause event while the panel still shows the old stop (#1647).
 */
export function debuggerMovedOn({ before, orClosed = true }) {
  const stop = document.querySelector('[data-testid="debug-boundary-row"]')?.textContent.trim() ?? null;
  const controls = [...document.querySelectorAll('button')].filter((element) => /^(Step next|Next trace step|Continue)$/.test(element.textContent.trim()));
  if (stop === null) return orClosed && controls.length === 0;
  return stop !== before && controls.length > 0 && controls.every((element) => !element.disabled);
}

/** Whether the model input shown at a stop ends with this run's tool result carrying `phrase`. */
export function lastToolResultShows(modelInputJson, phrase) {
  let modelInput;
  try {
    modelInput = JSON.parse(modelInputJson);
  } catch {
    return false;
  }
  const last = Array.isArray(modelInput?.wireMessages) ? modelInput.wireMessages.at(-1) : undefined;
  return last?.role === 'tool' && JSON.stringify(last.content ?? '').includes(phrase);
}

/** Opens "Model input at this boundary" at the current stop and checks that its last message is the read_file result. */
async function showsReadResult(page) {
  const detail = visible(page.getByTestId('debug-boundary-detail'));
  const summary = detail.getByRole('button', { name: 'Model input at this boundary' });
  if (!(await summary.count())) return false;
  if ((await summary.getAttribute('aria-expanded')) === 'false') await summary.click();
  const modelInput = detail.locator('pre').filter({ hasText: '"wireMessages"' }).first();
  await modelInput.waitFor({ timeout: 5_000 });
  return lastToolResultShows(await modelInput.textContent(), `Receipt phrase: ${PRACTICE_PHRASE}`);
}

export const TASKS = Object.freeze([
  {
    id: 'connect-ai',
    title: 'Task 1: connect the AI and test it',
    limitSeconds: 180,
    expected: 'The model test shows the answer and the tool round-trip from the AI.',
    async run({ page, baseUrl, log, model }) {
      await gotoWithRetry(page, baseUrl, log);
      await settle(page, log);
      await closeTour(page);
      await link(page, 'Connect AI').click();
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
      await button(page, `More for ${NAMES.ai}`).click();
      await visible(page.getByRole('menuitem', { name: 'Test it' })).click();
      await seeText(page, 'The AI answered.');
      await button(page, 'Show details').click();
      await seeText(page, 'The FLUJO tool round-trip also passed.');
      await page.keyboard.press('Escape');
    },
  },
  {
    id: 'app-tool',
    title: 'Task 2: connect an app and test one tool',
    limitSeconds: 180,
    expected: `The filesystem app may read only the practice folder, and its ${NAMES.readTool} tool returns the practice note.`,
    async run({ page, log, practice }) {
      await navigate(page, 'Apps', log);
      const app = await openApp(page);
      await settle(page, log);
      await button(app, 'Add a value', true).click();
      const values = app.getByRole('form', { name: 'What the app needs to know' });
      await values.getByRole('textbox', { name: 'Name', exact: true }).last().fill('FLUJO_FS_ROOTS');
      await values.getByRole('textbox', { name: 'Value', exact: true }).last().fill(practice.folder);
      await button(values, 'Save', true).click();
      await settle(page, log);
      await button(app, /^Show all /).or(button(app, `Try: ${NAMES.readTool}`, true)).first().waitFor({ timeout: WAIT });
      if (await isShown(button(app, /^Show all /))) await button(app, /^Show all /).click();
      await button(app, `Try: ${NAMES.readTool}`, true).click();
      await visible(app.getByRole('textbox', { name: 'path', exact: true })).fill(practice.file);
      await button(app, 'Try', true).click();
      await seeText(page, PRACTICE_PHRASE);
    },
  },
  {
    id: 'build-agent',
    title: 'Task 3: build an agent that uses the app',
    limitSeconds: 240,
    expected: `The agent calls ${NAMES.readTool} and answers with the phrase the tool returned (${PRACTICE_PHRASE}).`,
    async run({ page, log }) {
      await navigate(page, 'Agents', log);
      await button(page, 'Start simple').click();
      await settle(page, log);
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
      await ask(page, NAMES.question);
      await waitForReply(page, NAMES.question, `${ANSWER_PREFIX} ${PRACTICE_PHRASE}`);
      await button(page, 'Toggle executed steps panel', true).click();
      await seeText(page, 'Executed steps');
      await seeText(page, NAMES.readTool);
      // On a phone the steps open as a window over the chat; close it after looking, as a person would.
      const stepsWindow = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Executed steps' }) });
      if (await isShown(stepsWindow)) await button(stepsWindow, 'Hide executed steps panel', true).click();
    },
  },
  {
    id: 'approve-reject',
    title: 'Task 4: approve before the agent acts, then reject',
    limitSeconds: 240,
    expected: 'With approvals on, the tool runs only after Approve, and nothing runs after Reject.',
    async run({ page, log, notes }) {
      const approvals = await openRunOptions(page);
      await visible(approvals).check();
      await page.keyboard.press('Escape');
      const answer = `${ANSWER_PREFIX} ${PRACTICE_PHRASE}`;
      const approve = button(page, 'Approve', true);
      await ask(page, NAMES.question);
      const deadline = Date.now() + WAIT;
      // The same question is asked again in this chat and its newest copy can show a moment
      // late, so an earlier answer may look like this one's. With approvals on, this answer
      // only counts after at least one Approve.
      for (let approved = 0; !(approved > 0 && await hasReply(page, NAMES.question, answer)); ) {
        if (Date.now() > deadline) throw new Error('Neither an approval prompt nor the answer showed after the question.');
        if (!(await isShown(approve))) {
          await page.waitForTimeout(250);
          continue;
        }
        if (approved >= 4) throw new Error('The agent asked for approval more than four times for one question.');
        const clicked = await approve.elementHandle();
        await clicked.click();
        await clicked.waitForElementState('hidden', { timeout: WAIT });
        approved += 1;
      }
      notes.approvedAnswer = true;
      await ask(page, NAMES.question);
      const reject = await button(page, 'Reject', true).elementHandle({ timeout: WAIT });
      await reject.click();
      await reject.waitForElementState('hidden', { timeout: WAIT });
      await waitForReply(page, NAMES.question, COULD_NOT_READ);
      await button(page, 'Approve', true).waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => {
        throw new Error('The run ended after Reject, but the approval prompt stayed on screen and the chat stayed blocked.');
      });
      await visible(page.getByRole('textbox', { name: 'Message' })).waitFor({ timeout: WAIT });
      await settle(page, log);
      // Judged by the rejected run's own reply, which shows even when the repeated question
      // shows a moment late: nothing after it may answer with the phrase.
      if (await page.evaluate(shownAfter, { anchor: COULD_NOT_READ, needle: answer })) {
        throw new Error('After Reject the agent still answered with the phrase, so the tool ran anyway.');
      }
    },
  },
  {
    id: 'debugger',
    title: 'Task 5: watch the agent step by step in the debugger',
    limitSeconds: 240,
    expected: 'The debugger stops before a step, shows what the tool returned, and the run finishes after continuing.',
    async run({ page, log, notes }) {
      // Start from a finished run, so the Debugger button arms the next one.
      await visible(page.getByRole('alert').filter({ hasText: 'Conversation completed' })).waitFor({ timeout: WAIT });
      const approvals = await openRunOptions(page);
      if (await visible(approvals).isChecked()) await visible(approvals).uncheck();
      await button(page, /^(Debugger|Open the debugger)/).click();
      if (page.viewportSize().width >= DOCKED_DEBUGGER_MIN_WIDTH) {
        await seeText(page, 'Debugger armed').catch(async (error) => {
          if (await isShown(page.getByText('Attaching to the running agent'))) {
            throw new Error('The Debugger button attached to the finished run instead of arming the next one.');
          }
          throw error;
        });
        notes.debuggerArm = 'armed';
      } else {
        // Narrow screens have no docked debugger: the options sheet says it is on.
        await button(page, 'Run options', true).click();
        await button(page, /^Close the debugger/).waitFor({ timeout: WAIT });
        await page.keyboard.press('Escape');
        notes.debuggerArm = 'options-sheet';
      }
      await ask(page, NAMES.question);
      await page.waitForFunction(debuggerMovedOn, { before: null, orClosed: false }, { timeout: WAIT });
      const runEnded = `The run ended before the debugger showed what ${NAMES.readTool} returned.`;
      const started = Date.now();
      const trail = [];
      notes.debuggerTrail = trail;
      for (let steps = 0; ; steps += 1) {
        const stop = await page.evaluate(debuggerStop);
        if (stop === null) throw new Error(runEnded);
        const receipt = stop.includes('After tool call') && await showsReadResult(page);
        const next = button(page, /^(Step next|Next trace step)$/);
        const label = (await next.textContent({ timeout: 5_000 }).catch(() => ''))?.trim();
        trail.push({ button: label, stop, receipt, ms: Date.now() - started });
        if (receipt) break;
        if (steps >= 20) throw new Error(`The debugger never showed what ${NAMES.readTool} returned after ${steps} steps.`);
        if (!label) throw new Error(runEnded);
        const reply = label === 'Step next'
          ? page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/debug/step'), { timeout: WAIT })
            .catch((error) => error)
          : null;
        await next.click({ timeout: 5_000 }).catch(() => { throw new Error(runEnded); });
        if (!reply) continue;
        const answer = await reply;
        if (answer instanceof Error) throw new Error(`Step next sent no step request within ${WAIT / 1000}s.`);
        if (!answer.ok()) throw new Error(`The step failed: the server answered ${answer.status()} at ${stop}.`);
        await page.waitForFunction(debuggerMovedOn, { before: stop }, { timeout: WAIT });
      }
      await button(page, 'Continue', true).click();
      await waitForReply(page, NAMES.question, `${ANSWER_PREFIX} ${PRACTICE_PHRASE}`);
      await settle(page, log);
      // The finished run and its recovery state arrive together, so a false warning shows by now (#1649).
      await visible(page.getByRole('alert').filter({ hasText: 'Conversation completed' })).waitFor({ timeout: WAIT });
      if (await page.getByRole('button', { name: 'Restart turn' }).filter({ visible: true }).count()) {
        throw new Error('After Continue the chat says the last turn stopped and offers "Restart turn", though the run finished.');
      }
    },
  },
  {
    id: 'reuse-app',
    title: 'Task 6: use the same app from another program',
    limitSeconds: 120,
    expected: `Another MCP program lists the app's tools through FLUJO and reads the practice note with ${NAMES.readTool}.`,
    async run({ page, baseUrl, log, practice, notes }) {
      await gotoWithRetry(page, routeUrl(baseUrl, 'mcp'), log);
      await settle(page, log);
      const app = await openApp(page);
      await button(app, 'Others may use it').click();
      await app.getByRole('switch', { name: 'Let programs outside FLUJO use it' }).check();
      const address = (await visible(app.getByText(/^http\S+\/mcp-proxy\//)).innerText({ timeout: WAIT })).trim();
      notes.proxyAddress = address;
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
      const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
      const client = new Client({ name: 'flujo-scripted-pilot', version: '1.0.0' }, { capabilities: {} });
      await client.connect(new StreamableHTTPClientTransport(new URL(address)), { timeout: 60_000 });
      try {
        const { tools } = await client.listTools();
        if (!tools.some((tool) => tool.name === NAMES.readTool)) throw new Error(`The other program does not see ${NAMES.readTool}.`);
        const result = await client.callTool({ name: NAMES.readTool, arguments: { path: practice.file } });
        if (!JSON.stringify(result).includes(PRACTICE_PHRASE)) throw new Error('Reading the practice note from the other program did not return its phrase.');
      } finally {
        await client.close();
      }
    },
  },
  {
    id: 'diagnostic-report',
    title: 'Share a diagnostic report',
    limitSeconds: 120,
    expected: 'Settings → Privacy & usage → Create report shows a complete report that counts this tester\'s work and holds nothing private, and the anonymous usage pulse holds only what its notice says.',
    async run({ page, log, notes, privateValues, pulses }) {
      await navigate(page, 'Settings', log);
      const section = visible(page.getByRole('button', { name: 'Privacy & usage' }));
      const picker = visible(page.getByRole('combobox', { name: 'Settings section' }));
      await visible(section.or(picker)).waitFor({ timeout: WAIT });
      if (await isShown(section)) await section.click();
      else {
        await picker.click();
        await visible(page.getByRole('option', { name: 'Privacy & usage' })).click();
      }
      await button(page, 'Create report', true).click();
      const box = visible(page.getByRole('textbox', { name: /Report \(read it before you share it\)/ }));
      await box.waitFor({ timeout: WAIT });
      const report = await box.inputValue();
      notes.diagnosticReport = report;
      await button(page, 'Copy', true).waitFor({ timeout: WAIT });
      await button(page, 'Save as file', true).waitFor({ timeout: WAIT });
      const problems = checkDiagnosticReport(report, {
        privateValues,
        expected: { aiConnections: 1, agentsUsingApps: 1, runs: 1, toolCalls: 1, aiRequests: 1 },
      });
      if (!pulses.length) problems.push('FLUJO sent no anonymous usage pulse, although its notice says it did.');
      for (const pulse of pulses) problems.push(...checkPulse(pulse, privateValues));
      if (problems.length) throw new Error(problems.join(' '));
    },
  },
]);
