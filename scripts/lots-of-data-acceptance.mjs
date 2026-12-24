#!/usr/bin/env node
// Opens every page of a FLUJO that holds far more than anybody should have and writes down how it behaves: one table and
// one JSON file, so a later run can be compared. How to use it: docs/feature-map/README.md, "Lots of data".
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPages, pageRoutes } from './check-feature-map.mjs';
import { closeSharingNoticeWhenShown, evidencePath, isAlive, loadChromium, main as drive, parseArgs, readState } from './flujo-drive.mjs';
import { readNote, seedRequest, startChat } from './flujo-drive-seed.mjs';
import { measureLayout, slowestRequests, watchPage } from './lots-of-data/watch-page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const FIRST_CONTENT_MS = 5_000;
const SERVER_BLOCKED_MS = 1_000;
const QUIET_MS = 1_000;
const PATIENCE_MS = 60_000;

const USAGE = `Usage: node scripts/lots-of-data-acceptance.mjs [--size little|much|huge] [--seed N] [--only /route,/route] [--out DIR]

Starts a throwaway FLUJO from the production build with that much data (default: huge), opens every page at 1440 px and
390 px, works in its longest chat, and writes results.json, results.md and a screenshot of each page to DIR
(default: lots-of-data/<size> in flujo-drive's evidence folder). Fails when a page or a step in the chat fails, shows nothing for
${FIRST_CONTENT_MS / 1000} s, or blocks the server for more than ${SERVER_BLOCKED_MS / 1000} s; the other numbers are there to compare.`;

/** What the server did between two moments, from the lines watch-server.cjs writes. */
export function serverBetween(lines, from, to) {
  const during = lines.filter(({ at }) => at >= from && at <= to + 300);
  return {
    serverBlockedMs: during.reduce((longest, { blockedMs }) => Math.max(longest, blockedMs), 0),
    serverMemoryMb: Math.round(during.reduce((most, { rss }) => Math.max(most, rss), 0) / 1024 ** 2),
  };
}

export function problemsOf(result) {
  return [
    ...(result.error ? [result.error] : []),
    ...(result.reached === false && !result.error ? [`did not get there: ${result.note}`] : []),
    ...(result.pageErrors ?? []),
    ...(result.firstContentMs > FIRST_CONTENT_MS ? [`the first content took ${(result.firstContentMs / 1000).toFixed(1)} s`] : []),
    ...(result.serverBlockedMs > SERVER_BLOCKED_MS ? [`the server was blocked for ${(result.serverBlockedMs / 1000).toFixed(1)} s`] : []),
  ];
}

const COLUMNS = [
  ['Page', ({ name }) => name], ['Width', ({ width }) => width], ['First content', ({ firstContentMs }) => firstContentMs], ['Quiet after', ({ quietMs, moving }) => (moving ? `${quietMs}+` : quietMs)],
  ['Shift', ({ shift }) => shift], ['Browser blocked', ({ browserBlockedMs }) => browserBlockedMs], ['Server blocked', ({ serverBlockedMs }) => serverBlockedMs],
  ['Server MB', ({ serverMemoryMb }) => serverMemoryMb], ['Page MB', ({ pageMemoryMb }) => pageMemoryMb], ['Cut', ({ cut }) => cut?.length], ['Shortened', ({ shortened }) => shortened],
  ['Sticks out', ({ sticksOut }) => sticksOut?.length], ['Requests', ({ requests }) => requests], ['KB', ({ kilobytes }) => kilobytes], ['Slowest request', ({ slowest }) => (slowest?.[0] ? `${slowest[0].address} ${slowest[0].tookMs}` : undefined)], ['Problems', (result) => problemsOf(result).join('; ')],
];

export function tableOf(results) {
  const row = (cells) => `| ${cells.map((cell) => String(cell ?? '–').replaceAll('|', '\\|').replace(/\s+/g, ' ').slice(0, 200)).join(' | ')} |`;
  return [row(COLUMNS.map(([title]) => title)), row(COLUMNS.map(() => '---')), ...results.map((result) => row(COLUMNS.map(([, read]) => read(result))))].join('\n');
}

function reportOf({ size, seed, today, pages, chat }) {
  const steps = chat.map((step) => `| ${[step.name, step.width, step.tookMs, step.reached ?? '–', step.browserBlockedMs, step.serverBlockedMs, step.shift, step.longestGapMs ?? '–', step.note ?? step.error ?? '']
    .map((cell) => String(cell ?? '–').replaceAll('|', '\\|').replace(/\s+/g, ' ')).join(' | ')} |`);
  return `# FLUJO with ${size} data\n\nNumber ${seed}, data up to ${today}. All times in milliseconds.\n\n## Pages\n\n${tableOf(pages)}\n\n`
    + '"Quiet after": nothing in the page changed for a second; "+" means it was still changing. "Shift" is the sum of all jumps. '
    + `"Cut" texts end without a sign, "Shortened" ones with "…" or with their full wording in a tooltip.\n\n## The chat page\n\n`
    + `| What | Width | Took | Got there | Browser blocked | Server blocked | Shift | Longest pause | Note |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n${steps.join('\n')}\n`;
}

function watchedServer(folder) {
  return () => readdirSync(folder).flatMap((file) => readFileSync(path.join(folder, file), 'utf8').split('\n').filter((line) => line.endsWith('}')).map((line) => JSON.parse(line)));
}

/** Opens a page in a fresh browser session with everything watched, and lets `work` do something in it. */
async function onPage({ browser, baseUrl, server, screen, route }, work) {
  const context = await browser.newContext({ viewport: screen, locale: 'en-US' });
  const page = await context.newPage();
  const seen = { requests: 0, bytes: 0, pageErrors: [] };
  try {
    await closeSharingNoticeWhenShown(page);
    await page.addInitScript(watchPage);
    page.on('pageerror', (error) => seen.pageErrors.push(error.message));
    page.on('response', (response) => { if (response.status() >= 500) seen.pageErrors.push(`${response.status()} from ${new URL(response.url()).pathname}`); });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    cdp.on('Network.requestWillBeSent', () => { seen.requests += 1; });
    cdp.on('Network.dataReceived', ({ encodedDataLength, dataLength }) => { seen.bytes += encodedDataLength || dataLength; });
    const from = Date.now();
    await page.goto(new URL(route, baseUrl).toString(), { waitUntil: 'commit', timeout: PATIENCE_MS });
    return await work(page, { seen, cdp, server: () => serverBetween(server(), from, Date.now()) });
  } finally {
    await context.close();
  }
}

/** Waits until the page showed content and then did not change for a second. */
async function untilQuiet(page) {
  await page.waitForFunction(() => window.__watch?.firstContentAt !== undefined, null, { timeout: PATIENCE_MS, polling: 100 });
  await page.waitForFunction((quiet) => performance.now() - Math.max(window.__watch.lastChangeAt, window.__watch.firstContentAt) > quiet, QUIET_MS, { timeout: 15_000, polling: 100 })
    .catch(() => undefined);
}

async function measurePage(session, screenshot) {
  const { name = session.route, screen } = session;
  const result = { name, width: screen.width };
  try {
    return await onPage(session, async (page, { seen, cdp, server }) => {
      const failure = await untilQuiet(page).then(() => undefined, () => `had no content, or still a loading sign, after ${PATIENCE_MS / 1000} s`);
      const watch = await page.evaluate(() => ({ ...window.__watch, now: performance.now() }));
      const layout = await page.evaluate(measureLayout);
      const slowest = await page.evaluate(slowestRequests);
      await page.screenshot({ path: screenshot });
      await cdp.send('HeapProfiler.collectGarbage');
      const { usedSize } = await cdp.send('Runtime.getHeapUsage');
      const moving = watch.now - watch.lastChangeAt < QUIET_MS;
      return {
        ...result, ...(failure ? { error: failure } : {}), firstContentMs: Math.round(watch.firstContentAt ?? watch.now), quietMs: Math.round(moving ? watch.now : watch.lastChangeAt), moving,
        ...(moving ? { stillChanging: Object.entries(watch.changes).sort(([, left], [, right]) => right - left).slice(0, 5) } : {}),
        shift: Number(watch.shift.toFixed(3)), jumps: watch.jumps, browserBlockedMs: Math.round(watch.longTask), ...server(), pageMemoryMb: Math.round(usedSize / 1024 ** 2),
        ...layout, slowest, requests: seen.requests, kilobytes: Math.round(seen.bytes / 1024), pageErrors: seen.pageErrors,
      };
    });
  } catch (error) {
    return { ...result, error: error.message.split('\n')[0] };
  }
}

/** The part of the page that scrolls the messages: the largest one that can scroll. Runs in the page. */
const scrollMessages = (to) => {
  const scrollers = [...document.querySelectorAll('main *')].filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 10);
  const largest = scrollers.sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight)[0];
  if (!largest) return undefined;
  if (to !== undefined) largest.scrollTop = to;
  const box = largest.getBoundingClientRect();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, fromEnd: largest.scrollHeight - largest.clientHeight - largest.scrollTop };
};
const showsWords = (words) => document.querySelector('main')?.innerText.includes(words) ?? false;

/** What somebody does in a chat, on the page at `route`. Each step runs in a fresh session. */
function chatSteps(route, seeded, baseUrl) {
  const longest = `${route}?conversation=${seeded.chats.longest}`;
  let opened;
  const messageBox = (page) => page.getByRole('textbox', { name: /message/i }).or(page.getByPlaceholder(/message/i)).filter({ visible: true }).first();
  return [
    { name: 'open the longest chat at its end', route: longest, async work(page) {
      await untilQuiet(page);
      const { fromEnd } = await page.evaluate(scrollMessages);
      return { reached: fromEnd < 60, note: `${Math.round(fromEnd)} px from the end` };
    } },
    { name: 'jump to its start', route: longest, async work(page) {
      await untilQuiet(page);
      const until = Date.now() + PATIENCE_MS;
      while (Date.now() < until) {
        if (await page.evaluate(showsWords, seeded.words.first)) return { reached: true };
        await page.evaluate(scrollMessages, 0);
        const earlier = page.getByRole('button', { name: /earlier messages|load full history/i }).first();
        if (await earlier.isVisible()) await earlier.click({ timeout: 5_000 }).catch(() => undefined);
        await page.waitForTimeout(50);
      }
      return { reached: false, note: `not there after ${PATIENCE_MS / 1000} s` };
    } },
    { name: 'scroll up through 2,000 messages', route: longest, async work(page) {
      await untilQuiet(page);
      const { x, y } = await page.evaluate(scrollMessages);
      await page.mouse.move(x, y);
      await page.evaluate(() => {
        window.__frames = { longest: 0, last: performance.now() };
        const frame = (now) => { window.__frames.longest = Math.max(window.__frames.longest, now - window.__frames.last); window.__frames.last = now; requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
      });
      for (let turn = 0; turn < 400; turn += 1) {
        await page.mouse.wheel(0, -600);
        await page.waitForTimeout(16);
      }
      return { reached: true, longestGapMs: Math.round(await page.evaluate(() => window.__frames.longest)) };
    } },
    { name: 'find a word that occurs once', route: `${route}?conversation=${seeded.chats.pictures}`, async work(page) {
      await untilQuiet(page);
      const field = page.getByRole('searchbox').or(page.getByPlaceholder(/search/i)).filter({ visible: true }).first();
      if (!(await field.isVisible())) await page.getByRole('button', { name: /search|conversation/i }).filter({ visible: true }).first().click({ timeout: 5_000 });
      const where = page.getByRole('combobox', { name: 'Search field' });
      if (await where.isVisible()) {
        await where.click();
        await page.getByRole('option', { name: 'Content' }).click();
      }
      const listed = (wanted) => page.waitForFunction((expected) => /A chat with \d+ messages/.test(document.body.innerText) === expected, wanted, { timeout: PATIENCE_MS })
        .then(() => true, () => false);
      await field.fill('no chat says this');
      if (!(await listed(false))) return { reached: false, note: `the list still shows every chat after ${PATIENCE_MS / 1000} s` };
      await field.fill(seeded.words.once);
      const asked = Date.now();
      const found = await listed(true);
      return { reached: found, note: found ? `found ${Date.now() - asked} ms after the word was typed` : 'the chat that says it is not found' };
    } },
    { name: 'send a message and watch the answer', async prepare() {
      opened = randomUUID();
      await startChat(baseUrl, { agent: 'Talk to stand-in-fast', question: 'Please answer in 5 words.', conversationId: opened });
      return `${route}?conversation=${opened}`;
    }, async work(page) {
      await untilQuiet(page);
      const chat = new URL(page.url()).searchParams.get('conversation');
      if (chat !== opened) throw new Error('The page shows another chat than the one its address named.');
      const box = messageBox(page);
      await box.fill('Tell me more in 1500 words, my friend.');
      const sent = Date.now();
      await box.press('Enter');
      await page.waitForFunction(showsWords, 'my friend.', { timeout: PATIENCE_MS });
      const ownMs = Date.now() - sent;
      await page.evaluate(() => {
        const main = document.querySelector('main');
        window.__answer = { longest: 0, last: undefined, length: main.innerText.length };
        const look = () => {
          const length = main.innerText.length;
          const now = performance.now();
          if (length !== window.__answer.length) {
            if (window.__answer.last !== undefined) window.__answer.longest = Math.max(window.__answer.longest, now - window.__answer.last);
            Object.assign(window.__answer, { last: now, length });
          }
        };
        window.__answer.timer = setInterval(look, 50);
      });
      await page.waitForTimeout(6_000);
      const answer = await page.evaluate(() => { clearInterval(window.__answer.timer); return window.__answer; });
      return { reached: answer.last !== undefined, longestGapMs: Math.round(answer.longest), note: `own message after ${ownMs} ms` };
    } },
  ];
}

async function measureStep(session, { name, route, prepare, work }) {
  const result = { name: `${session.page}: ${name}`, width: session.screen.width };
  try {
    const address = prepare ? await prepare() : route;
    const started = Date.now();
    return await onPage({ ...session, route: address }, async (page, { seen, server }) => {
      const did = await work(page).catch((error) => ({ reached: false, error: error.message.split('\n')[0] }));
      const tookMs = Date.now() - started;
      await page.screenshot({ path: path.join(session.out, `${session.page.replaceAll('/', '-').slice(1)}-${name.replace(/\W+/g, '-')}-${session.screen.width}.png`) });
      const { shift, longTask } = await page.evaluate(() => window.__watch);
      return { ...result, tookMs, ...did, shift: Number(shift.toFixed(3)), browserBlockedMs: Math.round(longTask), ...server(), pageErrors: seen.pageErrors };
    });
  } catch (error) {
    return { ...result, reached: false, error: error.message.split('\n')[0] };
  }
}

/** The address of each page; a page about one thing opens the first of its kind. */
async function routesOf(baseUrl) {
  const firstOf = async (address, read) => read(await (await fetch(new URL(address, baseUrl))).json())[0].id;
  const ids = { '[personaId]': () => firstOf('v1/personas', (personas) => personas), '[roleId]': () => firstOf('v1/roles', ({ roles }) => roles) };
  return Promise.all(pageRoutes(findPages(path.join(ROOT, 'src/app'))).map(async (route) => {
    const parameter = /\[[^\]]+\]/.exec(route)?.[0];
    return { name: route, route: parameter ? route.replace(parameter, await ids[parameter]()) : route };
  }));
}

async function measure(state, seeded, { out, only, server, log }) {
  const { baseUrl } = state;
  const wanted = (name) => !only || only.includes(name);
  const routes = await routesOf(baseUrl);
  const pages = [];
  const chat = [];
  const browser = await loadChromium();
  try {
    const measureAll = async (list, suffix = '') => {
      for (const { name, route } of list) {
        for (const screen of SCREENS) {
          const label = `${name}${suffix}`;
          const result = await measurePage({ browser, baseUrl, server, screen, route, name: label }, path.join(out, `${label.replace(/\W+/g, '-').replace(/^-/, '') || 'home'}-${screen.width}.png`));
          pages.push(result);
          log(`${label} ${screen.width}: content ${result.firstContentMs} ms, quiet ${result.quietMs} ms, browser blocked ${result.browserBlockedMs} ms, server blocked ${result.serverBlockedMs} ms${problemsOf(result).length ? ` ! ${problemsOf(result).join('; ')}` : ''}`);
        }
      }
    };
    await measureAll(routes.filter(({ name }) => wanted(name)));
    for (const page of ['/chat', '/chat/new'].filter((name) => wanted(name) && routes.some((route) => route.name === name))) {
      for (const screen of SCREENS) {
        for (const step of chatSteps(page, seeded, baseUrl)) {
          const result = await measureStep({ browser, baseUrl, server, screen, page, out }, step);
          chat.push(result);
          log(`${result.name} ${screen.width}: ${result.reached ? 'done' : 'not done'} in ${result.tookMs} ms${result.note ? ` (${result.note})` : ''}${result.error ? ` ! ${result.error}` : ''}`);
        }
      }
    }
    for (let run = 0; run < 20; run += 1) await startChat(baseUrl, { agent: 'Talk to stand-in-fast', question: 'Please answer in 60000 words.' });
    await measureAll(routes.filter(({ name }) => wanted(name) && ['/', '/chat', '/chat/new', '/flows', '/models', '/fleet', '/statistics'].includes(name)), ' while 20 answers arrive');
  } finally {
    await browser.close();
  }
  return { pages, chat };
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const { options } = parseArgs(['run', ...argv]);
  if (options.help) { log(USAGE); return 0; }
  const { size, seed } = seedRequest({ size: 'huge', ...options });
  const running = readState();
  if (running && isAlive(running.pid)) throw new Error(`A FLUJO of this checkout is running at ${running.baseUrl}. Run "node scripts/flujo-drive.mjs stop" first: the measurement starts its own.`);
  const out = options.out ? path.resolve(options.out) : evidencePath(path.join('lots-of-data', size));
  mkdirSync(out, { recursive: true });
  const watched = mkdtempSync(path.join(os.tmpdir(), 'flujo-watch-'));
  process.env.FLUJO_WATCH_SERVER_DIR = watched;
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--require "${path.join(ROOT, 'scripts', 'lots-of-data', 'watch-server.cjs').replaceAll('\\', '/')}"`].filter(Boolean).join(' ');
  try {
    await drive(['launch', '--mode', 'start'], log);
    await drive(['seed', '--size', size, '--seed', String(seed), ...(options.today ? ['--today', options.today] : [])], log);
    const state = readState();
    const { seeded } = readNote(state.dataDir);
    const results = { size, seed, today: seeded.today, measuredAt: new Date().toISOString(), computer: `${os.cpus()[0]?.model} x${os.cpus().length}, ${Math.round(os.totalmem() / 1024 ** 3)} GB`,
      ...await measure(state, seeded, { out, only: options.only?.split(','), server: watchedServer(watched), log }) };
    writeFileSync(path.join(out, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
    writeFileSync(path.join(out, 'results.md'), reportOf(results));
    const failures = [...results.pages, ...results.chat].flatMap((result) => problemsOf(result).map((problem) => `${result.name} (${result.width} px): ${problem}`));
    log(`\nWrote ${path.join(out, 'results.md')} and results.json.\n${failures.length ? `${failures.length} problems:\n${failures.join('\n')}` : 'No page failed.'}`);
    return failures.length ? 1 : 0;
  } finally {
    await drive(['stop'], log);
    rmSync(watched, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 1; });
}
