#!/usr/bin/env node
// Real check of introductions and machine names (#1945, #1946): starts three throwaway FLUJOs from this checkout (A, B
// and C) and a local stand-in AI (no key, no cost). A links B and C with every right, the way a person pastes two
// invites, giving each a name. Then, without anyone doing anything more: B lists C and C lists B, marked as
// introduced by A, with only the introduced rights; B asks C's stand-in AI through the fleet ask route; B and C call
// themselves by the names given on A, and a rename on A reaches C and B; A's activity has no failed calls; and
// unlinking C on A removes C from B. Before the unlink it photographs, in a real browser, C's panel on B's Fleet page
// ("Introduced by"; the list of machines must fit its column) and the switch "Introduce my machines to each other"
// on A (skip with --no-shots). Prints one line per check and exits 1 when any check fails. All three instances and the stand-in are stopped and their temporary
// folders removed at the end, whatever happened.
//
//   node scripts/fleet-mesh-real.mjs [--mode start|dev] [--proof-dir <folder>] [--ready-minutes 15] [--wait-minutes 5] [--no-shots]
//
// --mode start (the default) needs a production build of this checkout first (node scripts/run-next-build.mjs).
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  OWNER_WRITE, call, newSealSecret, pause, startInstance as startFleetInstance, stopInstance, waitReady as waitFleetReady,
} from './fleet-instances.mjs';
import { STUB_MODEL_ID, STUB_TEST_REPLY, startStubModel } from './first-journey/stub-model.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const mode = option('mode', 'start');
if (!['dev', 'start'].includes(mode)) throw new Error(`--mode is dev or start, not ${mode}`);
const proofDir = option('proof-dir', '') ? path.resolve(option('proof-dir', '')) : await mkdtemp(path.join(os.tmpdir(), 'flujo-fleet-mesh-'));
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const waitMs = Number(option('wait-minutes', '5')) * 60_000;
const sealSecret = newSealSecret();
const takeShots = !process.argv.includes('--no-shots');

const INTRODUCED = ['chat', 'models', 'operate', 'read', 'tools'];
const MODEL_NAME = 'Mesh stand-in AI';
const NAMES = { a: 'Main PC', b: 'Builder B', c: 'Cloud C', renamed: 'Cloud C renamed' };
const WAIT = 120_000;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

const json = (value) => JSON.stringify(value);
const sorted = (list) => [...(list ?? [])].sort();

async function proof(name, value) {
  await writeFile(path.join(proofDir, name), `${JSON.stringify(value ?? null, null, 2)}\n`);
}

/** Reads until `done` says yes or the wait is over; the last read is returned either way. */
async function waitFor(label, read, done, timeoutMs = waitMs) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await read().catch((error) => ({ error: error.message }));
    if (done(last)) return last;
    await pause(2_000);
  }
  console.log(`  gave up waiting for ${label} after ${Math.round(timeoutMs / 1000)} s`);
  return last;
}

const overview = async (instance) => (await call(instance.port, '/api/fleet?refresh=1', { timeoutMs: 120_000 })).json;
const machineIn = (view, machineId) => view?.machines?.find((machine) => machine.machineId === machineId);
const linkIn = async (instance, machineId) => (await call(instance.port, '/api/fleet/links')).json?.links?.find((link) => link.machineId === machineId);
const ownName = async (instance) => (await call(instance.port, '/api/fleet/this')).json?.card?.name;

async function link(holder, joiner, name) {
  const invite = await call(holder.port, '/api/fleet/invites', { method: 'POST', headers: OWNER_WRITE, body: '{}' });
  if (invite.status !== 201) return invite;
  return call(joiner.port, '/api/fleet/links', { method: 'POST', headers: OWNER_WRITE, body: json({ invite: invite.json.inviteLink, name }) });
}

async function steps(a, b, c, ids, stub) {
  const madeModel = await call(c.port, '/api/model', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: json({ name: STUB_MODEL_ID, displayName: MODEL_NAME, provider: 'openai', adapter: 'openai', baseUrl: stub.url, ApiKey: 'mesh-check' }),
  });
  check('C has a model (the stand-in AI)', madeModel.status < 300, `${madeModel.status} ${madeModel.text.slice(0, 160)}`);

  const ownNamed = await call(a.port, '/api/fleet/this', { method: 'PATCH', headers: OWNER_WRITE, body: json({ name: NAMES.a }) });
  check('A is called Main PC', ownNamed.status === 200 && ownNamed.json?.card?.name === NAMES.a, `${ownNamed.status}`);

  const setting = await call(a.port, '/api/fleet/introductions');
  check('introductions are on by default', setting.status === 200 && setting.json?.enabled === true, `${setting.status} ${setting.text.slice(0, 120)}`);

  const toB = await link(b, a, NAMES.b);
  if (!check('A links B with every right', toB.status === 201, `${toB.status} ${toB.text.slice(0, 200)}`)) return;
  const toC = await link(c, a, NAMES.c);
  if (!check('A links C with every right', toC.status === 201, `${toC.status} ${toC.text.slice(0, 200)}`)) return;
  const linkedAt = Date.now();

  const cOnB = await waitFor('B to list C', () => overview(b), (view) => Boolean(machineIn(view, ids.c)));
  const bOnC = await waitFor('C to list B', () => overview(c), (view) => Boolean(machineIn(view, ids.b)));
  await proof('b-overview-after-introduction.json', cOnB);
  await proof('c-overview-after-introduction.json', bOnC);
  const seenC = machineIn(cOnB, ids.c);
  const seenB = machineIn(bOnC, ids.b);
  check('B lists C, introduced by A', seenC?.introducedBy?.machineId === ids.a,
    seenC ? `introduced by ${seenC.introducedBy?.name ?? 'nobody'} after ${Math.round((Date.now() - linkedAt) / 1000)} s` : 'not listed');
  check('C lists B, introduced by A', seenB?.introducedBy?.machineId === ids.a, seenB ? `introduced by ${seenB.introducedBy?.name ?? 'nobody'}` : 'not listed');
  const bLinkToC = await linkIn(b, ids.c);
  check('the introduced link allows only the introduced rights each way',
    json(sorted(bLinkToC?.scopesGranted)) === json(INTRODUCED) && json(sorted(bLinkToC?.scopesHeld)) === json(INTRODUCED),
    `B allows C: ${sorted(bLinkToC?.scopesGranted).join(', ')}; C allows B: ${sorted(bLinkToC?.scopesHeld).join(', ')}`);
  const events = (await overview(a))?.events ?? [];
  check('A\'s activity says it introduced them', events.some((event) => event.kind === 'machine.introduced'),
    events.filter((event) => event.kind === 'machine.introduced').map((event) => event.text).join(' / '));

  const asked = await call(b.port, `/api/fleet/machines/${ids.c}/ask`, {
    method: 'POST', headers: OWNER_WRITE, body: json({ model: `model-${MODEL_NAME}`, message: 'Say hello.' }), timeoutMs: 180_000,
  });
  await proof('b-asks-c.json', { status: asked.status, body: asked.json ?? asked.text });
  check('B asks C\'s AI directly through the fleet ask route', asked.status === 200 && asked.json?.answer === STUB_TEST_REPLY,
    `${asked.status} ${asked.json?.answer ?? asked.text.slice(0, 200)}`);

  const namedC = await waitFor('C to take its name', () => ownName(c), (name) => name === NAMES.c);
  const namedB = await waitFor('B to take its name', () => ownName(b), (name) => name === NAMES.b);
  check('C calls itself by the name given on A', namedC === NAMES.c, `"${namedC}"`);
  check('B calls itself by the name given on A', namedB === NAMES.b, `"${namedB}"`);
  const namedOnB = ((await overview(b))?.events ?? []).filter((event) => event.kind === 'machine.named');
  check('B\'s activity says A named it, with the new name (machine.named, so every language can word it)',
    namedOnB.some((event) => event.machineId === ids.a && event.named?.of === 'this' && event.named?.name === NAMES.b),
    namedOnB.map((event) => event.text).join(' / ') || 'no naming line');
  const nameOfCOnB = await waitFor('B to show C\'s name', () => overview(b), (view) => machineIn(view, ids.c)?.name === NAMES.c);
  check('B shows C by that name', machineIn(nameOfCOnB, ids.c)?.name === NAMES.c, `"${machineIn(nameOfCOnB, ids.c)?.name}"`);

  const renamed = await call(a.port, `/api/fleet/links/${ids.c}`, { method: 'PATCH', headers: OWNER_WRITE, body: json({ name: NAMES.renamed }) });
  check('A renames C', renamed.status === 200, `${renamed.status}`);
  const renamedC = await waitFor('C to take its new name', () => ownName(c), (name) => name === NAMES.renamed);
  check('the rename on A reaches C', renamedC === NAMES.renamed, `"${renamedC}"`);
  const renamedOnB = await waitFor('B to show the new name', () => overview(b), (view) => machineIn(view, ids.c)?.name === NAMES.renamed);
  check('the rename on A reaches B', machineIn(renamedOnB, ids.c)?.name === NAMES.renamed, `"${machineIn(renamedOnB, ids.c)?.name}"`);

  const activity = (await overview(a))?.events ?? [];
  await proof('a-activity.json', activity);
  const failed = activity.filter((event) => event.kind === 'problem' || event.problem);
  check('A\'s activity has no failed calls', failed.length === 0, failed.map((event) => event.text).join(' / ') || 'none');

  if (takeShots) await photographs(a, b).catch((error) => check('the Fleet pages could be photographed', false, error.message));

  const unlinked = await call(a.port, `/api/fleet/links/${ids.c}`, { method: 'DELETE', headers: OWNER_WRITE });
  check('A unlinks C', unlinked.status === 200, `${unlinked.status} ${unlinked.text.slice(0, 160)}`);
  const bAfter = await waitFor('B to forget C', () => overview(b), (view) => Boolean(view?.machines) && !machineIn(view, ids.c));
  await proof('b-overview-after-unlink.json', bAfter);
  check('unlinking C on A removes C from B', Boolean(bAfter?.machines) && !machineIn(bAfter, ids.c),
    `B lists ${bAfter?.machines?.map((machine) => machine.name).join(', ') || 'nothing'}`);
  const cAfter = await waitFor('C to forget B', () => overview(c), (view) => Boolean(view?.machines) && !machineIn(view, ids.b));
  check('and B from C', Boolean(cAfter?.machines) && !machineIn(cAfter, ids.b), `C lists ${cAfter?.machines?.map((machine) => machine.name).join(', ') || 'nothing'}`);
  check('B keeps A', Boolean(machineIn(bAfter, ids.a)));
}

/** What a person sees: C's panel on B's Fleet page, and the switch on A's own panel. */
async function photographs(a, b) {
  const { closeSharingNoticeWhenShown, gotoWithRetry, loadChromium, settle } = await import('./flujo-drive.mjs');
  const log = (line) => console.log(`  ${line}`);
  const browser = await loadChromium();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', colorScheme: 'dark' });
    const open = async (instance) => {
      const page = await context.newPage();
      await closeSharingNoticeWhenShown(page);
      await gotoWithRetry(page, `${instance.baseUrl}/fleet`, log);
      await settle(page, log);
      await page.getByTestId('fleet-page').waitFor({ timeout: WAIT });
      return page;
    };
    const onB = await open(b);
    const row = onB.getByTestId('fleet-tree').getByRole('button', { name: NAMES.renamed, exact: true });
    await row.waitFor({ timeout: WAIT });
    await onB.getByTestId('fleet-tree').getByText(`introduced by ${NAMES.a}`).waitFor({ timeout: WAIT });
    const overflow = await onB.getByTestId('fleet-tree').evaluate((tree) => {
      const edge = tree.getBoundingClientRect().right;
      const column = tree.closest('.MuiPaper-root');
      const rows = [...tree.querySelectorAll('[role="button"]')].map((button) => ({
        name: button.getAttribute('aria-label'), past: Math.round(button.getBoundingClientRect().right - edge),
      }));
      return { sideways: column ? column.scrollWidth - column.clientWidth : 0, rows: rows.filter((r) => r.past > 0) };
    });
    check('B\'s machine list fits its column (state dots visible, no sideways scrolling)', overflow.sideways <= 0 && overflow.rows.length === 0,
      overflow.rows.map((r) => `${r.name} ${r.past}px too wide`).join(', ') || (overflow.sideways > 0 ? `scrolls ${overflow.sideways}px sideways` : 'fits'));
    await row.click();
    const mark = onB.getByTestId('fleet-introduced-by');
    await mark.waitFor({ timeout: WAIT });
    const marked = (await mark.textContent())?.trim();
    await onB.screenshot({ path: path.join(proofDir, 'b-fleet-page-c-panel.png') });
    check('B\'s Fleet page shows C "Introduced by Main PC"', marked === NAMES.a, `"${marked}"`);

    const onA = await open(a);
    await onA.getByTestId('fleet-tree').getByRole('button', { name: NAMES.a, exact: true }).click();
    const setting = onA.getByTestId('fleet-introductions');
    await setting.waitFor({ timeout: WAIT });
    await setting.scrollIntoViewIfNeeded();
    const on = await setting.getByRole('switch', { name: 'Introduce my machines to each other' }).isChecked()
      .catch(async () => setting.getByRole('checkbox', { name: 'Introduce my machines to each other' }).isChecked());
    await onA.screenshot({ path: path.join(proofDir, 'a-fleet-page-introductions-switch.png') });
    await setting.screenshot({ path: path.join(proofDir, 'a-introductions-switch.png') });
    check('A\'s own panel has "Introduce my machines to each other", on', on === true);
  } finally {
    await browser.close();
  }
}

async function main() {
  await mkdir(proofDir, { recursive: true });
  console.log(`Fleet introductions check (${mode} mode), proof in ${proofDir}`);
  const instances = [];
  let crashed;
  let stub;
  try {
    stub = await startStubModel();
    const ownAddress = (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}` });
    for (const name of ['a', 'b', 'c']) instances.push(await startFleetInstance(name, { mode, proofDir, sealSecret, extraEnv: ownAddress }));
    const [a, b, c] = instances;
    const cards = await Promise.all(instances.map((instance) => waitFleetReady(instance, readyMs)));
    const ids = { a: cards[0].machineId, b: cards[1].machineId, c: cards[2].machineId };
    await proof('machines.json', ids);
    await steps(a, b, c, ids, stub);
  } catch (error) {
    crashed = error;
    check('the check ran to the end', false, error instanceof Error ? error.message : String(error));
  } finally {
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => {
      console.log(`! could not fully stop ${instance.name}: ${error.message}`);
    })));
    await stub?.close().catch((error) => { console.log(`! could not fully stop the stand-in AI: ${error.message}`); });
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), results }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (crashed instanceof Error && crashed.stack) console.log(crashed.stack);
  process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
}

await main();
