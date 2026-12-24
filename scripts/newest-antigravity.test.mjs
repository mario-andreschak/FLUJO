import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { checkedRelease, look, report, SYSTEMS, TITLE } from './newest-antigravity.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const passed = { success: true, testResults: [{ assertionResults: [{ status: 'passed', title: 'answers', failureMessages: [] }] }] };
const failed = { success: false, testResults: [{ assertionResults: [
  { status: 'passed', title: 'stops', failureMessages: [] },
  { status: 'failed', title: 'answers', failureMessages: ['\u001b[31mError: Antigravity 1.6.4 does not keep to the limits\u001b[39m\n    at somewhere'] },
] }] };
const neverRan = { success: false, testResults: [{ message: '\n  ● Test suite failed to run\n', assertionResults: [] }] };

/** GitHub with its open issues and the proofs of earlier checks. */
function github({ issues = [], proofs = [], newest = '1.6.4\n' } = {}) {
  const written = [];
  const run = (command, args) => {
    assert.equal(command, 'gh');
    const option = (name) => args[args.indexOf(name) + 1];
    if (args[1].endsWith('/releases/latest')) return newest;
    if (args[1].includes('/actions/artifacts?')) return JSON.stringify({ total_count: proofs.filter((name) => args[1].includes(`name=${name}&`)).length });
    if (args[1] === 'list') return JSON.stringify(issues);
    written.push([args[1], args[1] === 'create' || args[1] === 'edit' ? option('--body') : option(args[1] === 'close' ? '--comment' : '--body')]);
    if (args[1] === 'create') issues.push({ number: 7, title: option('--title'), body: option('--body') });
    if (args[1] === 'edit') issues[0].body = option('--body');
    if (args[1] === 'close') issues.length = 0;
    return '';
  };
  return { issues, written, look: (day) => look({ run, repository: REPOSITORY, now: () => Date.parse(`${day}T10:00:00Z`) }),
    report: (version, results) => report({ run, repository: REPOSITORY, version, checked: '1.6.3', results, runUrl: 'https://example.test/run/1', wait: async () => {} }) };
}
const on = (linux, windows) => Object.fromEntries(Object.entries({ 'ubuntu-24.04': linux, 'windows-latest': windows }).filter(([, results]) => results));

test('the newest version is checked once a day, and again at once when Google releases another one', async () => {
  const proofs = ['antigravity-1.6.4-checked-2026-12-24'];
  assert.deepEqual(await github({ proofs }).look('2026-12-24'), { version: '1.6.4', proof: proofs[0], due: false });
  assert.equal((await github({ proofs }).look('2026-12-25')).due, true);
  assert.equal((await github({ proofs, newest: '1.6.5\n' }).look('2026-12-24')).due, true);
  await assert.rejects(github({ newest: 'v2-beta`whoami`' }).look('2026-12-24'), /no Antigravity version/);
});

test('a version that fails opens one issue with the reason, comments only when something changed, and closes it when it works', async () => {
  const hub = github();
  assert.equal(await hub.report('1.6.4', on(failed, passed)), 'broken');
  const [issue] = hub.issues;
  assert.equal(issue.title, TITLE);
  assert.match(issue.body, /version 1\.6\.4, fails FLUJO's check/);
  assert.match(issue.body, /On ubuntu-24\.04:\n- answers: Error: Antigravity 1\.6\.4 does not keep to the limits\n/);
  assert.doesNotMatch(issue.body, /On windows-latest|\u001b|at somewhere/);
  await hub.report('1.6.4', on(failed, passed));
  await hub.report('1.6.5', on(neverRan, failed));
  assert.deepEqual(hub.written.map(([what]) => what), ['create', 'edit', 'edit', 'comment']);
  assert.match(hub.issues[0].body, /On ubuntu-24\.04:\n- ● Test suite failed to run/);
  assert.equal(await hub.report('1.6.6', on(passed, passed)), 'works');
  assert.deepEqual(hub.issues, []);
  assert.match(hub.written.at(-1)[1], /1\.6\.6, the newest version, works with FLUJO/);
});

test('a system without results neither closes the issue nor counts as checked', async () => {
  const hub = github({ issues: [{ number: 7, title: TITLE, body: '' }] });
  assert.equal(await hub.report('1.6.4', on(passed)), 'unknown');
  assert.equal(await hub.report('1.6.4', {}), 'unknown');
  assert.deepEqual(hub.written, []);
  assert.equal(await hub.report('1.6.4', on(failed)), 'broken');
});

test('raising the checked release records Google\'s own SHA-256 of every download', () => {
  const run = (_command, args) => {
    assert.equal(args[1], 'repos/google-antigravity/antigravity-cli/releases/tags/1.6.5');
    return JSON.stringify({ tag_name: '1.6.5', assets: [{ name: 'agy_cli_linux_x64.tar.gz', digest: 'sha256:abc' }] });
  };
  assert.deepEqual(checkedRelease({ run, version: '1.6.5' }), { version: '1.6.5', sha256: { 'agy_cli_linux_x64.tar.gz': 'abc' } });
});

test('the checked release names a download for every computer the tests run on', () => {
  const { version, sha256 } = JSON.parse(readFileSync(new URL('./agy-checked-release.json', import.meta.url), 'utf8'));
  assert.match(version, /^1\.\d+\.\d+$/);
  for (const name of ['linux_x64.tar.gz', 'linux_arm64.tar.gz', 'mac_x64.tar.gz', 'mac_arm64.tar.gz', 'windows_x64.zip', 'windows_arm64.zip']) assert.match(sha256[`agy_cli_${name}`], /^[0-9a-f]{64}$/, name);
});

test('the workflow tests Google\'s newest release on main, never on a pull request, and a failure turns no commit red', () => {
  const { on: starts, jobs } = YAML.parse(readFileSync(new URL('../.github/workflows/newest-antigravity.yml', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(starts), ['push', 'schedule', 'workflow_dispatch']);
  assert.deepEqual(starts.push.branches, ['main']);
  assert.match(jobs.look.if, /github\.ref == 'refs\/heads\/main'/);
  assert.deepEqual(jobs.check.strategy.matrix.os, SYSTEMS);
  assert.equal(jobs.check['continue-on-error'], true);
  assert.equal(jobs.check.steps.find((step) => step.env?.FLUJO_TEST_AGY).env.FLUJO_TEST_AGY, 'newest');
  assert.deepEqual(jobs.report.permissions, { contents: 'read', issues: 'write' });
});
