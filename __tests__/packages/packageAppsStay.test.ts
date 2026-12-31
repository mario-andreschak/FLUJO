/** The apps of a package stay, whatever keeps them from working, say what it is, and go on when it is gone. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NextRequest } from 'next/server';
import { POST as SAVE_VALUE } from '@/app/api/env/route';
import { POST as START } from '@/app/api/mcp/servers/[name]/installation/route';
import { GET as STATUS } from '@/app/api/mcp/status/route';
import { mcpService } from '@/backend/services/mcp';
import { registryGetJson } from '@/backend/utils/registryClient';
import { pauseInstallations } from '@/backend/services/mcp/appInstallations';
import { peekRuntime } from '@/backend/services/mcp/lifecycleCoordinator';
import { installPackage, listInstalledPackages } from '@/backend/services/packages/installPackage';
import { fetchPackageManifest } from '@/backend/services/packages/packageRegistry';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import { waitUntil } from '../helpers/waitFor';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

jest.mock('@/backend/services/packages/packageRegistry', () => ({
  ...jest.requireActual('@/backend/services/packages/packageRegistry'),
  fetchPackageManifest: jest.fn(),
}));
jest.mock('@/backend/utils/registryClient', () => ({ ...jest.requireActual('@/backend/utils/registryClient'), registryGetJson: jest.fn() }));
let fixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
let home: string | undefined;
let made: string;
let web: Server;
let address: string;
let isOnline = true;

const answerTo = ({ method, params }: { method: string; params?: { protocolVersion: string } }) => (
  method === 'initialize' ? { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1' } }
    : method === 'tools/list' ? { tools: [{ name: 'read', inputSchema: { type: 'object' } }] } : {});
const PROGRAM = `
  if (process.argv[2] !== '--as=Mina') process.exit(1);
  const answerTo = ${String(answerTo)};
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const asked = JSON.parse(line);
    if (asked.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: answerTo(asked) }));
  });
`;

const request = (body: unknown) => new NextRequest('http://localhost:4200/', {
  method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const save = async (key: string, value: string) => (await SAVE_VALUE(request({ action: 'set', key, value, metadata: { isSecret: true } }))).status;
const status = async (name: string) => ((await (await STATUS()).json()) as Record<string, AppStatus>)[name];
const works = (name: string) => waitUntil(async () => (await status(name))?.status === 'connected', { waitingFor: `${name} to work` });
const tryAgain = async (name: string) => (await START(request({ kind: 'install' }), { params: Promise.resolve({ name }) })).status;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: made });

const webApp = {
  name: 'web', transport: 'streamable', installOrigin: { sourceType: 'registry', ref: 'acme/web' }, envDeclarations: [],
  headerDeclarations: [{ name: 'Authorization', isSecret: true, globalTemplate: 'Bearer ${global:acme_key}' }],
};
const notes = { name: 'notes', transport: 'stdio', installOrigin: { sourceType: 'github', ref: 'https://github.com/acme/notes.git' }, envDeclarations: [], argTemplates: [{ index: 1, value: '--as=${global:acme_user}' }] };
const install = async (...mcpServers: object[]) => {
  jest.mocked(fetchPackageManifest).mockResolvedValue({ schemaVersion: 1, id: 'acme/tools', name: 'tools', version: '1.0.0', secrets: [], mcpServers, models: [], flows: [], plannedExecutions: [] });
  const summary = await installPackage({ source: 'registry', packageId: 'acme/tools', consentGranted: true });
  expect(summary.errors).toEqual([]);
  return summary;
};
async function publish() {
  await fs.mkdir(made);
  git('init', '-q', '-b', 'main');
  await fs.writeFile(path.join(made, 'README.md'), '```json\n{"mcpServers":{"notes":{"command":"node","args":["app.js"]}}}\n```');
  await fs.writeFile(path.join(made, 'package.json'), JSON.stringify({ name: 'notes', main: 'app.js' }));
  await fs.writeFile(path.join(made, 'app.js'), PROGRAM);
  git('add', '.');
  git('commit', '-qm', 'first');
}

beforeEach(async () => {
  fixture = await installPrivateProfileFixture();
  home = process.env.HOME;
  made = path.join(fixture.root, 'made');
  process.env.HOME = path.join(fixture.root, 'home');
  await fs.mkdir(process.env.HOME);
  await fs.writeFile(path.join(process.env.HOME, '.gitconfig'), `[url "${pathToFileURL(made).href}"]\n\tinsteadOf = https://github.com/acme/notes.git\n`);
  web = createServer((asked, answer) => {
    let text = '';
    asked.on('data', (part) => { text += part; }).on('end', () => {
      const message = text ? JSON.parse(text) : {};
      if (asked.headers.authorization !== 'Bearer the-key') answer.writeHead(400).end('Authorization header is badly formatted');
      else if (message.id === undefined) answer.writeHead(asked.method === 'POST' ? 202 : 405).end();
      else answer.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answerTo(message) }));
    });
  });
  await new Promise<void>((resolve) => { web.listen(0, '127.0.0.1', resolve); });
  address = `http://127.0.0.1:${(web.address() as AddressInfo).port}/mcp`;
  isOnline = true;
  jest.mocked(registryGetJson).mockImplementation(async () => {
    if (!isOnline) throw new TypeError('fetch failed');
    return { servers: [{ server: { name: 'acme/web', version: '1.0.0', remotes: [{ type: 'streamable-http', url: address }] } }] };
  });
});
afterEach(async () => {
  await pauseInstallations();
  await mcpService.disconnectAll('test');
  web.closeAllConnections();
  await new Promise((resolve) => { web.close(resolve); });
  process.env.HOME = home;
  await fixture.restore();
});

it.each(['is not there', 'is empty'])('says which shared value an app waits for when it %s, and starts it once the value is there', async (how) => {
  if (how === 'is empty') expect(await save('acme_key', '')).toBe(200);
  const summary = await install(webApp);
  expect(summary.servers).toEqual([expect.objectContaining({ serverName: 'web', installed: true, needsEnv: ['acme_key'] })]);
  expect(await status('web')).toMatchObject({ status: 'requires_authentication', waitsFor: ['acme_key'] });
  expect(await save('something_else', 'x')).toBe(200);
  expect(await status('web')).toMatchObject({ waitsFor: ['acme_key'] });
  expect(await save('acme_key', 'the-key')).toBe(200);
  await works('web');
});

it('keeps an app that does not start, which can be started later', async () => {
  expect(await save('acme_key', 'a wrong key')).toBe(200);
  await install(webApp);
  expect((await status('web')).status).toBe('error');
  expect(await listInstalledPackages()).toEqual([expect.objectContaining({ apps: ['web'], notHere: [] })]);
  expect(await save('acme_key', 'the-key')).toBe(200);
  expect((await mcpService.connectServer('web')).success).toBe(true);
});

it('keeps an app whose repository is gone, and installs it when the repository is there again', async () => {
  const summary = await install(notes);
  expect(summary.steps).toContainEqual(expect.objectContaining({ name: 'notes', status: 'failed', note: 'address-gone' }));
  expect((await status('notes')).installation).toMatchObject({ kind: 'install', isNew: true, state: 'failed', needsInstall: true, isGone: true });
  expect(await listInstalledPackages()).toEqual([expect.objectContaining({ apps: ['notes'], notHere: [], entityCounts: expect.objectContaining({ servers: 1 }) })]);

  await publish();
  expect(await save('acme_user', 'Mina')).toBe(200);
  expect(await tryAgain('notes')).toBe(202);
  await works('notes');
  expect(await mcpService.loadServerConfigs()).toEqual([expect.objectContaining({ name: 'notes', command: 'node', args: ['app.js', '--as=${global:acme_user}'], folder: 'tools' })]);
  await waitUntil(async () => !(await status('notes')).installation, { waitingFor: 'the installation of notes to be over' });
});

it('does not start an app that is not installed yet when its last value is saved', async () => {
  await install(notes);
  const connect = jest.spyOn(mcpService, 'connectServer');
  expect(await save('acme_user', 'Mina')).toBe(200);
  await waitUntil(() => connect.mock.results.length > 0, { waitingFor: 'the value to reach the app' });
  expect(await connect.mock.results[0].value).toMatchObject({ success: false, errorType: 'app-not-installed' });
  connect.mockRestore();
  expect(peekRuntime('notes')).toMatchObject({ connectFailures: 0 });
  expect((await status('notes')).installation).toMatchObject({ state: 'failed', needsInstall: true });
});

it('goes on with an app that is not installed yet when the package is installed again', async () => {
  await install(notes);
  await publish();
  await install(notes);
  expect(await save('acme_user', 'Mina')).toBe(200);
  await works('notes');
});

it('names an app nothing could be found out about without a network, and adds it the next time', async () => {
  isOnline = false;
  await install(webApp, notes);
  expect(await listInstalledPackages()).toEqual([expect.objectContaining({ apps: ['notes'], notHere: [{ name: 'web', reason: expect.stringContaining('fetch failed') }] })]);
  isOnline = true;
  expect(await save('acme_key', 'the-key')).toBe(200);
  await install(webApp, notes);
  await works('web');
  expect(await listInstalledPackages()).toEqual([expect.objectContaining({ apps: expect.arrayContaining(['web', 'notes']), notHere: [] })]);
});
