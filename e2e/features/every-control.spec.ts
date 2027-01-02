import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import {
  cutOffOutsideAddresses,
  walkPlaceControls,
  type PlaceWalkOptions,
  type WalkSummary,
} from '../support/everyControl';
import { createWeekOneFlujo, type WeekOneFlujo } from '../support/weekOneFlujo';

test.use({ trace: 'off' });

const MINUTE = 60_000;
/** FLUJO gets more controls, so the whole walk has no limit: it ends when it stands still for this long. */
const STANDS_STILL = 3 * MINUTE;
const SETTINGS_SECTIONS = ['general', 'notifications', 'access', 'storage', 'people', 'running'] as const;

const isWide = (page: Page) => (page.viewportSize()?.width ?? 1280) >= 1000;

async function ensureSurfaceReady(page: Page, address: string): Promise<void> {
  if (address === '/') {
    if (isWide(page)) {
      const widen = page.getByRole('button', { name: /column wide|Show the column|Expand/i }).first();
      if (await widen.isVisible().catch(() => false)) {
        await widen.click().catch(() => undefined);
      }
      await expect(page.locator('[data-chat]:visible').first()).toBeVisible({ timeout: 20_000 });
    } else {
      await expect(page.locator('main h1:visible').first()).toBeVisible({ timeout: 20_000 });
    }
    await expect(page.locator('main').getByRole('button', { name: /^Folder:/ })).toBeVisible({ timeout: 20_000 });
    return;
  }
  if (address === '/world') {
    await expect(page.locator('canvas, [data-flujo-avatar-panel], button').first()).toBeAttached({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: /Find my AI/ })).toBeHidden({ timeout: 10_000 });
    return;
  }
  if (address.startsWith('/settings')) {
    await expect(page.locator('main h2:visible').first()).toBeVisible({ timeout: 20_000 });
    return;
  }
  if (
    address === '/flows' ||
    address === '/mcp' ||
    address === '/models' ||
    address === '/fleet' ||
    address === '/automation/waves'
  ) {
    await expect(page.locator('main [data-row-text]:visible').first()).toBeVisible({ timeout: 20_000 });
    return;
  }
  if (address === '/automation/triggers' || address === '/executions') {
    await expect(page.locator('main [data-row-text]:visible, main [data-automation-id]:visible').first()).toBeVisible({
      timeout: 20_000,
    });
    return;
  }
  if (address.startsWith('/flows?flow=report&mode=edit')) {
    await expect(
      page.locator('[role="dialog"] button:visible, .react-flow:visible, main button:not(:disabled):visible').first(),
    ).toBeVisible({ timeout: 20_000 });
    return;
  }
  if (
    address === '/flows?flow=report' ||
    address === '/mcp?server=Feature%20HTTP%20fixture' ||
    address.startsWith('/models?edit=') ||
    address.startsWith('/automation/triggers?automation=') ||
    address.startsWith('/fleet?')
  ) {
    await expect(
      page
        .locator(
          'main [data-pane="details"] button:not(:disabled):visible, main [data-pane="details"] input:not(:disabled):visible, [role="dialog"] button:visible',
        )
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    return;
  }
  if (address.startsWith('/personas')) {
    await expect(
      page.locator('main button:not(:disabled):visible, main input:not(:disabled):visible, [role="dialog"] button:visible').first(),
    ).toBeVisible({ timeout: 20_000 });
    return;
  }
  if (address.startsWith('/chat?conversation=')) {
    await expect(page.locator('main [data-message]:visible').first()).toBeVisible({ timeout: 20_000 });
    return;
  }
  await expect(
    page
      .locator(
        'main button:not(:disabled):visible, main a[href]:visible, main input:not(:disabled):visible, main textarea:not(:disabled):visible',
      )
      .first(),
  ).toBeVisible({ timeout: 20_000 });
}

async function openColumnIfNarrow(page: Page): Promise<void> {
  if (!isWide(page)) {
    const menuBtn = page.getByRole('button', { name: /^Open the menu/ });
    await expect(menuBtn).toBeVisible({ timeout: 15_000 });
    await menuBtn.click();
  }
  await expect(page.locator('[data-chat]:visible').first()).toBeVisible({ timeout: 15_000 });
}

/** Another place begins without what was pressed on the last one: which groups of the chats are closed, what they are filtered by. */
async function forgetOnDevice(page: Page, parts: readonly string[]): Promise<void> {
  await page
    .evaluate(names => {
      for (const key of Object.keys(localStorage)) if (names.some(name => key.includes(name))) localStorage.removeItem(key);
    }, parts)
    .catch(() => undefined);
}

async function openChats(page: Page, baseURL: string): Promise<void> {
  await forgetOnDevice(page, ['chat-list']);
  await page.goto(`${baseURL}/chat`, { waitUntil: 'domcontentloaded' });
  await openColumnIfNarrow(page);
}

function buildParts(flujo: WeekOneFlujo): Record<string, Record<string, PlaceWalkOptions>> {
  const goTo = (address: string): ((page: Page) => Promise<void>) => async (page: Page) => {
    if (address === '/' && page.url().startsWith(flujo.baseURL)) {
      await page
        .evaluate(() => {
          localStorage.removeItem('flujo-ui:workspace');
          sessionStorage.removeItem('flujo-ui:tab-workspace');
        })
        .catch(() => undefined);
      await forgetOnDevice(page, ['narrow', 'column', 'rail', 'chat-list']);
    }
    await page.goto(flujo.baseURL + address, { waitUntil: 'domcontentloaded' });
    await ensureSurfaceReady(page, address);
  };
  /** Takes off what the walk put there before, so the page stays as quick as it was. */
  const goToDashboard = (...views: Record<string, unknown>[]) => async (page: Page) => {
    const { tiles } = await flujo.request('/api/dashboard') as { tiles: { id: string }[] };
    const added = views.map(view => ({ ...view, id: randomUUID(), number: 1, width: 6, height: 2 }));
    await flujo.request('/api/dashboard', { removed: tiles.map(({ id }) => id), added }, undefined, 'PATCH');
    await goTo('/dashboard')(page);
  };

  return {
    frame: {
      '/': { open: goTo('/'), within: 'body', unfoldSelector: 'main' },
    },
    chat: {
      '/chat': {
        open: async page => {
          const chatId = await flujo.ensureRichChat();
          await page.goto(`${flujo.baseURL}/chat?conversation=${chatId}`, { waitUntil: 'domcontentloaded' });
          await expect(page.locator('[data-message]').first()).toBeVisible();
        },
        within: 'main',
        extraKeys: ['Control+f'],
      },
      '/chat (message with file)': {
        open: async page => {
          const chatId = await flujo.ensureRichChat();
          await page.goto(`${flujo.baseURL}/chat?conversation=${chatId}`, { waitUntil: 'domcontentloaded' });
          const userMsg = page.locator('main [data-message][tabindex]').first();
          await expect(userMsg).toBeVisible();
          await userMsg.focus();
        },
        within: 'main [data-message]:focus-within',
        skipUnfold: true,
        dedupeScope: '/chat#user-message',
      },
      '/chat (correcting message with file)': {
        open: async page => {
          const chatId = await flujo.ensureRichChat();
          await page.goto(`${flujo.baseURL}/chat?conversation=${chatId}`, { waitUntil: 'domcontentloaded' });
          const userMsg = page.locator('main [data-message][tabindex]').first();
          await expect(userMsg).toBeVisible();
          await userMsg.focus();
          await userMsg.getByRole('button', { name: 'Edit' }).click();
          await expect(page.locator('main [data-message] textarea').first()).toBeVisible();
        },
        within: 'main [data-message]:has(textarea)',
        skipUnfold: true,
        dedupeScope: '/chat#correcting-message',
      },
      '/chat (answer message)': {
        open: async page => {
          const chatId = await flujo.ensureRichChat();
          await page.goto(`${flujo.baseURL}/chat?conversation=${chatId}`, { waitUntil: 'domcontentloaded' });
          const msgs = page.locator('main [data-message][tabindex]');
          await expect(msgs.first()).toBeVisible();
          await msgs.last().focus();
        },
        within: 'main [data-message]:focus-within',
        skipUnfold: true,
        dedupeScope: '/chat#answer-message',
      },
      '/chat (failed answer)': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/chat?conversation=${flujo.failedChatId}`, { waitUntil: 'domcontentloaded' });
          await expect(page.locator('main [data-message], main [role="region"]').first()).toBeVisible();
        },
        within: 'main',
      },
      '/chat (details & files)': {
        open: async page => {
          const chatId = await flujo.ensureRichChat();
          await page.goto(`${flujo.baseURL}/chat?conversation=${chatId}`, { waitUntil: 'domcontentloaded' });
          await expect(page.locator('[data-message]').first()).toBeVisible();
          if (!(await page.locator('#chat-details').isVisible().catch(() => false))) {
            await page.locator('[aria-controls="chat-details"]').click();
          }
          await expect(page.locator('#chat-details')).toBeVisible();
          await expect(page.locator('#chat-details [role="tabpanel"]:visible')).not.toHaveText(
            /^Loading(?:…|\.\.\.)?$/i,
          );
        },
        within: '#chat-details',
        unfoldSelector: '#chat-details',
        dedupeScope: '/chat#details',
      },
      '/chat (setup sheet & folders)': {
        open: async page => {
          const chatId = await flujo.ensureRichChat();
          await page.goto(`${flujo.baseURL}/chat?conversation=${chatId}`, { waitUntil: 'domcontentloaded' });
          await expect(page.locator('[data-message]').first()).toBeVisible();
          await page.locator('main').getByRole('button', { name: /^Who answers:/ }).click();
          await page.getByRole('button', { name: 'Whole setup' }).click();
          await expect(page.getByRole('dialog', { name: 'Setup of this chat' })).toBeVisible();
        },
        within: '[role="dialog"]',
        unfoldSelector: '[role="dialog"]',
        dedupeScope: '/chat#setup-sheet',
      },
      '/?tickets=': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/?tickets=`, { waitUntil: 'domcontentloaded' });
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          await expect(dialog.getByRole('button', { name: 'Choose several' })).toBeVisible();
        },
        within: '[role="dialog"]',
        unfoldSelector: '[role="dialog"]',
        dedupeScope: '/#tickets-dialog',
      },
      '/chat (recently deleted)': {
        open: async page => {
          await openChats(page, flujo.baseURL);
          await page.getByRole('button', { name: 'More for the chat list' }).click();
          await page.getByRole('menuitem', { name: 'Deleted chats' }).click();
          await expect(page.getByRole('menu')).toBeHidden();
          await expect(page.locator('[aria-label="Chats"] [data-chat^="chat-deleted"]').first()).toBeVisible();
        },
        within: '[aria-label="Chats"]',
        skipUnfold: true,
        dedupeScope: '/chat#recently-deleted',
      },
      '/chat (folders filter)': {
        open: async page => {
          await openChats(page, flujo.baseURL);
          await page.getByRole('button', { name: 'More for the chat list' }).click();
          await page.getByRole('menuitem', { name: 'Filter and group…' }).click();
          await expect(page.getByRole('menu')).toBeHidden();
          await expect(page.getByRole('dialog', { name: /Filter/i })).toBeVisible();
        },
        within: '[role="dialog"]',
        skipUnfold: true,
        dedupeScope: '/chat#folders-filter',
      },
    },
    agents: {
      '/flows': { open: goTo('/flows') },
      '/flows?flow=report': { open: goTo('/flows?flow=report') },
      '/flows?flow=report&mode=edit': { open: goTo('/flows?flow=report&mode=edit') },
      '/flows?flow=report&mode=edit&step=ai': {
        open: goTo('/flows?flow=report&mode=edit&step=ai'),
        within: '[role="dialog"], main',
        unfoldSelector: '[role="dialog"], main',
      },
      '/flows?flow=report&mode=edit&step=start': {
        open: goTo('/flows?flow=report&mode=edit&step=start'),
        within: '[role="dialog"], main',
        unfoldSelector: '[role="dialog"], main',
      },
      '/personas': { open: goTo('/personas') },
      [`/personas/${flujo.personaId}`]: { open: goTo(`/personas/${flujo.personaId}`) },
      '/roles': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/roles`, { waitUntil: 'domcontentloaded' });
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          await expect(dialog.locator('[data-row-text]:visible').first()).toBeVisible();
        },
        within: '[role="dialog"]',
        unfoldSelector: '[role="dialog"]',
      },
      '/roles/new': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/roles/new`, { waitUntil: 'domcontentloaded' });
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          await expect(dialog.locator('input:visible, textarea:visible').first()).toBeVisible();
        },
        within: '[role="dialog"]',
        unfoldSelector: '[role="dialog"]',
      },
      '/packages': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/packages`, { waitUntil: 'domcontentloaded' });
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          await expect(dialog.locator('input:visible').first()).toBeVisible();
        },
        within: '[role="dialog"]',
        unfoldSelector: '[role="dialog"]',
      },
      '/harness': { open: goTo('/harness') },
    },
    apps: {
      '/mcp': { open: goTo('/mcp') },
      '/models': { open: goTo('/models') },
      '/mcp?server=Feature%20HTTP%20fixture (tool)': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/mcp?server=Feature%20HTTP%20fixture`, { waitUntil: 'domcontentloaded' });
          const unfoldBtn = page.getByRole('button', { name: 'What it can do, one by one', exact: true });
          await expect(unfoldBtn).toBeVisible();
          if ((await unfoldBtn.getAttribute('aria-expanded')) === 'false') await unfoldBtn.click();
          const tryTool = page.getByRole('button', { name: 'Try: fixture_tool_001', exact: true });
          await expect(tryTool).toBeVisible();
          await tryTool.click();
          await expect(page.getByRole('button', { name: 'Close: fixture_tool_001', exact: true })).toBeVisible();
        },
        within: 'li:has(button[aria-label="Close: fixture_tool_001"]), [role="listitem"]:has(button[aria-label="Close: fixture_tool_001"])',
        skipUnfold: true,
        dedupeScope: '/mcp#tool-form',
      },
      '/mcp?server=Feature%20HTTP%20fixture': {
        open: goTo('/mcp?server=Feature%20HTTP%20fixture'),
      },
      '/models?edit=claude': { open: goTo('/models?edit=claude') },
      '/models?edit=fast': { open: goTo('/models?edit=fast') },
    },
    work: {
      '/automation/triggers': { open: goTo('/automation/triggers') },
      '/?meeting=': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/?meeting=`, { waitUntil: 'domcontentloaded' });
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          await expect(dialog.getByRole('button', { name: /^Take .* out$/ }).first()).toBeVisible();
        },
        within: '[role="dialog"]',
        unfoldSelector: '[role="dialog"]',
        dedupeScope: '/#meeting-sheet',
      },
      '/statistics/all': { open: goTo('/statistics/all') },
      '/statistics': { open: goTo('/statistics') },
      '/dashboard': { open: goToDashboard() },
      '/dashboard (with a view)': { open: goToDashboard({ serverName: 'filesystem', uri: 'ui://filesystem/browser' }), dedupeScope: '/dashboard' },
      '/automation/triggers?automation=news': {
        open: goTo('/automation/triggers?automation=news'),
      },
      '/automation/triggers?automation=letters': {
        open: goTo('/automation/triggers?automation=letters'),
      },
      '/automation/waves': { open: goTo('/automation/waves') },
      '/executions': { open: goTo('/executions') },
      '/meetings': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/meetings`, { waitUntil: 'domcontentloaded' });
          await page.waitForURL(url => url.pathname === '/' && !url.searchParams.has('list'), { timeout: 15_000 });
          if (!isWide(page)) {
            await expect(page.getByRole('dialog', { name: 'Left column' })).toBeVisible({ timeout: 15_000 });
          }
          const chats = page.locator('[aria-label="Chats"]');
          await expect(chats.getByRole('link', { name: 'New meeting' })).toBeVisible({ timeout: 15_000 });
          await expect(chats.locator('[role="status"]').filter({ hasText: /^Meetings · \d+/ })).toBeVisible({
            timeout: 15_000,
          });
        },
        within: '[aria-label="Chats"]',
        skipUnfold: true,
        dedupeScope: '/meetings',
      },
      [`/chat?conversation=${flujo.meetingChatId}`]: {
        open: goTo(`/chat?conversation=${flujo.meetingChatId}`),
        within: 'main [data-testid="talk-scroller"], main [aria-label^="Who answers"]',
        skipUnfold: true,
        dedupeScope: '/chat#meeting-talk',
      },
    },
    machines: {
      '/fleet': { open: goTo('/fleet') },
      ...(flujo.thisMachineId
        ? {
            [`/fleet?machine=${flujo.thisMachineId}`]: {
              open: goTo(`/fleet?machine=${flujo.thisMachineId}`),
            },
          }
        : {}),
    },
    settings: {
      ...Object.fromEntries(
        SETTINGS_SECTIONS.map(section => [`/settings?section=${section}`, { open: goTo(`/settings?section=${section}`) }]),
      ),
      '/docs': { open: goTo('/docs') },
      '/docs/api': { open: goTo('/docs/api') },
      '/phone': { open: goTo('/phone') },
      '/owner/login': {
        open: async page => {
          await page.goto(`${flujo.baseURL}/owner/login`, { waitUntil: 'domcontentloaded' });
          await expect(page.locator('main h1, main textarea, button').first()).toBeVisible({ timeout: 20_000 });
        },
        within: 'body:not(:has(#message-field)):not(:has([aria-label="Pages"]))',
        skipUnfold: true,
        dedupeScope: '/owner/login',
      },
      '/world': { open: goTo('/world'), within: 'body', skipUnfold: true, dedupeScope: '/world' },
    },
  };
}

const PART_NAMES = ['frame', 'chat', 'agents', 'apps', 'work', 'machines', 'settings'] as const;

const LANES_BY_PART: Record<(typeof PART_NAMES)[number], number> = {
  frame: 2,
  chat: 3,
  agents: 3,
  apps: 3,
  work: 3,
  machines: 2,
  settings: 3,
};

const SHARDED_HEAVY_PLACES = new Set([
  '/',
  '/chat',
  '/flows',
  '/flows?flow=report&mode=edit',
  '/mcp',
  '/models',
  '/automation/triggers',
  '/?meeting=',
  '/fleet',
]);

/** A view in a window stands above every page, so each page begins without those the walk opened on the last one. */
function openNoViewsAgain(): void {
  if (window.top !== window) return;
  for (const key of Object.keys(sessionStorage)) if (key.includes('flujo-open-views')) sessionStorage.removeItem(key);
}

const PLAYED_PAGE = `<main style="position: relative">
  <h1>Played</h1>
  <button onmouseenter="document.body.insertAdjacentHTML('beforeend', '<div role=tooltip>A hint</div>')">Says only a hint</button>
  <button onclick="document.querySelector('[aria-current]').removeAttribute('aria-current'); this.setAttribute('aria-current', 'step')">Other part</button>
  <button aria-current="step">This part</button>
  <button onclick="this.nextElementSibling.scrollTop = 200">Down in the list</button>
  <div style="height: 80px; overflow: auto"><div style="height: 600px"></div></div>
  <button style="position: absolute; top: 3000px">Lies far below</button>
  <a href="#row" aria-current="true">The row that is open</a>
  <button aria-haspopup="menu" onclick="this.nextElementSibling.hidden = false">More</button>
  <div role="menu" aria-label="More" hidden>
    <button role="menuitem" onclick="this.parentElement.hidden = true; setTimeout(() => { document.querySelector('[role=dialog]').hidden = false }, 200)">Rename</button>
  </div>
  <form>
    <div role="combobox" tabindex="0" aria-label="Service" onclick="this.nextElementSibling.hidden = false">One</div>
    <div role="listbox" hidden>
      <div role="option" onclick="this.parentElement.hidden = true; document.querySelector('[role=combobox]').textContent = 'Two'; document.querySelector('[type=submit]').hidden = false; fetch('/played', { method: 'POST' })">Two</div>
    </div>
    <button type="submit" hidden>Save</button>
  </form>
</main>
<div role="dialog" aria-label="Rename" hidden style="position: fixed; inset: 0; background: white"><button onclick="this.textContent = 'Done'">Only in the window</button></div>`;

test('a press counts by what it changes, not by what the mouse and scrolling bring along', async ({ page, context }) => {
  const address = 'http://127.0.0.1:9/played';
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route(address, route => route.fulfill({ contentType: 'text/html', body: PLAYED_PAGE }));
  const summary: WalkSummary = { pressedByPage: {}, leftOut: [], faults: [] };
  await walkPlaceControls(page, context, '/played', { open: async one => { await one.goto(address); } }, summary, new Set());
  expect(summary.faults.map(({ control, problem }) => `${control} ${problem}`)).toEqual([
    'Says only a hint did nothing within 5 seconds',
    'Lies far below did nothing within 5 seconds',
  ]);
  expect(summary.pressedByPage).toEqual({ '/played': 8 });
});

for (const part of PART_NAMES) {
  test(`every control of ${part} works for real`, async ({ browser, playwright }, testInfo) => {
    test.setTimeout(5 * MINUTE);
    const startedAt = performance.now();
    const onPress = () => testInfo.setTimeout(performance.now() - startedAt + STANDS_STILL);
    const viewport = testInfo.project.use.viewport ?? { width: 1280, height: 720 };
    const laneCount = LANES_BY_PART[part];

    const lanes = await Promise.all(
      Array.from({ length: laneCount }, async () => {
        const flujo = await createWeekOneFlujo(playwright);
        const context = await browser.newContext({
          viewport,
          locale: 'en-US',
          reducedMotion: 'reduce',
          permissions: ['clipboard-read', 'clipboard-write'],
        });
        await context.addInitScript(openNoViewsAgain);
        await cutOffOutsideAddresses(context);
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        return { flujo, context, page };
      }),
    );

    const summary: WalkSummary = { pressedByPage: {}, leftOut: [], faults: [] };
    const seen = new Set<string>();
    try {
      const canonicalNames = Object.keys(buildParts(lanes[0].flujo)[part]);
      for (const name of canonicalNames) {
        summary.pressedByPage[name] = 0;
      }
      const unshardedIndices = canonicalNames
        .map((name, idx) => (SHARDED_HEAVY_PLACES.has(name) && laneCount > 1 ? -1 : idx))
        .filter(idx => idx >= 0);
      let nextQueuePos = 0;

      await Promise.all(
        lanes.map(async (lane, laneIdx) => {
          const laneEntries = Object.entries(buildParts(lane.flujo)[part]);
          for (let idx = 0; idx < canonicalNames.length; idx += 1) {
            const canonicalAddress = canonicalNames[idx];
            if (!SHARDED_HEAVY_PLACES.has(canonicalAddress) || laneCount <= 1) continue;
            const options = laneEntries[idx]?.[1];
            if (!options) continue;
            try {
              await walkPlaceControls(
                lane.page,
                lane.context,
                canonicalAddress,
                { ...options, onPress, shard: { index: laneIdx, count: laneCount } },
                summary,
                seen,
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message.split('\n').slice(0, 6).join(' ') : String(err);
              summary.faults.push({
                page: canonicalAddress,
                where: canonicalAddress,
                control: '(open)',
                kind: 'press',
                problem: `page could not be opened: ${msg.slice(0, 500)}`,
              });
            }
          }
          while (nextQueuePos < unshardedIndices.length) {
            const idx = unshardedIndices[nextQueuePos];
            nextQueuePos += 1;
            const canonicalAddress = canonicalNames[idx];
            const options = laneEntries[idx]?.[1];
            if (!options) continue;
            try {
              await walkPlaceControls(lane.page, lane.context, canonicalAddress, { ...options, onPress }, summary, seen);
            } catch (err) {
              const msg = err instanceof Error ? err.message.split('\n').slice(0, 6).join(' ') : String(err);
              summary.faults.push({
                page: canonicalAddress,
                where: canonicalAddress,
                control: '(open)',
                kind: 'press',
                problem: `page could not be opened: ${msg.slice(0, 500)}`,
              });
            }
          }
        }),
      );
    } finally {
      const outDir = process.env.FEATURE_BROWSER_OUTPUT_DIR;
      if (outDir) {
        await mkdir(`${outDir}/summaries`, { recursive: true }).catch(() => undefined);
        await writeFile(
          `${outDir}/summaries/${testInfo.project.name}-${part}.json`,
          JSON.stringify(summary, null, 2),
        ).catch(() => undefined);
      }
      await Promise.all(
        lanes.map(async lane => {
          await lane.context.close().catch(() => undefined);
          await lane.flujo.close().catch(() => undefined);
        }),
      );
    }

    const totalPressed = Object.values(summary.pressedByPage).reduce((a, b) => a + b, 0);
    const perPage = Object.entries(summary.pressedByPage)
      .map(([addr, count]) => `${addr}: ${count}`)
      .join(', ');
    console.log(`[every-control:${testInfo.project.name}] ${part}: ${totalPressed} pressed (${perPage})`);
    if (summary.leftOut.length > 0) {
      console.log(
        `[every-control:${testInfo.project.name}] ${part} left out: ${summary.leftOut
          .map(item => `${item.where} (${item.reason})`)
          .join('; ')}`,
      );
    }
    expect(
      summary.faults.map(f => `${f.where} [${f.kind}]: ${f.problem}`),
    ).toEqual([]);
  });
}
