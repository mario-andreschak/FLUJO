/** Updating and installing an app is work of the server: real repositories, real commands and real running apps. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NextRequest } from 'next/server';
import { POST as INSTALL } from '@/app/api/mcp/installations/route';
import { DELETE as END, GET as LOG, POST as START } from '@/app/api/mcp/servers/[name]/installation/route';
import { GET as STATUS } from '@/app/api/mcp/status/route';
import { mcpService } from '@/backend/services/mcp';
import { forgetInstallation, pauseInstallations, resumeInterruptedInstallations } from '@/backend/services/mcp/appInstallations';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { isInstalling, type AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import { waitUntil } from '../helpers/waitFor';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

let fixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
let home: string | undefined;
let made: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
const folder = (...parts: string[]) => path.join(fixture.root, 'workspaces', 'default-workspace', 'mcp-servers', 'acme-notes', ...parts);
const read = (...parts: string[]) => fs.readFile(folder(...parts), 'utf8').catch(() => undefined);

/** An app whose tool has the name of its version, which only its installation writes down. */
const APP = `
  const version = require('node:fs').readFileSync('installed', 'utf8');
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1' } }
      : method === 'tools/list' ? { tools: [{ name: version, inputSchema: { type: 'object' } }] } : method === 'ping' ? {} : undefined;
    console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'unknown' } }) }));
  });
`;
/** Waits beside the repository when it is told to, so that a test can look at what happens meanwhile. */
const install = (version: string, { waits = false, fails = false } = {}) => `
  const fs = require('node:fs');
  console.log('installing ${version}');
  const end = () => { ${fails ? 'console.log("no such package"); process.exit(1)' : `fs.writeFileSync('installed', '${version}')`}; };
  if (!${waits}) end();
  else { const look = setInterval(() => { if (fs.existsSync('../go-on')) { clearInterval(look); end(); } }, 20); }
`;
async function publish(version: string, options?: { waits?: boolean; fails?: boolean }) {
  await fs.writeFile(path.join(made, 'install.js'), install(version, options));
  await fs.writeFile(path.join(made, 'version'), version);
  git(made, 'add', '.');
  git(made, 'commit', '-qm', version);
}
const goOn = () => fs.writeFile(folder('..', 'go-on'), '');

const request = (route: string, method = 'GET', body?: unknown) => new NextRequest(`http://localhost:4200${route}`, {
  method, headers: { host: 'localhost:4200', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const app = (name = 'notes') => ({ params: Promise.resolve({ name }) });
const start = async (kind: AppInstallation['kind'], name?: string) => (await START(request('/', 'POST', { kind }), app(name))).status;
const status = async (name = 'notes') => ((await (await STATUS()).json()) as Record<string, AppStatus>)[name];
const installation = async (name?: string) => (await status(name))?.installation;
const ended = (name?: string) => waitUntil(async () => { const now = await installation(name); return !now || !(isInstalling(now) || now.state === 'stopped'); });
const written = async (from = 0) => (await (await LOG(request(`/?from=${from}`), app())).json()) as { text: string; next: number };
const installing = () => waitUntil(async () => (await written()).text.includes('installing'));
const tools = async (name = 'notes') => (await mcpService.listServerTools(name)).tools?.map(tool => tool.name);
const config = async (name = 'notes') => {
  const all = await mcpService.loadServerConfigs();
  return Array.isArray(all) ? all.find(entry => entry.name === name) as MCPStdioConfig | undefined : undefined;
};

/** The app is there and runs in its first version. */
async function installed() {
  await publish('first');
  expect((await INSTALL(request('/', 'POST', { repositoryUrl: 'https://github.com/acme/notes' }))).status).toBe(202);
  await ended();
  expect(await tools()).toEqual(['first']);
}

beforeEach(async () => {
  fixture = await installPrivateProfileFixture();
  home = process.env.HOME;
  made = path.join(fixture.root, 'made');
  await fs.mkdir(made);
  git(made, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(made, 'README.md'), '```json\n{"mcpServers":{"notes":{"command":"node","args":["app.js"]}}}\n```');
  await fs.writeFile(path.join(made, 'app.js'), APP);
  // GitHub, as Git finds it here.
  process.env.HOME = path.join(fixture.root, 'home');
  await fs.mkdir(process.env.HOME);
  await fs.writeFile(path.join(process.env.HOME, '.gitconfig'), `[url "${pathToFileURL(made).href}"]\n\tinsteadOf = https://github.com/acme/notes.git\n`);
  await fs.writeFile(path.join(made, 'package.json'), JSON.stringify({ name: 'notes', scripts: { build: 'node install.js' } }));
});
afterEach(async () => {
  await pauseInstallations();
  await mcpService.disconnectAll('test');
  process.env.HOME = home;
  await fixture.restore();
});

it('installs an app from a link and starts it, without a page that waits', async () => {
  await publish('first', { waits: true });
  const answer = await INSTALL(request('/', 'POST', { repositoryUrl: 'https://github.com/acme/notes' }));
  expect([answer.status, await answer.json()]).toEqual([202, { name: 'notes' }]);
  await installing();
  expect(await installation()).toMatchObject({ kind: 'install', isNew: true, state: 'running', step: 'build' });
  const { text, next } = await written();
  expect(text).toContain('installing first');
  expect((await written(next)).text).toBe('');
  await goOn();
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await tools()).toEqual(['first']);
  expect(await config()).toMatchObject({ command: 'node', args: ['app.js'], source: { type: 'github', repositoryUrl: 'https://github.com/acme/notes' } });
}, 90_000);

it('updates a running app and has it on again', async () => {
  await installed();
  await publish('second');
  expect(await start('update')).toBe(202);
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await tools()).toEqual(['second']);
  expect((await fs.readdir(folder('..'))).sort()).toEqual(['acme-notes']);
}, 90_000);

it('goes back to the version that works when the new one cannot be installed', async () => {
  await installed();
  await publish('second', { fails: true });
  await start('update');
  await ended();
  expect(await installation()).toMatchObject({ kind: 'update', state: 'failed', error: expect.stringContaining('exit code 1') });
  expect((await installation())!.needsInstall).toBeUndefined();
  expect(await read('version')).toBe('first');
  expect(await tools()).toEqual(['first']);
  expect((await written()).text).toContain('no such package');
  await END(request('/', 'DELETE'), app());
  expect(await installation()).toBeUndefined();
}, 90_000);

it('goes back when a person stops it', async () => {
  await installed();
  await publish('second', { waits: true });
  await start('update');
  await installing();
  await END(request('/', 'DELETE'), app());
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await read('version')).toBe('first');
  expect(await tools()).toEqual(['first']);
}, 90_000);

it('goes on after an interruption, and the app rests until then', async () => {
  await installed();
  await publish('second', { waits: true });
  await start('update');
  await installing();
  await pauseInstallations();
  expect(await installation()).toMatchObject({ state: 'running', step: 'build' });
  await resumeInterruptedInstallations();
  let isOn = false;
  const connecting = mcpService.connectServer('notes').then(() => { isOn = true; });
  await waitUntil(async () => (await written()).text.match(/installing second/g)?.length === 2);
  expect(isOn).toBe(false);
  await goOn();
  await connecting;
  expect(await tools()).toEqual(['second']);
}, 90_000);

it('says that the new version is not installed when nothing is left to go back to, and installs it later', async () => {
  await installed();
  await publish('second', { fails: true });
  const copy = jest.spyOn(fs, 'utimes').mockRejectedValue(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
  await start('update');
  await ended();
  copy.mockRestore();
  expect(await installation()).toMatchObject({ kind: 'update', state: 'failed', needsInstall: true });
  await END(request('/', 'DELETE'), app());
  expect(await installation()).toMatchObject({ needsInstall: true });
  await fs.writeFile(folder('install.js'), install('second'));
  await start('install');
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await tools()).toEqual(['second']);
}, 90_000);

it('lets a person change, switch off and delete the app meanwhile', async () => {
  await installed();
  await publish('second', { waits: true });
  await start('update');
  await installing();
  await mcpService.updateServerConfig('notes', { env: { NOTES_COLOR: 'red' } });
  await mcpService.updateServerConfig('notes', { disabled: true });
  await goOn();
  await ended();
  expect(await config()).toMatchObject({ env: { NOTES_COLOR: 'red' }, disabled: true });
  expect((await status()).status).not.toBe('connected');

  await fs.rm(folder('..', 'go-on'));
  await publish('third', { waits: true });
  await start('update');
  await installing();
  await mcpService.deleteServerConfig('notes');
  await waitUntil(async () => await read('version') === 'second');
  await forgetInstallation('mcp-servers/acme-notes');
  expect(await read('installed')).toBe('second');
}, 90_000);

it('keeps what the person had changed, and says where', async () => {
  await installed();
  await fs.writeFile(folder('README.md'), 'mine');
  await publish('second');
  await start('update');
  await ended();
  const { state, keptAs } = (await installation())!;
  expect([state, git(folder(), 'show', `${keptAs}:README.md`)]).toEqual(['finished', 'mine']);
  await END(request('/', 'DELETE'), app());
  expect(await installation()).toBeUndefined();
}, 90_000);

it('refuses what is no link to a repository, and an app that is not there', async () => {
  expect((await INSTALL(request('/', 'POST', { repositoryUrl: 'https://example.com/acme/notes' }))).status).toBe(400);
  expect(await start('update', 'nobody')).toBe(404);
});
