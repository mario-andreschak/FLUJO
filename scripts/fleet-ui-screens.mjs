#!/usr/bin/env node
// Screenshots of every state of the page Machines (#1888) on a throwaway FLUJO, with every fleet route answered from
// the recorded answers in __tests__/fixtures/fleet/ and a stand-in for the live event stream, so no second machine
// or cloud account is needed.
//
//   node scripts/fleet-ui-screens.mjs --base http://127.0.0.1:<port> --out <folder> [--only <name,name>] [--theme dark|light] [--locale <code>]
//
// Start the instance with `node scripts/flujo-drive.mjs launch` and stop it afterwards. Keep the pictures outside
// the repository.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gotoWithRetry, loadChromium, parseArgs, routeUrl, settle } from './flujo-drive.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = (name) => import(pathToFileURL(path.join(ROOT, '__tests__', 'fixtures', 'fleet', name)).href);
const WAIT = 120_000;
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** Stands in for `GET /api/fleet/events`: opens at once and lets the script push events with `window.__fleetPush`. */
function fakeFleetStream() {
  const Real = window.EventSource;
  const sources = [];
  class FleetStream extends EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      this.readyState = 0;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      sources.push(this);
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.(new Event('open'));
      });
    }

    close() { this.readyState = 2; }
  }
  window.EventSource = function EventSource(url, init) {
    return String(url).includes('/api/fleet/events') ? new FleetStream(url) : new Real(url, init);
  };
  window.__fleetPush = (event) => {
    for (const source of sources) {
      if (source.readyState === 1) source.dispatchEvent(new MessageEvent('fleet', { data: JSON.stringify(event) }));
    }
  };
}

async function answerRoutes(context, mock, theme) {
  await context.route(/\/api\/(fleet|model|flow|mcp\/servers|ultrateam|a2a|factory-observatory|storage)(\/|\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/storage') {
      if (request.method() === 'GET' && url.searchParams.get('key') === 'theme') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ value: theme }) });
      } else {
        await route.continue();
      }
      return;
    }
    if (url.pathname === '/api/fleet/events') {
      await route.abort();
      return;
    }
    let body;
    try { body = request.postData() ? JSON.parse(request.postData()) : undefined; } catch { body = undefined; }
    const answer = mock.answer(request.method(), url.pathname + url.search, body, request.headers()['x-flujo-owner-action'] === '1');
    if (!answer) {
      await route.continue();
      return;
    }
    await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
  });
}

const push = (page, event) => page.evaluate((sent) => window.__fleetPush(sent), event);
const shortly = (page, ms = 600) => page.waitForTimeout(ms);

/** Live events the way the server records them: calls out name only `toMachineId`, calls in name `machineId`. */
function pulses(fixture, IDS) {
  const at = () => new Date().toISOString();
  const stamp = Date.now();
  return [
    { id: `p1-${stamp}`, at: at(), kind: 'rpc', toMachineId: IDS.laptop, text: 'Chat turn on Travel laptop.' },
    { id: `p2-${stamp}`, at: at(), kind: 'copy', machineId: IDS.home, text: 'Home server sent 2 AI models.' },
    { id: `p3-${stamp}`, at: at(), kind: 'swarm', toMachineId: IDS.laptop, swarmId: 'team-docs', text: 'Docs translation was resumed.' },
    { id: `p4-${stamp}`, at: at(), kind: 'rpc', toMachineId: IDS.flyEdge, text: `Signup check on ${fixture.overview.machines[5].name}.` },
    { id: `p5-${stamp}`, at: at(), kind: 'swarm', swarmId: 'team-relaunch', text: 'Website relaunch finished a task.' },
  ];
}

const details = (page, id) => page.locator(id ? `[data-machine="${id}"]` : '[data-machine]').first();

/** Opens the menu "…" of what is named and takes one line of it. */
async function choose(page, name, line) {
  await page.getByRole('button', { name: `More for ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: line, exact: true }).click();
}

async function chooseSeveral(page) {
  await page.getByRole('button', { name: 'More for this list' }).click();
  await page.getByRole('menuitem', { name: 'Choose several' }).click();
  for (const name of [/^Docker sandbox/, /^Fly edge/, /^Modal worker/]) await page.getByRole('checkbox', { name }).click();
}

/** One of the machines that can be updated has two chats at work. */
function backupWorks({ overview }) {
  Object.assign(overview.machines.find(({ name }) => name === 'Fly backup'), { state: 'online', resources: { ...overview.thisMachine.resources, runningChats: 2 } });
}

async function putSeveralToSleep(page) {
  await page.route('**/api/fleet/machines/actions*', () => undefined);
  await chooseSeveral(page);
  await page.getByRole('button', { name: /^Put to sleep/ }).click();
}

/** Everything arrives on one machine, one thing is missing on the second, and the third is away. */
async function copyToSeveral(page, fixture) {
  await page.route('**/api/fleet/machines/copy*', async (route) => {
    const { machineIds, items } = route.request().postDataJSON();
    const results = items.map((item) => ({ item, ok: true, name: item.id }));
    const lines = [
      { result: { results } },
      { result: { results: [{ ...results[0], ok: false, problem: fixture.copyResult.results.find(({ ok }) => !ok).problem }, ...results.slice(1)] } },
      { problem: { code: 'PEER_UNREACHABLE', message: 'The machine cannot be reached.', action: 'Check that it is on.', at: new Date().toISOString() } },
    ];
    await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: machineIds.map((machineId, index) => `${JSON.stringify({ machineId, ...lines[index % lines.length] })}\n`).join('') });
  });
  await chooseSeveral(page);
  await page.getByRole('checkbox', { name: /^Travel laptop/ }).click();
  await page.getByRole('checkbox', { name: /^Home server/ }).click();
  await page.getByRole('button', { name: /^Copy to them/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: /^AI models/ }).click();
  await sheet.getByRole('checkbox').first().check();
  await sheet.getByRole('checkbox').nth(1).check();
  await sheet.getByRole('button', { name: /^Copy \d+ item/ }).click();
  await sheet.getByText('Not everything copied').or(sheet.getByText('Not copied')).first().waitFor({ timeout: WAIT });
}

/** As many machines as a small company has. */
function manyMachines({ overview }) {
  const [machine] = overview.machines;
  overview.machines.push(...Array.from({ length: 40 }, (_, index) => ({ ...machine, machineId: `m_worker${index}`, name: `Fleet worker node ${String(index + 1).padStart(2, '0')}`, swarms: [] })));
}

/** More machines and teams than anybody has: the map stands within a second and moves smoothly. */
function crowd({ overview }) {
  const [machine] = overview.machines;
  const [team] = overview.swarms;
  overview.machines.push(...Array.from({ length: 1_990 }, (_, index) => ({ ...machine, machineId: `m_worker${index}`, name: `Fleet worker node ${index + 1}`, swarms: [] })));
  overview.swarms.push(...Array.from({ length: 300 }, (_, index) => ({ ...team, swarmId: `team-${index}`, title: `Team ${index + 1}`, machineId: `m_worker${index * 6}` })));
}

function mayNotManage({ overview }) {
  const home = overview.machines.find(({ name }) => name === 'Home server');
  home.scopesHeld = ['read', 'chat'];
  home.controls.copy = { available: false, reason: 'no-copy-scope' };
}

/** A network name set as http://, and no encrypted address beside it. */
function onlyPlainAddress({ reach }) {
  reach.addresses = [{ address: 'http://flujo.home.example:4280', kind: 'network', source: 'setting' }];
}

async function copyWithSecrets(page) {
  await choose(page, 'Travel laptop', 'Copy to it');
  const sheet = page.getByRole('dialog', { name: 'Copy to Travel laptop' });
  for (const [kind, name] of [['AI models', /GPT 6\.1/], ['Apps', /github/], ['Logins', /Codex \(ChatGPT\)/]]) {
    await sheet.getByRole('button', { name: new RegExp(`^${kind}`) }).click();
    await sheet.getByRole('checkbox', { name }).check();
  }
  await sheet.getByRole('button', { name: 'Copy 3 items' }).click();
  await sheet.getByRole('button', { name: 'Yes, send them' }).waitFor({ timeout: WAIT });
  return sheet;
}

async function copyResults(page) {
  const sheet = await copyWithSecrets(page);
  await sheet.getByRole('button', { name: 'Yes, send them' }).click();
  await sheet.getByText(/items could not be copied/).waitFor({ timeout: WAIT });
}

const IN_STEP = {
  kinds: ['model', 'mcp-server', 'flow', 'setting'], withKeys: false,
  leftAlone: [
    { item: { kind: 'flow', id: 'flow-research' }, name: 'Research assistant', why: 'changed' },
    { item: { kind: 'setting', id: 'speech_settings' }, name: 'speech_settings', why: 'different' },
    { item: { kind: 'model', id: 'mdl-qwen' }, name: 'Qwen 3.5 Coder', why: 'deleted' },
  ],
  failed: [{
    item: { kind: 'mcp-server', id: 'search' }, name: 'search',
    problem: {
      code: 'APP_PROGRAM_MISSING', message: 'The app "search" stayed as it was there. Missing on that machine: the program "uvx".',
      action: 'Install the program "uvx" there, then copy the app again.', at: new Date().toISOString(),
    },
  }],
};

async function keepInStep(page) {
  const part = page.getByTestId('fleet-in-step');
  await part.getByRole('button', { name: 'Choose what is kept up to date' }).click();
  await part.getByRole('switch').first().waitFor({ timeout: WAIT });
  await part.evaluate((element) => element.scrollIntoView({ block: 'start' }));
}

const machineAt = (key) => ({ IDS }) => `?machine=${IDS[key]}`;
const folds = async (page, ...names) => { for (const name of names) await page.getByRole('button', { name, expanded: false }).first().click(); };

/** `at` is the address after `/fleet`: with it a scene needs no words, so `--locale` works for it. */
const SCENES = [
  { name: '01-alone', options: { empty: true } },
  { name: '02-alone-phone', viewport: PHONE, options: { empty: true } },
  { name: '03-list' },
  { name: '03b-list-1024', viewport: { width: 1024, height: 768 } },
  { name: '04-list-phone', viewport: PHONE },
  { name: '04b-list-360', viewport: { width: 360, height: 780 } },
  { name: '04c-choose-several', run: chooseSeveral },
  { name: '04d-choose-several-phone', viewport: PHONE, run: chooseSeveral },
  { name: '04e-several-update', prepare: backupWorks, run: async (page) => { await chooseSeveral(page); await page.getByRole('checkbox', { name: /^Fly backup/ }).click(); } },
  { name: '04f-several-update-phone', viewport: PHONE, prepare: backupWorks, run: async (page) => { await chooseSeveral(page); await page.getByRole('checkbox', { name: /^Fly backup/ }).click(); } },
  { name: '04g-several-doing', at: ({ IDS }) => `?machine=${IDS.docker}&beside=1`, run: putSeveralToSleep },
  { name: '04j-several-failed', run: async (page) => { await chooseSeveral(page); await page.getByRole('checkbox', { name: /^RunPod GPU/ }).click(); await page.getByRole('button', { name: /^Wake up/ }).click(); await page.getByText(/did not work on/).waitFor({ timeout: WAIT }); } },
  { name: '04h-copy-to-several', run: copyToSeveral },
  { name: '04i-copy-to-several-phone', viewport: PHONE, run: copyToSeveral },
  { name: '05-machine-problem', at: machineAt('runpod') },
  { name: '06-machine', at: machineAt('laptop') },
  { name: '06a-machine-has', at: machineAt('laptop'), run: async (page) => { await folds(page, /^AI models/, /^Apps/, /^Meetings/); await page.getByRole('button', { name: /^AI models/ }).scrollIntoViewIfNeeded(); } },
  {
    name: '06b-use-here',
    at: machineAt('laptop'),
    run: async (page) => {
      await page.getByRole('button', { name: 'Use here…' }).click();
      await page.getByRole('button', { name: 'Use Claude Opus here' }).click();
      await page.getByText(/Added here as/).waitFor({ timeout: WAIT });
    },
  },
  { name: '06c-copy-secrets', at: machineAt('laptop'), run: copyWithSecrets },
  { name: '06d-copy-results', at: machineAt('laptop'), run: copyResults },
  { name: '06e-copy-phone', viewport: PHONE, at: machineAt('laptop'), run: copyResults },
  { name: '06f-in-step', at: machineAt('laptop'), options: { inStep: IN_STEP }, run: keepInStep },
  { name: '06g-in-step-phone', viewport: PHONE, at: machineAt('laptop'), options: { inStep: IN_STEP }, run: keepInStep },
  { name: '07-team', at: () => '?team=team-relaunch' },
  { name: '07a-team-members', at: () => '?team=team-relaunch', run: async (page) => { await folds(page, /^Members/, /^Messages/); await page.getByRole('button', { name: /^Members/ }).scrollIntoViewIfNeeded(); } },
  { name: '07d-team-stopped', at: () => '?team=team-relaunch', run: async (page) => { await page.getByRole('region', { name: 'Website relaunch' }).getByRole('button', { name: 'More options' }).click(); await page.getByRole('menuitem', { name: 'Stop', exact: true }).click(); await page.getByRole('button', { name: 'Undo' }).first().waitFor({ timeout: WAIT }); } },
  { name: '07b-team-elsewhere', at: ({ IDS }) => `?team=team-docs&on=${IDS.laptop}` },
  { name: '07c-factory-elsewhere', at: ({ IDS }) => `?team=fleet-nightly&on=${IDS.home}` },
  { name: '08-add', at: () => '?add=choose' },
  { name: '09-add-invite', at: () => '?add=invite' },
  { name: '09a-invite-no-address', at: () => '?add=invite', options: { noAddress: true } },
  {
    name: '10-add-paste-words',
    at: () => '?add=paste',
    run: async (page, fixture, modules) => {
      await page.getByRole('dialog').getByRole('textbox').first().fill(modules.FIXTURE_INVITE_LINK);
      await page.getByRole('dialog').getByText('cedar').waitFor({ timeout: WAIT });
    },
  },
  {
    name: '10a-joined',
    at: () => '?add=paste',
    run: async (page, fixture, modules) => {
      await page.getByRole('dialog').getByRole('textbox').first().fill(modules.FIXTURE_INVITE_LINK);
      await page.getByRole('button', { name: 'They match: connect' }).click();
      await page.getByText('Office desktop is connected.').waitFor({ timeout: WAIT });
    },
  },
  {
    name: '11-add-cloud',
    at: () => '?add=cloud',
    run: async (page) => { await page.getByRole('radio', { name: /^Modal/ }).click(); await page.getByRole('button', { name: 'Start on Modal' }).waitFor({ timeout: WAIT }); },
  },
  {
    name: '11a-cloud-started',
    at: () => '?add=cloud',
    run: async (page, fixture) => {
      await page.getByRole('radio', { name: /^Modal/ }).click();
      await page.getByRole('textbox', { name: 'Name' }).fill('Modal helper');
      await page.getByRole('button', { name: 'Start on Modal' }).click();
      await page.getByRole('list', { name: 'Setup steps' }).waitFor({ timeout: WAIT });
      for (const event of fixture.createSteps('cr-1', 'boot')) await push(page, event);
    },
  },
  {
    name: '11b-cloud-account',
    at: () => '?add=cloud',
    run: async (page) => { await page.getByRole('radio', { name: /^RunPod/ }).click(); await page.getByRole('textbox', { name: /API key/ }).waitFor({ timeout: WAIT }); },
  },
  {
    name: '11c-runpod-storage',
    at: () => '?add=cloud',
    options: { runpodLinked: true },
    run: async (page) => { await page.getByRole('radio', { name: /^RunPod/ }).click(); await page.getByRole('radiogroup').last().scrollIntoViewIfNeeded(); },
  },
  { name: '12-accounts', at: () => '?accounts=1' },
  {
    name: '12a-accounts-refusal',
    at: () => '?accounts=1',
    run: async (page) => {
      await page.getByRole('button', { name: 'Connect an account' }).click();
      await page.getByRole('combobox').click();
      await page.getByRole('option', { name: 'RunPod' }).click();
      await page.getByRole('textbox', { name: /API key/ }).fill('rpa_example_key');
      await page.getByRole('button', { name: 'Check and save' }).click();
      await page.getByRole('form').getByText('RunPod refused this key.').waitFor({ timeout: WAIT });
    },
  },
  { name: '13-building', options: { building: true }, at: () => '?machine=creation%3Acr-modal-helper' },
  { name: '14-waking', options: { waking: true } },
  {
    name: '15-may-do',
    at: machineAt('home'),
    run: async (page) => { await page.getByRole('region', { name: 'What it may do here' }).getByRole('button', { name: 'Change' }).click(); await page.getByRole('dialog').waitFor({ timeout: WAIT }); },
  },
  { name: '15a-addresses', at: machineAt('home'), run: async (page) => { await folds(page, 'How this computer reaches it', 'About this machine'); await page.getByRole('button', { name: 'About this machine' }).scrollIntoViewIfNeeded(); } },
  { name: '15b-reach', at: ({ IDS }) => `?machine=${IDS.studio}&show=reach` },
  { name: '15c-reach-without-keys', prepare: onlyPlainAddress, options: { noAddress: true }, at: ({ IDS }) => `?machine=${IDS.studio}&show=reach` },
  { name: '15d-reach-without-keys-phone', viewport: PHONE, prepare: onlyPlainAddress, options: { noAddress: true }, at: ({ IDS }) => `?machine=${IDS.studio}&show=reach` },
  {
    name: '16-start-team',
    at: machineAt('home'),
    run: async (page) => {
      await choose(page, 'Home server', 'Start a team');
      const sheet = page.getByRole('dialog', { name: 'Start a team on Home server' });
      await sheet.getByRole('textbox', { name: 'What should the team achieve?' }).fill('Tidy the docs folder');
    },
  },
  { name: '17-older-machine', at: machineAt('flyBackup') },
  { name: '17e-choices-off', prepare: mayNotManage, at: machineAt('home'), run: async (page) => { await page.getByRole('button', { name: 'More for Home server', exact: true }).click(); await page.getByRole('menu').waitFor({ timeout: WAIT }); } },
  { name: '17a-size', at: machineAt('flyEdge'), run: async (page) => { await choose(page, 'Fly edge', 'Change size'); } },
  { name: '17b-power', at: machineAt('flyEdge'), run: async (page) => { await choose(page, 'Fly edge', 'When it sleeps'); } },
  { name: '17c-delete', at: machineAt('flyEdge'), run: async (page) => { await choose(page, 'Fly edge', 'Delete'); await page.getByRole('dialog').waitFor({ timeout: WAIT }); } },
  { name: '17d-unlinked', at: machineAt('laptop'), run: async (page) => { await choose(page, 'Travel laptop', 'Disconnect'); await page.getByText('Travel laptop is no longer connected.').waitFor({ timeout: WAIT }); } },
  { name: '18-machine-phone', viewport: PHONE, at: machineAt('runpod') },
  { name: '18a-team-phone', viewport: PHONE, at: () => '?team=team-relaunch' },
  {
    name: '19-stale',
    options: { failRefresh: true },
    run: async (page, fixture, modules) => {
      await push(page, { id: `s-${Date.now()}`, at: new Date().toISOString(), kind: 'machine.state', machineId: modules.IDS.home, text: 'Home server is busy.' });
      await page.getByText(/^Could not ask again/).waitFor({ timeout: WAIT });
    },
  },
  { name: '20-outside-agent', at: () => '?outside=peer-papers' },
  { name: '20a-connect-agent', at: () => '?add=agent' },
  {
    name: '30-map',
    at: () => '?view=map',
    run: async (page, fixture, modules) => { for (const event of pulses(fixture, modules.IDS)) await push(page, event); await shortly(page, 250); },
  },
  { name: '30a-map-open', at: ({ IDS }) => `?view=map&machine=${IDS.flyEdge}` },
  { name: '30b-map-phone', viewport: PHONE, at: () => '?view=map' },
  { name: '30c-map-team', at: () => '?view=map&team=team-relaunch' },
  { name: '30e-map-many', prepare: manyMachines, at: () => '?view=map' },
  { name: '30f-map-many-phone', viewport: PHONE, prepare: manyMachines, at: () => '?view=map' },
  { name: '30g-map-crowd', prepare: crowd, at: () => '?view=map' },
  { name: '30h-map-crowd-phone', viewport: PHONE, prepare: crowd, at: () => '?view=map' },
  { name: '30d-map-alone', options: { empty: true }, at: () => '?view=map' },
];

async function main() {
  const { positional, options } = parseArgs(['screens', ...process.argv.slice(2)]);
  const base = options.base ?? positional[0];
  const out = options.out ?? positional[1];
  if (!base || !out) {
    console.error('Usage: node scripts/fleet-ui-screens.mjs --base http://127.0.0.1:<port> --out <folder> [--only <name,name>] [--theme dark|light] [--locale <code>]');
    return 1;
  }
  const only = options.only ? new Set(String(options.only).split(',')) : null;
  const log = (line) => console.log(line);
  const modules = { ...(await fixtures('fleetFixture.ts')), ...(await fixtures('fleetRoutes.ts')) };
  await mkdir(out, { recursive: true });
  const browser = await loadChromium();
  const shoot = async (scene, attempt) => {
    const fixture = modules.fleetFixture();
    scene.prepare?.(fixture);
    const mock = modules.createFleetMock(fixture, scene.options ?? {});
    const theme = scene.theme ?? options.theme ?? 'dark';
    const viewport = scene.viewport ?? DESKTOP;
    const phone = viewport.width < 600;
    const locale = scene.locale ?? options.locale ?? 'en';
    const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'en-US' : locale, deviceScaleFactor: phone ? 3 : 1, colorScheme: theme, isMobile: phone, hasTouch: phone });
    await context.addInitScript(fakeFleetStream);
    await context.addInitScript((chosen) => { window.localStorage.setItem('flujo.locale', chosen); }, locale);
    await answerRoutes(context, mock, theme);
    const page = await context.newPage();
    try {
      await gotoWithRetry(page, routeUrl(base, `/fleet${scene.at?.(modules) ?? ''}`), log);
      await settle(page, log);
      await (scene.at ? details(page).or(page.getByTestId('fleet-map')).or(page.locator('section')) : page.getByRole('tabpanel')).first().waitFor({ timeout: WAIT });
      await scene.run?.(page, fixture, modules);
      await shortly(page, scene.name.startsWith('30') ? 400 : 900);
      await page.mouse.move(viewport.width / 2, 56);
      const file = path.join(out, `${scene.name}.png`);
      await page.screenshot({ path: file });
      log(`saved ${file}`);
      return true;
    } catch (error) {
      const file = path.join(out, `${scene.name}.failed.png`);
      await page.screenshot({ path: file }).catch(() => undefined);
      console.error(`! ${scene.name} (try ${attempt}): ${error.message.split('\n')[0]} (see ${file})`);
      return false;
    } finally {
      await context.close();
    }
  };
  let failed = 0;
  try {
    for (const scene of SCENES) {
      if (only && !only.has(scene.name)) continue;
      // A dev instance restarts itself when it grows, and the page then compiles again: one more try covers that.
      if (!(await shoot(scene, 1)) && !(await shoot(scene, 2))) failed += 1;
    }
  } finally {
    await browser.close();
  }
  return failed ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
