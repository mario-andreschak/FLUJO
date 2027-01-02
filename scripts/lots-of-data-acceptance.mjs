#!/usr/bin/env node
// Opens every page of a FLUJO that holds far more than anybody should have and writes down how it behaves: one table and
// one JSON file, so a later run can be compared. How to use it: docs/feature-map/README.md, "Lots of data".
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPages, pageRoutes } from './check-feature-map.mjs';
import { messageBox, visible } from './chat-page.mjs';
import { evidencePath, isAlive, loadChromium, main as drive, parseArgs, readState } from './flujo-drive.mjs';
import { readNote, seedRequest, startChat } from './flujo-drive-seed.mjs';
import { measureLayout, slowestRequests, watchPage } from './lots-of-data/watch-page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const LONGEST_WAIT_MS = 5_000;
/** In the longest chat a place or a word is there within a second, and what the page holds does not grow with reading. */
const PLACE_MS = 1_000;
/** A page that answers a click or a key later than this no longer counts as quick (https://web.dev/articles/inp). */
const FELT_STOP_MS = 200;
const MOST_PAGE_MB = 400;
const MOST_GROWTH = 1.1;
const SERVER_BLOCKED_MS = 1_000;
/** Up to here what moves while a page opens counts as good (https://web.dev/articles/cls). */
const MOST_SHIFT = 0.1;
const QUIET_MS = 1_000;
const PATIENCE_MS = 60_000;
const MESSAGES_TO_PASS = 2_000;
const SCROLL_MS = 5 * 60_000;
const ROUNDS = 10;
const TURNS_A_ROUND = 60;

const USAGE = `Usage: node scripts/lots-of-data-acceptance.mjs [--size little|much|huge] [--seed N] [--only /route,/route] [--out DIR]

Starts a throwaway FLUJO from the production build with that much data (default: huge), opens every page at 1440 px and
390 px, works in its longest chat, and writes results.json, results.md and a screenshot of each page to DIR
(default: lots-of-data/<size> in flujo-drive's evidence folder). Fails when a page or a step in the chat fails, lets the person wait
for more than ${LONGEST_WAIT_MS / 1000} s (${PLACE_MS / 1000} s for a place in the chat), stops for more than ${FELT_STOP_MS} ms in an enormous answer, holds more than ${MOST_PAGE_MB} MB or more and more of the chat, blocks the server for more than ${SERVER_BLOCKED_MS / 1000} s, or moves what is on a page by more than ${MOST_SHIFT} while it opens; the other numbers are there to compare.`;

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
    ...(result.missing ? ['says "This page does not exist"'] : []),
    ...(result.pageErrors ?? []),
    ...(result.firstContentMs > LONGEST_WAIT_MS ? [`the first content took ${(result.firstContentMs / 1000).toFixed(1)} s`] : []),
    ...(result.jumps && result.shift > MOST_SHIFT ? [`what was on the page moved by ${result.shift}`] : []),
    ...(result.problem ? [result.problem] : []),
    ...(result.waitMs > (result.mostMs ?? LONGEST_WAIT_MS) ? [`the person waited ${(result.waitMs / 1000).toFixed(1)} s`] : []),
    ...(result.serverBlockedMs > SERVER_BLOCKED_MS ? [`the server was blocked for ${(result.serverBlockedMs / 1000).toFixed(1)} s`] : []),
  ];
}

const soFar = (ms, goesOn) => (goesOn && ms !== undefined ? `${ms}+` : ms);

const COLUMNS = [
  ['Page', ({ name }) => name], ['Width', ({ width }) => width], ['First content', ({ firstContentMs }) => firstContentMs], ['Quiet after', ({ quietMs, moving }) => soFar(quietMs, moving)],
  ['Shift', ({ shift }) => shift], ['Browser blocked', ({ browserBlockedMs }) => browserBlockedMs], ['Server blocked', ({ serverBlockedMs }) => serverBlockedMs],
  ['Server MB', ({ serverMemoryMb }) => serverMemoryMb], ['Page MB', ({ pageMemoryMb }) => pageMemoryMb], ['Cut', ({ cut }) => cut?.length], ['Shortened', ({ shortened }) => shortened],
  ['Sticks out', ({ sticksOut }) => sticksOut?.length], ['Requests', ({ requests }) => requests], ['KB', ({ kilobytes }) => kilobytes], ['Slowest request', ({ slowest }) => (slowest?.[0] ? `${slowest[0].address} ${soFar(slowest[0].tookMs, slowest[0].unfinished)}` : undefined)], ['Problems', (result) => problemsOf(result).join('; ')],
];

export function tableOf(results) {
  const row = (cells) => `| ${cells.map((cell) => String(cell ?? '–').replaceAll('|', '\\|').replace(/\s+/g, ' ').slice(0, 200)).join(' | ')} |`;
  return [row(COLUMNS.map(([title]) => title)), row(COLUMNS.map(() => '---')), ...results.map((result) => row(COLUMNS.map(([, read]) => read(result))))].join('\n');
}

function reportOf({ size, seed, today, pages, chat }) {
  const steps = chat.map((step) => `| ${[step.name, step.width, step.reached, step.waitMs, soFar(step.tookMs, !step.reached), step.browserBlockedMs, step.serverBlockedMs, step.shift, step.longestGapMs, [step.reached && step.note, ...problemsOf(step)].filter(Boolean).join('; ')]
    .map((cell) => String(cell ?? '–').replaceAll('|', '\\|').replace(/\s+/g, ' ')).join(' | ')} |`);
  return `# FLUJO with ${size} data\n\nNumber ${seed}, data up to ${today}. All times in milliseconds.\n\n## Pages\n\n${tableOf(pages)}\n\n`
    + '"+" after a time means that it was not over then: the page was still changing, the request had no answer yet, or a step in the chat was given up. "Quiet after": nothing in the page changed for a second. "Shift" is the sum of all jumps. '
    + `"Cut" texts end without a sign, "Shortened" ones with "…" or with their full wording in a tooltip.\n\n## The chat page\n\n"Waited" is the longest the person waited for what they did, "With loading" the whole step from opening the page.\n\n`
    + `| What | Width | Got there | Waited | With loading | Browser blocked | Server blocked | Shift | Longest pause | Note |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n${steps.join('\n')}\n`;
}

function watchedServer(folder) {
  return () => readdirSync(folder).flatMap((file) => readFileSync(path.join(folder, file), 'utf8').split('\n').filter((line) => line.endsWith('}')).map((line) => JSON.parse(line)));
}

/** What the page itself holds in memory, in MB. */
async function heldBy(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  return Math.round(usedSize / 1024 ** 2);
}

/** Opens a page in a fresh browser session with everything watched, and lets `work` do something in it. */
async function onPage({ browser, baseUrl, server, screen, route }, work) {
  const context = await browser.newContext({ viewport: screen, locale: 'en-US' });
  const page = await context.newPage();
  const seen = { requests: 0, bytes: 0, pageErrors: [], open: new Map() };
  try {
    await page.addInitScript(watchPage);
    page.on('pageerror', (error) => seen.pageErrors.push(error.message));
    page.on('response', (response) => { if (response.status() >= 400) seen.pageErrors.push(`${response.status()} from ${new URL(response.url()).pathname}`); });
    page.on('requestfailed', (request) => { if (request.failure().errorText !== 'net::ERR_ABORTED') seen.pageErrors.push(`${request.failure().errorText} from ${new URL(request.url()).pathname}`); });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
      seen.requests += 1;
      seen.open.set(requestId, { address: request.url.replace(new URL(baseUrl).origin, ''), since: Date.now() });
    });
    const ended = ({ requestId }) => { seen.open.delete(requestId); };
    cdp.on('Network.loadingFinished', ended);
    cdp.on('Network.loadingFailed', ended);
    cdp.on('Network.responseReceived', (answer) => { if (answer.response.mimeType === 'text/event-stream') ended(answer); });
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
  const { name, screen } = session;
  const result = { name, width: screen.width };
  try {
    const route = await addressOf(session.baseUrl, session.page);
    return await onPage({ ...session, route }, async (page, { seen, cdp, server }) => {
      const failure = await untilQuiet(page).then(() => undefined, () => `had no content, or still a loading sign, after ${PATIENCE_MS / 1000} s`);
      const watch = await page.evaluate(() => ({ ...window.__watch, now: performance.now() }));
      const layout = await page.evaluate(measureLayout);
      const missing = await page.evaluate(() => document.querySelector('meta[name="robots"][content="noindex"]') !== null);
      const unfinished = [...seen.open.values()].map(({ address, since }) => ({ address, tookMs: Date.now() - since, unfinished: true }));
      const slowest = [...unfinished, ...await page.evaluate(slowestRequests)].sort((left, right) => right.tookMs - left.tookMs).slice(0, 5);
      await page.screenshot({ path: screenshot });
      const pageMemoryMb = await heldBy(cdp);
      const moving = watch.now - watch.lastChangeAt < QUIET_MS;
      return {
        ...result, ...(failure ? { error: failure } : {}), ...(missing ? { missing } : {}), firstContentMs: Math.round(watch.firstContentAt ?? watch.now), quietMs: Math.round(moving ? watch.now : watch.lastChangeAt), moving,
        ...(moving ? { stillChanging: Object.entries(watch.changes).sort(([, left], [, right]) => right - left).slice(0, 5) } : {}),
        shift: Number(watch.shift.toFixed(3)), jumps: watch.jumps, browserBlockedMs: Math.round(watch.longTask), ...server(), pageMemoryMb,
        ...layout, slowest, requests: seen.requests, kilobytes: Math.round(seen.bytes / 1024), pageErrors: seen.pageErrors,
      };
    });
  } catch (error) {
    return { ...result, error: error.message.split('\n')[0] };
  }
}

/** The part of the page that scrolls the messages: the largest one that can scroll. It is looked for once: that takes long in a long chat. Runs in the page. */
const scrollMessages = (to) => {
  const find = () => [...document.querySelectorAll('main *')].filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 10)
    .sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight)[0];
  const largest = window.__scroller?.isConnected ? window.__scroller : find();
  window.__scroller = largest;
  if (!largest) return undefined;
  if (to !== undefined) largest.scrollTop = to;
  const box = largest.getBoundingClientRect();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, fromStart: largest.scrollTop, fromEnd: largest.scrollHeight - largest.clientHeight - largest.scrollTop };
};
/** Every message in the page: a step can stand for two. */
const MESSAGES = '[data-message]';

/**
 * Notes in window.__passed which messages were on screen, and the longest pause between two frames. When the page jumps
 * more than three screens away from what was read, it goes back there, as a person would. Runs in the page.
 */
const watchMessagesPass = () => {
  const passed = { messages: new Set(), longestGapMs: 0, watched: new WeakSet(), lostPlace: 0 };
  window.__passed = passed;
  const onScreen = new Set();
  passed.screen = new IntersectionObserver((entries) => {
    const [read] = onScreen;
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) onScreen.delete(target);
      else {
        onScreen.add(target);
        for (const id of target.dataset.message.split(' ')) passed.messages.add(id);
      }
    }
    if (read?.isConnected && read.getBoundingClientRect().top > 3 * window.innerHeight) {
      passed.lostPlace += 1;
      read.scrollIntoView();
    }
  });
  let last = performance.now();
  const frame = (now) => {
    passed.longestGapMs = Math.max(passed.longestGapMs, now - last);
    last = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
const passedMessages = (selector) => {
  const { messages, longestGapMs, lostPlace, watched, screen } = window.__passed;
  for (const message of document.querySelectorAll(selector)) {
    if (watched.has(message)) continue;
    watched.add(message);
    screen.observe(message);
  }
  return { count: messages.size, longestGapMs, lostPlace };
};

const chatBeginsWith = ([selector, words]) => document.querySelector(selector)?.textContent.includes(words) ?? false;
const showsWords = (words) => document.querySelector('main')?.innerText.includes(words) ?? false;
/** Whether the person sees a message with these words. Runs in the page. */
const seesWords = ([selector, words, isSeen]) => [...document.querySelectorAll(selector)].some((message) => {
  const { top, bottom } = message.getBoundingClientRect();
  return top < window.innerHeight && bottom > 0 && message.textContent.includes(words);
}) === isSeen;

/** What somebody does in a chat. Each step runs in a fresh session. */
function chatSteps(seeded, baseUrl) {
  const longest = `/chat?conversation=${seeded.chats.longest}`;
  let opened;
  const saysOnce = (page, isSeen = true) => page.waitForFunction(seesWords, [MESSAGES, seeded.words.once, isSeen], { timeout: PATIENCE_MS }).then(() => true, () => false);
  /** How long the first message took. */
  const untilTalk = async (page) => {
    const shown = await page.waitForFunction((selector) => document.querySelector(selector) && performance.now(), MESSAGES, { timeout: PATIENCE_MS });
    await untilQuiet(page);
    return Math.round(await shown.jsonValue());
  };
  const findOnce = async (page) => {
    await messageBox(page).press('Control+f');
    const field = page.getByRole('searchbox', { name: 'Find in this chat' });
    const asked = Date.now();
    await field.fill(seeded.words.once);
    await field.press('Enter');
    const reached = await saysOnce(page);
    const waitMs = Date.now() - asked;
    await field.press('Escape');
    return { reached, waitMs };
  };
  const atFirstMessage = (page) => page.evaluate(chatBeginsWith, [MESSAGES, seeded.words.first]);
  const atItsEnd = async (page) => {
    const waitMs = await untilTalk(page);
    const { fromEnd } = await page.evaluate(scrollMessages);
    return { reached: fromEnd < 60, waitMs, note: `${Math.round(fromEnd)} px from the end` };
  };
  return [
    { name: 'open the longest chat at its end', route: longest, work: atItsEnd },
    { name: 'open an enormous answer, read in it and write below it', route: `/chat?conversation=${seeded.chats.pictures}`, async work(page) {
      await untilTalk(page);
      await untilQuiet(page);
      const asked = Date.now();
      await page.evaluate((address) => {
        window.__watch.longTask = 0;
        window.history.pushState(null, '', address);
      }, `/chat?conversation=${seeded.chats.biggestAnswer}`);
      await page.waitForFunction((selector) => [...document.querySelectorAll(selector)].some((message) => message.textContent.length > 10_000), MESSAGES, { timeout: PATIENCE_MS });
      const waitMs = Date.now() - asked;
      const { x, y } = await page.evaluate(scrollMessages);
      await page.mouse.move(x, y);
      for (let turn = 0; turn < TURNS_A_ROUND; turn += 1) {
        await page.mouse.wheel(0, turn % 20 < 10 ? -1_200 : 1_200);
        await page.waitForTimeout(16);
      }
      await messageBox(page).pressSequentially('And what does that mean for me?', { delay: 30 });
      await page.waitForTimeout(200);
      const longest = Math.round(await page.evaluate(() => window.__watch.longTask));
      return {
        reached: true, waitMs, mostMs: PLACE_MS, note: `the longest stop took ${longest} ms`,
        ...(longest > FELT_STOP_MS ? { problem: `the page stopped for ${longest} ms` } : {}),
      };
    } },
    { name: 'open the longest meeting at its end', route: `/chat?conversation=${seeded.chats.longestMeeting}`, work: atItsEnd },
    { name: 'see who takes part in the longest meeting', route: `/chat?conversation=${seeded.chats.longestMeeting}`, async work(page) {
      await untilTalk(page);
      const asked = Date.now();
      await page.getByRole('button', { name: 'Details', exact: true }).click();
      const people = page.getByRole('heading', { name: /^Who takes part/ });
      await people.waitFor({ timeout: PATIENCE_MS });
      return { reached: true, waitMs: Date.now() - asked, note: await people.innerText() };
    } },
    { name: 'show all meetings', route: '/', async work(page) {
      await untilQuiet(page);
      const more = visible(page.getByRole('button', { name: 'More for the chat list' }));
      if (!(await more.isVisible())) await visible(page.getByRole('button', { name: /^Open the menu/ })).click({ timeout: 5_000 });
      await more.click();
      const asked = Date.now();
      await page.getByRole('menuitem', { name: 'All meetings' }).click();
      const found = page.getByText(/^Meetings · [\d,]+ of [\d,]+ chats/);
      await found.waitFor({ timeout: PATIENCE_MS });
      return { reached: true, waitMs: Date.now() - asked, note: await found.innerText() };
    } },
    { name: 'jump to its start', route: longest, async work(page) {
      await untilTalk(page);
      await messageBox(page).press('Control+f');
      const asked = Date.now();
      await page.getByRole('searchbox', { name: 'Find in this chat' }).press('Shift+Enter');
      const reached = await page.waitForFunction(chatBeginsWith, [MESSAGES, seeded.words.first], { timeout: PATIENCE_MS }).then(() => true, () => false);
      return { reached, ...(reached ? { waitMs: Date.now() - asked } : { note: `not there after ${PATIENCE_MS / 1000} s` }) };
    } },
    { name: 'jump to its middle by a link', route: longest, async work(page) {
      await untilTalk(page);
      const { hits } = await page.evaluate(async (address) => (await fetch(address)).json(), `/v1/chat/conversations/${seeded.chats.longest}/search?q=${seeded.words.once}`);
      const asked = Date.now();
      await page.evaluate((address) => window.history.pushState(null, '', address), `${longest}&message=${hits[0].messageId}`);
      return { reached: await saysOnce(page), waitMs: Date.now() - asked, mostMs: PLACE_MS };
    } },
    { name: 'find a word in its middle, the second time', route: longest, async work(page) {
      await untilTalk(page);
      const first = await findOnce(page);
      await page.getByRole('button', { name: 'Go to the end' }).click();
      await saysOnce(page, false);
      return { ...await findOnce(page), mostMs: PLACE_MS, note: `the first time took ${first.waitMs} ms` };
    } },
    { name: `scroll back and forth ${ROUNDS} times`, route: longest, async work(page, { heldMb }) {
      await untilTalk(page);
      const { x, y } = await page.evaluate(scrollMessages);
      await page.mouse.move(x, y);
      const held = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        for (const way of [-1, 1]) {
          for (let turn = 0; turn < TURNS_A_ROUND; turn += 1) {
            await page.mouse.wheel(0, way * 1_200);
            await page.waitForTimeout(16);
          }
        }
        held.push(await heldMb());
      }
      const [most, grown] = [Math.max(...held), held.at(-1) / held[0]];
      return {
        reached: true, note: `the page held ${held.join(', ')} MB after each`,
        ...(most > MOST_PAGE_MB ? { problem: `the page held ${most} MB` } : grown > MOST_GROWTH ? { problem: 'the page holds more after each time' } : {}),
      };
    } },
    { name: `scroll up through ${MESSAGES_TO_PASS.toLocaleString('en')} messages`, route: longest, async work(page) {
      await untilTalk(page);
      const { x, y } = await page.evaluate(scrollMessages);
      await page.mouse.move(x, y);
      await page.evaluate(watchMessagesPass);
      let seen = { count: 0 };
      const started = Date.now();
      let newestAt = started;
      let waitMs = 0;
      let atStart = false;
      while (seen.count < MESSAGES_TO_PASS && !atStart && Date.now() - started < SCROLL_MS) {
        await page.mouse.wheel(0, -600);
        await page.waitForTimeout(16);
        const now = await page.evaluate(passedMessages, MESSAGES);
        if (now.count > seen.count) {
          waitMs = Math.max(waitMs, Date.now() - newestAt);
          newestAt = Date.now();
        }
        seen = now;
        const { fromStart } = await page.evaluate(scrollMessages);
        atStart = fromStart < 1 && await atFirstMessage(page);
      }
      return { reached: seen.count >= MESSAGES_TO_PASS || atStart, waitMs, longestGapMs: Math.round(seen.longestGapMs), note: `${seen.count} messages passed in ${Math.round((Date.now() - started) / 1000)} s${atStart ? ', then the chat began' : ''}; the page lost the place ${seen.lostPlace} times` };
    } },
    { name: 'find a word that occurs once', route: `/chat?conversation=${seeded.chats.pictures}`, async work(page) {
      await untilQuiet(page);
      const search = visible(page.getByRole('button', { name: 'Search chats' }));
      if (!(await search.isVisible())) await visible(page.getByRole('button', { name: /^Open the menu/ })).click({ timeout: 5_000 });
      await search.click({ timeout: 5_000 });
      const field = visible(page.getByRole('searchbox', { name: 'Search chats' }));
      const listed = (wanted) => page.waitForFunction((expected) => /A chat with \d+ messages/.test(document.body.innerText) === expected, wanted, { timeout: PATIENCE_MS })
        .then(() => true, () => false);
      await field.fill('no chat says this');
      if (!(await listed(false))) return { reached: false, note: `the list still shows every chat after ${PATIENCE_MS / 1000} s` };
      const asked = Date.now();
      await field.fill(seeded.words.once);
      const found = await listed(true);
      return { reached: found, ...(found ? { waitMs: Date.now() - asked } : { note: 'the chat that says it is not found' }) };
    } },
    { name: 'send a message and watch the answer', async prepare() {
      opened = randomUUID();
      await startChat(baseUrl, { agent: 'Talk to stand-in-fast', question: 'Please answer in 5 words.', conversationId: opened });
      return `/chat?conversation=${opened}`;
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
      await page.waitForFunction(showsWords, 'every step has an owner', { timeout: PATIENCE_MS });
      const answerMs = Date.now() - sent;
      await page.waitForTimeout(6_000);
      const answer = await page.evaluate(() => { clearInterval(window.__answer.timer); return window.__answer; });
      return { reached: true, waitMs: Math.max(answerMs, Math.round(answer.longest)), longestGapMs: Math.round(answer.longest), note: `own message after ${ownMs} ms, answer began after ${answerMs} ms` };
    } },
  ];
}

async function measureStep(session, { name, route, prepare, work }) {
  const result = { name: `${session.page}: ${name}`, width: session.screen.width };
  try {
    const address = prepare ? await prepare() : route;
    const started = Date.now();
    return await onPage({ ...session, route: address }, async (page, { seen, cdp, server }) => {
      const did = await work(page, { heldMb: () => heldBy(cdp) }).catch((error) => ({ reached: false, error: error.message.split('\n')[0] }));
      const tookMs = Date.now() - started;
      await page.screenshot({ path: path.join(session.out, `${session.page.replaceAll('/', '-').slice(1)}-${name.replace(/\W+/g, '-')}-${session.screen.width}.png`) });
      const { shift, longTask } = await page.evaluate(() => window.__watch);
      return { ...result, tookMs, ...did, shift: Number(shift.toFixed(3)), browserBlockedMs: Math.round(longTask), ...server(), pageErrors: seen.pageErrors };
    });
  } catch (error) {
    return { ...result, reached: false, error: error.message.split('\n')[0] };
  }
}

const FIRST_ID = {
  '[personaId]': ['v1/personas', (personas) => personas[0].id],
  '[roleId]': ['v1/roles', ({ roles }) => roles[0].id],
};

/** The address of a page; one about a single thing opens the first of its kind. */
export async function addressOf(baseUrl, page) {
  const parameter = /\[[^\]]+\]/.exec(page)?.[0];
  if (!parameter) return page;
  if (!FIRST_ID[parameter]) throw new Error(`not opened: FIRST_ID in lots-of-data-acceptance.mjs does not say what ${parameter} is`);
  const [list, idIn] = FIRST_ID[parameter];
  return page.replace(parameter, idIn(await (await fetch(new URL(list, baseUrl))).json()));
}

async function measure(state, seeded, { out, only, server, log }) {
  const { baseUrl } = state;
  const wanted = (name) => !only || only.includes(name);
  const routes = pageRoutes(findPages(path.join(ROOT, 'src/app')));
  const pages = [];
  const chat = [];
  const browser = await loadChromium();
  try {
    const measureAll = async (list, suffix = '') => {
      for (const route of list) {
        for (const screen of SCREENS) {
          const label = `${route}${suffix}`;
          const result = await measurePage({ browser, baseUrl, server, screen, page: route, name: label }, path.join(out, `${label.replace(/\W+/g, '-').replace(/^-/, '') || 'home'}-${screen.width}.png`));
          pages.push(result);
          log(`${label} ${screen.width}: content ${result.firstContentMs} ms, quiet ${result.quietMs} ms, browser blocked ${result.browserBlockedMs} ms, server blocked ${result.serverBlockedMs} ms${problemsOf(result).length ? ` ! ${problemsOf(result).join('; ')}` : ''}`);
        }
      }
    };
    await measureAll(routes.filter(wanted));
    if (wanted('/chat')) {
      for (const screen of SCREENS) {
        for (const step of chatSteps(seeded, baseUrl)) {
          const result = await measureStep({ browser, baseUrl, server, screen, page: '/chat', out }, step);
          chat.push(result);
          log(`${result.name} ${screen.width}: ${result.reached ? 'done' : 'not done'} in ${result.tookMs} ms, waited ${result.waitMs ?? '–'} ms${result.note ? ` (${result.note})` : ''}${result.error ? ` ! ${result.error}` : ''}`);
        }
      }
    }
    for (let run = 0; run < 20; run += 1) await startChat(baseUrl, { agent: 'Talk to stand-in-fast', question: 'Please answer in 60000 words.' });
    await measureAll(routes.filter((name) => wanted(name) && ['/', '/chat', '/flows', '/models', '/fleet', '/statistics'].includes(name)), ' while 20 answers arrive');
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
