import { promises as fs } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { removeFolder } from '../../bin/remove-folder.mjs';

let environment;

/** One chat that waits for the person. */
async function seed(dataDir) {
  const folder = path.join(dataDir, 'workspaces', 'default-workspace', 'db', 'conversations');
  await fs.mkdir(folder, { recursive: true });
  const now = Date.now();
  await fs.writeFile(path.join(folder, 'waiting.json'), JSON.stringify({
    conversationId: 'waiting', title: 'Publish the page', flowId: 'agent', messages: [],
    status: 'awaiting_tool_approval', createdAt: now, updatedAt: now, lastUserMessageAt: now,
    pendingToolCalls: [{ id: 'call-1', type: 'function', function: { name: 'publish_page', arguments: '{}' } }],
  }));
}

test.beforeAll(async () => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR, seed });
});
test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
    await removeFolder(environment.dataDir);
  }
});

/** A browser gives locks only to encrypted addresses, and this computer counts as one. */
const takeLocksAway = () => {
  Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined });
  let isHidden = false;
  Object.defineProperty(document, 'visibilityState', { get: () => (isHidden ? 'hidden' : 'visible') });
  window.hide = () => {
    isHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  };
};

test('three windows without locks share one connection and one watch, and another one takes over when it is closed', async ({ context }) => {
  await context.addInitScript(takeLocksAway);
  const listening = new Set();
  context.on('request', request => { if (new URL(request.url()).pathname === '/v1/chat/stream') listening.add(request); });
  for (const end of ['requestfinished', 'requestfailed']) context.on(end, request => { listening.delete(request); });

  const windows = [];
  for (let opened = 0; opened < 3; opened += 1) {
    const page = await context.newPage();
    await page.goto(`${environment.baseURL}/models`);
    await expect(page).toHaveTitle(/^\(1\) /);
    windows.push(page);
  }
  await expect.poll(() => listening.size).toBe(1);
  const [leading] = listening;
  const first = leading.frame().page();
  await first.close();
  windows.splice(windows.indexOf(first), 1);
  await expect.poll(() => [...listening].filter(request => request !== leading).length).toBe(1);

  for (const page of windows) await page.evaluate(() => window.hide());
  const watching = async () => (await Promise.all(windows.map(page => page.title()))).filter(title => title.startsWith('(1) ')).length;
  await expect.poll(watching).toBe(1);
  const titles = await Promise.all(windows.map(page => page.title()));
  await windows.splice(titles.findIndex(title => title.startsWith('(1) ')), 1)[0].close();
  await expect.poll(watching).toBe(1);
});
