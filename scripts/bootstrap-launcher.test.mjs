import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as createWebServer } from 'node:http';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SAVED_BEGIN, SAVED_END } from '../bin/start-values.mjs';
import { terminalText } from '../bin/terminal-texts.mjs';
import { stopServerWithLauncher } from '../bin/server-stop.mjs';
import { START_AGAIN, TRY_AGAIN } from '../bin/versions.mjs';
import { CAN_BEGIN_ANEW } from './launch-next.mjs';
import { unusedPort } from './packaged-acceptance/targets.mjs';

// FLUJO names the real place of its data, and the temporary folder of macOS is a link.
const temporaryRoot = realpathSync.native(os.tmpdir());
/** The launcher looks whether its port is free, so a fixed one fails as soon as anything else on this computer has it. */
const PORT = String(await unusedPort());
const repository = fileURLToPath(new URL('../', import.meta.url));
function fixture(t) {
  const root = mkdtempSync(path.join(temporaryRoot, 'flujo-bootstrap-launcher-'));
  t.after(() => {
    assert.equal(path.dirname(root), temporaryRoot);
    assert.ok(path.basename(root).startsWith('flujo-bootstrap-launcher-'));
    rmSync(root, { recursive: true, force: true });
  });
  const app = path.join(root, 'package');
  for (const relative of ['bin/flujo.mjs', 'bin/launcher-port.mjs', 'bin/open-page.mjs', 'bin/port-number.mjs', 'bin/process-tree.mjs', 'bin/server-stop.mjs', 'bin/server-watch.mjs', 'bin/end-programs.mjs', 'bin/running-notes.mjs', 'bin/server-output.mjs', 'bin/terminal-output.mjs', 'bin/terminal-texts.mjs', 'bin/node-runtime.mjs', 'bin/keeper.mjs', 'bin/versions.mjs', 'bin/start-values.mjs', 'bin/take-along.mjs', 'bin/remove-folder.mjs',
    'bin/app-node-runtime-preflight.mjs', 'bin/node-runtime-update.mjs', 'bin/node-heap.mjs',
    'bin/node-runtime-preflight.mjs', 'scripts/bootstrap-directory.mjs', 'scripts/launch-next.mjs',
    'scripts/local-instance.mjs', 'scripts/exposure-mode.mjs', 'scripts/canonical-data-root.mjs',
    'scripts/account-rules.mjs', 'scripts/people-list.mjs', 'scripts/sign-in-note.mjs']) {
    const destination = path.join(app, relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, readFileSync(path.join(repository, relative)));
  }
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'bootstrap-launcher-fixture', version: '1.2.3', type: 'module' }));
  for (const dependency of ['@next/env', 'zod']) {
    cpSync(path.join(repository, 'node_modules', dependency), path.join(app, 'node_modules', dependency), { recursive: true });
  }
  const next = path.join(app, 'node_modules/next');
  mkdirSync(path.join(next, 'dist/bin'), { recursive: true });
  writeFileSync(path.join(next, 'package.json'), JSON.stringify({ name: 'next', type: 'commonjs' }));
  // Only the final server child is controlled. Both entry points, dotenv loader,
  // private discovery permissions/registration and child environment are real.
  writeFileSync(path.join(next, 'dist/bin/next.js'), `
    const path = require('node:path');
    console.log('BOOTSTRAP_CHILD ' + JSON.stringify({
      settings: process.env.FLUJO_RUNTIME_ENV_DIR,
      data: process.env.FLUJO_DATA_DIR || process.cwd(),
      discovery: process.env.FLUJO_LOCAL_INSTANCE_DIR || path.join(require('node:os').homedir(), '.flujo', 'instances'),
      privateValue: process.env.FLUJO_PRIVATE_CANARY || null,
      hostValue: process.env.FLUJO_HOST_CANARY || null,
      cwdValue: process.env.FLUJO_CWD_CANARY || null,
      controlTokenPresent: Boolean(process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN),
      args: process.argv.slice(2), cwd: process.cwd(), start: JSON.parse(process.env.FLUJO_START)
    }));
    setTimeout(() => {}, 1000);
  `);
  const home = path.join(root, 'home');
  const selected = path.join(root, 'private');
  mkdirSync(path.join(home, '.flujo'), { recursive: true });
  mkdirSync(selected);
  writeFileSync(path.join(home, '.flujo/.env.local'), 'FLUJO_HOST_CANARY=host\n');
  writeFileSync(path.join(app, '.env.local'), 'FLUJO_CWD_CANARY=cwd\n');
  writeFileSync(path.join(selected, '.env.local'), 'FLUJO_PRIVATE_CANARY=private\nFLUJO_RUNTIME_ENV_DIR=/wrong\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(path|systemroot|windir|comspec|pathext|systemdrive|programfiles(?:\(x86\))?)$/i.test(name)));
  Object.assign(env, { HOME: home, USERPROFILE: home, TEMP: root, TMP: root, NODE_ENV: 'production',
    FLUJO_BOOTSTRAP_DIR: selected, FLUJO_DATA_DIR: path.join(root, 'data'),
    FLUJO_LOCAL_INSTANCE_DIR: path.join(root, 'instances'), FLUJO_EXPOSURE_MODE: 'localhost' });
  function run(entry, cliArgs = ['--no-open', '--port', PORT]) {
    const args = entry === 'npm' ? ['bin/flujo.mjs', ...cliArgs]
      : ['scripts/launch-next.mjs', 'start', '-p', PORT];
    return spawnSync(process.execPath, args, { cwd: app, env, encoding: 'utf8', windowsHide: true,
      timeout: 30_000, maxBuffer: 1024 * 1024 });
  }
  const save = (values) => writeFileSync(path.join(selected, '.env.local'), [
    SAVED_BEGIN, ...Object.entries(values).map(([name, value]) => `${name}=${JSON.stringify(value)}`), SAVED_END, '',
  ].join('\n'));
  return { root, app, home, selected, env, run, save };
}
function witness(result) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.split(/\r?\n/).find(value => value.startsWith('BOOTSTRAP_CHILD '));
  assert.ok(line, result.stdout);
  return JSON.parse(line.slice('BOOTSTRAP_CHILD '.length));
}
function assertNativeDataRoot(actual, requested) {
  assert.equal(actual, realpathSync.native(requested));
  const requestedDirectory = statSync(requested, { bigint: true });
  const actualDirectory = statSync(actual, { bigint: true });
  assert.ok(requestedDirectory.isDirectory());
  assert.ok(actualDirectory.isDirectory());
  assert.equal(actualDirectory.dev, requestedDirectory.dev);
  assert.equal(actualDirectory.ino, requestedDirectory.ino);
}
const opensPages = { skip: process.platform !== 'linux' && 'Only here a stand-in can take the place of the browser.' };
for (const [entry, args, environment] of [
  ['npm', ['bin/flujo.mjs', '--port', PORT], {}],
  ['git', ['scripts/launch-next.mjs', 'start', '--port', PORT], { FLUJO_OPENS_PAGE: '1' }],
]) {
  test(`${entry} opens the page of its own port, and only once FLUJO answers there`, opensPages, async (t) => {
    const f = fixture(t);
    const programs = path.join(f.root, 'programs');
    const opened = path.join(f.root, 'opened');
    mkdirSync(programs);
    writeFileSync(path.join(programs, 'xdg-open'), `#!/bin/sh\ncurl -s "$1" > "${opened}"\n`, { mode: 0o755 });
    writeFileSync(path.join(f.app, 'node_modules/next/dist/bin/next.js'), `
      const at = process.argv.findIndex((arg) => arg === '-p' || arg === '--port') + 1;
      setTimeout(() => require('node:http').createServer((_request, response) => response.end('FLUJO on ' + process.argv[at])).listen(Number(process.argv[at])), 3000);
    `);
    const launcher = spawn(process.execPath, args, { cwd: f.app, env: { ...f.env, ...environment, PATH: `${programs}:${f.env.PATH}` }, stdio: 'ignore' });
    t.after(async () => {
      if (launcher.exitCode === null && launcher.signalCode === null) { launcher.kill('SIGTERM'); await once(launcher, 'exit'); }
    });
    while (!existsSync(opened) || !readFileSync(opened, 'utf8')) {
      assert.equal(launcher.exitCode, null);
      await delay(100);
    }
    assert.equal(readFileSync(opened, 'utf8'), `FLUJO on ${PORT}`);
  });
}

test('the page of another program that has the port is never opened', opensPages, async (t) => {
  const f = fixture(t);
  const other = createWebServer((_request, response) => response.end('another program')).listen(Number(PORT), '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const programs = path.join(f.root, 'programs');
  mkdirSync(programs);
  writeFileSync(path.join(programs, 'xdg-open'), `#!/bin/sh\ntouch "${path.join(f.root, 'opened')}"\n`, { mode: 0o755 });
  const launcher = spawn(process.execPath, ['scripts/launch-next.mjs', 'start', '--port', PORT], {
    cwd: f.app, env: { ...f.env, FLUJO_OPENS_PAGE: '1', PATH: `${programs}:${f.env.PATH}` }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const [said] = await Promise.all([text(launcher.stderr), once(launcher, 'exit')]);
  assert.equal(launcher.exitCode, 1);
  assert.match(said, new RegExp(`${PORT}.*--port \\d+`));
  assert.equal(existsSync(path.join(f.root, 'opened')), false);
});

for (const option of ['--version', '--help', '--porrt=4200', 'start']) {
  test(`npm rejects unknown option ${option} before creating folders or launching`, t => {
    const f = fixture(t);
    f.env.FLUJO_BOOTSTRAP_DIR = path.join(f.root, 'uncreated-bootstrap');
    const result = f.run('npm', [option, '--no-open']);
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `[FLUJO] ${terminalText('unknownOption', { option })}`);
    assert.ok(!result.stdout.includes('BOOTSTRAP_CHILD'));
    for (const key of ['FLUJO_BOOTSTRAP_DIR', 'FLUJO_DATA_DIR', 'FLUJO_LOCAL_INSTANCE_DIR']) {
      assert.equal(existsSync(f.env[key]), false, key);
    }
  });
}

for (const cliArgs of [['--port'], ['--port=bad']]) {
  test(`npm rejects invalid explicit port ${cliArgs.join(' ')} before creating folders`, t => {
    const f = fixture(t);
    f.env.FLUJO_BOOTSTRAP_DIR = path.join(f.root, 'uncreated-bootstrap');
    const result = f.run('npm', cliArgs);
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `[FLUJO] ${terminalText('invalidPort')}`);
    assert.equal(existsSync(f.env.FLUJO_BOOTSTRAP_DIR), false);
    assert.equal(existsSync(f.env.FLUJO_DATA_DIR), false);
  });
}

test('startup errors use all seven page languages', () => {
  const dateTimeFormat = Intl.DateTimeFormat;
  const expected = [
    ['en', 'FLUJO does not know the option “--porrt”. Use --port 4200 or --no-open.'],
    ['es', 'FLUJO no conoce la opción «--porrt». Usa --port 4200 o --no-open.'],
    ['de', 'FLUJO kennt die Option „--porrt“ nicht. Verwende --port 4200 oder --no-open.'],
    ['fr', 'FLUJO ne connaît pas l’option « --porrt ». Utilisez --port 4200 ou --no-open.'],
    ['it', 'FLUJO non conosce l’opzione “--porrt”. Usa --port 4200 o --no-open.'],
    ['pt', 'O FLUJO não conhece a opção “--porrt”. Use --port 4200 ou --no-open.'],
    ['zh', 'FLUJO 不认识选项“--porrt”。请使用 --port 4200 或 --no-open。'],
  ];
  try {
    for (const [locale, words] of expected) {
      Intl.DateTimeFormat = () => ({ resolvedOptions: () => ({ locale }) });
      assert.equal(terminalText('unknownOption', { option: '--porrt' }), words);
    }
  } finally {
    Intl.DateTimeFormat = dateTimeFormat;
  }
});

for (const cliArgs of [['-p', PORT], [`--port=${PORT}`]]) {
  test(`npm retains documented port syntax ${cliArgs[0].split('=')[0]}`, t => {
    const f = fixture(t);
    const child = witness(f.run('npm', [...cliArgs, '--no-open']));
    assert.ok(child.args.includes(PORT));
  });
}

const LAUNCHERS = {
  npm: { args: ['bin/flujo.mjs', '--no-open'], env: {} },
  source: { args: ['scripts/launch-next.mjs', 'start'], env: {} },
  desktop: { args: ['bin/flujo.mjs', '--no-open'], env: { FLUJO_DESKTOP: '1' }, isStartedAgain: true },
  container: { args: ['scripts/launch-next.mjs', 'start'], env: { FLUJO_CONTAINER: '1' }, isStartedAgain: !CAN_BEGIN_ANEW },
};
for (const [name, launcher] of Object.entries(LAUNCHERS)) {
  /** What the server was started with, once it could start. Some are started again by what holds them when FLUJO ended by itself. */
  const startsWith = async ({ app, env }) => {
    for (let tries = 0; tries < 3; tries += 1) {
      const child = spawn(process.execPath, launcher.args, {
        cwd: app, env: { ...env, ...launcher.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', ...(name === 'desktop' ? ['ipc'] : [])],
      });
      const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]);
      const said = stdout.split(/\r?\n/).find((line) => line.startsWith('BOOTSTRAP_CHILD '));
      if (said) return { ...JSON.parse(said.slice('BOOTSTRAP_CHILD '.length)), stderr };
      if (!launcher.isStartedAgain || ![START_AGAIN, TRY_AGAIN].includes(child.exitCode)) assert.fail(stderr);
    }
    return assert.fail('FLUJO did not start');
  };

  for (const port of ['80a', '99999']) {
    test(`${name} starts FLUJO although the port saved in Settings is ${port}`, async (t) => {
      const fixed = fixture(t);
      fixed.save({ FLUJO_PORT: port });
      const { start, args, stderr } = await startsWith(fixed);
      assert.deepEqual(start.leftOut, [{ name: 'FLUJO_PORT', value: port, why: 'invalid' }]);
      assert.match(start.port, /^\d+$/);
      assert.ok(args.includes(start.port), args.join(' '));
      assert.ok(stderr.includes(terminalText('leftOut', { name: 'FLUJO_PORT', value: port })), stderr);
    });
  }

  test(`${name} starts FLUJO again without a saved value it did not start with`, async (t) => {
    const fixed = fixture(t);
    fixed.env.FLUJO_PORT = PORT;
    fixed.save({ NODE_OPTIONS: '--not-an-option' });
    assert.deepEqual((await startsWith(fixed)).start.leftOut, [{ name: 'NODE_OPTIONS', value: '--not-an-option', why: 'notStarted' }]);
  });
}

for (const name of ['npm', 'source']) {
  test(`${name} never tells its keeper that a FLUJO has started which ended because of a chosen value`, async (t) => {
    const { app, env, save } = fixture(t);
    env.FLUJO_PORT = PORT;
    save({ NODE_OPTIONS: '--not-an-option' });
    const ends = async () => {
      const child = spawn(process.execPath, LAUNCHERS[name].args, {
        cwd: app, env: { ...env, FLUJO_KEPT: '1' }, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      return (await once(child, 'exit'))[0];
    };
    assert.deepEqual([await ends(), await ends()], [TRY_AGAIN, 0]);
  });
}

for (const [name, launcher] of Object.entries(LAUNCHERS)) {
  const isBack = name === 'desktop' ? 'leaves it to the app to start' : 'starts';
  test(`${name} ends a server that stands still with the tools it started, and ${isBack} FLUJO again`, async (t) => {
    const f = fixture(t);
    f.env.FLUJO_PORT = PORT;
    const watch = path.join(f.app, 'bin/server-watch.mjs');
    const source = readFileSync(watch, 'utf8');
    const impatient = source.replace(/(LOOK_MS = )[\d_]+/, '$150');
    assert.notEqual(impatient, source);
    writeFileSync(watch, impatient);
    writeFileSync(path.join(f.app, 'node_modules/next/dist/bin/next.js'), `
      const { existsSync, writeFileSync } = require('node:fs');
      const before = ${JSON.stringify(path.join(f.root, 'before'))};
      if (existsSync(before)) {
        console.log('STARTED AGAIN');
        process.exit();
      }
      writeFileSync(before, '');
      const tool = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
      console.log('STARTED ' + process.pid + ' ' + tool.pid);
      process.send({ type: 'flujo:alive' }, () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0));
    `);
    const child = spawn(process.execPath, launcher.args, {
      cwd: f.app, env: { ...f.env, ...launcher.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', ...(name === 'desktop' ? ['ipc'] : [])],
    });
    const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]);
    const started = /STARTED (\d+) (\d+)/.exec(stdout).slice(1).map(Number);
    const runs = (pid) => { try { return process.kill(pid, 0); } catch { return false; } };
    t.after(() => { for (const pid of started) if (runs(pid)) process.kill(pid, 'SIGKILL'); });
    while (started.some(runs)) await delay(20);
    assert.ok(stderr.includes(terminalText('stoodStill')), stderr);
    const isStartedHere = name !== 'desktop' && !launcher.isStartedAgain;
    assert.equal(stdout.includes('STARTED AGAIN'), isStartedHere, stdout);
    if (isStartedHere) assert.equal(child.exitCode, 0);
    else if (name === 'desktop') assert.ok(![0, START_AGAIN, TRY_AGAIN].includes(child.exitCode));
    else assert.equal(child.exitCode, START_AGAIN);
  });
}

test('a server that stands still is closed when the person had asked for that, and not started again', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const parent = Object.assign(new EventEmitter(), { platform: 'linux' });
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: t.mock.fn() });
  const stopping = stopServerWithLauncher(child, { startedAt: Date.now(), hearsMessages: false, onStop: () => {}, parent });
  child.emit('message', { type: 'flujo:alive' });
  child.emit('message', { type: 'flujo:notSaved', texts: Array(7).fill('Waiting: a chat.') });
  parent.emit('SIGINT');
  assert.equal(child.kill.mock.callCount(), 0);
  for (let look = 0; look < 18; look += 1) t.mock.timers.tick(10_000);
  assert.deepEqual(child.kill.mock.calls.map((call) => call.arguments), [['SIGTERM']]);
  assert.deepEqual([stopping.stoodStill(), stopping.wasAsked()], [false, true]);
  child.emit('exit', 0);
});

for (const why of ['asked for it', 'stood still']) test(`a launcher whose FLUJO started again because it ${why} leaves closing to the one that runs now`, t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(console, 'error', () => {});
  const { mock: said } = t.mock.method(console, 'log', () => {});
  const parent = Object.assign(new EventEmitter(), { platform: 'linux' });
  const launch = () => {
    const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: t.mock.fn() });
    const stopping = stopServerWithLauncher(child, { startedAt: Date.now(), hearsMessages: false, onStop: () => {}, parent });
    const end = (code, signal = null) => { Object.assign(child, { exitCode: code, signalCode: signal }); child.emit('exit', code, signal); };
    return { child, stopping, end };
  };
  const before = launch();
  if (why === 'asked for it') before.end(START_AGAIN);
  else {
    before.child.emit('message', { type: 'flujo:alive' });
    for (let look = 0; look < 18; look += 1) t.mock.timers.tick(10_000);
    assert.deepEqual(before.child.kill.mock.calls.map((call) => call.arguments), [['SIGKILL']]);
    before.end(null, 'SIGKILL');
    assert.ok(before.stopping.stoodStill());
  }
  const now = launch();
  parent.emit('SIGTERM');
  now.end(0);
  assert.deepEqual(said.calls.map((call) => call.arguments[0]), [terminalText('closing')]);
  assert.equal(now.child.kill.mock.callCount(), 1);
  assert.equal(before.stopping.askedBy(), 'SIGTERM');
});

test('npm keeps data in the folder the Windows installer chose', t => {
  const f = fixture(t);
  const installFolder = path.join(f.root, 'FLUJO install');
  delete f.env.FLUJO_DATA_DIR;
  f.env.FLUJO_DEFAULT_DATA_DIR = installFolder;
  f.env.FLUJO_BOOTSTRAP_DIR = installFolder;
  mkdirSync(installFolder);
  const child = witness(f.run('npm'));
  assertNativeDataRoot(child.data, installFolder);
  assert.equal(child.settings, installFolder);
});

test('npm lets a data folder chosen in the settings file win over the installer default', t => {
  const f = fixture(t);
  const chosen = path.join(f.root, 'moved-data');
  delete f.env.FLUJO_DATA_DIR;
  f.env.FLUJO_DEFAULT_DATA_DIR = path.join(f.root, 'FLUJO install');
  writeFileSync(path.join(f.selected, '.env.local'), `FLUJO_DATA_DIR=${chosen}\n`);
  const child = witness(f.run('npm'));
  assertNativeDataRoot(child.data, chosen);
  assert.equal(existsSync(f.env.FLUJO_DEFAULT_DATA_DIR), false);
});

test('npm refuses a relative installer data folder before launching', t => {
  const f = fixture(t);
  delete f.env.FLUJO_DATA_DIR;
  f.env.FLUJO_DEFAULT_DATA_DIR = 'relative';
  const result = f.run('npm');
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FLUJO_DEFAULT_DATA_DIR must be/);
  assert.ok(!result.stdout.includes('BOOTSTRAP_CHILD'));
});

for (const entry of ['npm', 'next']) {
  test(`${entry} entry launches with isolated settings, data and discovery`, t => {
    const f = fixture(t); const child = witness(f.run(entry));
    assert.equal(child.settings, f.selected);
    if (entry === 'npm') assertNativeDataRoot(child.data, f.env.FLUJO_DATA_DIR);
    else assert.equal(child.data, f.env.FLUJO_DATA_DIR);
    assert.equal(child.discovery, f.env.FLUJO_LOCAL_INSTANCE_DIR);
    assert.equal(child.privateValue, 'private');
    assert.equal(child.hostValue, null); assert.equal(child.cwdValue, null);
    assert.equal(child.controlTokenPresent, true);
    assert.equal(child.cwd, f.app);
    assert.ok(child.args.includes('127.0.0.1'));
  });
  test(`${entry} entry preserves legacy data and settings defaults`, t => {
    const f = fixture(t);
    for (const name of ['FLUJO_BOOTSTRAP_DIR', 'FLUJO_DATA_DIR', 'FLUJO_LOCAL_INSTANCE_DIR']) delete f.env[name];
    const child = witness(f.run(entry));
    assert.equal(child.settings, entry === 'npm' ? path.join(f.home, '.flujo') : f.app);
    if (entry === 'npm') assertNativeDataRoot(child.data, path.join(f.home, '.flujo'));
    else assert.equal(child.data, f.app);
    assert.equal(child.discovery, path.join(f.home, '.flujo', 'instances'));
  });
  test(`${entry} invalid bootstrap fails before dotenv and child launch`, t => {
    const f = fixture(t); f.env.FLUJO_BOOTSTRAP_DIR = 'relative';
    const result = f.run(entry); assert.ifError(result.error); assert.notEqual(result.status, 0);
    assert.ok(!result.stdout.includes('BOOTSTRAP_CHILD'));
    assert.ok(!result.stdout.includes('Loaded env'));
    assert.equal(existsSync(f.env.FLUJO_LOCAL_INSTANCE_DIR), false);
  });
  for (const store of ['public', '.next/static']) {
    test(`${entry} refuses discovery records in ${store}, including dot-prefixed children`, t => {
      const f = fixture(t); f.env.FLUJO_LOCAL_INSTANCE_DIR = path.join(f.app, store, '..private');
      const result = f.run(entry); assert.ifError(result.error); assert.notEqual(result.status, 0);
      assert.ok(!result.stdout.includes('BOOTSTRAP_CHILD'));
      assert.equal(existsSync(f.env.FLUJO_LOCAL_INSTANCE_DIR), false);
    });
    test(`${entry} refuses data aliased into ${store} before child launch`, t => {
      const f = fixture(t); const target = path.join(f.app, store, 'data');
      mkdirSync(target, { recursive: true });
      const alias = path.join(f.root, 'data-alias');
      symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
      f.env.FLUJO_DATA_DIR = alias;
      const result = f.run(entry); assert.ifError(result.error); assert.notEqual(result.status, 0);
      assert.ok(!result.stdout.includes('BOOTSTRAP_CHILD'));
      assert.equal(existsSync(f.env.FLUJO_LOCAL_INSTANCE_DIR), false);
    });
  }
}

const linkTo = (target, link) => symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

for (const entry of ['npm', 'next']) {
  test(`${entry} works with the real place of data behind a link, also when a folder above it is the link`, t => {
    const f = fixture(t);
    const disk = path.join(f.root, 'big disk'), link = path.join(f.root, 'my link');
    mkdirSync(path.join(disk, 'flujo'), { recursive: true });
    linkTo(disk, link);
    f.env.FLUJO_DATA_DIR = path.join(link, 'flujo');
    assert.equal(witness(f.run(entry)).data, path.join(disk, 'flujo'));
    f.env.FLUJO_DATA_DIR = path.join(link, 'new');
    assert.equal(witness(f.run(entry)).data, path.join(disk, 'new'));
  });
  test(`${entry} starts no empty FLUJO while the disk behind the link is not there`, t => {
    const f = fixture(t);
    const disk = path.join(f.root, 'big disk'), link = path.join(f.root, 'my link');
    mkdirSync(disk);
    linkTo(disk, link);
    rmSync(disk, { recursive: true });
    f.env.FLUJO_DATA_DIR = path.join(link, 'flujo');
    const result = f.run(entry);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`${link} is a link to ${disk}, which is not there.`), result.stderr);
    assert.ok(!result.stdout.includes('BOOTSTRAP_CHILD'));
    assert.equal(existsSync(disk), false);
  });
}

test('a FLUJO started through a link finds the one that already works with the same folder', async (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.app, 'node_modules/next/dist/bin/next.js'), `
    const proofs = import(${JSON.stringify(pathToFileURL(path.join(f.app, 'scripts/local-instance.mjs')).href)});
    require('node:http').createServer(async (request, response) => {
      const nonce = new URL(request.url, 'http://localhost').searchParams.get('nonce');
      response.end(JSON.stringify(nonce && (await proofs).createLocalInstanceProof(nonce)));
    }).listen(Number(process.argv[process.argv.indexOf('-p') + 1]), '127.0.0.1');
    process.on('message', () => process.exit());
    process.on('disconnect', () => process.exit());
  `);
  const start = (environment) => spawn(process.execPath, ['bin/flujo.mjs', '--no-open', '--port', PORT], {
    cwd: f.app, env: { ...f.env, FLUJO_DESKTOP: '1', ...environment }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'], windowsHide: true,
  });
  const isRegistered = () => existsSync(f.env.FLUJO_LOCAL_INSTANCE_DIR) && readdirSync(f.env.FLUJO_LOCAL_INSTANCE_DIR).some((name) => name.endsWith('.json'));
  const first = start({});
  t.after(() => { first.kill('SIGKILL'); });
  const [starting] = await once(first, 'message');
  first.stdout.resume();
  while (!isRegistered()) await delay(20);
  const link = path.join(f.root, 'my link');
  linkTo(f.env.FLUJO_DATA_DIR, link);
  const second = start({ FLUJO_DATA_DIR: link });
  t.after(() => { second.kill('SIGKILL'); });
  const [message] = await once(second, 'message');
  assert.deepEqual(message, { type: 'flujo:running', url: starting.url });
  const inTerminal = await promisify(execFile)(process.execPath, ['bin/flujo.mjs', '--port', PORT], { cwd: f.app, env: { ...f.env, FLUJO_DATA_DIR: link }, windowsHide: true });
  assert.equal(inTerminal.stdout.trim(), terminalText('alreadyRuns', { url: starting.url }));
  const ended = once(first, 'exit');
  first.send({ type: 'flujo:stop' });
  await ended;
});

function startForDesktop(t) {
  const f = fixture(t);
  writeFileSync(path.join(f.app, 'node_modules/next/dist/bin/next.js'), `
    const end = () => { console.log('SERVER_TOLD to end'); process.exit(0); };
    process.on('SIGTERM', end);
    process.on('message', ({ type }) => { if (type === 'flujo:stop') end(); });
    console.log('SERVER_ARGS ' + process.argv.slice(2).join(' '));
  `);
  return async (port) => {
    const launcher = spawn(process.execPath, ['bin/flujo.mjs', '--no-open', '--port', String(port)], {
      cwd: f.app, env: { ...f.env, FLUJO_DESKTOP: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
    });
    t.after(() => { launcher.kill('SIGKILL'); });
    let output = '';
    launcher.stdout.on('data', (data) => { output += data; });
    launcher.stderr.on('data', (data) => { output += data; });
    const closed = Promise.all([once(launcher, 'exit'), once(launcher.stdout, 'end')]).then(([exit]) => exit);
    const [message] = await Promise.race([once(launcher, 'message'), closed.then(() => { throw new Error(output); })]);
    while (!output.includes('SERVER_ARGS')) await once(launcher.stdout, 'data');
    return { launcher, message, closed, output: () => output };
  };
}

for (const host of ['127.0.0.1', '0.0.0.0']) {
  test(`a start in a terminal says what holds the port on ${host}: this FLUJO, or another program and which port is free`, async (t) => {
    const other = createServer((socket) => socket.destroy());
    await new Promise((resolve) => other.listen(0, host, resolve));
    t.after(() => other.close());
    const { port } = other.address();
    const f = fixture(t);
    const start = () => promisify(execFile)(process.execPath, ['bin/flujo.mjs', '--port', String(port)], { cwd: f.app, env: f.env, windowsHide: true })
      .catch((error) => error);
    const { code, stdout, stderr } = await start();
    assert.equal(code, 1);
    assert.equal(stdout, '');
    const free = Number(/\d+$/.exec(stderr.trim())[0]);
    assert.ok(free > port, stderr);
    assert.equal(stderr.trim(), terminalText('portTaken', { port, free }));

    const notes = path.join(f.env.FLUJO_DATA_DIR, 'running');
    mkdirSync(notes, { recursive: true });
    writeFileSync(path.join(notes, 'run.json'), JSON.stringify({ owner: { pid: process.pid }, port: String(port) }));
    assert.equal((await start()).stdout.trim(), terminalText('alreadyRuns', { url: `http://localhost:${port}` }));
  });
}

test('the desktop app gets a free port when another program holds the usual one, and a clean stop', async (t) => {
  const other = createServer((socket) => socket.destroy());
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  t.after(() => other.close());
  const held = other.address().port;
  const { launcher, message, closed, output } = await startForDesktop(t)(held);
  assert.equal(message.type, 'flujo:starting');
  const { hostname, port } = new URL(message.url);
  assert.equal(hostname, 'localhost');
  assert.ok(Number(port) > held, message.url);
  assert.ok(output().includes(`-p ${port}`), output());
  launcher.send({ type: 'flujo:stop' });
  assert.deepEqual(await closed, [0, null]);
  assert.match(output(), /SERVER_TOLD to end/);
});

test('FLUJO stops cleanly when the desktop app is gone', async (t) => {
  const { launcher, closed, output } = await startForDesktop(t)(PORT);
  launcher.disconnect();
  assert.deepEqual(await closed, [0, null]);
  assert.match(output(), /SERVER_TOLD to end/);
});

const signalsReachTheLauncher = { skip: process.platform === 'win32' && 'Windows ends the launcher itself at once.' };

test('a tool that needs longer than ten seconds to close still saves its work, also when FLUJO is told twice to end', signalsReachTheLauncher, async (t) => {
  const f = fixture(t);
  const saved = path.join(f.root, 'saved');
  writeFileSync(path.join(f.app, 'node_modules/next/dist/bin/next.js'), `
    const slow = "process.on('SIGTERM', () => {}); process.stdin.resume().once('end', () => setTimeout(() => {"
      + "require('node:fs').writeFileSync(process.env.SAVED, ''); process.exit(); }, 11_000)); console.log('READY');";
    const tool = require('node:child_process').spawn(process.execPath, ['-e', slow], {
      stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, SAVED: ${JSON.stringify(saved)} } });
    process.on('SIGTERM', () => { tool.stdin.end(); console.log('CLOSING'); });
    tool.once('exit', () => process.exit());
    tool.stdout.once('data', () => console.log('STARTED'));
  `);
  const launcher = spawn(process.execPath, ['bin/flujo.mjs', '--no-open', '--port', PORT], {
    cwd: f.app, env: f.env, stdio: ['ignore', 'pipe', 'inherit'],
  });
  let output = '';
  launcher.stdout.on('data', (data) => { output += data; });
  while (!output.includes('STARTED')) await once(launcher.stdout, 'data');
  const ended = once(launcher, 'exit');
  launcher.kill('SIGTERM');
  while (!output.includes('CLOSING')) await once(launcher.stdout, 'data');
  launcher.kill('SIGTERM');
  await ended;
  assert.ok(existsSync(saved));
});

for (const entry of [`bin/flujo.mjs --no-open --port ${PORT}`, `scripts/launch-next.mjs start -p ${PORT}`]) {
  test(`${entry.split(' ')[0]} ends a server that does not react with the tools it started and their programs`, async (t) => {
    const f = fixture(t);
    const stop = path.join(f.app, 'bin/server-stop.mjs');
    const source = readFileSync(stop, 'utf8');
    const impatient = source.replace(/(STOP_GRACE_MS = )[\d_]+/, '$1500');
    assert.notEqual(impatient, source);
    writeFileSync(stop, impatient);
    writeFileSync(path.join(f.app, 'node_modules/next/dist/bin/next.js'), `
      const { spawn } = require('node:child_process');
      const deaf = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
      const twoPrograms = "const { spawn } = require('node:child_process'); console.log([1, 2].map(() => spawn(process.execPath, ['-e', "
        + JSON.stringify(deaf) + "], { detached: true, stdio: 'ignore', windowsHide: true }).pid).join(' '));";
      const tool = spawn(process.execPath, ['-e', twoPrograms + deaf], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      eval(deaf);
      tool.stdout.once('data', (programs) => console.log('STARTED ' + process.pid + ' ' + tool.pid + ' ' + programs));
    `);
    const launcher = spawn(process.execPath, entry.split(' '), {
      cwd: f.app, env: { ...f.env, FLUJO_KEPT: '1' }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'], windowsHide: true,
    });
    let output = '';
    launcher.stdout.on('data', (data) => { output += data; });
    while (!/STARTED .*\n/.test(output)) await once(launcher.stdout, 'data');
    const started = /STARTED (.*)/.exec(output)[1].trim().split(' ').map(Number);
    assert.equal(started.length, 4);
    const runs = (pid) => { try { return process.kill(pid, 0); } catch { return false; } };
    t.after(() => { for (const pid of started) if (runs(pid)) process.kill(pid, 'SIGKILL'); });
    const ended = once(launcher, 'exit');
    if (process.platform === 'win32') launcher.send({ type: 'flujo:stop' });
    else launcher.kill('SIGTERM');
    const [, signal] = await ended;
    if (process.platform !== 'win32') assert.equal(signal, 'SIGTERM');
    while (started.some(runs)) await delay(20);
  });
}

for (const entry of [`bin/flujo.mjs --no-open --port ${PORT}`, `scripts/launch-next.mjs start -p ${PORT}`]) {
  const name = entry.split(' ')[0];

  /** A FLUJO with a chat the disk does not take. `press` is Ctrl+C the way the keeper passes it on. */
  async function withUnsavedChat(t) {
    const f = fixture(t);
    writeFileSync(path.join(f.app, 'node_modules/next/dist/bin/next.js'), `
      const end = (how) => { console.log('SERVER_TOLD', how); process.exit(); };
      process.on('SIGTERM', () => end('to end'));
      process.on('message', ({ type }) => {
        if (type === 'flujo:stop') end('to end');
        if (type === 'flujo:saveNow') process.send({ type: 'flujo:notSaved' });
      });
      process.send({ type: 'flujo:notSaved', texts: Array(7).fill('Waiting: a chat.') }, () => console.log('LAUNCHER', process.env.FLUJO_LAUNCHER));
    `);
    const launcher = spawn(process.execPath, entry.split(' '), {
      cwd: f.app, env: { ...f.env, FLUJO_KEPT: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
    });
    const said = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr']) launcher[stream].on('data', (data) => { said[stream] += data; });
    const ended = once(launcher, 'close');
    while (!said.stdout.includes(`LAUNCHER ${launcher.pid}`)) await once(launcher.stdout, 'data');
    return {
      launcher, said, ended,
      press: () => { if (launcher.connected) launcher.send({ type: 'flujo:stop', signal: 'SIGINT' }, () => {}); },
      questions: () => said.stderr.match(/Waiting: a chat\. .+/g) ?? [],
    };
  }

  test(`${name} says once with Ctrl+C what is not saved yet, and ends FLUJO as soon as it is`, async (t) => {
    const { launcher, said, ended, press, questions } = await withUnsavedChat(t);
    press();
    press();
    while (!questions().length) await once(launcher.stderr, 'data');
    assert.equal(launcher.exitCode, null);
    launcher.send({ type: 'flujo:saveNow' });
    await ended;
    assert.match(said.stdout, /SERVER_TOLD to end/);
    const places = [terminalText('starting', { version: '1.2.3' }), terminalText('closing'), terminalText('closed')].map((text) => said.stdout.split('\n').indexOf(text));
    assert.ok(places[0] === 0 && places[1] > 0 && places[2] > places[1], said.stdout);
    assert.equal(questions().length, 1);
  });

  test(`${name} ends FLUJO with another Ctrl+C although something is not saved`, async (t) => {
    const { said, ended, press, questions } = await withUnsavedChat(t);
    const pressing = setInterval(press, 100);
    await ended;
    clearInterval(pressing);
    assert.match(said.stdout, /SERVER_TOLD to end/);
    assert.equal(questions().length, 1);
  });

  test(`${name} does not wait for a full disk when the computer shuts down`, async (t) => {
    const { launcher, said, ended, questions } = await withUnsavedChat(t);
    if (process.platform === 'win32') launcher.send({ type: 'flujo:stop' });
    else launcher.kill('SIGTERM');
    await ended;
    assert.match(said.stdout, /SERVER_TOLD to end/);
    assert.equal(questions().length, 0);
  });
}
