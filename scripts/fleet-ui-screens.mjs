#!/usr/bin/env node
// Screenshots of every state of the Fleet page (#1888) on a throwaway FLUJO, with every fleet route answered from
// the recorded answers in __tests__/fixtures/fleet/ and a stand-in for the live event stream, so no second machine
// or cloud account is needed.
//
//   node scripts/fleet-ui-screens.mjs --base http://127.0.0.1:<port> --out <folder> [--only <name,name>] [--theme dark|light]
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
  await context.route(/\/api\/(fleet|model|flow|mcp\/servers|ultrateam|storage)(\/|\?|$)/, async (route) => {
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

function pulses(fixture) {
  const at = () => new Date().toISOString();
  return [
    { id: `p1-${Date.now()}`, at: at(), kind: 'rpc', machineId: 'm-studio', toMachineId: 'm-laptop', text: 'Chat turn on Travel laptop.' },
    { id: `p2-${Date.now()}`, at: at(), kind: 'rpc', machineId: 'm-studio', toMachineId: 'm-home', text: 'Board read on Home server.' },
    { id: `p3-${Date.now()}`, at: at(), kind: 'swarm', machineId: 'm-home', swarmId: 'fleet-nightly', text: 'Nightly checks finished a task.' },
    { id: `p4-${Date.now()}`, at: at(), kind: 'rpc', machineId: 'm-studio', toMachineId: 'm-fly-edge', text: `Signup check on ${fixture.overview.machines[5].name}.` },
  ];
}

const SCENES = [
  { name: '01-empty-desktop', options: { empty: true }, run: async (page) => { await page.getByText('Your FLUJO, everywhere.').waitFor({ timeout: WAIT }); await shortly(page, 1200); } },
  { name: '02-empty-phone', viewport: PHONE, options: { empty: true }, run: async (page) => { await page.getByText('Your FLUJO, everywhere.').waitFor({ timeout: WAIT }); await shortly(page, 1200); } },
  {
    name: '03-map-desktop',
    run: async (page, fixture) => {
      await shortly(page, 1500);
      for (const event of pulses(fixture)) await push(page, event);
      await shortly(page, 450);
    },
  },
  {
    name: '04-map-phone',
    viewport: PHONE,
    run: async (page, fixture) => {
      await shortly(page, 1500);
      for (const event of pulses(fixture)) await push(page, event);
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
      await page.getByRole('navigation', { name: LIST }).getByRole('button', { name: 'Travel laptop', exact: true }).click();
      await page.getByRole('tab', { name: 'AI models' }).scrollIntoViewIfNeeded();
      await page.getByRole('button', { name: /Use .* here/ }).first().waitFor({ timeout: WAIT });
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
    run: async (page) => {
      await push(page, { id: `s-${Date.now()}`, at: new Date().toISOString(), kind: 'machine.state', machineId: 'm-home', text: 'Home server is busy.' });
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
    console.error('Usage: node scripts/fleet-ui-screens.mjs --base http://127.0.0.1:<port> --out <folder> [--only <name,name>] [--theme dark|light]');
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
    const context = await browser.newContext({ viewport, locale: 'en-US', deviceScaleFactor: phone ? 3 : 1, colorScheme: theme, isMobile: phone, hasTouch: phone });
    await context.addInitScript(fakeFleetStream);
    await answerRoutes(context, mock, theme);
    const page = await context.newPage();
    await closeSharingNoticeWhenShown(page);
    try {
      await gotoWithRetry(page, routeUrl(base, '/fleet'), log);
      await settle(page, log);
      await page.getByRole('heading', { name: 'Fleet', exact: true }).waitFor({ timeout: WAIT });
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
