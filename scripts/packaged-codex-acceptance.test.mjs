import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { descendantsIn } from './codex-stand-in.mjs';
import { parseOptions, runCodexAcceptance } from './packaged-codex-acceptance.mjs';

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
