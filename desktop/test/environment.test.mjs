import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { UnreadableNoteError, installedFlujo, isNewer, loginShellPath, serverEnvironment } from '../src/environment.mjs';

test('the carried Node.js comes first, then the terminal path, then the inherited one, each folder once', () => {
  const environment = serverEnvironment({
    base: { PATH: '/usr/bin:/bin', HOME: '/home/a', ELECTRON_RUN_AS_NODE: '1', CHROME_CRASHPAD_PIPE_NAME: 'x', CHROME_PATH: '/kept' },
    nodeDirectory: '/app/node/bin', shellPath: '/opt/homebrew/bin:/usr/bin', platform: 'darwin',
  });
  assert.deepEqual(environment, { HOME: '/home/a', CHROME_PATH: '/kept', PATH: '/app/node/bin:/opt/homebrew/bin:/usr/bin:/bin', FLUJO_DESKTOP: '1' });
});

test('Windows writes the variable as Path; there is only one afterwards', () => {
  const environment = serverEnvironment({ base: { Path: 'C:\\Windows' }, nodeDirectory: 'C:\\app\\node', data: { FLUJO_BOOTSTRAP_DIR: 'C:\\FLUJO' }, platform: 'win32' });
  assert.deepEqual(environment, { PATH: 'C:\\app\\node;C:\\Windows', FLUJO_BOOTSTRAP_DIR: 'C:\\FLUJO', FLUJO_DESKTOP: '1' });
});

test('tool servers started from an AppImage use the libraries of the system', () => {
  const environment = serverEnvironment({
    base: { APPDIR: '/tmp/.mount_x', APPIMAGE: '/home/a/flujo.AppImage', PATH: '/tmp/.mount_x/usr/bin:/usr/bin', LD_LIBRARY_PATH: '/tmp/.mount_x/usr/lib' },
    nodeDirectory: '/tmp/.mount_x/resources/node/bin', platform: 'linux',
  });
  assert.deepEqual(environment, { PATH: '/tmp/.mount_x/resources/node/bin:/usr/bin', FLUJO_DESKTOP: '1' });
});

test('the path of the terminal survives a chatty login shell, and a broken shell means none', async () => {
  const answering = (error, text) => (_shell, _arguments, _options, done) => { done(error, text); return null; };
  const ask = (run) => loginShellPath({ shell: '/bin/zsh', platform: 'darwin', run });
  assert.equal(await ask(answering(null, 'Welcome!\n__FLUJO_PATH__/opt/bin:/bin__FLUJO_PATH__bye')), '/opt/bin:/bin');
  assert.equal(await ask(answering(new Error('timeout'), '')), null);
  assert.equal(await loginShellPath({ shell: '/bin/zsh', platform: 'win32' }), null);
});

const local = path.resolve('/local');
const home = path.resolve('/programs/FLUJO');
const reader = (files) => async (file) => {
  if (!(file in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  return files[file];
};
const manifest = path.join(local, 'FLUJO-cli', 'install-manifest.json');
const find = (files, environment = {}) => installedFlujo({ environment: { LOCALAPPDATA: local, ...environment }, platform: 'win32', read: reader(files) });

test('uses the data of the FLUJO that flujo-setup.exe installed', async () => {
  const files = {
    [manifest]: `\uFEFF${JSON.stringify({ installDir: home })}`,
    [path.join(home, 'app', 'node_modules', 'flujo-ai', 'package.json')]: JSON.stringify({ name: 'flujo-ai', version: '3.50.0' }),
  };
  assert.deepEqual(await find(files), { directory: home, version: '3.50.0', data: { FLUJO_BOOTSTRAP_DIR: home, FLUJO_DEFAULT_DATA_DIR: home } });
  assert.equal(await find(files, { FLUJO_DATA_DIR: 'D:\\mine' }), null);
});

test('an install that renewed itself counts as the version it runs, until the setup brings a newer one', async () => {
  const versions = (installed, chosen) => ({
    [manifest]: JSON.stringify({ installDir: home }),
    [path.join(home, 'app', 'node_modules', 'flujo-ai', 'package.json')]: JSON.stringify({ name: 'flujo-ai', version: installed }),
    [path.join(home, 'versions', 'start.json')]: JSON.stringify({ installed, use: { version: chosen, place: `${chosen}-ab12cd` } }),
  });
  assert.equal((await find(versions('3.51.4', '3.52.0'))).version, '3.52.0');
  assert.equal((await find(versions('3.53.0', '3.52.0'))).version, '3.53.0');
});

test('uses the data of the FLUJO that install.sh installed, unless ~/.flujo already has something of the person', async (t) => {
  const HOME = await mkdtemp(path.join(tmpdir(), 'flujo-home-'));
  t.after(() => rm(HOME, { recursive: true, force: true }));
  const put = async (text, ...place) => {
    const file = path.join(HOME, ...place);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const install = path.join(HOME, 'FLUJO');
  await put(JSON.stringify({ installDir: install }), '.local', 'share', 'flujo-cli', 'install-manifest.json');
  await put(JSON.stringify({ name: 'flujo-ai', version: '3.51.4' }), 'FLUJO', 'package.json');
  const look = (platform) => installedFlujo({ environment: { HOME }, platform });
  const found = { directory: install, version: '3.51.4', data: { FLUJO_BOOTSTRAP_DIR: install, FLUJO_DEFAULT_DATA_DIR: install } };
  for (const platform of ['linux', 'darwin']) assert.deepEqual(await look(platform), found);

  // What an earlier version of the app left when it opened an empty FLUJO there.
  const db = ['.flujo', 'workspaces', 'default-workspace', 'db'];
  await put('[]', ...db, 'models.json');
  await put('{}', ...db, 'mcp_servers.json');
  await put('what Finder notes', ...db, 'conversations', '.DS_Store');
  await put('what Finder notes', '.flujo', 'workspaces', '.DS_Store');
  const [, supplied] = /DEFAULT_FLUJO_AGENT_ID = '([^']+)'/.exec(await readFile(new URL('../../src/shared/flujoAgent.ts', import.meta.url), 'utf8'));
  await put('{}', ...db, 'flows', `${supplied}.json`);
  for (const platform of ['linux', 'darwin']) assert.deepEqual(await look(platform), found);

  for (const [text, ...place] of [
    ['{}', ...db, 'conversations', 'chat.json'], ['{}', ...db, 'flows', 'agent.json'], ['[{"id":"ai"}]', ...db, 'models.json'], ['[{"id":', ...db, 'models.json'],
    ['FLUJO_DATA_DIR="/disk/flujo"', '.flujo', '.env.local'],
  ]) {
    await put(text, ...place);
    assert.equal(await look('linux'), null, place.at(-1));
    await rm(path.join(HOME, ...place));
    assert.deepEqual(await look('linux'), found);
  }
});

test('a removed install counts as none', async () => {
  assert.equal(await find({}), null);
  assert.equal(await find({ [manifest]: JSON.stringify({ installDir: home }) }), null);
});

test('an install whose note cannot be read is looked for, and never taken for none', async () => {
  const at = (folder) => ({ [path.join(folder, 'app', 'node_modules', 'flujo-ai', 'package.json')]: JSON.stringify({ name: 'flujo-ai', version: '3.51.4' }) });
  const look = (files, known) => installedFlujo({ known, environment: { LOCALAPPDATA: local }, platform: 'win32', read: reader(files) });
  for (const broken of ['{ broken', '', '{}']) {
    await assert.rejects(look({ [manifest]: broken }), (error) => error instanceof UnreadableNoteError && error.file === manifest);
    assert.equal((await look({ [manifest]: broken, ...at(path.join(local, 'FLUJO')) })).directory, path.join(local, 'FLUJO'));
    assert.equal((await look({ [manifest]: broken, ...at(home) }, home)).directory, home);
  }
  const busy = async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
  await assert.rejects(installedFlujo({ environment: { LOCALAPPDATA: local }, platform: 'win32', read: busy }), UnreadableNoteError);
});

test('compares releases by number', () => {
  assert.equal(isNewer('3.50.10', '3.50.9'), true);
  assert.equal(isNewer('3.50.9', '3.50.10'), false);
  assert.equal(isNewer('3.50.1', '3.50.1'), false);
  assert.equal(isNewer('4.0.0', '3.99.9'), true);
});
