#!/usr/bin/env node
// Real check of meetings across machines (#1912): starts two throwaway FLUJOs from this checkout (A and B) and a local
// stand-in AI (no key, no cost), links them, and then does in a real browser what a person does. On A's page Machines it
// opens B's meetings, presses "New meeting", sets the meeting up in the window of B that opens (a Persona and an
// AI of B and an AI of A take part), sees it running in A's list, waits until the meeting on B is over, and sees it
// without that mark after coming back, from where it opens. Then it holds a meeting on A in which an agent of B takes
// part. A browser without a window never loses the focus, so the script itself tells the page that the person came back.
// Prints one line per check and exits 1 when any check fails. Both FLUJOs and the stand-in are stopped and their data
// folders removed at the end.
//
//   node scripts/fleet-meetings-real.mjs [--mode start|dev] [--proof-dir <folder>] [--ready-minutes 15]
//
// --mode start (the default) needs a production build of this checkout first (node scripts/run-next-build.mjs). The
// proof folder gets pictures of B's meetings on a desktop and a phone, light and dark, in English and German.
import path from 'node:path';
import {
  OWNER_WRITE, call, newSealSecret, pause, startInstance, stopInstance, stopOnSignal, waitReady,
} from './fleet-instances.mjs';
import { oneLine, proofFolder, settleProofFolder } from './fleet-proof.mjs';
import { closeSharingNoticeWhenShown, gotoWithRetry, loadChromium, settle } from './flujo-drive.mjs';
import { STUB_MODEL_ID, STUB_TEST_REPLY, planCompletion, startStubModel } from './first-journey/stub-model.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'start');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const proof = await proofFolder(option('proof-dir', ''), 'flujo-fleet-meetings');
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const WAIT = 180_000;
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const B_NAME = 'Workshop PC';
const AI_OF_A = 'Stand-in on A';
const AI_OF_B = 'Stand-in on B';
const AGENT_OF_B = 'Planner on B';
const PERSONA_OF_B = 'Jim';
const THERE = 'Plan the workshop';
const HERE = 'Pick a launch day';

let passed = true;
function check(name, ok, detail = '') {
  passed &&= Boolean(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${oneLine(detail)})` : ''}`);
  return Boolean(ok);
}
const log = (line) => console.log(`  ${line}`);
const shot = (page, name) => page.screenshot({ path: path.join(proof.dir, `${name}.png`) });

async function send(instance, pathname, body, method = 'POST') {
  const answer = await call(instance.port, pathname, { method, headers: OWNER_WRITE, body: JSON.stringify(body) });
  if (answer.status >= 300) throw new Error(`${method} ${pathname} on ${instance.name}: ${answer.status} ${answer.text.slice(0, 200)}`);
  return answer.json;
}

const addModel = (instance, displayName, stub) => send(instance, '/api/model', {
  name: STUB_MODEL_ID, displayName, provider: 'openai', adapter: 'openai', baseUrl: stub.url, ApiKey: 'stand-in',
});

async function addAgent(instance, name, modelName) {
  const model = (await call(instance.port, '/api/model')).json.find((entry) => entry.displayName === modelName);
  const node = (type, properties) => ({ id: type, type, position: { x: 0, y: 0 }, data: { type, label: type, properties } });
  const edge = (source, target) => ({
    id: `${source}-${target}`, source, target, sourceHandle: `${source}-bottom`, targetHandle: `${target}-top`, type: 'custom', data: { edgeType: 'standard' },
  });
  await send(instance, '/api/flow', {
    id: 'planner-on-b', name, edges: [edge('start', 'process'), edge('process', 'finish')],
    nodes: [node('start', { promptTemplate: '' }), node('process', { boundModel: model.id, promptTemplate: 'You plan.' }), node('finish', {})],
  });
}

async function addPersona(instance, name) {
  const role = await send(instance, '/v1/roles', { name: 'Planner', prompt: 'You plan carefully.' });
  await send(instance, '/v1/personas', { name, roleVersionId: role.currentVersionId, idempotencyKey: 'fleet-meetings-persona' });
}

async function openPage(browser, url, { viewport = DESKTOP, locale = 'en-US', colorScheme = 'dark' } = {}) {
  const context = await browser.newContext({ viewport, locale, colorScheme, isMobile: viewport === PHONE, hasTouch: viewport === PHONE });
  const page = await context.newPage();
  await closeSharingNoticeWhenShown(page);
  await gotoWithRetry(page, url, log);
  await settle(page, log);
  return page;
}

/** Opens B on A's page Machines, and the list of its meetings. */
async function meetingsOfB(page) {
  await page.getByRole('link', { name: new RegExp(`^${B_NAME}`) }).click({ timeout: WAIT });
  const details = page.getByRole('region', { name: B_NAME, exact: true });
  const meetings = details.getByRole('button', { name: /^(Meetings|Besprechungen) \(/ });
  await meetings.click({ timeout: WAIT });
  await meetings.scrollIntoViewIfNeeded();
  return details;
}

async function comeBack(page) {
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

/** Sets a meeting up in the dialog and waits until it is over. `picks`: [what is added, its name]. */
async function holdMeeting(page, title, picks, name, whileItRuns) {
  const dialog = page.getByRole('dialog', { name: 'Set up a meeting' });
  await dialog.getByRole('textbox', { name: 'Meeting name' }).fill(title, { timeout: WAIT });
  await dialog.getByRole('textbox', { name: 'Opening brief' }).fill('Say in one sentence what comes first.');
  await dialog.getByRole('button', { name: 'Next' }).click();
  for (const [source, choice] of picks) {
    await dialog.getByRole('radio', { name: new RegExp(`^${source}`) }).check();
    const button = source === 'Other machines' ? dialog.getByRole('button', { name: choice }) : dialog.getByRole('checkbox', { name: choice });
    await button.first().click({ timeout: WAIT });
  }
  await dialog.getByText(`${picks.length} selected`).waitFor({ timeout: WAIT });
  await shot(page, `${name}-participants`);
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('button', { name: 'Create & start meeting' }).click();
  await whileItRuns?.();
  await page.getByRole('button', { name: 'Continue meeting' }).first().waitFor({ timeout: WAIT });
  await shot(page, `${name}-over`);
}

/** The meeting called `title` on `instance`, with who said something in it. */
async function meetingOn(instance, title) {
  const listed = (await call(instance.port, '/v1/meetings')).json ?? [];
  const summary = listed.find((meeting) => meeting.title === title);
  if (!summary) return { status: 'missing', spoke: [] };
  const { meeting, events } = (await call(instance.port, `/v1/meetings/${summary.id}`)).json;
  const nameOf = (id) => meeting.participants.find((participant) => participant.id === id)?.name;
  const spoke = events.filter((event) => event.type === 'participant:spoke' && JSON.stringify(event).includes(STUB_TEST_REPLY));
  return { ...summary, spoke: [...new Set(spoke.map((event) => nameOf(event.participantId)))].sort() };
}

const popupOf = async (page, press) => {
  const opening = page.context().waitForEvent('page', { timeout: WAIT });
  await press();
  const popup = await opening;
  await closeSharingNoticeWhenShown(popup);
  await popup.waitForURL((url) => url.pathname.startsWith('/meetings'), { timeout: WAIT });
  return popup;
};

async function meetingThere(browser, a, b) {
  const page = await openPage(browser, `${a.baseUrl}/fleet`);
  const details = await meetingsOfB(page);
  check('B has no meeting yet', await details.getByRole('button', { name: 'Meetings (0)' }).isVisible());
  await shot(page, '01-no-meeting-yet');

  const popup = await popupOf(page, () => details.getByRole('button', { name: /^New meeting/ }).click());
  await popup.getByRole('dialog', { name: 'Set up a meeting' }).waitFor({ timeout: WAIT });
  await shot(popup, '02-setup-opens-on-b');
  const opened = new URL(popup.url());
  check('"New meeting" opens the setup of a meeting on B', ![a.port, b.port].includes(Number(opened.port)), opened.host);
  check('the setup opens once: its address is the plain Meetings page', opened.pathname === '/meetings' && opened.search === '', opened.pathname + opened.search);

  const row = details.getByRole('listitem').getByRole('button', { name: new RegExp(`^${THERE}`) }).last();
  const mark = details.getByText('meeting', { exact: true });
  let goOn;
  answers = new Promise((resolve) => { goOn = resolve; });
  await holdMeeting(popup, THERE, [['A Persona', PERSONA_OF_B], ['AI models', AI_OF_B], ['Other machines', AI_OF_A]], '03-meeting-on-b', async () => {
    await popup.getByRole('dialog', { name: 'Set up a meeting' }).waitFor({ state: 'hidden', timeout: WAIT });
    await comeBack(page);
    check('A shows that it runs on B when the person comes back', await mark.waitFor({ timeout: WAIT }).then(() => true, () => false));
    await shot(page, '04-runs-on-b');
    goOn();
    await popup.bringToFront();
  });
  const held = await meetingOn(b, THERE);
  check('the meeting ran on B, with a Persona and an AI of B and an AI of A', held.status === 'completed' && held.spoke.length === 3, `${held.status}: ${held.spoke.join(', ')}`);
  check('A has no copy of it', (await meetingOn(a, THERE)).status === 'missing');
  await popup.close();

  await comeBack(page);
  check('A says that it is over when the person comes back', await mark.waitFor({ state: 'detached', timeout: WAIT }).then(() => true, () => false));
  check('and still lists and counts it', await row.isVisible() && await details.getByRole('button', { name: 'Meetings (1)' }).isVisible());
  await shot(page, '04-over-on-b');

  const again = await popupOf(page, () => row.click());
  check('it opens from there', await again.getByRole('heading', { name: THERE }).first().waitFor({ timeout: WAIT }).then(() => true, () => false), again.url());
  await page.context().close();
}

async function meetingHere(browser, a) {
  const page = await openPage(browser, `${a.baseUrl}/meetings?new=1`);
  await holdMeeting(page, HERE, [['AI models', AI_OF_A], ['Other machines', AGENT_OF_B]], '05-meeting-on-a');
  const held = await meetingOn(a, HERE);
  check('an agent of B takes part in a meeting on A', held.status === 'completed' && held.spoke.length === 2, `${held.status}: ${held.spoke.join(', ')}`);
  await page.context().close();
}

async function pictures(browser, a) {
  for (const [name, look] of Object.entries({
    'desktop-en-light': { colorScheme: 'light' },
    'desktop-de-dark': { locale: 'de-DE' },
    'phone-en-dark': { viewport: PHONE },
    'phone-de-light': { viewport: PHONE, locale: 'de-DE', colorScheme: 'light' },
  })) {
    const page = await openPage(browser, `${a.baseUrl}/fleet`, look);
    const details = await meetingsOfB(page);
    await details.getByText(THERE).waitFor({ timeout: WAIT });
    await details.getByText(THERE).scrollIntoViewIfNeeded();
    await pause(800);
    const overflow = await details.evaluate((element) => {
      let widest = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      for (let around = element; around; around = around.parentElement) {
        if (getComputedStyle(around).overflowX === 'auto') widest = Math.max(widest, around.scrollWidth - around.clientWidth);
      }
      return widest;
    });
    check(`the details fit: ${name}`, overflow <= 0, `${overflow}px too wide`);
    await shot(page, `06-${name}`);
    await page.context().close();
  }
}

let answers = Promise.resolve();
const instances = [];
stopOnSignal(instances);
let browser;
let stub;
try {
  stub = await startStubModel({ plan: async (body) => { await answers; return planCompletion(body); } });
  const sealSecret = newSealSecret();
  const extraEnv = (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}` });
  for (const name of ['a', 'b']) instances.push(await startInstance(name, { mode, proofDir: proof.dir, sealSecret, extraEnv }));
  const [a, b] = instances;
  await Promise.all(instances.map((instance) => waitReady(instance, readyMs)));
  await addModel(a, AI_OF_A, stub);
  await addModel(b, AI_OF_B, stub);
  await addAgent(b, AGENT_OF_B, AI_OF_B);
  await addPersona(b, PERSONA_OF_B);
  const invite = await send(b, '/api/fleet/invites', {});
  await send(a, '/api/fleet/links', { invite: invite.inviteLink, name: B_NAME });
  browser = await loadChromium();
  await meetingThere(browser, a, b);
  await meetingHere(browser, a);
  await pictures(browser, a);
} catch (error) {
  check('the check ran to the end', false, error instanceof Error ? error.message : String(error));
  for (const page of browser?.contexts().flatMap((context) => context.pages()) ?? []) {
    await shot(page, `failed-${new URL(page.url()).port || 'blank'}`).catch(() => undefined);
  }
} finally {
  await browser?.close();
  await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => log(`! could not fully stop ${instance.name}: ${error.message}`))));
  await stub?.close();
}
console.log(await settleProofFolder(proof, passed));
process.exitCode = passed ? 0 : 1;
