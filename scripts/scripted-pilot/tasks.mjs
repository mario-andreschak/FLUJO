// The tester guide's day-one tasks (docs/pilots/product-fit/tester-guide.md), each played like a
// first-time user and each with a fixed time limit and the result that must be visible.
import { gotoWithRetry, routeUrl, settle } from '../flujo-drive.mjs';
import {
  chooseHowMuchItMayDo, closeDetails, connectByAddress, detailsPanel, messageBox, openDetails, question as questionCard,
  sendMessage, visible,
} from '../chat-page.mjs';
import { buildAgentAndChat } from '../first-journey/build-agent.mjs';
import { STUB_MODEL_ID } from '../first-journey/stub-model.mjs';
import { ANSWER_PREFIX, COULD_NOT_READ, PRACTICE_FILE, PRACTICE_PHRASE } from './pilot-model.mjs';
import { checkPulse } from './pulse-collector.mjs';
import { checkDiagnosticReport } from './result.mjs';

export const NAMES = Object.freeze({
  ai: 'Pilot local AI',
  agent: 'Practice note reader',
  app: 'Files',
  readTool: 'read_file',
  goal: `Use the connected app to read ${PRACTICE_FILE} and tell me its receipt phrase. Don't guess.`,
  question: `Read the practice note (${PRACTICE_FILE}) using the connected tool. What is its receipt phrase?`,
});

/** Tasks 1 to 3 are the first run the pilot plan times. */
export const FIRST_RUN_TASKS = Object.freeze(['connect-ai', 'app-tool', 'build-agent']);
export const FIRST_RUN_LIMIT_SECONDS = 15 * 60;

const WAIT = 90_000;
const button = (page, name, exact = false) => visible(page.getByRole('button', { name, exact }));

async function seeText(page, text, timeout = WAIT) {
  await page.getByText(text).filter({ visible: true }).first().waitFor({ timeout });
}

async function isShown(locator) {
  return locator.isVisible().catch(() => false);
}

/** Opens a page from the left column, through the menu button on narrow screens, as a person would. */
async function navigate(page, name, log) {
  const target = visible(page.getByRole('navigation').getByRole('link', { name, exact: true }));
  const menu = button(page, /^Open the menu/);
  // A window that is still closing hides the rest of the page for a moment.
  await visible(target.or(menu)).waitFor({ timeout: WAIT });
  if (!(await isShown(target))) await menu.click();
  await target.click();
  await settle(page, log);
}

/** Opens the files app from its row; its details are the answer. */
async function openApp(page) {
  await visible(page.getByRole('main').getByRole('link', { name: new RegExp(`^${NAMES.app} `) })).click();
  const app = visible(page.getByRole('region', { name: NAMES.app, exact: true }));
  await app.waitFor({ timeout: WAIT });
  return app;
}

async function closeTour(page) {
  const close = button(page, 'Close tour', true);
  if (await isShown(close)) await close.click();
}

export const ask = sendMessage;

/**
 * Whether a message with `needle` stands in the talk after the newest one with `anchor`. The page keeps
 * only the messages near the place that is read, so counting them would mislead.
 */
function saidAfter({ anchor, needle }) {
  const said = [...document.querySelectorAll('[role="listitem"][data-message]')].map(({ textContent }) => textContent);
  const last = said.findLastIndex((text) => text.includes(anchor));
  return last >= 0 && said.slice(last + 1).some((text) => text.includes(needle));
}

async function waitForReply(page, question, needle, timeout = WAIT) {
  await page.waitForFunction(saidAfter, { anchor: question, needle }, { timeout }).catch(() => {
    throw new Error(`No reply with "${needle}" showed after the question within ${timeout / 1000}s.`);
  });
}

/**
 * Where the open "Steps" hold the work, such as "Next: “Practice note reader”", or null while it goes on, while the
 * buttons are still off, and while it is held where it was `before` (#1647).
 */
export function heldAt(before) {
  const next = [...document.querySelectorAll('aside button')].find((element) => element.textContent.trim() === 'Next step');
  const place = next?.closest('[data-asks]').querySelector('h3').textContent.trim();
  return place && !next.disabled && place !== before ? place : null;
}

/** How many messages the AI gets next, once it is more than `before`, or null. */
export function moreMessagesThan(before) {
  const said = [...document.querySelectorAll('aside summary')]
    .map((element) => /^What the AI gets next · (\d+) messages?$/.exec(element.textContent.trim())?.[1]).find(Boolean);
  return Number(said) > before ? Number(said) : null;
}

/** Whether the last message the AI gets, as the page writes it, is the result of a tool with these words. */
export const isResultWith = (lastMessage, words) => lastMessage.startsWith('Tool') && lastMessage.includes(words);

async function lastMessageForTheAi(page) {
  const next = visible(detailsPanel(page).locator('details').filter({ has: page.locator('> summary', { hasText: 'What the AI gets next' }) }));
  if (await next.getAttribute('open') === null) await next.locator('> summary').click();
  await next.getByRole('listitem').first().waitFor({ timeout: WAIT });
  for (const more = next.getByRole('button', { name: /^Show .*more/ }); await more.count();) await more.click();
  return (await next.getByRole('listitem').last().textContent({ timeout: WAIT })).trim();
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
      await connectByAddress(page);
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
      await button(app, /^What it can do/).click();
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
    async run({ page, baseUrl, log }) {
      await navigate(page, 'Agents', log);
      await button(page, 'New agent').click();
      const agent = { name: NAMES.agent, instructions: NAMES.goal, app: NAMES.app };
      await buildAgentAndChat({ page, baseUrl, log, agent, isSheetOpen: true });
      await settle(page, log);
      await ask(page, NAMES.question);
      await waitForReply(page, NAMES.question, `${ANSWER_PREFIX} ${PRACTICE_PHRASE}`);
      const steps = await openDetails(page, 'Steps');
      await steps.getByRole('heading', { name: 'All of the work' }).waitFor({ timeout: WAIT });
      await steps.getByText(new RegExp(`${NAMES.readTool}|${PRACTICE_FILE}`)).first().waitFor({ timeout: WAIT });
      await closeDetails(page);
    },
  },
  {
    id: 'approve-reject',
    title: 'Task 4: allow before the agent acts, then do not allow',
    limitSeconds: 240,
    expected: 'With "Ask first", the tool runs only after "Allow", and nothing runs after "Don’t allow".',
    async run({ page, log, notes }) {
      await chooseHowMuchItMayDo(page, 'Ask first');
      const answer = `${ANSWER_PREFIX} ${PRACTICE_PHRASE}`;
      const approve = button(page, 'Allow', true);
      await ask(page, NAMES.question);
      const deadline = Date.now() + WAIT;
      // The same question is asked again in this chat and its newest copy can show a moment
      // late, so an earlier answer may look like this one's. This answer only counts after at
      // least one "Allow".
      for (let approved = 0; !(approved > 0 && await page.evaluate(saidAfter, { anchor: NAMES.question, needle: answer })); ) {
        if (Date.now() > deadline) throw new Error('Neither a question of the agent nor the answer showed after the question.');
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
      const refuse = button(page, 'Don’t allow', true);
      await refuse.click({ timeout: WAIT });
      await page.getByLabel('What should the AI do instead?').waitFor({ timeout: WAIT });
      await refuse.click();
      await waitForReply(page, NAMES.question, COULD_NOT_READ);
      await approve.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => {
        throw new Error('The run ended after "Don’t allow", but the question stayed on screen.');
      });
      await messageBox(page).waitFor({ timeout: WAIT });
      await settle(page, log);
      // Judged by the refused run's own reply, which shows even when the repeated question
      // shows a moment late: nothing after it may answer with the phrase.
      if (await page.evaluate(saidAfter, { anchor: COULD_NOT_READ, needle: answer })) {
        throw new Error('After "Don’t allow" the agent still answered with the phrase, so the tool ran anyway.');
      }
    },
  },
  {
    id: 'debugger',
    title: 'Task 5: watch the agent step by step',
    limitSeconds: 240,
    expected: 'The agent stops before a step, the steps show what the tool returned, and the work ends after "Go on".',
    async run({ page, log, notes }) {
      const isPhone = page.viewportSize().width < 600;
      await chooseHowMuchItMayDo(page, 'Don’t ask');
      await (await openDetails(page, 'Steps')).getByRole('button', { name: 'Pause at my next message' }).click();
      await detailsPanel(page).getByRole('button', { name: 'Do not pause' }).waitFor({ timeout: WAIT });
      if (isPhone) await closeDetails(page);
      await ask(page, NAMES.question);
      if (isPhone) await openDetails(page, 'Steps');
      const started = Date.now();
      const trail = [];
      notes.stepTrail = trail;
      let place = null;
      let messages = 0;
      for (;;) {
        const now = await page.waitForFunction(heldAt, place, { timeout: WAIT }).catch(() => {
          throw new Error(`The work was held at no other step within ${WAIT / 1000}s after: ${place ?? 'the question'}`);
        });
        place = await now.jsonValue();
        trail.push({ place, ms: Date.now() - started });
        if (place.endsWith('goes on with the answer')) {
          messages = await (await page.waitForFunction(moreMessagesThan, messages, { timeout: WAIT })).jsonValue();
          trail.at(-1).last = await lastMessageForTheAi(page);
          if (isResultWith(trail.at(-1).last, `Receipt phrase: ${PRACTICE_PHRASE}`)) break;
        }
        if (trail.length > 20 || place === 'All steps are done') throw new Error(`No step showed what ${NAMES.readTool} returned.`);
        const [answer] = await Promise.all([
          page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/debug/step'), { timeout: WAIT }),
          button(detailsPanel(page), 'Next step', true).click(),
        ]);
        if (!answer.ok()) throw new Error(`"Next step" failed: the server answered ${answer.status()} at ${place}.`);
      }
      await button(detailsPanel(page), 'Go on', true).click();
      if (isPhone) await closeDetails(page);
      await waitForReply(page, NAMES.question, `${ANSWER_PREFIX} ${PRACTICE_PHRASE}`);
      await settle(page, log);
      // The finished run and its recovery state arrive together, so a false warning shows by now (#1649).
      if (await questionCard(page, /./).count()) throw new Error('After "Go on" the chat still asks something, though the work is done.');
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
    expected: 'Help → Create report shows a complete report that counts this tester\'s work and holds nothing private, and the anonymous usage pulse holds only what its notice says.',
    async run({ page, log, notes, privateValues, pulses }) {
      await navigate(page, 'Help', log);
      await button(page, 'A report about this FLUJO, to send along').click();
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
