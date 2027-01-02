import { test, expect, type Page } from '@playwright/test';
import { createFleetMock } from '../../__tests__/fixtures/fleet/fleetRoutes';
import { fleetFixture, IDS } from '../../__tests__/fixtures/fleet/fleetFixture';
import { cutTexts } from '../support/cutTexts';
import { settledIn, showPage, walkThrough } from '../support/everyDialog';
import { showLongestWords } from '../support/longestWords';
import { createDetailsDemo } from '../support/talks/detailsDemo';
import { openTalk } from '../support/talks/openTalk';
import { answerForDetails } from './detailsServer.mjs';

const MINUTE = 60_000;
const step = (id: string, type: string, label: string, properties = {}, y = 0) => ({ id, type, position: { x: 0, y }, data: { label, type, properties } });
const way = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({ id: `${source}-${target}`, type: 'custom', source, sourceHandle, target, targetHandle });
const AGENT = {
  id: 'report', name: 'Weekly report',
  nodes: [step('start', 'start', 'Start'), step('ai', 'process', 'Write it', { promptTemplate: 'Write the weekly report.' }, 180), step('end', 'finish', 'End', {}, 360)],
  edges: [way('start', 'start-bottom', 'ai', 'process-top'), way('ai', 'process-bottom', 'end', 'finish-top')],
};
const AIS = [
  { id: 'claude', name: 'claude-sonnet', displayName: 'Claude', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', ApiKey: 'saved' },
  { id: 'nokey', name: 'gpt', displayName: 'GPT', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', ApiKey: '' },
];
const AUTOMATIONS = [
  { id: 'news', name: 'Morning news', trigger: { type: 'schedule', cron: '0 8 * * *' }, prompt: 'Say good morning.' },
  { id: 'letters', name: 'Weekly letter', trigger: { type: 'webhook', token: 'only-in-this-check' }, enabled: false },
];

let environment: Awaited<ReturnType<typeof import('../../scripts/feature-surface-acceptance/browser-environment.mjs')['createFeatureBrowserEnvironment']>>;
let persona = '';

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(5 * MINUTE);
  const { createFeatureBrowserEnvironment } = await import('../../scripts/feature-surface-acceptance/browser-environment.mjs');
  const { writeUsage } = await import('./usage-records.mjs');
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR, seed: writeUsage });
  const flujo = await playwright.request.newContext({ baseURL: environment.baseURL });
  const add = async (address: string, data: object) => {
    const answer = await flujo.post(address, { data });
    expect(answer.ok(), `${address}: ${await answer.text()}`).toBe(true);
    return answer.json();
  };
  for (const ai of AIS) await add('/api/model', ai);
  await add('/api/flow', AGENT);
  for (const automation of AUTOMATIONS) await add('/api/planned-executions', { enabled: true, prompt: '', flowId: AGENT.id, ...automation });
  const role = await add('/v1/roles', { name: 'Reader', prompt: 'You read books aloud.' });
  ({ persona: { id: persona } } = await add('/v1/personas', { name: 'Mia', mission: 'Reads books aloud.', roleVersionId: role.currentVersionId, idempotencyKey: 'mia' }));
  await flujo.dispose();
});

test.afterAll(async () => { await environment?.close(); });

const settings = ['general', 'notifications', 'access', 'storage', 'people', 'running'];
const goTo = (address: string) => (page: Page) => page.goto(environment.baseURL + address);

async function showMachines(page: Page, address: string) {
  const machines = createFleetMock(fleetFixture());
  await page.route(/\/api\/(?:fleet|a2a|ultrateam)/, async route => {
    const request = route.request();
    const answer = machines.answer(request.method(), request.url().replace(/[?&]workspace=[^&]*/, ''), request.postDataJSON());
    return answer && !answer.lines ? route.fulfill({ status: answer.status, json: answer.body }) : route.abort();
  });
  await page.goto(environment.baseURL + address);
}

async function openChat(page: Page) {
  await answerForDetails(page);
  await openTalk(page, environment.baseURL, 'details', createDetailsDemo());
}
const openDetails = (part: string) => async (page: Page) => {
  await openChat(page);
  await page.locator('[aria-controls="chat-details"]').click();
  await page.locator(`#chat-details-tab-${part}`).click();
};

/** What somebody sees whom FLUJO does not let in yet. */
const openLocked = (status: number, code: string) => async (page: Page) => {
  await page.route('**/api/workspaces*', route => route.fulfill({ status, json: { code } }));
  await page.goto(`${environment.baseURL}/owner/login`);
};

interface Place { open: (page: Page) => Promise<unknown>; within?: string }
const PARTS: Record<string, () => Record<string, Place>> = {
  frame: () => ({ '/': { open: goTo('/'), within: 'body' } }),
  chat: () => ({
    '/chat': { open: openChat },
    ...Object.fromEntries(['progress', 'files', 'steps', 'ai'].map(part => [`/chat with its details, ${part}`, { open: openDetails(part), within: `#chat-details:has(#chat-details-tab-${part}[aria-selected="true"])` }])),
  }),
  agents: () => Object.fromEntries([
    '/flows', '/flows?flow=report', '/flows?flow=report&mode=edit', '/flows?flow=report&mode=edit&step=ai', '/flows?flow=report&mode=edit&step=start',
    '/personas', `/personas/${persona}`, '/roles', '/roles/new', '/packages', '/harness',
  ].map(address => [address, { open: goTo(address) }])),
  apps: () => Object.fromEntries(['/mcp', '/dashboard', '/mcp?server=Feature%20HTTP%20fixture', '/models', '/models?edit=claude', '/models?edit=nokey']
    .map(address => [address, { open: goTo(address) }])),
  work: () => Object.fromEntries(['/automation/triggers', '/automation/triggers?automation=news', '/automation/triggers?automation=letters', '/automation/waves', '/executions', '/statistics', '/statistics/all']
    .map(address => [address, { open: goTo(address) }])),
  machines: () => Object.fromEntries(['/fleet', `/fleet?machine=${IDS.studio}`].map(address => [address, { open: (page: Page) => showMachines(page, address) }])),
  settings: () => ({
    ...Object.fromEntries([...settings.map(section => `/settings?section=${section}`), '/docs', '/docs/api', '/phone', '/world']
      .map(address => [address, { open: goTo(address) }])),
    '/owner/login of a person': { open: openLocked(401, 'ACCOUNT_SIGN_IN_REQUIRED'), within: 'body' },
    '/owner/login of the owner': { open: openLocked(401, 'OWNER_AUTH_REQUIRED'), within: 'body' },
    '/owner/login before sign-in is set up': { open: openLocked(503, 'SIGN_IN_NOT_SET_UP'), within: 'body' },
  }),
};

test('the check sees each way a text can be cut, and nothing else', async ({ page }) => {
  await page.setContent(`
    <style>p, button { width: 90px; margin: 4px; font: 16px sans-serif }</style>
    <p>This text has room</p>
    <p style="width: 10ch; font-family: monospace; white-space: pre-wrap">Ten signs, and more</p>
    <p style="overflow: hidden; white-space: nowrap">Cut at the side of its box</p>
    <p style="overflow: hidden; height: 20px">Cut below because it has too many lines</p>
    <p style="white-space: nowrap">Sticks out of its place</p>
    <p style="overflow: auto; white-space: nowrap">Can be scrolled to its end</p>
    <button style="height: 20px; padding: 0">Higher than its button</button>
    <input placeholder="Does not fit in its field" style="width: 60px">
    <span style="position: absolute; width: 1px; height: 1px; overflow: hidden">Only for screen readers</span>
    <div style="position: fixed; bottom: 0; left: -30px; white-space: nowrap">Leaves the window</div>`);
  expect(await cutTexts(page, new Set())).toEqual([
    '„Cut at the side of its box“ is cut at the side',
    '„Cut below because it has too many lines“ is cut below',
    '„Sticks out of its place“ sticks out of its place',
    '„Higher than its button“ is higher than its control',
    '„Leaves the window“ leaves the window',
    '„Does not fit in its field“ does not fit in its field',
  ]);
});

test('the check leaves out what lies behind another layer, also further down', async ({ page }) => {
  const cut = '<div style="height: 3000px"></div><p style="width: 90px; overflow: hidden; white-space: nowrap">Cut at the side of its box</p>';
  await page.setContent(`${cut}<div style="position: fixed; inset: 0; background: white">In front</div>`);
  expect(await cutTexts(page, new Set())).toEqual([]);
  await page.setContent(cut);
  expect(await cutTexts(page, new Set())).toEqual(['„Cut at the side of its box“ is cut at the side']);
});

/** Nothing is left of what was opened before. What a page saves while it is left would get past `page.route`, so it stays there. */
const likeTheFirstVisit = (flujo: string) => {
  if (window !== window.top || window.location.origin !== flujo) return;
  localStorage.clear();
  sessionStorage.clear();
  window.addEventListener('pagehide', () => { window.fetch = () => new Promise(() => undefined); }, { capture: true });
};

/** So many windows share the work of one test: what one has opened, the others leave out. */
const WINDOWS = 3;

for (const words of ['German', 'longest'] as const) {
  for (const part of Object.keys(PARTS)) {
    test(`every text of ${part} can be read, in the ${words} words`, async ({ browser }, testInfo) => {
      test.setTimeout(40 * MINUTE);
      const widths = testInfo.project.name === 'desktop' ? [1440, 1024] : [390];
      const cut: string[] = [];
      const notPressed: string[] = [];
      const known = new Set<string>();
      let tried = 0;
      const walkIn = async (width: number, seen: Set<string>, places: readonly (readonly [string, Place])[]) => {
        const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'de-DE', reducedMotion: 'reduce' });
        await context.addInitScript(likeTheFirstVisit, environment.baseURL);
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        const settled = settledIn(page);
        let isOnlyLooking = false;
        const prepare = async () => {
          if (words === 'longest') await showLongestWords(page);
          await page.route('**/api/telemetry/daily-active/notice*', route => (
            route.request().method() === 'GET' ? route.fulfill({ json: { told: false } }) : route.abort()));
          await page.route(url => url.origin === environment.baseURL, route => (
            isOnlyLooking && !['GET', 'HEAD'].includes(route.request().method()) ? route.abort() : route.fallback()));
        };
        for (const [address, { open, within }] of places) {
          const goTo = {
            settled,
            open: async () => {
              await page.unrouteAll({ behavior: 'ignoreErrors' });
              await context.unrouteAll({ behavior: 'ignoreErrors' });
              await prepare();
              await open(page);
              await expect(page.locator('h1, h2').first()).toBeAttached();
            },
            onlyLook: (isOn: boolean) => { isOnlyLooking = isOn; },
          };
          const look = async (where: string) => {
            const found = await cutTexts(page, known);
            if (found.length === 0) return;
            cut.push(...found.map(text => `${width} px, ${where}: ${text}`));
            await page.screenshot({ path: testInfo.outputPath(`${cut.length}.png`) });
          };
          if (words === 'longest' && width !== 1440) {
            await walkThrough(page, address, { within, look, notPressed: (where, why) => { notPressed.push(`${width} px, ${where}: ${why}`); }, seen, ...goTo });
          } else if (!seen.has(address)) {
            seen.add(address);
            await showPage(page, { within, ...goTo });
            await look(address);
          }
        }
        await context.close();
      };
      for (const width of widths) {
        const seen = new Set<string>();
        const places = Object.entries(PARTS[part]());
        await Promise.all(Array.from({ length: WINDOWS }, (_, at) => walkIn(width, seen, [...places.slice(at), ...places.slice(0, at)])));
        tried += seen.size;
      }
      if (notPressed.length > 0) console.log(`Could not be pressed, so nobody looked behind them:\n${notPressed.join('\n')}`);
      expect(cut).toEqual([]);
      expect(notPressed.length, 'So much could not be pressed that this check sees too little').toBeLessThan(Math.max(10, tried / 20));
    });
  }
}
