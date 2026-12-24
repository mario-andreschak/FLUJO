#!/usr/bin/env node
// Screenshots of every state of the Fleet page (#1888) on a throwaway FLUJO, with every fleet route answered from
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
import { closeSharingNoticeWhenShown, gotoWithRetry, loadChromium, parseArgs, routeUrl, settle } from './flujo-drive.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = (name) => import(pathToFileURL(path.join(ROOT, '__tests__', 'fixtures', 'fleet', name)).href);
const WAIT = 120_000;
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const LIST = 'Machines, swarms and agents';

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
  await context.route(/\/api\/(fleet|model|flow|mcp\/servers|ultrateam|factory-observatory|storage)(\/|\?|$)/, async (route) => {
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

const openMachine = (page, name) => page.getByRole('navigation', { name: LIST }).getByRole('button', { name, exact: true }).click();

async function copyWithSecrets(page) {
  await openMachine(page, 'Travel laptop');
  await page.getByRole('button', { name: 'Copy to it' }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy to Travel laptop' });
  await dialog.getByRole('checkbox', { name: /GPT 6\.1/ }).check();
  await dialog.getByRole('checkbox', { name: /github/ }).check();
  await dialog.getByRole('checkbox', { name: /Codex \(ChatGPT\)/ }).check();
  await dialog.getByRole('button', { name: 'Copy 3 items' }).click();
  return dialog;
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

async function notBroughtThere(page) {
  await keepInStep(page);
  await page.getByTestId('fleet-in-step').evaluate((element) => element.scrollIntoView({ block: 'end' }));
  const details = page.getByTestId('fleet-in-step').locator('[data-problem-code] button');
  if (await details.count()) await details.click();
  await shortly(page, 800);
}

async function keepInStep(page) {
  await page.getByRole('navigation').getByRole('button', { name: 'Travel laptop', exact: true }).click();
  const part = page.getByTestId('fleet-in-step');
  await part.getByRole('switch').first().waitFor({ timeout: WAIT });
  await part.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await shortly(page, 1600);
}

const SCENES = [
  { name: '01-empty-desktop', options: { empty: true }, run: async (page) => { await page.getByText('Your FLUJO, everywhere.').waitFor({ timeout: WAIT }); await shortly(page, 1200); } },
  { name: '02-empty-phone', viewport: PHONE, options: { empty: true }, run: async (page) => { await page.getByText('Your FLUJO, everywhere.').waitFor({ timeout: WAIT }); await shortly(page, 1200); } },
  {
    name: '03-map-desktop',
    run: async (page, fixture, modules) => {
      await shortly(page, 1500);
      for (const event of pulses(fixture, modules.IDS)) await push(page, event);
      await shortly(page, 450);
    },
  },
  {
    name: '04-map-phone',
    viewport: PHONE,
    run: async (page, fixture, modules) => {
      await shortly(page, 1500);
      for (const event of pulses(fixture, modules.IDS)) await push(page, event);
      await shortly(page, 450);
    },
  },
  {
    name: '05-machine-problem',
    run: async (page) => {
      await page.getByRole('navigation', { name: LIST }).getByRole('button', { name: 'RunPod GPU', exact: true }).click();
      await page.getByRole('button', { name: 'Show details' }).first().click();
      await shortly(page, 1600);
    },
  },
  {
    name: '06-machine-resources',
    run: async (page) => {
      await openMachine(page, 'Travel laptop');
      await page.getByRole('tab', { name: 'AI models' }).scrollIntoViewIfNeeded();
      await page.getByText('Qwen 3.5 Coder (local)').waitFor({ timeout: WAIT });
      await shortly(page, 1600);
    },
  },
  {
    name: '06b-use-here',
    run: async (page) => {
      await openMachine(page, 'Travel laptop');
      await page.getByRole('button', { name: 'Use here…' }).click();
      const dialog = page.getByTestId('fleet-use-dialog');
      await dialog.getByRole('button', { name: 'Use Claude Opus here' }).click();
      await dialog.getByText(/Added here as/).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '06c-copy-secrets',
    run: async (page) => {
      await copyWithSecrets(page);
      await page.getByTestId('fleet-secrets-confirm').waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '06d-copy-results',
    run: async (page) => {
      const dialog = await copyWithSecrets(page);
      await page.getByTestId('fleet-secrets-confirm').getByRole('button', { name: 'Yes, send them' }).click();
      await dialog.getByText(/items could not be copied/).waitFor({ timeout: WAIT });
      await shortly(page, 900);
    },
  },
  {
    name: '06e-copy-phone',
    viewport: PHONE,
    run: async (page) => {
      const dialog = await copyWithSecrets(page);
      await page.getByTestId('fleet-secrets-confirm').getByRole('button', { name: 'Yes, send them' }).click();
      await dialog.getByText(/items could not be copied/).waitFor({ timeout: WAIT });
      await shortly(page, 900);
    },
  },
  { name: '06f-in-step', options: { inStep: IN_STEP }, run: keepInStep },
  { name: '06g-in-step-phone', viewport: PHONE, options: { inStep: IN_STEP }, run: keepInStep },
  { name: '06h-in-step-failed', options: { inStep: IN_STEP }, run: notBroughtThere },
  { name: '06i-in-step-failed-phone', viewport: PHONE, options: { inStep: IN_STEP }, run: notBroughtThere },
  {
    name: '06f-machine-meetings',
    run: async (page, fixture) => {
      fixture.resources.older = { chats: 0, meetings: 1_800 };
      await openMachine(page, 'Travel laptop');
      await page.getByRole('tab', { name: /^Meetings/ }).click();
      await page.getByText('Older ones: 1,800').scrollIntoViewIfNeeded();
      await shortly(page, 1600);
    },
  },
  {
    name: '07b-team-elsewhere',
    run: async (page) => {
      await openMachine(page, 'Docs translation');
      await shortly(page, 1800);
    },
  },
  {
    name: '07c-factory-elsewhere',
    run: async (page) => {
      await openMachine(page, 'Nightly checks');
      await shortly(page, 1800);
    },
  },
  {
    name: '21-building',
    options: { building: true },
    run: async (page, fixture) => {
      await shortly(page, 1200);
      await push(page, { ...fixture.createSteps(fixture.building.creationId, 'link')[3], id: `b-${Date.now()}`, at: new Date().toISOString() });
      await openMachine(page, 'Modal helper');
      await page.getByTestId('fleet-building-panel').waitFor({ timeout: WAIT });
      await shortly(page, 1600);
    },
  },
  {
    name: '22-waking',
    options: { waking: true },
    run: async (page) => {
      await shortly(page, 2200);
    },
  },
  {
    name: '23-spanish',
    locale: 'es',
    run: async (page) => {
      await page.getByRole('navigation', { name: 'Máquinas, enjambres y agentes' }).getByRole('button', { name: 'RunPod GPU', exact: true }).click();
      await page.getByRole('button', { name: 'Ver detalles' }).first().click();
      await shortly(page, 1600);
    },
  },
  {
    name: '07-swarm-panel',
    run: async (page) => {
      await page.getByRole('navigation', { name: LIST }).getByRole('button', { name: 'Website relaunch', exact: true }).click();
      await shortly(page, 1800);
    },
  },
  {
    name: '08-add-invite',
    run: async (page) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('textbox', { name: 'Invite link' }).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '09-add-link-words',
    run: async (page, fixture, modules) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('tab', { name: 'Link another FLUJO' }).click();
      await page.getByRole('textbox', { name: 'Invite link' }).fill(modules.FIXTURE_INVITE_LINK);
      await page.getByRole('button', { name: 'Yes, they match: link' }).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '10-add-link-joined',
    run: async (page, fixture, modules) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('tab', { name: 'Link another FLUJO' }).click();
      await page.getByRole('textbox', { name: 'Invite link' }).fill(modules.FIXTURE_INVITE_LINK);
      await page.getByRole('button', { name: 'Yes, they match: link' }).click();
      await page.getByText('Office desktop joined your fleet!').waitFor({ timeout: WAIT });
      await shortly(page, 900);
    },
  },
  {
    name: '11-add-cloud-pick',
    run: async (page) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('tab', { name: 'Start a cloud FLUJO' }).click();
      await page.getByRole('radio', { name: 'Modal' }).click();
      await page.getByRole('button', { name: 'Start on Modal' }).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '12-add-cloud-steps',
    run: async (page, fixture) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('tab', { name: 'Start a cloud FLUJO' }).click();
      await page.getByRole('radio', { name: 'Modal' }).click();
      await page.getByRole('textbox', { name: 'Name' }).fill('Modal helper');
      await page.getByRole('button', { name: 'Start on Modal' }).click();
      await page.getByRole('list', { name: 'Setup steps' }).waitFor({ timeout: WAIT });
      for (const event of fixture.createSteps('cr-1', 'boot')) await push(page, event);
      await page.getByRole('list', { name: 'Setup steps' }).scrollIntoViewIfNeeded();
      await shortly(page);
    },
  },
  {
    name: '13-add-cloud-joined',
    run: async (page, fixture) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('tab', { name: 'Start a cloud FLUJO' }).click();
      await page.getByRole('radio', { name: 'Modal' }).click();
      await page.getByRole('textbox', { name: 'Name' }).fill('Modal helper');
      await page.getByRole('button', { name: 'Start on Modal' }).click();
      await page.getByRole('list', { name: 'Setup steps' }).waitFor({ timeout: WAIT });
      for (const event of fixture.createSteps('cr-1', 'done')) await push(page, event);
      await page.getByText('Modal helper joined your fleet!').waitFor({ timeout: WAIT });
      await shortly(page, 900);
    },
  },
  {
    name: '14-add-cloud-account',
    run: async (page) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('tab', { name: 'Start a cloud FLUJO' }).click();
      await page.getByRole('radio', { name: 'RunPod' }).click();
      await page.getByRole('textbox', { name: 'API key' }).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '24-invite-no-address',
    options: { noAddress: true },
    run: async (page) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByTestId('fleet-invite-no-address').waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '25-scopes-and-addresses',
    run: async (page) => {
      await openMachine(page, 'Home server');
      const editor = page.getByTestId('fleet-scope-editor');
      await editor.getByRole('button', { name: 'Change' }).click();
      await page.getByTestId('fleet-machine-addresses').waitFor({ timeout: WAIT });
      await editor.scrollIntoViewIfNeeded();
      await shortly(page);
    },
  },
  {
    name: '26-start-team',
    run: async (page) => {
      await openMachine(page, 'Home server');
      await page.getByRole('button', { name: 'Start a team' }).click();
      const dialog = page.getByRole('dialog', { name: 'Start a team on Home server' });
      await dialog.getByRole('textbox', { name: 'What should the team achieve?' }).fill('Tidy the docs folder');
      await dialog.getByRole('textbox', { name: 'Name of member 2' }).fill('lead');
      await dialog.getByTestId('fleet-team-rules').waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '27-update-machine',
    run: async (page) => {
      await openMachine(page, 'Fly backup');
      await page.getByRole('button', { name: 'Update to 3.51.0' }).click();
      await page.getByRole('dialog', { name: 'Update Fly backup to 3.51.0?' }).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '28-runpod-storage',
    options: { runpodLinked: true },
    run: async (page) => {
      await page.getByRole('button', { name: 'Add a machine' }).click();
      await page.getByRole('tab', { name: 'Start a cloud FLUJO' }).click();
      await page.getByRole('radio', { name: 'RunPod' }).click();
      const storage = page.getByTestId('fleet-cloud-storage');
      await storage.waitFor({ timeout: WAIT });
      await storage.scrollIntoViewIfNeeded();
      await shortly(page);
    },
  },
  {
    name: '15-accounts',
    run: async (page) => {
      await page.getByRole('button', { name: 'Cloud accounts' }).click();
      await page.getByRole('dialog', { name: 'Cloud accounts' }).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  {
    name: '16-accounts-refusal',
    run: async (page) => {
      await page.getByRole('button', { name: 'Cloud accounts' }).click();
      const dialog = page.getByRole('dialog', { name: 'Cloud accounts' });
      await dialog.getByRole('button', { name: 'Link an account' }).click();
      await dialog.getByRole('button', { name: 'RunPod', exact: true }).click();
      await dialog.getByRole('textbox', { name: 'API key' }).fill('rpa_example_key');
      await dialog.getByRole('button', { name: 'Check and save' }).click();
      await dialog.getByText('RunPod refused this key.').last().waitFor({ timeout: WAIT });
      await dialog.getByRole('button', { name: 'Show details' }).last().click();
      await dialog.getByRole('button', { name: 'Check and save' }).scrollIntoViewIfNeeded();
      await shortly(page);
    },
  },
  { name: '17-map-light', theme: 'light', run: async (page) => { await shortly(page, 1800); } },
  {
    name: '18-machine-phone',
    viewport: PHONE,
    run: async (page) => {
      await page.getByRole('navigation', { name: LIST }).getByRole('button', { name: 'RunPod GPU', exact: true }).click();
      await shortly(page, 1400);
    },
  },
  {
    name: '19-stale',
    options: { failRefresh: true },
    run: async (page, fixture, modules) => {
      await push(page, { id: `s-${Date.now()}`, at: new Date().toISOString(), kind: 'machine.state', machineId: modules.IDS.home, text: 'Home server is busy.' });
      await page.getByText(/Couldn’t refresh the fleet/).waitFor({ timeout: WAIT });
      await shortly(page);
    },
  },
  { name: '20-swarm-light', theme: 'light', run: async (page) => { await page.getByRole('navigation', { name: LIST }).getByRole('button', { name: 'Nightly checks', exact: true }).click(); await shortly(page, 1800); } },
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
    const mock = modules.createFleetMock(fixture, scene.options ?? {});
    const theme = scene.theme ?? options.theme ?? 'dark';
    const viewport = scene.viewport ?? DESKTOP;
    const phone = viewport === PHONE;
    const locale = scene.locale ?? options.locale ?? 'en';
    const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'en-US' : locale, deviceScaleFactor: phone ? 3 : 1, colorScheme: theme, isMobile: phone, hasTouch: phone });
    await context.addInitScript(fakeFleetStream);
    await context.addInitScript((chosen) => { window.localStorage.setItem('flujo.locale', chosen); }, locale);
    await answerRoutes(context, mock, theme);
    const page = await context.newPage();
    await closeSharingNoticeWhenShown(page);
    try {
      await gotoWithRetry(page, routeUrl(base, '/fleet'), log);
      await settle(page, log);
      await page.getByTestId('fleet-page').waitFor({ timeout: WAIT });
      await page.locator('[data-page-header] h1').waitFor({ timeout: WAIT });
      await scene.run(page, fixture, modules);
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
