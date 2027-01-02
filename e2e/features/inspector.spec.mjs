import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { openApp, openTool, toolsOf } from './app-tools.mjs';

let environment;
const toolNames = Array.from({ length: 128 }, (_, index) => `fixture_tool_${String(index + 1).padStart(3, '0')}`);
const locales = [
  ['en', { unfold: 'What it can do, one by one', showAll: /^Show all /, open: 'Try' }],
  ['es', { unfold: 'Lo que puede hacer, en detalle', showAll: /^Mostrar /, open: 'Probar' }],
  ['de', { unfold: 'Was sie im Einzelnen kann', showAll: /anzeigen$/, open: 'Ausprobieren' }],
  ['fr', { unfold: 'Ce qu’elle sait faire, en détail', showAll: /^Afficher les/, open: 'Essayer' }],
  ['it', { unfold: 'Che cosa sa fare, nel dettaglio', showAll: /^Mostra /, open: 'Prova' }],
  ['pt', { unfold: 'O que ele pode fazer, em detalhe', showAll: /^Mostrar /, open: 'Testar' }],
  ['zh-CN', { unfold: '它能做的每一件事', showAll: /^显示/, open: '试用' }],
];

test.beforeAll(async () => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
});
test.afterAll(async ({}, testInfo) => {
  if (!environment) return;
  try { await environment.verifyServerSelection(); }
  finally {
    try { await environment.close(); }
    finally { await testInfo.attach('final-owned-environment', { body: JSON.stringify(environment.snapshot(), null, 2), contentType: 'application/json' }); }
  }
});

async function appMount(page) {
  for (const frame of page.frames()) {
    try {
      const mount = frame.locator('#mount');
      if (await mount.count()) return { frame, id: await mount.textContent() };
    } catch { /* A frame may detach between enumeration and its DOM read. */ }
  }
  return null;
}

async function configure(mode, delayMs) {
  const response = await fetch(`${environment.fixture.url}/control`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fixture-control': environment.fixture.controlToken },
    body: JSON.stringify({ mode, ...(delayMs === undefined ? {} : { delayMs }) }) });
  expect(response.status).toBe(200);
}

test('128 tools and real draft/result/App retention with explicit execution', async ({ page, browser }, testInfo) => {
  const observations = { scope: 'automated synthetic-tool browser observation', steps: [],
    runtime: { platform: os.platform(), release: os.release(), architecture: os.arch(),
      browserVersion: browser.version(), project: testInfo.project.name, viewport: page.viewportSize() },
    humanReview: 'not_evaluated', realProviderAgent: 'not_evaluated',
    declaredSourceSha: process.env.FEATURE_BROWSER_SOURCE_SHA ?? null };
  const step = async (name, action) => test.step(name, async () => {
    await action();
    observations.steps.push({ name, completedAt: new Date().toISOString(), receipt: environment.fixture.state.snapshot() });
  });
  try {
    let app;
    await step('all 128 tools reached without invoking one', async () => {
      await page.goto(`${environment.baseURL}/mcp`);
      app = await openApp(page, 'Feature HTTP fixture');
      const tries = await toolsOf(app);
      await expect(tries).toHaveCount(128);
      expect(await tries.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(toolNames.map(name => `Try: ${name}`));
      expect(environment.fixture.state.snapshot().toolCalls).toBe(0);
    });
    await step('explicit first-page Test and real sandboxed App initialization', async () => {
      const { form, run } = await openTool(app, 'fixture_tool_001');
      await form.getByRole('textbox', { name: 'url *', exact: true }).fill('https://example.invalid/feature-browser');
      await form.getByRole('textbox', { name: 'options (several values, as JSON)', exact: true }).fill('{"marker":"early-receipt","nested":{"depth":2}}');
      expect(environment.fixture.state.snapshot().toolCalls).toBe(0);
      await run.click();
      await expect.poll(() => environment.fixture.state.snapshot().acceptedCalls).toBe(1);
      const earlyArguments = { url: 'https://example.invalid/feature-browser', options: { marker: 'early-receipt', nested: { depth: 2 } } };
      expect(environment.fixture.state.snapshot().recentCalls.at(-1).argumentsSha256)
        .toBe(createHash('sha256').update(JSON.stringify(earlyArguments)).digest('hex'));
      await expect(form.getByText('early-receipt', { exact: false }).first()).toBeVisible();
      // The seeded server explicitly enables Apps; the fresh profile uses the
      // default visible launch behavior. Consent-policy variants are separate.
      await expect.poll(async () => (await appMount(page))?.id ?? '').toMatch(/^[a-f0-9-]{36}$/);
      const mounted = await appMount(page);
      await expect(mounted.frame.getByRole('status')).toContainText('Initialized');
      observations.mountId = mounted.id;
      expect(environment.fixture.state.snapshot().toolCalls).toBe(1);
    });
    await step('an unfinished draft blocks Try and outlives the next look at the app, also one that fails', async () => {
      const form = app.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Close: fixture_tool_001', exact: true }) });
      const options = form.getByRole('textbox', { name: 'options (several values, as JSON)', exact: true });
      await options.fill('{"marker":');
      const node = await options.elementHandle();
      await expect(form.getByRole('button', { name: 'Try', exact: true })).toBeDisabled();
      for (const mode of ['cycle', 'normal']) {
        await configure(mode);
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.waitForTimeout(1000);
        await expect(options).toHaveValue('{"marker":');
        expect(await node.evaluate(element => element.isConnected)).toBe(true);
        expect((await appMount(page))?.id).toBe(observations.mountId);
        await expect(form.getByText('early-receipt', { exact: false }).first()).toBeVisible();
      }
      expect(environment.fixture.state.snapshot().toolCalls).toBe(1);
    });
    await step('another tool starts empty; last-page arguments are dispatched exactly once', async () => {
      const { form, run } = await openTool(app, 'fixture_tool_128');
      const field = name => form.getByRole('textbox', { name, exact: true });
      await expect(field('options (several values, as JSON)')).toHaveValue('');
      await expect(run).toBeEnabled();
      await field('element *').fill('late fixture receipt');
      await field('ref *').fill('late-marker');
      await field('modifiers (a list, as JSON)').fill('["Shift"]');
      await field('options (several values, as JSON)').fill('{"marker":"late-receipt"}');
      await form.getByRole('combobox', { name: /^button(?: |$)/ }).click();
      await page.getByRole('option', { name: 'right', exact: true }).click();
      const enabled = form.getByRole('switch', { name: 'enabled', exact: true });
      await enabled.check();
      await enabled.uncheck();
      await run.click();
      await expect.poll(() => environment.fixture.state.snapshot().acceptedCalls).toBe(2);
      const receipt = environment.fixture.state.snapshot().recentCalls.at(-1);
      expect(receipt.toolName).toBe('fixture_tool_128');
      const expectedArguments = { element: 'late fixture receipt', ref: 'late-marker', modifiers: ['Shift'],
        options: { marker: 'late-receipt' }, button: 'right', enabled: false };
      expect(receipt.argumentsSha256).toBe(createHash('sha256').update(JSON.stringify(expectedArguments)).digest('hex'));
      await expect(form.getByText('late-receipt', { exact: false }).first()).toBeVisible();
    });
    await step('an app without tools says so, and another app inherits nothing', async () => {
      await configure('empty');
      const [menuOfPage] = await app.getByRole('button', { name: 'More for Feature HTTP fixture', exact: true }).all();
      await menuOfPage.click();
      await page.getByRole('menuitem', { name: 'Restart', exact: true }).click();
      await expect(app.getByRole('button', { name: /^Try: / })).toHaveCount(0);
      await expect(app.getByText('Works', { exact: true })).toBeVisible();
      await configure('normal');
      if (await page.getByRole('button', { name: 'Back', exact: true }).isVisible()) await page.getByRole('button', { name: 'Back', exact: true }).click();
      const other = await openApp(page, 'Feature SSE fixture');
      await expect(page.getByText('late-receipt', { exact: false })).toHaveCount(0);
      const { form } = await openTool(other, 'fixture_tool_128');
      await expect.poll(async () => (await form.getByRole('textbox', { name: 'ref *', exact: true }).locator('[data-slate-string]').allTextContents()).join('')).toBe('');
      expect(environment.fixture.state.snapshot().toolCalls).toBe(2);
    });
    await page.screenshot({ path: testInfo.outputPath('final-inspector.png'), fullPage: true });
  } finally {
    await configure('normal').catch(() => undefined);
    await testInfo.attach('browser-observations', { body: JSON.stringify({ ...observations, environment: environment.snapshot() }, null, 2), contentType: 'application/json' });
  }
});

test('the tools of an app in seven languages without implicit execution', async ({ page, browser }, testInfo) => {
  const before = environment.fixture.state.snapshot().toolCalls;
  const observations = [];
  try {
    await page.addInitScript(() => {
      const locale = new URL(location.href).searchParams.get('featureTestLocale');
      if (locale) localStorage.setItem('flujo.locale', locale);
    });
    for (const [locale, words] of locales) {
      await page.goto(`${environment.baseURL}/mcp?featureTestLocale=${locale}`);
      const app = await openApp(page, 'Feature HTTP fixture');
      await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
      await expect(await toolsOf(app, words)).toHaveCount(128);
      observations.push({ locale, completedAt: new Date().toISOString() });
    }
    expect(environment.fixture.state.snapshot().toolCalls).toBe(before);
  } finally {
    await testInfo.attach('language-observations', { body: JSON.stringify({ scope: 'rendered labels and menu availability; not linguistic/human review',
      runtime: { platform: os.platform(), release: os.release(), architecture: os.arch(), browserVersion: browser.version(),
        project: testInfo.project.name, viewport: page.viewportSize() }, observations }, null, 2), contentType: 'application/json' });
  }
});
