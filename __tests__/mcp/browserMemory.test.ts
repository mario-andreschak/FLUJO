import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { launchToBeEndedFirst } from '../../mcp-servers/browser/src/memory';
import { shutdownBrowserRuntime } from '../../mcp-servers/browser/src/runtime';
import { browserCallTool } from '../../mcp-servers/browser/src/tools';

const mockLaunchBrowser = jest.fn();
jest.mock('patchright', () => ({ chromium: { launch: (...args: unknown[]) => mockLaunchBrowser(...args), launchPersistentContext: jest.fn() } }));

const MB = 1024 * 1024;
const { FLUJO_BROWSER_MODE: before } = process.env;
beforeEach(() => { process.env.FLUJO_BROWSER_MODE = 'sandbox'; });
afterEach(async () => {
  jest.restoreAllMocks();
  await shutdownBrowserRuntime();
  if (before === undefined) delete process.env.FLUJO_BROWSER_MODE; else process.env.FLUJO_BROWSER_MODE = before;
});

// eslint-disable-next-line flujo/test-waits-without-times -- reporting when browser_open exceeds its timeoutMs is what is tested here
const open = async () => JSON.stringify((await browserCallTool('browser_open', { timeoutMs: 1_000 }, new AbortController().signal, 'memory-test')).structuredContent);
const has = (megabytes: number) => { jest.spyOn(os, 'totalmem').mockReturnValue(megabytes * MB); };

it('names the memory when the browser cannot start in too little of it', async () => {
  mockLaunchBrowser.mockRejectedValue(new Error('browserType.launch: Target page, context or browser has been closed'));
  has(512);
  expect(await open()).toMatch(/has been closed.*FLUJO has 512 MB here, and needs 2 GB/);
  has(4096);
  jest.spyOn(process, 'constrainedMemory').mockReturnValue(0);
  expect(await open()).not.toContain('2 GB');
});

it('names it too when the browser stands still, instead of waiting without a word', async () => {
  mockLaunchBrowser.mockReturnValue(new Promise(() => undefined));
  has(512);
  expect(await open()).toMatch(/does not get going.*FLUJO has 512 MB here/);
});

(process.platform === 'linux' ? it : it.skip)('marks the browser to be ended before FLUJO when memory runs out', async () => {
  const scoreOf = (pid: number | 'self') => readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8').trim();
  const own = scoreOf('self');
  const browser = await launchToBeEndedFirst(async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    await once(child, 'spawn');
    return child;
  });
  try {
    expect(scoreOf(browser.pid!)).toBe('900');
    expect(scoreOf('self')).toBe(own);
  } finally {
    browser.kill('SIGKILL');
    await once(browser, 'exit');
  }
});
