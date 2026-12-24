import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-first-use-browser-acceptance/browser-environment.mjs';
import { openTool, toolsOf } from '../features/app-tools.mjs';
import { closeNotice } from '../features/page-checks.mjs';

let environment;
const toolNames = Array.from({ length: 128 }, (_, index) => `fixture_tool_${String(index + 1).padStart(3, '0')}`);

test.beforeEach(async () => {
  environment = await createFeatureBrowserEnvironment({
    applicationRoot: process.env.FEATURE_BROWSER_APP_DIR, initialConnections: 'ui',
  });
});
test.afterEach(async ({}, testInfo) => {
  if (!environment) return;
  try { await environment.verifyServerSelection(); }
  finally {
    try { await environment.close(); }
    finally {
      await testInfo.attach('final-owned-environment', {
        body: JSON.stringify(environment.snapshot(), null, 2), contentType: 'application/json',
      });
      environment = undefined;
    }
  }
});

for (const [transport, title, endpoint] of [
  ['streamable', 'An address (HTTP)', '/mcp'], ['sse', 'An address (older way, SSE)', '/sse'],
]) {
  test(`connects, tests and saves ${title} through the UI before inspecting tool128`, async ({ page, browser }, testInfo) => {
    const name = `UI ${title} fixture`;
    const url = `${environment.fixture.url}${endpoint}`;
    const errors = [];
    const browserNetworkViolations = [];
    const allowedOrigins = new Set([environment.baseURL, environment.fixture.url,
      `http://127.0.0.1:${environment.sandboxPort}`].map(value => new URL(value).origin));
    await page.route('**/*', async route => {
      const request = new URL(route.request().url());
      if (['http:', 'https:'].includes(request.protocol) && !allowedOrigins.has(request.origin)) {
        if (browserNetworkViolations.length < 64) browserNetworkViolations.push({ origin: request.origin, path: request.pathname });
        await route.abort('blockedbyclient');
      } else await route.continue();
    });
    page.on('pageerror', error => errors.push(error.message));
    const observations = {
      scope: 'automated UI-created synthetic MCP connection and explicit echo; not a real-model/human journey',
      declaredSourceSha: process.env.FEATURE_BROWSER_SOURCE_SHA ?? null,
      humanReview: 'not_evaluated', realModelAgent: 'not_evaluated',
      runtime: { platform: os.platform(), release: os.release(), architecture: os.arch(),
        browserVersion: browser.version(), project: testInfo.project.name, viewport: page.viewportSize() },
      steps: [],
    };
    const record = step => observations.steps.push({ step, completedAt: new Date().toISOString(),
      receipt: environment.fixture.state.snapshot() });
    try {
      expect(environment.snapshot().initialConnections).toBe('ui');
      const initialConfigs = await environment.request('/api/mcp/servers');
      expect(initialConfigs.filter(config => config.disabled !== true)).toEqual([]);
      expect(initialConfigs.some(config => config.name.startsWith('UI '))).toBe(false);
      expect(environment.fixture.state.snapshot().toolCalls).toBe(0);
      record('no selected fixture was seeded');

      await closeNotice(page);
      await page.goto(`${environment.baseURL}/mcp`);
      await page.getByRole('main').getByRole('button', { name: 'Add an app', exact: true }).first().click();
      await page.getByRole('button', { name: /^Enter everything myself/ }).click();
      const form = page.getByRole('dialog');
      const field = label => form.getByRole('textbox', { name: label, exact: true });
      await form.getByText('Name', { exact: true }).click();
      await expect(field('Name')).toBeFocused();
      await field('Name').fill(name);
      await form.getByRole('combobox', { name: 'How FLUJO reaches it' }).click();
      await page.getByRole('option', { name: title, exact: true }).click();
      await field('Address').fill(url);
      expect(environment.fixture.state.snapshot().toolCalls).toBe(0);
      expect((await environment.request('/api/mcp/servers')).some(config => config.name === name)).toBe(false);
      record('connection details entered through associated labels; no tool call');

      await form.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(form).not.toBeVisible();
      await expect.poll(async () => (await environment.request('/api/mcp/servers'))
        .some(config => config.name === name && config.disabled !== true)).toBe(true);
      await environment.verifyServerSelection([name]);
      const saved = (await environment.request('/api/mcp/servers')).find(config => config.name === name);
      expect(saved).toMatchObject({ name, transport, serverUrl: url });
      record('UI saved the intended enabled connection and transport');

      await page.reload();
      await environment.verifyServerSelection([name]);
      const app = page.getByRole('region', { name, exact: true });
      await expect(app.getByText('Works', { exact: true })).toBeVisible();
      const tries = await toolsOf(app);
      expect(await tries.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(toolNames.map(tool => `Try: ${tool}`));
      const { form: tool, run } = await openTool(app, 'fixture_tool_128');
      expect(environment.fixture.state.snapshot().toolCalls).toBe(0);
      record('saved connection survived reload; all128 tools present; last tool reached by keyboard');

      await tool.getByRole('textbox', { name: 'element *', exact: true }).fill('UI connection receipt');
      await tool.getByRole('textbox', { name: 'ref *', exact: true }).fill('ui-marker');
      const enabled = tool.getByRole('switch', { name: 'enabled', exact: true });
      await enabled.check();
      await enabled.uncheck();
      expect(environment.fixture.state.snapshot().toolCalls).toBe(0);
      await run.click();
      await expect.poll(() => environment.fixture.state.snapshot().acceptedCalls).toBe(1);
      const expectedArgs = { element: 'UI connection receipt', ref: 'ui-marker', enabled: false };
      const receipt = environment.fixture.state.snapshot().recentCalls.at(-1);
      expect(receipt.toolName).toBe('fixture_tool_128');
      expect(receipt.argumentsSha256).toBe(createHash('sha256').update(JSON.stringify(expectedArgs)).digest('hex'));
      expect(environment.fixture.state.snapshot().toolCalls).toBe(1);
      await expect(page.getByText('UI connection receipt', { exact: false }).first()).toBeVisible();
      expect(errors).toEqual([]);
      expect(browserNetworkViolations).toEqual([]);
      record('one explicit echo with matching argument digest; no page errors');
      await page.screenshot({ path: testInfo.outputPath('ui-created-connection.png'), fullPage: true });
    } finally {
      await testInfo.attach('ui-connection-observations', {
        body: JSON.stringify({ ...observations, pageErrors: errors, browserNetworkViolations,
          environment: environment.snapshot() }, null, 2),
        contentType: 'application/json',
      });
    }
  });
}
