import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { portProblem } from '../bin/launcher-port.mjs';
import { noteWhatWorked, readLastStart, savedValues, SAVED_BEGIN, SAVED_END, leaveOutWhatFailed, whereToStart, writeLastStart } from '../bin/start-values.mjs';
import { DATA_PARTS, dropWhatCame, holdsData, takeAlong } from '../bin/take-along.mjs';
import { unusedPort } from './packaged-acceptance/targets.mjs';

const NAMES = ['FLUJO_PORT', 'FLUJO_DATA_DIR', 'NODE_OPTIONS', 'CODEX_HOME', 'FLUJO_FS_ROOTS'];

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'flujo-start-values-')));
  const before = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  const forget = () => { for (const name of NAMES) delete process.env[name]; };
  forget();
  t.after(() => {
    forget();
    for (const [name, value] of Object.entries(before)) if (value !== undefined) process.env[name] = value;
    rmSync(root, { recursive: true, force: true });
  });
  const usualFolder = path.join(root, 'usual');
  const folder = (name, hasData = true) => {
    const place = path.join(root, name);
    mkdirSync(hasData ? path.join(place, 'workspaces/default-workspace/db') : place, { recursive: true });
    return place;
  };
  const choose = (values) => writeFileSync(path.join(root, '.env.local'), [
    'OWN=line', SAVED_BEGIN, ...Object.entries(values).map(([name, value]) => `${name}=${JSON.stringify(value)}`), SAVED_END, '',
  ].join('\n'));
  const start = (options = {}) => {
    forget();
    return whereToStart({ directory: root, load: () => {}, given: {}, usualFolder, isRunning: async () => undefined, ...options });
  };
  return { root, usualFolder, folder, choose, start };
}

async function holdPort(t) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return String(server.address().port);
}

for (const port of ['80a', 'abc', '0', '99999', '-1', '42 00']) {
  test(`a saved port "${port}" does not keep FLUJO from starting`, async (t) => {
    const { choose, start, root } = fixture(t);
    const worked = String(await unusedPort());
    await writeLastStart(root, { worked: { FLUJO_PORT: worked } });
    choose({ FLUJO_PORT: port });
    const place = await start();
    assert.equal(place.port, worked);
    assert.deepEqual(place.start.leftOut, [{ name: 'FLUJO_PORT', value: port, why: 'invalid' }]);
    assert.deepEqual(savedValues(readFileSync(path.join(root, '.env.local'), 'utf8')), { FLUJO_PORT: port });
  });
}

test('a saved port that another program holds waits for the next start, also when the usual one is held', async (t) => {
  const { choose, start } = fixture(t);
  const held = await holdPort(t);
  choose({ FLUJO_PORT: held });
  const place = await start();
  assert.equal(await portProblem(place.port), undefined);
  assert.equal(place.start.leftOut[0].why, 'taken');
  const own = await start({ isRunning: async () => ({}) });
  assert.deepEqual([own.port, own.start.leftOut], [held, []]);
});

test('what was set where FLUJO is started counts before what was saved', async (t) => {
  const { choose, folder } = fixture(t);
  choose({ FLUJO_PORT: '80a', FLUJO_DATA_DIR: 'nowhere' });
  const given = { FLUJO_DATA_DIR: folder('given') };
  process.env.FLUJO_DATA_DIR = given.FLUJO_DATA_DIR;
  const place = await whereToStart({
    directory: path.dirname(given.FLUJO_DATA_DIR), load: () => {}, given, givenPort: '4999', usualFolder: folder('usual'), isRunning: async () => undefined,
  });
  assert.deepEqual([place.port, place.dataRoot, place.start.leftOut, place.start.given], ['4999', given.FLUJO_DATA_DIR, [], ['FLUJO_PORT', 'FLUJO_DATA_DIR']]);
});

test('a folder whose disk is gone is left out, and nothing empty is made in its place', async (t) => {
  const { root, choose, start, folder, usualFolder } = fixture(t);
  const [before, disk] = [folder('before'), path.join(root, 'disk')];
  choose({ FLUJO_DATA_DIR: disk });
  await writeLastStart(root, { worked: { FLUJO_DATA_DIR: disk }, folder: { before, how: 'taken' } });
  const place = await start();
  assert.equal(place.dataRoot, before);
  assert.equal(place.start.leftOut[0].why, 'gone');
  assert.ok(!existsSync(disk));
  rmSync(before, { recursive: true });
  assert.equal((await start()).dataRoot, usualFolder);
});

test('a folder FLUJO may not write in is left out', { skip: process.platform === 'win32' || process.getuid() === 0 }, async (t) => {
  const { choose, start, folder, usualFolder } = fixture(t);
  const closed = folder('closed');
  choose({ FLUJO_DATA_DIR: closed });
  chmodSync(closed, 0o500);
  const place = await start().finally(() => chmodSync(closed, 0o700));
  assert.deepEqual([place.dataRoot, place.start.leftOut[0].why], [usualFolder, 'noRights']);
});

test('a Windows folder reaches FLUJO as it was typed', async (t) => {
  const { choose, start } = fixture(t);
  choose({ CODEX_HOME: 'C:\\new\\reports' });
  await start({ load: () => { process.env.CODEX_HOME = 'C:\new\reports'; } });
  assert.equal(process.env.CODEX_HOME, 'C:\\new\\reports');
});

test('what FLUJO did not start with is left out at the next try, and what worked before counts', async (t) => {
  const { root, choose, start } = fixture(t);
  choose({ NODE_OPTIONS: '--max-old-space-size=4096' });
  await start();
  await noteWhatWorked(root, []);
  choose({ NODE_OPTIONS: '--not-an-option' });
  await start();
  const first = await leaveOutWhatFailed({ directory: root, given: {} });
  assert.deepEqual(first.leftOut, []);
  assert.equal(await first.noteFailure(), true);
  await start();
  const second = await leaveOutWhatFailed({ directory: root, given: {} });
  assert.equal(process.env.NODE_OPTIONS, '--max-old-space-size=4096');
  assert.deepEqual(second.leftOut, [{ name: 'NODE_OPTIONS', value: '--not-an-option', why: 'notStarted' }]);
  assert.equal(await second.noteFailure(), false, 'nothing is left to try without');
  await noteWhatWorked(root, second.leftOut);
  assert.equal((await readLastStart(root)).worked.NODE_OPTIONS, '--max-old-space-size=4096');
  await start();
  assert.deepEqual((await leaveOutWhatFailed({ directory: root, given: {} })).leftOut, [], 'the next start tries it anew');
  assert.equal(process.env.NODE_OPTIONS, '--not-an-option');
  choose({});
  await noteWhatWorked(root, []);
  assert.deepEqual(await readLastStart(root), { worked: {} });
});

test('options that were not the reason are tried again at the next start', async (t) => {
  const { root, choose, start } = fixture(t);
  choose({ NODE_OPTIONS: '--max-old-space-size=4096' });
  const tries = [];
  for (let time = 0; time < 3; time += 1) {
    await start();
    const { leftOut, noteFailure } = await leaveOutWhatFailed({ directory: root, given: {} });
    tries.push([leftOut.length, await noteFailure()]);
  }
  assert.deepEqual(tries, [[0, true], [1, false], [0, true]]);
});

test('an end before FLUJO had started takes away nothing that limits what it may reach', async (t) => {
  const { root, choose, start } = fixture(t);
  choose({ FLUJO_FS_ROOTS: '/srv/only', CODEX_HOME: '/codex' });
  await start();
  assert.equal(await (await leaveOutWhatFailed({ directory: root, given: {} })).noteFailure(), false);
  await start();
  assert.deepEqual((await leaveOutWhatFailed({ directory: root, given: {} })).leftOut, []);
  assert.deepEqual([process.env.FLUJO_FS_ROOTS, process.env.CODEX_HOME], ['/srv/only', '/codex']);
});

test('a wrong port in a line of the person\'s own does not keep FLUJO from starting either', async (t) => {
  const { root, start } = fixture(t);
  writeFileSync(path.join(root, '.env.local'), 'FLUJO_PORT=80a\n');
  const place = await start({ load: () => { process.env.FLUJO_PORT = '80a'; } });
  assert.equal(await portProblem(place.port), undefined);
  assert.deepEqual(place.start.leftOut, [{ name: 'FLUJO_PORT', value: '80a', why: 'invalid' }]);
});

test('the token is not written down a second time', async (t) => {
  const { root, choose } = fixture(t);
  choose({ GITHUB_TOKEN: 'ghp_secret', FLUJO_PORT: '4300' });
  await noteWhatWorked(root, []);
  assert.deepEqual((await readLastStart(root)).worked, { FLUJO_PORT: '4300' });
});

test('the data comes along before FLUJO starts in the new folder, and stays in the old one', async (t) => {
  const { root, choose, start, folder } = fixture(t);
  const [from, to] = [folder('old'), folder('new', false)];
  const list = path.join('workspaces/default-workspace/db/mcp_servers.json');
  writeFileSync(path.join(from, list), JSON.stringify([{ rootPath: path.join(from, 'workspaces/default-workspace/apps/one') }]));
  writeFileSync(path.join(from, 'not-from-flujo.txt'), 'mine');
  mkdirSync(path.join(from, 'keys'));
  mkdirSync(path.join(from, 'fleet'));
  writeFileSync(path.join(from, 'fleet/phones.json'), JSON.stringify({ home: { place: `computer:${from}` } }));
  symlinkSync(path.join(from, 'workspaces'), path.join(from, 'keys/link'), 'junction');
  choose({ FLUJO_DATA_DIR: to });
  await writeLastStart(root, { take: { from, to } });
  const place = await start();
  assert.deepEqual([place.dataRoot, place.start.leftOut, place.start.how], [to, [], 'taken']);
  assert.equal(JSON.parse(readFileSync(path.join(to, 'fleet/phones.json'), 'utf8')).home.place, `computer:${to}`);
  assert.equal(JSON.parse(readFileSync(path.join(to, list), 'utf8'))[0].rootPath, path.join(to, 'workspaces/default-workspace/apps/one'));
  assert.equal(realpathSync.native(path.join(to, 'keys/link')), path.join(to, 'workspaces'));
  assert.ok(existsSync(path.join(from, list)));
  assert.ok(!existsSync(path.join(to, 'not-from-flujo.txt')));
  assert.equal((await readLastStart(root)).take, undefined);
});

test('what was closed to other people stays closed where it comes along to', { skip: process.platform === 'win32' && 'Windows asks the folder above who may open it' }, async (t) => {
  const { folder } = fixture(t);
  const [from, to] = [folder('old'), folder('new', false)];
  const modeOf = (place) => (statSync(place).mode & 0o777).toString(8);
  const [apps, runtime] = ['workspaces/apps', 'workspaces/apps/runtime'];
  mkdirSync(path.join(from, runtime), { recursive: true });
  mkdirSync(path.join(from, 'keys'));
  mkdirSync(path.join(to, 'keys'));
  for (const [place, mode] of [['', 0o755], ['workspaces', 0o755], [apps, 0o775], [runtime, 0o700], ['keys', 0o700]]) chmodSync(path.join(from, place), mode);
  await takeAlong({ from, to });
  assert.deepEqual([apps, runtime, 'keys'].map((place) => modeOf(path.join(to, place))), ['775', '700', '700']);

  chmodSync(from, 0o700);
  const closed = folder('closed', false);
  await takeAlong({ from, to: closed });
  assert.equal(modeOf(path.join(closed, 'workspaces')), '700', 'nobody else came through the folder of the data');
});

test('the data also comes along into the usual folder, which nobody has to choose', async (t) => {
  const { root, choose, start, folder, usualFolder } = fixture(t);
  const from = folder('other');
  choose({});
  await writeLastStart(root, { take: { from, to: usualFolder } });
  mkdirSync(usualFolder);
  const place = await start();
  assert.deepEqual([place.dataRoot, place.start.how], [usualFolder, 'taken']);
  assert.equal(await holdsData(usualFolder), true);
});

test('data that cannot come along keeps FLUJO in the folder with the data', async (t) => {
  const { root, choose, start, folder } = fixture(t);
  const [from, to] = [folder('old'), folder('new', false)];
  writeFileSync(path.join(from, 'workspaces/default-workspace/db/settings.json'), '{}');
  writeFileSync(path.join(to, 'workspaces'), 'a file where the folder has to be');
  choose({ FLUJO_DATA_DIR: to });
  await writeLastStart(root, { take: { from, to } });
  const place = await start();
  assert.equal(place.dataRoot, from);
  assert.equal(place.start.leftOut[0].why, 'notTaken');
  assert.deepEqual((await readLastStart(root)).take, { from, to }, 'the next start tries again');
});

test('FLUJO remembers the folder before and says how the new one got its data, until the person goes back', async (t) => {
  const { root, choose, start, folder, usualFolder } = fixture(t);
  const [full, empty] = [folder('full'), folder('empty', false)];
  folder('usual');
  const begin = async (values) => {
    choose(values);
    const { dataRoot, start: { how, leftOut } } = await start();
    return (await noteWhatWorked(root, leftOut, { place: dataRoot, how })).folder;
  };
  assert.equal(await begin({}), undefined);
  assert.deepEqual(await begin({ FLUJO_DATA_DIR: full }), { before: usualFolder, how: 'there' });
  assert.deepEqual(await begin({ FLUJO_DATA_DIR: full }), { before: usualFolder, how: 'there' });
  assert.deepEqual(await begin({ FLUJO_DATA_DIR: empty }), { before: full, how: 'empty' });
  assert.deepEqual(await begin({ FLUJO_DATA_DIR: full }), { before: empty, how: 'there', isSaid: true });
  rmSync(full, { recursive: true });
  assert.deepEqual(await begin({ FLUJO_DATA_DIR: full }), { before: empty, how: 'there', isSaid: true });
});

test('data that is still on its way is not taken for data, and nothing of it stays when the way ends', async (t) => {
  const { folder } = fixture(t);
  const [from, to] = [folder('old'), folder('new', false)];
  writeFileSync(path.join(to, 'mine.txt'), 'mine');
  writeFileSync(path.join(from, 'workspaces/default-workspace/kept.txt'), 'kept');
  await takeAlong({ from, to }, { onProgress: () => {}, signal: new AbortController().signal });
  assert.deepEqual([existsSync(path.join(to, 'workspaces')), await holdsData(to), await holdsData(from)], [true, false, true]);
  await dropWhatCame(to);
  assert.deepEqual(readdirSync(to), ['mine.txt']);
  await takeAlong({ from, to });
  await dropWhatCame(to);
  assert.equal(await holdsData(to), true);
});

test('everything FLUJO keeps in its data folder comes along', () => {
  const staysBehind = new Set(['.next', 'mcp-servers', 'snapshots-in-progress']);
  const source = path.join(import.meta.dirname, '../src');
  const parts = readdirSync(source, { recursive: true }).filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) => [...readFileSync(path.join(source, file), 'utf8').matchAll(/\bjoin\((?:path\.resolve\()?(?:[\w.]+ \?\? )?getDataDir\(\)\)?, '([^']+)'/g)].map(([, name]) => name));
  assert.ok(parts.includes('fleet'));
  const missing = parts.filter((name) => !DATA_PARTS.includes(name) && !staysBehind.has(name));
  assert.deepEqual(missing, [], 'Add each of these to DATA_PARTS in bin/take-along.mjs, or here when only a running FLUJO needs it.');
});

test('a second run copies only what is different and removes what is gone', async (t) => {
  const { folder } = fixture(t);
  const [from, to] = [folder('old'), folder('new', false)];
  const [kept, gone] = ['kept.txt', 'gone.txt'].map((name) => path.join('workspaces/default-workspace', name));
  writeFileSync(path.join(from, kept), 'same');
  writeFileSync(path.join(from, gone), 'soon gone');
  const progress = [];
  await takeAlong({ from, to }, { onProgress: (done, all) => progress.push([done, all]), signal: new AbortController().signal });
  assert.deepEqual(progress.at(-1), [13, 13]);
  rmSync(path.join(from, gone));
  writeFileSync(path.join(from, 'workspaces/default-workspace/new.txt'), 'new');
  const copied = [];
  await takeAlong({ from, to }, { onProgress: (done, all) => copied.push(all), signal: new AbortController().signal });
  assert.deepEqual(copied, [3]);
  assert.ok(!existsSync(path.join(to, gone)));
  utimesSync(path.join(from, kept), 1, 1);
  assert.equal(readFileSync(path.join(to, kept), 'utf8'), 'same');
  assert.ok(DATA_PARTS.includes('workspaces'));
});

test('a read-only file that changed since comes along too, and so does a part that is a file', async (t) => {
  const { folder } = fixture(t);
  const [from, to] = [folder('old'), folder('new', false)];
  const file = path.join('workspaces/default-workspace', 'pack.idx');
  const write = (text) => {
    writeFileSync(path.join(from, file), text);
    chmodSync(path.join(from, file), 0o444);
  };
  write('one');
  writeFileSync(path.join(from, 'antigravity'), 'a file');
  await takeAlong({ from, to });
  chmodSync(path.join(from, file), 0o644);
  write('another');
  await takeAlong({ from, to });
  assert.equal(readFileSync(path.join(to, file), 'utf8'), 'another');
  assert.equal(readFileSync(path.join(to, 'antigravity'), 'utf8'), 'a file');
});
