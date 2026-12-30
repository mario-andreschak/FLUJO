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
import { getLifecycleDiagnostics, holdRuntime } from '@/backend/services/mcp/lifecycleCoordinator';
import { inTurn } from '@/backend/services/mcp/repositoryFolder';
import { pauseInstallations, resumeInterruptedInstallations } from '@/backend/services/mcp/appInstallations';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { retiringServerConfig } from '@/backend/services/mcp/retiringServers';
import { deleteMcpServerAndMoveUses } from '@/backend/services/mcp/serverDeletion';
import { clearExpiredTrash, deleteTrashItemForGood, readTrashItems, TRASH_RETENTION_MS } from '@/backend/services/trash';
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
const isThere = (...parts: string[]) => fs.access(folder(...parts)).then(() => true, () => false);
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
  fs.mkdirSync('dist', { recursive: true });
  fs.writeFileSync('dist/built', 'made');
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
const start = async (kind: AppInstallation['kind'], name?: string, doesNotWait?: boolean) => (await START(request('/', 'POST', { kind, doesNotWait }), app(name))).status;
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

const add = (link: string) => INSTALL(request('/', 'POST', { repositoryUrl: `https://github.com/acme/notes${link}` }));
/** A second app in a folder of the same repository. */
async function publishLater(options?: { fails?: boolean }) {
  await fs.mkdir(path.join(made, 'later'), { recursive: true });
  for (const file of ['app.js', 'package.json']) await fs.copyFile(path.join(made, file), path.join(made, 'later', file));
  await fs.writeFile(path.join(made, 'later', 'README.md'), '```json\n{"mcpServers":{"later":{"command":"node","args":["app.js"]}}}\n```');
  await fs.writeFile(path.join(made, 'later', 'install.js'), install('later', options));
  git(made, 'add', '.');
  git(made, 'commit', '-qm', 'later');
}
/** Something goes wrong once when a folder is moved to a place whose name ends so. */
function failsToMoveOnce(ending: string) {
  const { rename } = fs;
  let hasFailed = false;
  return jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (hasFailed || !String(to).endsWith(ending)) return rename(from, to);
    hasFailed = true;
    throw Object.assign(new Error('it broke'), { code: 'EIO' });
  });
}

/** The app is there and runs in its first version. */
async function installed(link = '') {
  await publish('first');
  expect((await add(link)).status).toBe(202);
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

describe('an update of an app that is in use', () => {
  const calls = async () => (await mcpService.acquireServerLease('notes')).lease!;
  const waits = () => waitUntil(async () => (await installation())?.isInUse === true, { waitingFor: 'the update to say that the app is in use' });

  it('waits for a call that runs, says so, and goes on by itself', async () => {
    await installed();
    await publish('second');
    const call = await calls();
    expect(await start('update')).toBe(202);
    await waits();
    expect(await installation()).toMatchObject({ kind: 'update', state: 'waiting' });
    expect([call.isStale(), await tools()]).toEqual([false, ['first']]);
    call.release();
    await ended();
    expect([await installation(), await tools()]).toEqual([undefined, ['second']]);
  }, 90_000);

  it('goes on at once when a person does not want to wait', async () => {
    await installed();
    await publish('second');
    const call = await calls();
    await start('update');
    await waits();
    expect(await start('update', 'notes', true)).toBe(202);
    await ended();
    expect([call.isStale(), await tools()]).toEqual([true, ['second']]);
    call.release();
  }, 90_000);

  it('can be stopped while it waits, and the call goes on', async () => {
    await installed();
    await publish('second');
    const call = await calls();
    await start('update');
    await waits();
    await END(request('/', 'DELETE'), app());
    await waitUntil(async () => !isInstalling(await installation() ?? { state: 'stopped' }));
    expect([call.isStale(), await tools()]).toEqual([false, ['first']]);
    call.release();
  }, 90_000);

  it('does not wait for who only listens to the app or shows its views', async () => {
    await installed();
    await publish('second');
    mcpService.pinServer('notes', 'trigger:new-notes');
    const closeView = holdRuntime('notes', 'mcp-app-socket');
    const began = Date.now();
    await start('update');
    await ended();
    expect(await tools()).toEqual(['second']);
    expect(Date.now() - began).toBeLessThan(25_000);
    closeView();
    mcpService.unpinServer('notes', 'trigger:new-notes');
  }, 90_000);
});

it('updates a running app and has it on again', async () => {
  await installed();
  await publish('second');
  const { rm } = fs;
  const shownToTheEnd: (AppInstallation | undefined)[] = [];
  const removal = jest.spyOn(fs, 'rm').mockImplementation(async (place, options) => {
    if (path.basename(path.dirname(String(place))) === 'app-installations') shownToTheEnd.push(await installation());
    return rm(place, options);
  });
  expect(await start('update')).toBe(202);
  await ended();
  removal.mockRestore();
  expect(shownToTheEnd).toEqual([expect.objectContaining({ state: 'running', step: 'start' })]);
  expect(await installation()).toBeUndefined();
  expect(await tools()).toEqual(['second']);
  expect((await fs.readdir(folder('..'))).sort()).toEqual(['acme-notes']);
}, 90_000);

it('says that an app is not installed when only its settings are here, as after a backup, and installs it once that works', async () => {
  await installed();
  await mcpService.disconnectServer('notes');
  await fs.rm(folder(), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  expect(await installation()).toMatchObject({ kind: 'install', state: 'stopped', needsInstall: true, needsFile: false });

  await fs.rename(made, `${made}-away`);
  expect(await start('install')).toBe(202);
  await ended();
  expect(await installation()).toMatchObject({ kind: 'install', state: 'failed', needsInstall: true });

  await fs.rename(`${made}-away`, made);
  expect(await start('install')).toBe(202);
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await tools()).toEqual(['first']);
});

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
  jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort());
  expect(await mcpService.connectServer('notes')).toMatchObject({ success: false, errorType: 'app-updating' });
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

it('updates an app whose last download was cut off hard, which leaves the lock files of Git', async () => {
  await installed();
  await publish('second');
  await fs.writeFile(folder('.git', 'shallow.lock'), '');
  await fs.writeFile(folder('.git', 'index.lock'), '');
  await start('update');
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await tools()).toEqual(['second']);
}, 90_000);

it('stops in the middle of a download, and can be updated afterwards', async () => {
  await installed();
  await publish('second');
  const settings = path.join(process.env.HOME!, '.gitconfig');
  const before = await fs.readFile(settings, 'utf8');
  const wait = path.join(fixture.root, 'wait.sh');
  await fs.writeFile(wait, `#!/bin/sh\ntouch "${path.join(fixture.root, 'begun').replace(/\\/g, '/')}"\nsleep 600\n`, { mode: 0o755 });
  await fs.appendFile(settings, `[uploadpack]\n\tpackObjectsHook = ${wait.replace(/\\/g, '/')}\n`);
  await start('update');
  await waitUntil(() => fs.access(path.join(fixture.root, 'begun')).then(() => true, () => false));
  expect(await installation()).toMatchObject({ state: 'running', step: 'download' });
  await END(request('/', 'DELETE'), app());
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await tools()).toEqual(['first']);
  await fs.writeFile(settings, before);
  await start('update');
  await ended();
  expect(await tools()).toEqual(['second']);
}, 90_000);

it('adds an app from a folder that is new in a repository which was downloaded before', async () => {
  await installed('/tree/main');
  await publishLater({ fails: true });
  await add('/tree/main/later');
  await ended('later');
  expect(await installation('later')).toMatchObject({ state: 'failed', needsInstall: true });
  expect(await tools()).toEqual(['first']);
  await publishLater();
  await start('install', 'later');
  await ended('later');
  expect(await installation('later')).toBeUndefined();
  expect(await tools('later')).toEqual(['later']);
}, 90_000);

it('says which folder of the link is not in the repository, and leaves the other app as it was', async () => {
  await installed('/tree/main');
  await publish('second');
  await add('/tree/main/gone');
  await ended('gone');
  expect(await installation('gone')).toMatchObject({ state: 'failed', missingFolder: 'gone' });
  expect(await tools()).toEqual(['first']);
}, 90_000);

it('keeps an app that is always on so when FLUJO is started again during its update', async () => {
  await installed();
  await mcpService.updateServerConfig('notes', { alwaysOn: true });
  await publish('second', { waits: true });
  await start('update');
  await installing();
  await pauseInstallations();
  mcpService.unpinServer('notes', 'always-on');
  await resumeInterruptedInstallations();
  await mcpService.startEnabledServers();
  await goOn();
  await ended();
  expect(getLifecycleDiagnostics()).toContainEqual(expect.objectContaining({ server: 'notes', pins: ['always-on'] }));
  mcpService.unpinServer('notes', 'always-on');
}, 90_000);

it('stays stopped when FLUJO ends while it puts the version before back', async () => {
  await installed();
  await publish('second', { waits: true });
  await start('update');
  await installing();
  const move = failsToMoveOnce('acme-notes');
  await END(request('/', 'DELETE'), app());
  await waitUntil(() => move.mock.results.length > 1);
  move.mockRestore();
  await waitUntil(async () => {
    await resumeInterruptedInstallations();
    return !await installation();
  });
  expect(await read('version')).toBe('first');
  expect(await tools()).toEqual(['first']);
}, 90_000);

it('keeps the version before when it cannot be put back at once', async () => {
  await installed();
  await publish('second', { fails: true });
  const move = failsToMoveOnce('.flujo-after');
  await start('update');
  await ended();
  move.mockRestore();
  expect(await installation()).toMatchObject({ state: 'failed', needsInstall: true });
  await start('install');
  await ended();
  expect(await installation()).toMatchObject({ state: 'failed' });
  expect(await read('version')).toBe('first');
  expect(await tools()).toEqual(['first']);
}, 90_000);

it('lets somebody who waits for a folder leave, and the next one goes on', async () => {
  let end = () => {};
  const first = inTurn('folder', () => new Promise<void>(resolve => { end = resolve; }));
  const leaves = new AbortController();
  const second = inTurn('folder', async () => 'second', leaves.signal);
  const third = inTurn('folder', async () => 'third');
  leaves.abort(new Error('left'));
  await expect(second).rejects.toThrow('left');
  end();
  await first;
  expect(await third).toBe('third');
});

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
  await waitUntil(async () => !await isThere());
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

const remove = async (name = 'notes') => {
  const outcome = await deleteMcpServerAndMoveUses(name, null, null);
  if (outcome.status !== 'deleted') throw new Error(JSON.stringify(outcome));
  await waitUntil(() => !mcpService.getClient(name) && !retiringServerConfig(name));
  return (await readTrashItems({ kind: 'mcp-server', itemId: name }))[0];
};

it('deletes what it downloaded with the last app that needs it, and not while the app can come back', async () => {
  await installed();
  await publishLater();
  await start('update');
  await ended();
  expect((await add('/tree/main/later')).status).toBe(202);
  await ended('later');
  expect(await tools('later')).toEqual(['later']);

  const later = await remove('later');
  await deleteTrashItemForGood(later.id);
  expect(await isThere()).toBe(true);
  expect(await tools()).toBeDefined();
  const { deletedAt } = await remove();
  await clearExpiredTrash({ now: deletedAt + TRASH_RETENTION_MS - 1 });
  expect(await isThere('app.js')).toBe(true);
  await clearExpiredTrash({ now: deletedAt + TRASH_RETENTION_MS });
  expect(await fs.readdir(folder('..'))).toEqual(['mcpb']);
  expect(await fs.readdir(folder('..', 'mcpb'))).toEqual([]);
}, 90_000);

it.each([
  ['changed a file', () => fs.appendFile(folder('app.js'), '// mine')],
  ['added a file', () => fs.writeFile(folder('mine.txt'), 'mine')],
  ['added a file Git does not look at', () => fs.writeFile(folder('.env'), 'KEY=mine')],
  ['has data the app saved beside its program', () => fs.writeFile(folder('dist', 'memory.jsonl'), 'mine')],
  ['changed a file Git does not look at', () => fs.writeFile(folder('dist', 'built'), 'mine')],
  ['has work in a branch', async () => { git(folder(), 'checkout', '-qb', 'mine'); }],
])('leaves the files of a deleted app where the person %s', async (_, change) => {
  await fs.writeFile(path.join(made, '.gitignore'), '.env\ndist');
  await installed();
  await change();
  await deleteTrashItemForGood((await remove()).id);
  expect(await isThere('app.js')).toBe(true);
}, 90_000);

it('leaves the files of a deleted app while another one starts a program in there', async () => {
  await installed();
  await mcpService.updateServerConfig('other', { name: 'other', transport: 'stdio', command: 'node', args: [folder('app.js')], disabled: true } as never, { add: true });
  await deleteTrashItemForGood((await remove()).id);
  expect(await isThere('app.js')).toBe(true);
}, 90_000);

it('leaves a repository the person downloaded, also when a link leads there', async () => {
  await publish('first');
  await fs.mkdir(folder('..'), { recursive: true });
  git(folder('..'), 'clone', '-q', made, 'acme-notes');
  git(folder(), 'remote', 'set-url', 'origin', 'https://github.com/acme/notes.git');
  expect((await add('')).status).toBe(202);
  await ended();
  await deleteTrashItemForGood((await remove()).id);
  expect(await isThere('app.js')).toBe(true);
}, 90_000);

it('leaves a folder outside its own, and removes an empty one inside', async () => {
  const outside = path.join(fixture.root, 'outside');
  await fs.mkdir(outside);
  await fs.mkdir(folder('..', 'empty'), { recursive: true });
  for (const [name, rootPath] of [['outside', outside], ['empty', 'mcp-servers/empty']]) {
    await mcpService.updateServerConfig(name, { name, transport: 'stdio', command: 'node', args: ['-e', '0'], rootPath, disabled: true } as never, { add: true });
    await deleteTrashItemForGood((await remove(name)).id);
  }
  expect(await fs.readdir(outside)).toEqual([]);
  expect(await isThere('..', 'empty')).toBe(false);
}, 90_000);

it('refuses what is no link to a repository, and an app that is not there', async () => {
  expect((await INSTALL(request('/', 'POST', { repositoryUrl: 'https://example.com/acme/notes' }))).status).toBe(400);
  expect(await start('update', 'nobody')).toBe(404);
});
