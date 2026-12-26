#!/usr/bin/env node
// What an AI does to the files of a person comes back, as one repeatable browser check. An ordinary
// folder without git holds a letter, two invoices, a PDF and a picture. The AI, which fetches its
// tools during the chat, writes a new file, overwrites one, moves one, deletes the PDF, and deletes
// the picture with a command. Under "Ask when it matters" nothing of that asks. The chat says what
// changed, the PDF comes back alone, FLUJO is started again, and "Go back to here" brings back the
// rest. A file the person changed since stays, with the earlier one beside it. A file FLUJO cannot
// keep is only deleted after a question that says so.
// It drives a throwaway FLUJO from the production build with a local stand-in AI, so it needs no
// account or key. Proof: screenshots, page snapshots and report.json. How to run it: docs/feature-map/talk.md.
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVIDENCE_DIR, gotoWithRetry, loadChromium, parseArgs, save, settle } from '../flujo-drive.mjs';
import { detailsPanel, openDetails, question, sendMessage, visible } from '../chat-page.mjs';
import { ROOT, startProductionFlujo } from '../first-journey/production.mjs';
import { STAGES as FIRST_USE_STAGES } from '../first-journey/run.mjs';
import { planCompletion, startStubModel } from '../first-journey/stub-model.mjs';

const WAIT = 120_000;
const EXAMPLES = path.join(ROOT, '__tests__', 'fixtures', 'chat-attachments');
const OLD_LETTER = 'Dear Ms Meyer,\nthe candles arrived. Thank you!\n';
const OLD_INVOICE = 'Invoice R-1002\nPaper Schulz\n89.90 EUR\nopen\n';

export const SAID = Object.freeze({
  tidy: 'Please tidy up my invoices.',
  read: 'What does the PDF say?',
  again: 'Mark the invoice of Schulz as paid.',
  locked: 'Delete the old contract.',
});

/** What the AI does for each sentence, one call after the other. */
export function callsFor(said, folder) {
  const at = (name) => path.join(folder, name);
  return {
    [SAID.tidy]: [
      ['filesystem', 'write_file', { path: at('Open invoices.txt'), content: 'R-1002 Paper Schulz 89.90 EUR\n' }],
      ['filesystem', 'write_file', { path: at('R-1002 Schulz.txt'), content: OLD_INVOICE.replace('open', 'reminded') }],
      ['filesystem', 'move', { source: at('Letter Meyer.txt'), destination: at('Letters/Letter Meyer.txt') }],
      ['filesystem', 'delete', { path: at('R-1003 Power.pdf') }],
      ['bash', 'run', { command: 'rm "Shop.tiff"', cwd: folder }],
    ],
    [SAID.read]: [['filesystem', 'read_file', { path: at('R-1003 Power.pdf') }]],
    [SAID.again]: [['filesystem', 'write_file', { path: at('R-1002 Schulz.txt'), content: OLD_INVOICE.replace('open', 'paid') }]],
    [SAID.locked]: [['filesystem', 'delete', { path: at('Contract.txt') }]],
  }[said];
}

export const USAGE = `Usage: node scripts/files-journey/run.mjs [--out FOLDER]

Starts its own FLUJO from the production build ("npm run build" first) with an empty data folder and a
local stand-in AI, lets that AI change files in an ordinary folder, and brings them back in the browser
the way a person does, also after a restart. Proof is saved under
${path.join(EVIDENCE_DIR, 'files-journey')}. Exit code 0 means every stage passed without a crash on the page.`;

const text = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('') : '');

/** The stand-in AI: it fetches the tool it needs when it does not have it, calls one after the other, and says it is done. */
export function filesPlan(body, folder) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const asked = messages.findLastIndex(({ role }) => role === 'user');
  const calls = Object.values(SAID).filter((said) => text(messages[asked]?.content).includes(said)).map((said) => callsFor(said, folder))[0];
  if (!calls) return planCompletion(body);
  const call = (name, args) => ({
    role: 'assistant', content: null, tool_calls: [{ id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
  const since = messages.slice(asked + 1);
  const made = since.flatMap(({ tool_calls: made = [] }) => made).filter(({ function: { name } }) => name !== 'register_tools');
  const next = calls[made.length];
  if (!next) return { role: 'assistant', content: `Done. The last answer was: ${text(since.filter(({ role }) => role === 'tool').at(-1)?.content).replace(/\s+/g, ' ').slice(-400)}` };
  const [server, tool, args] = next;
  const name = `${server}_${tool}`;
  return body.tools?.some((offered) => offered.function.name === name) ? call(name, args) : call('register_tools', { server });
}

export function fillFolder(folder) {
  mkdirSync(folder);
  writeFileSync(path.join(folder, 'Letter Meyer.txt'), OLD_LETTER);
  writeFileSync(path.join(folder, 'R-1002 Schulz.txt'), OLD_INVOICE);
  copyFileSync(path.join(EXAMPLES, 'sample.pdf'), path.join(folder, 'R-1003 Power.pdf'));
  copyFileSync(path.join(EXAMPLES, 'sample.tiff'), path.join(folder, 'Shop.tiff'));
  writeFileSync(path.join(folder, 'Contract.txt'), 'Contract of 2019\n');
  chmodSync(path.join(folder, 'Contract.txt'), 0o000);
}

const button = (page, name, exact = false) => visible(page.getByRole('button', { name, exact }));

async function seeText(page, wanted, timeout = WAIT) {
  await page.getByText(wanted).filter({ visible: true }).first().waitFor({ timeout });
}

function expectFile(folder, name, wanted) {
  const file = path.join(folder, name);
  if (wanted === undefined) {
    if (existsSync(file)) throw new Error(`${name} should be gone.`);
    return;
  }
  if (!existsSync(file)) throw new Error(`${name} is missing. The folder holds: ${readdirSync(folder).join(', ')}`);
  if (!readFileSync(file).equals(Buffer.from(wanted))) throw new Error(`${name} is not as it should be.`);
}

/** Sends a message and waits for the answer. FLUJO must not ask anything on the way. */
async function letWork(page, said) {
  const answers = page.getByRole('list', { name: 'Messages' }).getByText(/^Done\. The last answer was:/).filter({ visible: true });
  const before = await answers.count();
  await sendMessage(page, said);
  const asks = page.locator('[data-asks]').filter({ visible: true });
  const deadline = Date.now() + WAIT;
  while (await answers.count() <= before) {
    if (await asks.count()) throw new Error(`FLUJO asked: ${(await asks.first().innerText()).replace(/\s+/g, ' ')}`);
    if (Date.now() > deadline) throw new Error(`No answer to "${said}".`);
    await page.waitForTimeout(200);
  }
}

/** Opens "Go back to here" at a message of the person. */
async function goBack(page, said) {
  const message = page.getByRole('list', { name: 'Messages' }).getByRole('listitem').filter({ hasText: said }).filter({ visible: true }).last();
  await message.hover();
  await message.getByRole('button', { name: 'Go back to here' }).click({ timeout: WAIT });
  const sheet = visible(page.getByRole('dialog', { name: 'Go back to here' }));
  await sheet.waitFor({ timeout: WAIT });
  return sheet;
}

const example = (name) => readFileSync(path.join(EXAMPLES, name));

/** Each stage acts like a person and looks at the page and at the folder. */
export const STAGES = [
  ...FIRST_USE_STAGES.filter(({ id }) => id === 'home' || id === 'connect-ai'),
  {
    id: 'folder',
    title: 'The chooser shows what lies in a folder, and the new chat works there',
    async run({ page, baseUrl, log, folder }) {
      await gotoWithRetry(page, baseUrl, log);
      await settle(page, log);
      await button(page, 'Folder: No folder').click({ timeout: WAIT });
      await button(page, 'Choose a folder', true).click({ timeout: WAIT });
      const chooser = visible(page.getByRole('region', { name: 'Choose a folder' }));
      await chooser.getByRole('button', { name: 'Up one folder' }).waitFor({ timeout: WAIT });
      await chooser.getByRole('textbox').fill(folder);
      await page.keyboard.press('Enter');
      await seeText(page, /^5 files: Contract\.txt, Letter Meyer\.txt,/);
      await button(page, 'Select this folder').click({ timeout: WAIT });
      await button(page, `Folder: ${path.basename(folder)}`).waitFor({ timeout: WAIT });
    },
  },
  {
    id: 'tidy',
    title: 'The AI writes, overwrites, moves and deletes without a question, and the chat says what changed',
    async run({ page, folder }) {
      const loaded = [];
      page.on('request', (request) => { if (request.url().includes('/files/content')) loaded.push(request.url()); });
      await letWork(page, SAID.tidy);
      expectFile(folder, 'Open invoices.txt', 'R-1002 Paper Schulz 89.90 EUR\n');
      expectFile(folder, 'R-1002 Schulz.txt', OLD_INVOICE.replace('open', 'reminded'));
      expectFile(folder, 'Letter Meyer.txt', undefined);
      expectFile(folder, 'Letters/Letter Meyer.txt', OLD_LETTER);
      expectFile(folder, 'R-1003 Power.pdf', undefined);
      expectFile(folder, 'Shop.tiff', undefined);
      const list = visible(page.getByRole('list', { name: '5 files changed' }));
      await list.waitFor({ timeout: WAIT });
      for (const line of ['New file: Open invoices.txt', 'Changed: R-1002 Schulz.txt', 'Moved: Letter Meyer.txt to Letters/Letter Meyer.txt', 'Deleted: R-1003 Power.pdf', 'Deleted: Shop.tiff']) {
        await list.getByText(line).waitFor({ timeout: WAIT });
      }
      if (await page.locator('iframe').count()) throw new Error('The app for files opened a window of its own.');
      if (loaded.length) throw new Error(`The page loaded a file nobody opened: ${loaded[0]}`);
    },
  },
  {
    id: 'one-file',
    title: '"Files" lists them all, and a single file comes back',
    async run({ page, folder }) {
      const files = await openDetails(page, 'Files');
      await files.getByText(/^Changed files · 5$/).waitFor({ timeout: WAIT });
      await files.getByRole('button', { name: /^R-1003 Power\.pdf/ }).click({ timeout: WAIT });
      const press = (name) => detailsPanel(page).getByRole('button', { name, exact: true }).click({ timeout: WAIT });
      const isAsBefore = detailsPanel(page).getByText('This file is as it was before.');
      await press('Undo');
      await isAsBefore.waitFor({ timeout: WAIT });
      expectFile(folder, 'R-1003 Power.pdf', example('sample.pdf'));
      await press('Redo');
      await isAsBefore.waitFor({ state: 'detached', timeout: WAIT });
      expectFile(folder, 'R-1003 Power.pdf', undefined);
      await press('Undo');
      await isAsBefore.waitFor({ timeout: WAIT });
      expectFile(folder, 'R-1003 Power.pdf', example('sample.pdf'));
      expectFile(folder, 'Shop.tiff', undefined);
    },
  },
  {
    id: 'restart',
    title: 'After a restart "Go back to here" brings back every other file',
    async run({ page, folder, restart, log }) {
      await restart();
      await gotoWithRetry(page, page.url(), log);
      await settle(page, log);
      const sheet = await goBack(page, SAID.tidy);
      for (const line of [/Open invoices\.txt.*will be deleted/s, /R-1002 Schulz\.txt.*becomes as it was then/s, /Letter Meyer\.txt.*goes back to/s, /Shop\.tiff.*comes back/s]) {
        await sheet.getByRole('listitem').filter({ hasText: line }).waitFor({ timeout: WAIT });
      }
      await sheet.getByRole('button', { name: 'Go back', exact: true }).click({ timeout: WAIT });
      await seeText(page, 'You went back.');
      expectFile(folder, 'Open invoices.txt', undefined);
      expectFile(folder, 'R-1002 Schulz.txt', OLD_INVOICE);
      expectFile(folder, 'Letter Meyer.txt', OLD_LETTER);
      expectFile(folder, 'Letters/Letter Meyer.txt', undefined);
      expectFile(folder, 'R-1003 Power.pdf', example('sample.pdf'));
      expectFile(folder, 'Shop.tiff', example('sample.tiff'));
    },
  },
  {
    id: 'pdf',
    title: 'The AI reads a PDF from the folder as its text',
    async run({ page, stub }) {
      await letWork(page, SAID.read);
      if (!stub.results.some((result) => result.includes('Quarterly garden report') && !result.includes('%PDF'))) throw new Error('The AI did not get the text of the PDF.');
    },
  },
  {
    id: 'beside',
    title: 'What the person changed since stays, and the earlier file is put beside it',
    async run({ page, folder }) {
      await letWork(page, SAID.again);
      const paid = OLD_INVOICE.replace('open', 'paid');
      expectFile(folder, 'R-1002 Schulz.txt', paid);
      const mine = `${paid}He called on Monday.\n`;
      writeFileSync(path.join(folder, 'R-1002 Schulz.txt'), mine);
      const card = page.getByRole('list', { name: '1 file changed' }).filter({ visible: true }).last();
      await card.getByRole('button', { name: 'Undo: R-1002 Schulz.txt' }).click({ timeout: WAIT });
      await card.getByText(/R-1002 Schulz \(\d{4}-\d\d-\d\d \d\d\.\d\d\)\.txt/).waitFor({ timeout: WAIT });
      expectFile(folder, 'R-1002 Schulz.txt', mine);
      expectFile(folder, readdirSync(folder).find((name) => /^R-1002 Schulz \(/.test(name)), OLD_INVOICE);
    },
  },
  {
    id: 'for-good',
    title: 'A file FLUJO cannot keep is only deleted after a question that says it is gone for good',
    async run({ page, folder }) {
      await sendMessage(page, SAID.locked);
      const asks = question(page);
      await asks.getByText(/Contract\.txt/).first().waitFor({ timeout: WAIT });
      await asks.getByText(/for good/).first().waitFor({ timeout: WAIT });
      const no = asks.getByRole('button', { name: 'Don’t allow' });
      await no.click({ timeout: WAIT });
      await visible(page.getByLabel('What should the AI do instead?')).waitFor({ timeout: WAIT });
      await no.click({ timeout: WAIT });
      await asks.waitFor({ state: 'detached', timeout: WAIT });
      if (!existsSync(path.join(folder, 'Contract.txt'))) throw new Error('Contract.txt was deleted although the person said no.');
    },
  },
];

export function verdict(report) {
  const pageErrors = report.problems.filter((problem) => problem.startsWith('page error:'));
  const reasons = [];
  if (report.stages.some((stage) => !stage.ok) || report.stages.length !== STAGES.length) reasons.push('a stage did not pass');
  if (pageErrors.length) reasons.push(`${pageErrors.length} error(s) crashed code on the page`);
  return { passed: reasons.length === 0, reasons };
}

export async function runJourney({ baseUrl, folder, stub, restart, out, log = console.log }) {
  const evidence = path.join('files-journey', out);
  const report = { startedAt: new Date().toISOString(), baseUrl, stages: [], notes: {}, problems: [] };
  const browser = await loadChromium();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US' });
    const page = await context.newPage();
    page.on('pageerror', (error) => report.problems.push(`page error: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') report.problems.push(`console error: ${message.text().slice(0, 300)} ${message.location().url}`);
    });
    for (const stage of STAGES) {
      const started = Date.now();
      const seconds = () => (Date.now() - started) / 1000;
      try {
        await stage.run({ page, baseUrl, log, folder, stub, restart, notes: report.notes });
        await save(page, 'shot', path.join(evidence, `${stage.id}.png`), log);
        await save(page, 'aria', path.join(evidence, `${stage.id}.yml`), log);
        report.stages.push({ id: stage.id, ok: true, seconds: seconds() });
        log(`✓ ${stage.title} (${seconds().toFixed(1)}s)`);
      } catch (error) {
        report.stages.push({ id: stage.id, ok: false, seconds: seconds(), error: error.message.split('\n')[0] });
        log(`✗ ${stage.title}: ${error.message.split('\n').slice(0, 4).join(' ')}`);
        await save(page, 'shot', path.join(evidence, `${stage.id}-failed.png`), log).catch(() => undefined);
        await save(page, 'aria', path.join(evidence, `${stage.id}-failed.yml`), log).catch(() => undefined);
        break;
      }
    }
  } finally {
    await browser.close();
  }
  report.modelCalls = stub.events.map(({ calledTools, offeredTools }) => ({ calledTools, offeredTools }));
  const result = verdict(report);
  const target = path.join(EVIDENCE_DIR, evidence, 'report.json');
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify({ ...report, finishedAt: new Date().toISOString(), passed: result.passed, failedBecause: result.reasons }, null, 2)}\n`);
  for (const problem of report.problems.slice(0, 20)) log(`! ${problem}`);
  log(`Report: ${target}`);
  log(result.passed ? 'The files journey passed.' : `The files journey failed: ${result.reasons.join('; ')}.`);
  return result.passed ? 0 : 1;
}

export async function main(argv = process.argv.slice(2), log = console.log, { start = startProductionFlujo } = {}) {
  const { command, options } = parseArgs(['run', ...argv]);
  if (command !== 'run' || options.help) {
    log(USAGE);
    return options.help ? 0 : 1;
  }
  const out = typeof options.out === 'string' ? options.out : 'desktop';
  if (!/^[\w-][\w.-]*$/.test(out) || out.includes('..')) throw new Error(`--out must be a plain folder name such as "desktop", got "${out}".`);
  rmSync(path.join(EVIDENCE_DIR, 'files-journey', out), { recursive: true, force: true });
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'flujo-files-journey-')));
  const folder = path.join(home, 'Invoices');
  fillFolder(folder);
  const results = [];
  const stub = await startStubModel({ plan: (body) => {
    results.push(...(body?.messages ?? []).filter(({ role }) => role === 'tool').map(({ content }) => text(content)));
    return filesPlan(body, folder);
  } });
  try {
    const instance = await start({ logFile: path.join(EVIDENCE_DIR, 'files-journey', out, 'flujo.log'), log });
    try {
      return await runJourney({ baseUrl: instance.baseUrl, folder, stub: { ...stub, results }, restart: instance.restart, out, log });
    } finally {
      await instance.stop();
    }
  } finally {
    await stub.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
