/** @jest-environment node */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newFolder } from '@/utils/newFolder';
import { waitUntil } from '../helpers/waitFor';

const SETTINGS = ['FLUJO_APP_ROOT', 'FLUJO_SKIP_PATCHRIGHT_DOWNLOAD', 'FLUJO_BROWSER_EXECUTABLE_PATH'] as const;
const before = SETTINGS.map(name => [name, process.env[name]] as const);
let app: string;

/** An installer that writes down what it is asked, and waits until the test lets it go on. */
const INSTALLER = `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
const asked = process.argv[2] ?? 'install';
appendFileSync('asked.txt', asked + '\\n');
if (asked === '--is-there') process.exit(existsSync('there') ? 0 : 1);
while (!existsSync('go-on')) await new Promise(resolve => setTimeout(resolve, 20));
if (existsSync('offline')) process.exit(1);
writeFileSync('there', '');
`;
const say = (name: string) => fs.writeFile(path.join(app, name), '');
const asked = async () => (await fs.readFile(path.join(app, 'asked.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean);

beforeEach(async () => {
  jest.resetModules();
  delete (globalThis as { __flujoToolBrowser?: unknown }).__flujoToolBrowser;
  for (const name of SETTINGS) delete process.env[name];
  app = await newFolder(path.join(tmpdir(), 'tool-browser-'));
  process.env.FLUJO_APP_ROOT = app;
  const scripts = path.join(app, 'mcp-servers', 'browser', 'scripts');
  await fs.mkdir(scripts, { recursive: true });
  await fs.writeFile(path.join(scripts, 'install-browser.mjs'), INSTALLER);
});
afterEach(async () => {
  for (const [name, value] of before) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  await fs.rm(app, { recursive: true, force: true });
});

const start = async () => {
  const { fetchToolBrowser, toolBrowserFetch } = await import('@/backend/services/toolBrowser');
  return { done: fetchToolBrowser(), state: toolBrowserFetch };
};

it('fetches the browser once and says so while it does', async () => {
  const { done, state } = await start();
  await waitUntil(() => state() === 'running', { waitingFor: 'the browser to be fetched' });
  await say('go-on');
  await done;
  expect(state()).toBeUndefined();

  await (await start()).done;
  expect(await asked()).toEqual(['--is-there', 'install', '--is-there']);
});

it('says that the browser could not be fetched yet', async () => {
  await say('offline');
  await say('go-on');
  const { state } = await start();
  await waitUntil(() => state() === 'failed', { waitingFor: 'the failure to be told' });
});

it.each([['FLUJO_SKIP_PATCHRIGHT_DOWNLOAD', '1'], ['FLUJO_BROWSER_EXECUTABLE_PATH', '/usr/bin/chromium']] as const)('fetches nothing with %s', async (name, value) => {
  process.env[name] = value;
  await (await start()).done;
  expect(await asked()).toEqual([]);
});
