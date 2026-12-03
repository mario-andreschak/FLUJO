import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../bin/antigravity-runtime.cjs', import.meta.url), 'utf8');
function runtime({ present = true, version = '1.4.2', failInstall = false, help = true, slowStarts = 0 } = {}) {
  let installed = present;
  let slow = slowStarts;
  const calls = [];
  const execFile = () => {};
  execFile[promisify.custom] = async (file, args, options) => {
    calls.push({ file, args, options });
    if (file.endsWith('powershell.exe')) {
      if (failInstall) throw new Error('secret installer output');
      installed = true;
    } else if (slow > 0) {
      slow--;
      throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
    }
    return { stdout: args.includes('--version') ? version : '', stderr: help ? '--input-format --output-format --agent --disable-slash-commands --print-timeout' : '' };
  };
  const fakeRequire = name => name === 'node:child_process' ? { execFile }
    : name === 'node:path' ? path.win32
      : name === 'node:os' ? { homedir: () => 'C:\\Users\\Owner' }
        : name === 'node:fs' ? { statSync: file => {
          if (!installed || file !== 'C:\\Users\\Owner\\AppData\\Local\\agy\\bin\\agy.exe') throw new Error('ENOENT');
          return { isFile: () => true, ino: 1n, size: 42n, mtimeNs: 1n, ctimeNs: 1n };
        } } : require(name);
  const nativeModule = { exports: {} };
  vm.runInNewContext(`(function(require,module,process){${source}\n})`)(fakeRequire, nativeModule, {
    platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\Owner\\AppData\\Local', PATH: '.;relative;C:\\Tools', SystemRoot: 'C:\\Windows' },
  });
  return { native: nativeModule.exports, calls };
}

const antigravityWrapper = name => /antigravity|(?:^|[/@-])agy(?:$|[/-])/i.test(name);

test('FLUJO starts the official CLI itself: no wrapper package, extra command or install hook', () => {
  const application = require('../package.json');
  assert.deepEqual(Object.keys({ ...application.dependencies, ...application.devDependencies }).filter(antigravityWrapper), []);
  assert.deepEqual(Object.keys(application.bin), ['flujo']);
  assert.equal(application.scripts.postinstall, undefined);
  assert.deepEqual(application.workspaces.filter(antigravityWrapper), []);
  assert.deepEqual(application.files.filter(antigravityWrapper), []);
  assert.deepEqual(readdirSync(new URL('../packages/', import.meta.url)).filter(antigravityWrapper), []);
});

test('release pre-flight launches the installed official CLI with the required protocol', { timeout: 300000 }, async () => {
  const native = require('../bin/antigravity-runtime.cjs');
  const executable = await native.resolveBinary();
  assert.ok(path.isAbsolute(executable));
  assert.match(path.basename(executable), /^agy(?:\.exe)?$/);
  const inside = path.relative(fileURLToPath(new URL('../', import.meta.url)), executable);
  assert.ok(inside.startsWith('..') || path.isAbsolute(inside), 'FLUJO must start the installed official CLI, never a copy inside FLUJO');
});

test('detects a newly installed Windows CLI without PATH refresh and checks its protocol flags', async () => {
  const { native, calls } = runtime();
  assert.equal(await native.resolveBinary(), 'C:\\Users\\Owner\\AppData\\Local\\agy\\bin\\agy.exe');
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.includes('--disable-slash-commands'));
  assert.ok(calls.every(call => call.options.windowsHide));
  assert.ok(!native.candidates().some(file => file.startsWith('relative') || file === 'agy.exe'));
  await native.resolveBinary();
  assert.equal(calls.length, 2, 'unchanged executable reuses compatibility result');
});

test('missing installations share one vendor install and concurrent callers resolve the official binary', async () => {
  const { native, calls } = runtime({ present: false });
  const paths = await Promise.all([native.resolveBinary(), native.resolveBinary()]);
  assert.equal(paths[0], paths[1]);
  const installs = calls.filter(call => call.file.endsWith('powershell.exe'));
  assert.equal(installs.length, 1);
  assert.ok(installs[0].args.at(-1).includes('https://antigravity.google/cli/install.ps1'));
});

test('installer failures are sanitized and retryable; incompatible CLIs are never used', async () => {
  const { native, calls } = runtime({ present: false, failInstall: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(native.resolveBinary(), error => /Could not install/.test(error.message) && !error.message.includes('secret'));
  }
  assert.equal(calls.length, 2);
  await assert.rejects(runtime({ version: '1.2.13' }).native.resolveBinary(),
    { code: 'AGY_OUTDATED', version: '1.2.13', message: /Antigravity CLI 1\.2\.13 is too old for FLUJO\. Run "agy update"/ });
  await assert.rejects(runtime({ version: '2.0.0' }).native.resolveBinary(),
    { code: 'AGY_UNSUPPORTED_MAJOR', version: '2.0.0', message: /newer than this FLUJO version supports.*Update FLUJO/ });
  await assert.rejects(runtime({ version: 'garbled output' }).native.resolveBinary(), { code: 'AGY_OUTDATED', message: /^Update the official/ });
  await assert.rejects(runtime({ help: false }).native.resolveBinary(), { code: 'AGY_INCOMPATIBLE', message: /required FLUJO integration/ });
  await assert.rejects(runtime({ present: false, failInstall: true }).native.resolveBinary(), { code: 'AGY_MISSING' });
});

test('a slow first start after an update gets one longer attempt instead of a repair message', async () => {
  const { native, calls } = runtime({ slowStarts: 1 });
  assert.equal(await native.resolveBinary(), 'C:\\Users\\Owner\\AppData\\Local\\agy\\bin\\agy.exe');
  assert.deepEqual(calls.map(call => call.options.timeout), [15000, 60000, 15000]);
  await assert.rejects(runtime({ slowStarts: 2 }).native.resolveBinary(), { code: 'AGY_START_FAILED', message: /could not start/ });
});
