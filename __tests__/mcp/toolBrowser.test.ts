/** @jest-environment node */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { newFolder } from '@/utils/newFolder';
import { isRunning } from '../helpers/isRunning';
import { waitUntil } from '../helpers/waitFor';

const SETTINGS = ['NODE_OPTIONS', 'FLUJO_APP_ROOT', 'FLUJO_SKIP_PATCHRIGHT_DOWNLOAD', 'FLUJO_BROWSER_EXECUTABLE_PATH'] as const;
const before = SETTINGS.map(name => [name, process.env[name]] as const);
let app: string;

/** An installer that writes down what it is asked, and waits until the test lets it go on. */
const INSTALLER = `
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { runBrowserInstall } from '${pathToFileURL(path.resolve('mcp-servers/browser/scripts/install-browser.mjs')).href}';
const asked = process.argv[2] ?? 'install';
appendFileSync('asked.txt', asked + '\\n');
writeFileSync('node-options.txt', process.env.NODE_OPTIONS ?? '');
if (asked === '--is-there') process.exit(existsSync('there') ? 0 : 1);
if (existsSync('starts-another')) writeFileSync('another.txt', String(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }).pid));
while (!existsSync('go-on')) await new Promise(resolve => setTimeout(resolve, 20));
if (existsSync('failure')) process.exit(runBrowserInstall({ spawn: () => ({ status: 1, stderr: readFileSync('failure', 'utf8') }) }).exitCode);
writeFileSync('there', '');
`;
const say = (name: string, text = '') => fs.writeFile(path.join(app, name), text);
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
  await fs.rm(app, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const start = async () => {
  const { endToolBrowserFetch, fetchToolBrowser, toolBrowserFetch } = await import('@/backend/services/toolBrowser');
  return { done: fetchToolBrowser(), state: toolBrowserFetch, end: endToolBrowserFetch };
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

it.each([
  ['getaddrinfo ENOTFOUND cdn.example', 'offline'],
  ['Proxy responded with 407', 'proxy'],
  ['self-signed certificate in certificate chain', 'certificate'],
  ['ENOSPC: no space left on device', 'disk'],
  ['something else', 'failed'],
] as const)('says why the browser could not be fetched yet: %s', async (output, reason) => {
  await say('failure', output);
  await say('go-on');
  const { state } = await start();
  await waitUntil(() => state() === reason, { waitingFor: 'the failure to be told' });
});

it('ends with FLUJO while it is fetched, with everything the download started', async () => {
  await say('starts-another');
  const { done, end } = await start();
  const readPid = async () => Number(await fs.readFile(path.join(app, 'another.txt'), 'utf8').catch(() => ''));
  await waitUntil(async () => await readPid() > 0, { waitingFor: 'what the download starts' });
  const another = await readPid();
  await end();
  await done;
  expect(isRunning(another)).toBe(false);
  expect(await asked()).toEqual(['--is-there', 'install']);
});

it('ends with FLUJO while it waits to try again', async () => {
  await say('failure', 'something else');
  await say('go-on');
  const { done, state, end } = await start();
  await waitUntil(() => state() === 'failed', { waitingFor: 'the failure to be told' });
  await end();
  await done;
  expect(await asked()).toEqual(['--is-there', 'install']);
});

it('trusts the certificates of this computer when FLUJO does, and gets no other switch of FLUJO', async () => {
  process.env.NODE_OPTIONS = '--max-old-space-size=4096 --use-system-ca';
  await say('there');
  await (await start()).done;
  expect(await fs.readFile(path.join(app, 'node-options.txt'), 'utf8')).toBe('--use-system-ca');
});

it.each([['FLUJO_SKIP_PATCHRIGHT_DOWNLOAD', '1'], ['FLUJO_BROWSER_EXECUTABLE_PATH', '/usr/bin/chromium']] as const)('fetches nothing with %s', async (name, value) => {
  process.env[name] = value;
  await (await start()).done;
  expect(await asked()).toEqual([]);
});
