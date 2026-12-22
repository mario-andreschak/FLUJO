import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { descendantsIn, describeProcess, listProcesses, parseProcessListing, startAppServer } from './codex-stand-in.mjs';
import { expectProcessesGone, parseOptions, runCodexAcceptance } from './packaged-codex-acceptance.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('runs every Codex check against the Codex this checkout installs', { timeout: 180000 }, async () => {
  const report = await runCodexAcceptance({ appRoot: repo });
  assert.equal(report.result, 'passed', report.failure);
  assert.deepEqual(report.checks.map(entry => entry.result), ['passed', 'passed', 'passed', 'passed']);
  assert.equal(report.codex.cliVersion, report.codex.declared);
});

test('fails plainly when the installed app has no Codex where FLUJO looks', async () => {
  const report = await runCodexAcceptance({ appRoot: path.join(repo, 'docs') });
  assert.equal(report.result, 'failed');
  assert.match(report.failure, /package\.json|Cannot find|codex/i);
});

test('needs an absolute app root', () => {
  assert.throws(() => parseOptions([]), /--app-root DIR is required/);
  assert.throws(() => parseOptions(['--app-root', 'relative']), /absolute path/);
  assert.deepEqual(parseOptions(['--app-root', repo]), { appRoot: repo, report: undefined });
});

test('a process whose parent pid was reused by a later child is not counted as that child\'s', () => {
  const table = new Map([
    [100, { ppid: 1, started: 5_000 }],
    [200, { ppid: 100, started: 6_000 }],
    [640, { ppid: 200, started: 7_000 }],
    [736, { ppid: 640, started: 10 }],
    [900, { ppid: 640, started: 7_500 }],
  ]);
  assert.deepEqual([...descendantsIn(table, 100)].sort((a, b) => a - b), [200, 640, 900]);
});

test('walks every child when start times are unknown', () => {
  const table = new Map([[200, { ppid: 100, started: 0 }], [300, { ppid: 200, started: 0 }]]);
  assert.deepEqual([...descendantsIn(table, 100)], [200, 300]);
});

test('a leftover is reported with its state, parent and command line, an exited one (Z) included', () => {
  const posix = parseProcessListing([
    '    1     0 Ss   /sbin/init',
    ' 5665     1 S    /usr/bin/git -c safe.bareRepository=explicit ls-remote https://github.com/openai/plugins.git HEAD',
    ' 5667  5665 Z    [git] <defunct>',
  ].join('\n'), 'linux');
  assert.deepEqual(posix.get(5667), { ppid: 5665, started: 0, state: 'Z', command: '[git] <defunct>' });
  assert.equal(describeProcess(5665, posix.get(5665)),
    '5665 (state S, parent 1) /usr/bin/git -c safe.bareRepository=explicit ls-remote https://github.com/openai/plugins.git HEAD');
  const windows = parseProcessListing([
    '4\t0\t0\tSystem\t',
    '8120\t3412\t13410000000000\tgit.exe\t"C:\\Program Files\\Git\\cmd\\git.exe" ls-remote https://github.com/openai/plugins.git HEAD',
  ].join('\r\n'), 'win32');
  assert.equal(describeProcess(4, windows.get(4)), '4 (parent 0) System');
  assert.deepEqual(windows.get(8120), { ppid: 3412, started: 13410000000000, state: '',
    command: '"C:\\Program Files\\Git\\cmd\\git.exe" ls-remote https://github.com/openai/plugins.git HEAD' });
});

// The check's own client only stops Codex, so whatever Codex leaves is seen,
// also a helper in Codex's own process group that FLUJO's stop would end.
test('a helper Codex leaves running fails the check by name, and is ended', async () => {
  const fakeCodex = `
    const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'LEFT_BY_CODEX'],
      { stdio: 'ignore', detached: process.platform === 'win32' });
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      process.stdout.write(JSON.stringify({ id: JSON.parse(line).id, result: { helperPid: helper.pid } }) + '\\n');
    });
    process.stdin.on('end', () => process.exit(0));`;
  const server = startAppServer({ executable: process.execPath, args: ['-e', fakeCodex], env: process.env, cwd: repo });
  const { helperPid } = await server.request('initialize', {});
  const table = await listProcesses();
  const started = new Map([server.child.pid, helperPid].map(pid => [pid, table.get(pid)]));
  await server.stop();
  await assert.rejects(expectProcessesGone(started, { timeoutMs: 1000 }), error => {
    assert.match(error.message, new RegExp(`still running: ${helperPid} \\(.*parent \\d+\\) .*LEFT_BY_CODEX\\.$`));
    return true;
  });
  await expectProcessesGone(started);
});
