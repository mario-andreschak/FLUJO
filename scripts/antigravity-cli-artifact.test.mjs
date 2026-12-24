import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../bin/antigravity-runtime.cjs', import.meta.url), 'utf8');
const ACP_FLAGS = ['--gemini-dir', '--agent', '--process-per-session', '--disable-telemetry', '--log-file', '--login'];
const BINARY = 'C:\\Users\\Owner\\AppData\\Local\\agy\\bin\\agy.exe';

function runtime({ present = true, version = '1.5.22', versionAfterInstall, failInstall = false, flags = ACP_FLAGS, slowStarts = 0, env = {} } = {}) {
  let installed = present;
  let current = version;
  let slow = slowStarts;
  let replaced = 0;
  const calls = [];
  const execFile = () => {};
  execFile[promisify.custom] = async (file, args, options) => {
    calls.push({ file, args, options });
    if (file.endsWith('powershell.exe')) {
      if (failInstall) throw new Error('secret installer output');
      installed = true;
      if (versionAfterInstall) { current = versionAfterInstall; replaced++; }
    } else if (slow > 0) {
      slow--;
      throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
    }
    // agy prints its help to stderr and exits 0.
    return { stdout: args.includes('--version') ? current : '', stderr: args.includes('--help') ? flags.join(' ') : '' };
  };
  const fakeRequire = name => name === 'node:child_process' ? { execFile }
    : name === 'node:path' ? path.win32
      : name === 'node:os' ? { homedir: () => 'C:\\Users\\Owner' }
        : name === 'node:fs' ? { statSync: file => {
          if (!installed || file !== BINARY) throw new Error('ENOENT');
          return { isFile: () => true, ino: 1n, size: 42n, mtimeNs: BigInt(replaced), ctimeNs: 1n };
        } } : require(name);
  const nativeModule = { exports: {} };
  vm.runInNewContext(`(function(require,module,process){${source}\n})`)(fakeRequire, nativeModule, {
    platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\Owner\\AppData\\Local', PATH: '.;relative;C:\\Tools', SystemRoot: 'C:\\Windows', ...env },
  });
  return { native: nativeModule.exports, calls };
}

const antigravityWrapper = name => /antigravity|(?:^|[/@-])agy(?:$|[/-])/i.test(name);
const installs = calls => calls.filter(call => call.file.endsWith('powershell.exe'));

test('FLUJO starts the official CLI itself: no wrapper package, extra command or install hook', () => {
  const application = require('../package.json');
  assert.deepEqual(Object.keys({ ...application.dependencies, ...application.devDependencies }).filter(antigravityWrapper), []);
  assert.deepEqual(Object.keys(application.bin), ['flujo']);
  assert.equal(application.scripts.postinstall, undefined);
  assert.deepEqual(application.workspaces.filter(antigravityWrapper), []);
  assert.deepEqual(application.files.filter(antigravityWrapper), []);
  assert.deepEqual(readdirSync(new URL('../packages/', import.meta.url)).filter(antigravityWrapper), []);
  // The ACP client library is pinned exactly: its minor releases removed APIs.
  assert.equal(application.dependencies['@agentclientprotocol/sdk'], '2.12.0');
});

const { agyTestMode, checkedAgy, AGY_TEST_SKIP_REASON } = require('./agy-test-mode.cjs');
const PREFLIGHT_MODE = agyTestMode();
/** Set only for the pre-flight: agy never offers a browser sign-in and has no way out but loopback. */
const OFFLINE_AGY = { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0', HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };

/** Copy the checked agy where FLUJO's lookup finds it first, inside a folder of this run. */
async function useCheckedAgy(source, folder) {
  const home = { HOME: folder, USERPROFILE: folder, ...(process.platform === 'win32' ? { LOCALAPPDATA: folder } : {}) };
  const target = process.platform === 'win32' ? path.join(folder, 'agy', 'bin', 'agy.exe') : path.join(folder, '.local', 'bin', 'agy');
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target);
  await chmod(target, 0o755);
  return { env: home, target };
}

test('release pre-flight launches the installed official CLI with the required ACP flags',
  { timeout: 300000, skip: PREFLIGHT_MODE === 'skip' && AGY_TEST_SKIP_REASON }, async (t) => {
    const native = require('../bin/antigravity-runtime.cjs');
    let expected;
    if (PREFLIGHT_MODE === 'checked') {
      const folder = await mkdtemp(path.join(tmpdir(), 'flujo-agy-preflight-'));
      const saved = Object.fromEntries(['LOCALAPPDATA', 'HOME', 'USERPROFILE', ...Object.keys(OFFLINE_AGY)].map(key => [key, process.env[key]]));
      t.after(async () => {
        for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      });
      const checked = await useCheckedAgy(checkedAgy(folder), folder);
      Object.assign(process.env, checked.env, OFFLINE_AGY);
      expected = checked.target;
      assert.equal(native.findBinary(), expected, 'only the checked copy may run here');
    }
    // Google's installer runs only for its newest release, on a GitHub-hosted runner.
    const { binary: executable, version } = await native.resolveRuntime({ install: PREFLIGHT_MODE === 'newest' });
    if (expected) assert.equal(executable, expected);
    assert.ok(path.isAbsolute(executable));
    assert.match(path.basename(executable), /^agy(?:\.exe)?$/);
    assert.ok(native.supportedVersion(version));
    const inside = path.relative(fileURLToPath(new URL('../', import.meta.url)), executable);
    assert.ok(inside.startsWith('..') || path.isAbsolute(inside), 'FLUJO must start the installed official CLI, never a copy inside FLUJO');
  });

test('the real agy is a checked one; Google\'s newest runs only when named on a GitHub-hosted runner, never because CI is set', () => {
  const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
  assert.equal(agyTestMode({}), 'skip');
  assert.equal(agyTestMode({ CI: '1' }), 'skip');
  assert.equal(agyTestMode({ CI: 'true', GITHUB_ACTIONS: 'true' }), 'skip');
  assert.equal(agyTestMode({ GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' }), 'skip');
  assert.equal(agyTestMode(hosted), 'checked');
  assert.equal(agyTestMode({ FLUJO_TEST_AGY: '/checked/agy' }), 'checked');
  assert.equal(agyTestMode({ FLUJO_TEST_AGY: 'checked' }), 'checked');
  assert.equal(agyTestMode({ FLUJO_TEST_AGY: 'newest', ...hosted }), 'newest');
  assert.equal(agyTestMode({ FLUJO_TEST_AGY: 'newest', CI: 'true' }), 'skip');
  const copy = path.resolve('checked', 'agy');
  assert.equal(checkedAgy('unused', { FLUJO_TEST_AGY: copy }), copy);
  assert.throws(() => checkedAgy('unused', { FLUJO_TEST_AGY: 'agy' }), /absolute path of a checked agy/);
});

test('detects a newly installed Windows CLI without PATH refresh and checks its ACP flags', async () => {
  const { native, calls } = runtime();
  assert.deepEqual([...native.requiredAcpFlags], ACP_FLAGS);
  assert.deepEqual({ ...await native.resolveRuntime() }, { binary: BINARY, version: '1.5.22' });
  assert.equal(calls.length, 2);
  assert.deepEqual([...calls[0].args], ['--version']);
  assert.deepEqual([...calls[1].args], ['acp', '--help']);
  assert.ok(calls.every(call => call.options.windowsHide && call.options.env.AGY_CLI_DISABLE_AUTO_UPDATE === 'true'));
  assert.ok(!native.candidates().some(file => file.startsWith('relative') || file === 'agy.exe'));
  assert.equal(await native.resolveBinary(), BINARY);
  assert.equal(calls.length, 2, 'unchanged executable reuses compatibility result');
  native.forgetRuntime();
  await native.resolveBinary();
  assert.equal(calls.length, 4, 'a forgotten result is checked again');
});

test('the minimum is 1.5.22 within 1.x', () => {
  const { native } = runtime();
  assert.equal(native.minimumVersion, '1.5.22');
  for (const version of ['1.5.22', '1.5.26', '1.6.0', '1.10.1']) assert.ok(native.supportedVersion(version), version);
  for (const version of ['1.5.21', '1.4.8', '1.3.3', '2.0.0', '0.9.9', 'garbled']) assert.ok(!native.supportedVersion(version), version);
});

test('missing installations share one vendor install and concurrent callers resolve the official binary', async () => {
  const { native, calls } = runtime({ present: false });
  const paths = await Promise.all([native.resolveBinary(), native.resolveBinary()]);
  assert.equal(paths[0], paths[1]);
  assert.equal(installs(calls).length, 1);
  assert.ok(installs(calls)[0].args.at(-1).includes('https://antigravity.google/cli/install.ps1'));
});

test('an older 1.x gets one run of Google\'s installer and is used once it is new enough', async () => {
  const { native, calls } = runtime({ version: '1.4.8', versionAfterInstall: '1.5.26' });
  assert.deepEqual({ ...await native.resolveRuntime() }, { binary: BINARY, version: '1.5.26' });
  assert.equal(installs(calls).length, 1);
});

test('an older 1.x that stays old after the installer is refused, and the installer does not run again for it', async () => {
  const { native, calls } = runtime({ version: '1.4.8' });
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(native.resolveRuntime(),
      { code: 'AGY_OUTDATED', version: '1.4.8', message: /Antigravity CLI 1\.4\.8 is too old for FLUJO\. Run "agy update" to get 1\.5\.22 or newer/ });
  }
  assert.equal(installs(calls).length, 1);
});

test('an agy the person pinned is never updated by FLUJO: an older one is reported, a missing one is still installed', async () => {
  for (const pin of [{ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, { FLUJO_ANTIGRAVITY_AUTO_UPDATE: '0' }]) {
    const older = runtime({ version: '1.4.8', versionAfterInstall: '1.5.26', env: pin });
    await assert.rejects(older.native.resolveRuntime(), { code: 'AGY_OUTDATED', version: '1.4.8' });
    assert.equal(installs(older.calls).length, 0);
    const missing = runtime({ present: false, env: pin });
    assert.deepEqual({ ...await missing.native.resolveRuntime() }, { binary: BINARY, version: '1.5.22' });
    assert.equal(installs(missing.calls).length, 1);
  }
});

test('with install turned off, Google\'s installer never runs: a missing or older CLI is reported instead', async () => {
  const missing = runtime({ present: false });
  await assert.rejects(missing.native.resolveRuntime({ install: false }), { code: 'AGY_MISSING', message: /is not installed/ });
  const older = runtime({ version: '1.4.8', versionAfterInstall: '1.5.26' });
  await assert.rejects(older.native.resolveRuntime({ install: false }), { code: 'AGY_OUTDATED', version: '1.4.8' });
  assert.equal(installs(missing.calls).length + installs(older.calls).length, 0);
  assert.deepEqual({ ...await runtime().native.resolveRuntime({ install: false }) }, { binary: BINARY, version: '1.5.22' });
});

test('installer failures are sanitized and retryable; incompatible CLIs are never used', async () => {
  const { native, calls } = runtime({ present: false, failInstall: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(native.resolveBinary(), error => /Could not install/.test(error.message) && !error.message.includes('secret'));
  }
  assert.equal(calls.length, 2);
  await assert.rejects(runtime({ version: '2.0.0' }).native.resolveBinary(),
    { code: 'AGY_UNSUPPORTED_MAJOR', version: '2.0.0', message: /newer than this FLUJO version supports.*Update FLUJO/ });
  const garbled = runtime({ version: 'garbled output' });
  await assert.rejects(garbled.native.resolveBinary(), { code: 'AGY_OUTDATED', message: /^Update the official/ });
  assert.equal(installs(garbled.calls).length, 0, 'only a recognised older 1.x is updated');
  await assert.rejects(runtime({ flags: ACP_FLAGS.filter(flag => flag !== '--process-per-session') }).native.resolveBinary(),
    { code: 'AGY_INCOMPATIBLE', message: /required FLUJO integration/ });
  await assert.rejects(runtime({ present: false, failInstall: true }).native.resolveBinary(), { code: 'AGY_MISSING' });
});

test('a slow first start after an update gets one longer attempt instead of a repair message', async () => {
  const { native, calls } = runtime({ slowStarts: 1 });
  assert.equal(await native.resolveBinary(), BINARY);
  assert.deepEqual(calls.map(call => call.options.timeout), [15000, 60000, 15000]);
  await assert.rejects(runtime({ slowStarts: 2 }).native.resolveBinary(), { code: 'AGY_START_FAILED', message: /could not start/ });
});
