import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseReleaseArguments } from './release-arguments.mjs';
import { readReleaseState, writeReleaseState } from './release-state.mjs';

const entrypoint = fileURLToPath(new URL('./release.mjs', import.meta.url));
const stubs = new URL('./fixtures/release-command-stubs.mjs', import.meta.url).href;

function runRelease(t, args, overrides = {}, files = {}) {
  const tempRoot = path.resolve(tmpdir());
  const directory = mkdtempSync(path.join(tempRoot, 'flujo-release-test-'));
  t.after(() => {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), tempRoot);
    assert.ok(path.basename(resolved).startsWith('flujo-release-test-'));
    rmSync(resolved, { recursive: true, force: true });
  });
  const commandLog = path.join(directory, 'commands.jsonl');
  writeFileSync(commandLog, '');
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ version: '0.0.1' }));
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(directory, name), content);
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(path|systemroot|windir|comspec|pathext|systemdrive)$/i.test(name)) env[name] = value;
  }
  const result = spawnSync(process.execPath, ['--import', stubs, entrypoint, ...args], {
    cwd: directory,
    env: { ...env, ...overrides, RELEASE_TEST_COMMAND_LOG: commandLog },
    encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  const commands = readFileSync(commandLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { ...result, commands, exists: (name) => readdirSync(directory).includes(name) };
}

const attemptedPublish = (command) => /^(npm (version|publish)|npx --yes npm@11\.21\.0 version|git push|npm run dockerbuild|gh workflow run)/.test(command);
const BUMP = 'npx --yes npm@11.21.0 version patch --no-git-tag-version';
/** Main's version 0.0.1 is tagged, so a release cuts the next version. */
const RELEASED = { RELEASE_TEST_TAG: 'a'.repeat(40) };

function stateFixture(t) {
  const parent = path.resolve(tmpdir());
  const directory = mkdtempSync(path.join(parent, 'flujo-release-state-'));
  t.after(() => {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), parent);
    assert.ok(path.basename(resolved).startsWith('flujo-release-state-'));
    rmSync(resolved, { recursive: true, force: true });
  });
  return { directory, filename: path.join(directory, 'pending.json') };
}

test('pending release records read absence directly and reject malformed content without exposing it', t => {
  const { filename } = stateFixture(t);
  assert.equal(readReleaseState(filename), null);
  writeFileSync(filename, 'private malformed content');
  assert.throws(() => readReleaseState(filename), { message: 'The pending release record is invalid; resolve it before continuing.' });
  writeFileSync(filename, 'null');
  assert.throws(() => readReleaseState(filename), /pending release record is invalid/);
});

test('first release record cannot overwrite one created after the absence read', t => {
  const { directory, filename } = stateFixture(t);
  assert.equal(readReleaseState(filename), null);
  const previous = { sha: 'a'.repeat(40), version: '1.2.3' };
  writeReleaseState(filename, previous, { createOnly: true });
  assert.throws(() => writeReleaseState(filename, { sha: 'b'.repeat(40), version: '1.2.4' }, { createOnly: true }), { code: 'EEXIST' });
  assert.deepEqual(readReleaseState(filename), previous);
  assert.deepEqual(readdirSync(directory), ['pending.json']);
});

test('atomic release updates preserve a linked target instead of truncating its contents', t => {
  const { directory, filename } = stateFixture(t);
  const victim = path.join(directory, 'other-record.json');
  const original = { version: 'keep-me' };
  writeFileSync(victim, JSON.stringify(original));
  linkSync(victim, filename);
  const replacement = { sha: 'a'.repeat(40), version: '1.2.3', runId: 123 };
  writeReleaseState(filename, replacement);
  assert.deepEqual(readReleaseState(filename), replacement);
  assert.deepEqual(JSON.parse(readFileSync(victim, 'utf8')), original);
  assert.deepEqual(readdirSync(directory).sort(), ['other-record.json', 'pending.json']);
});

test('failed release record replacement leaves the destination and cleans its owned temporary directory', t => {
  const { directory, filename } = stateFixture(t);
  mkdirSync(filename);
  assert.throws(() => writeReleaseState(filename, { version: '1.2.3' }));
  assert.deepEqual(readdirSync(directory), ['pending.json']);
});

for (const setting of ['true', 'TRUE', '1']) {
  test(`npm environment dry-run ${setting} cannot version, push, or publish`, (t) => {
    const result = runRelease(t, [], { npm_config_dry_run: setting });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Dry run passed/);
    const buildIndex = result.commands.indexOf('npm run build');
    assert.ok(buildIndex >= 0);
    assert.ok(result.commands.indexOf('npm run validate:mcp-release') > buildIndex);
    assert.ok(!result.commands.some(attemptedPublish));
    assert.ok(!result.commands.some((command) => /^(npm whoami|npm view .* maintainers|gh auth|git fetch)/.test(command)));
  });
}

test('explicit dry-run remains safe when npm environment is false', (t) => {
  const result = runRelease(t, ['patch', '--dry-run'], { npm_config_dry_run: 'false' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Would version 'patch'/);
  assert.ok(!result.commands.some(attemptedPublish));
});

test('dry-run stops on an app build failure without validating stale artifacts', (t) => {
  const result = runRelease(t, ['--dry-run'], { RELEASE_TEST_FAIL_BUILD: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Synthetic app build failed/);
  assert.ok(!result.commands.includes('npm run validate:mcp-release'));
  assert.ok(!result.commands.some(attemptedPublish));
});

for (const args of [['--dryrun'], ['--unknown'], ['--dry-run=true'], ['patch', 'minor'], ['patch', '1.2.3'], ['nope']]) {
  test(`invalid arguments ${args.join(' ')} invoke no commands`, (t) => {
    const result = runRelease(t, args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unknown option|Specify only one|Unknown bump/);
    assert.deepEqual(result.commands, []);
  });
}

for (const argument of ['--help', '-h']) {
  test(`${argument} invokes no commands`, (t) => {
    const result = runRelease(t, [argument]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage:/);
    assert.deepEqual(result.commands, []);
  });
}

test('invalid npm dry-run setting fails before any command', (t) => {
  const result = runRelease(t, [], { npm_config_dry_run: 'tru' });
  assert.equal(result.status, 1);
  assert.deepEqual(result.commands, []);
  assert.match(result.stderr, /Invalid npm_config_dry_run setting/);
});

test('an intentional release reaches the intercepted version boundary without running it, bumping with npm 11', (t) => {
  const result = runRelease(t, ['patch'], { npm_config_dry_run: 'false', ...RELEASED });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unexpected release command blocked by test: npx --yes npm@11\.21\.0 version patch/);
  assert.ok(result.commands.includes('npm run build:mcp'));
  assert.ok(!result.commands.includes('npm run build'));
  assert.ok(!result.commands.includes('npm run validate:mcp-release'));
  assert.deepEqual(result.commands.filter(attemptedPublish), [BUMP]);
  assert.ok(!result.commands.some((command) => /^npm (whoami|view .* maintainers)/.test(command)));
});

test('no version is raised before main is proven: the missing full check is started, a red main is named (docs/npm-release.md)', (t) => {
  const missing = runRelease(t, ['patch'], { ...RELEASED, RELEASE_TEST_FULL_CHECK: 'running' });
  assert.equal(missing.status, 4, missing.stderr);
  assert.match(missing.stdout, /No full check has passed on main in the last day, so nothing is released yet[\s\S]*gh workflow run release-cadence\.yml .* -f bump=patch/);
  const red = runRelease(t, ['patch'], { ...RELEASED, RELEASE_TEST_FULL_CHECK: 'failure' });
  assert.equal(red.status, 5, red.stderr);
  assert.match(red.stdout, /Main is red, so nothing is released\. The full check at aaaaaaaa failed/);
  for (const result of [missing, red]) {
    assert.ok(!result.commands.some(attemptedPublish));
    assert.ok(!result.commands.includes('npm run build:mcp'));
  }
});

test('--unproven lets a person cut an urgent fix from a red main, and only that', (t) => {
  const result = runRelease(t, ['patch', '--unproven'], { ...RELEASED, RELEASE_TEST_FULL_CHECK: 'failure' });
  assert.match(result.stdout, /Releasing without a proven main \(--unproven\)\. Nobody has walked the journeys through the app or installed the packages on Windows and Mac machines.* Publishing still requires main's own check/);
  assert.deepEqual(result.commands.filter(attemptedPublish), [BUMP]);
  assert.throws(() => parseReleaseArguments(['--unproven', '--dry-run'], {}), /only applies to a version that has no release run yet/);
  assert.throws(() => parseReleaseArguments(['--resume', '123', '--unproven'], {}), /only applies to a version that has no release run yet/);
});

test('a version already on main is started only from a proven commit too, and --unproven is handed to the release run', (t) => {
  const waiting = runRelease(t, ['patch'], { RELEASE_TEST_FULL_CHECK: 'running' });
  assert.equal(waiting.status, 4, waiting.stderr);
  assert.match(waiting.stdout, /Version 0\.0\.1 is on main already; the release supervisor starts its release once a full check has passed/);
  const red = runRelease(t, ['patch'], { RELEASE_TEST_FULL_CHECK: 'failure' });
  assert.equal(red.status, 5, red.stderr);
  for (const result of [waiting, red]) assert.ok(!result.commands.some(attemptedPublish));
  const urgent = runRelease(t, ['patch', '--unproven'], { RELEASE_TEST_FULL_CHECK: 'failure' });
  assert.deepEqual(urgent.commands.filter(attemptedPublish), [
    `gh workflow run publish-npm.yml --repo mario-andreschak/FLUJO --ref main -f expected_sha=${'a'.repeat(40)} -f version=0.0.1 -f unproven=true`,
  ]);
});

for (const side of ['RELEASE_TEST_FETCH_ORIGIN', 'RELEASE_TEST_PUSH_ORIGIN']) {
  test(`unofficial ${side} stops release before authentication, fetch, build or publication`, (t) => {
    const result = runRelease(t, ['patch'], { [side]: 'https://github.com/other/FLUJO.git' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /official FLUJO repository/);
    assert.ok(!result.commands.some((command) => /^(npm |git fetch|git push|gh )/.test(command)));
  });
}

test('default and explicit releases retain version selection', () => {
  assert.deepEqual(parseReleaseArguments([], {}), { bump: 'minor', dryRun: false, help: false, resume: null, unproven: false, watch: false });
  for (const bump of ['patch', 'minor', 'major', '1.2.3']) assert.equal(parseReleaseArguments([bump], {}).bump, bump);
  for (const setting of ['', 'false', 'FALSE', '0']) {
    assert.equal(parseReleaseArguments([], { npm_config_dry_run: setting }).dryRun, false);
  }
  assert.equal(parseReleaseArguments([], { NPM_CONFIG_DRY_RUN: 'true' }).dryRun, true);
});

test('resume selects the original workflow run without selecting a new version', () => {
  assert.deepEqual(parseReleaseArguments(['--resume', '123456'], {}), {
    bump: 'minor', dryRun: false, help: false, resume: '123456', unproven: false, watch: false,
  });
});

test('--watch only asks to show progress, for a new release or a resumed one (#1662)', () => {
  assert.equal(parseReleaseArguments(['patch', '--watch'], {}).watch, true);
  assert.equal(parseReleaseArguments(['--resume', '123', '--watch'], {}).watch, true);
  assert.throws(() => parseReleaseArguments(['--watch', '--dry-run'], {}), /nothing to show in a dry run/);
});

for (const args of [
  ['--resume'],
  ['--resume', '0'],
  ['--resume', '-1'],
  ['--resume', 'NaN'],
  ['--resume', '1.5'],
  ['--resume', '123', '--resume', '456'],
  ['patch', '--resume', '123'],
  ['--resume', '123', '3.40.1'],
  ['--resume', '123', '--dry-run'],
]) {
  test(`invalid resume arguments ${args.join(' ')} invoke no commands`, (t) => {
    assert.throws(() => parseReleaseArguments(args, {}));
    const result = runRelease(t, args);
    assert.equal(result.status, 1);
    assert.deepEqual(result.commands, []);
  });
}

test('npm environment dry-run cannot be combined with a resume request', () => {
  assert.throws(() => parseReleaseArguments(['--resume', '123'], { npm_config_dry_run: 'true' }));
});

test('resume of a run from a fork cannot rerun jobs, version, push or publish', (t) => {
  const result = runRelease(t, ['--resume', '123'], { RELEASE_TEST_RUN_REPOSITORY: 'fork/FLUJO' });
  assert.equal(result.status, 1);
  assert.ok(!result.commands.some((command) => command.startsWith('gh run rerun')));
  assert.ok(!result.commands.some(attemptedPublish));
});

for (const [label, overrides] of [
  ['another checkout', { RELEASE_TEST_LOCAL_HEAD: 'b'.repeat(40) }],
  ['another local version', { RELEASE_TEST_RUN_VERSION: '0.0.2' }],
  ['main that moved on', { RELEASE_TEST_MAIN_HEAD: 'b'.repeat(40) }],
]) {
  test(`resume from ${label} reruns the failed jobs, since main still contains the release (#1662)`, (t) => {
    const result = runRelease(t, ['--resume', '123'], overrides);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.commands.filter((command) => command.startsWith('gh run rerun')), ['gh run rerun 123 --repo mario-andreschak/FLUJO --failed']);
    assert.ok(!result.commands.some(attemptedPublish));
  });
}

test('failed release resume reruns only failed jobs of the original run and hands it to GitHub', (t) => {
  const result = runRelease(t, ['--resume', '123']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Rerunning the failed jobs of release run 123 for 0\.0\.1[\s\S]*the release supervisor reruns failures[\s\S]*You can close this window/);
  assert.deepEqual(result.commands.filter((command) => command.startsWith('gh run rerun')), [
    'gh run rerun 123 --repo mario-andreschak/FLUJO --failed',
  ]);
  assert.ok(!result.commands.some(attemptedPublish));
});

test('a release that failed after its tag resumes even when main has moved on (#1600)', (t) => {
  const result = runRelease(t, ['--resume', '123'], { RELEASE_TEST_TAG: 'a'.repeat(40), RELEASE_TEST_MAIN_HEAD: 'b'.repeat(40) });
  assert.deepEqual(result.commands.filter((command) => command.startsWith('gh run rerun')), ['gh run rerun 123 --repo mario-andreschak/FLUJO --failed']);
  assert.doesNotMatch(result.stderr, /moved away/);
  assert.ok(!result.commands.some(attemptedPublish));
});

test('a release that failed before any of it reached npm still resumes once main has moved on (#1662)', (t) => {
  const result = runRelease(t, ['--resume', '123'], { RELEASE_TEST_MAIN_HEAD: 'b'.repeat(40) });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.commands.some((command) => command.startsWith('gh run rerun')));
  assert.ok(!result.commands.some((command) => command.startsWith('npm view')), 'whether npm holds it no longer matters');
});

test('a release npm holds but that has no tag yet resumes after main moved on, unless main was rewritten (#1619)', (t) => {
  const published = { RELEASE_TEST_MAIN_HEAD: 'b'.repeat(40), RELEASE_TEST_NPM: 'flujo-ai', RELEASE_TEST_LOCAL_HEAD: 'b'.repeat(40) };
  const result = runRelease(t, ['--resume', '123'], published);
  assert.deepEqual(result.commands.filter((command) => command.startsWith('gh run rerun')), ['gh run rerun 123 --repo mario-andreschak/FLUJO --failed']);
  assert.ok(!result.commands.some(attemptedPublish));
  assert.equal(result.status, 0, result.stderr);

  const rewritten = runRelease(t, ['--resume', '123'], { ...published, RELEASE_TEST_COMPARE: 'diverged' });
  assert.equal(rewritten.status, 1);
  assert.match(rewritten.stderr, /Main no longer contains aaaaaaaa \(compare status diverged\)/);
  assert.ok(!rewritten.commands.some((command) => command.startsWith('gh run rerun')));
});

test('an already successful release can be confirmed without rerunning or changing versions', (t) => {
  const result = runRelease(t, ['--resume', '123'], { RELEASE_TEST_RUN_CONCLUSION: 'success' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Released FLUJO 0\.0\.1/);
  assert.ok(!result.commands.some((command) => command.startsWith('gh run rerun')));
  assert.ok(!result.commands.some(attemptedPublish));
});

test('the next version is not cut while the current version has an unfinished run, and the waiting commits are named (#1662)', (t) => {
  const running = [{ id: 900, head_sha: 'b'.repeat(40), display_title: `Release FLUJO 0.0.1 at ${'b'.repeat(40)}`, status: 'in_progress', conclusion: null, run_attempt: 1 }];
  const result = runRelease(t, ['patch'], { RELEASE_TEST_RUNS: JSON.stringify(running), RELEASE_TEST_AHEAD: '4' });
  assert.equal(result.status, 3, 'a deferred release is not a success');
  assert.match(result.stdout, /No new version was cut\. Release 0\.0\.1 is still running: it releases bbbbbbbb in run 900 .*4 newer commits are on main and not in it\. Run npm run release again after 0\.0\.1 finishes/);
  assert.ok(!result.commands.some(attemptedPublish));
  assert.ok(!result.commands.includes('npm run build:mcp'));
});

test('a version on main with no release run is started at main\'s head without a bump, and left to the supervisor if that fails (#1662)', (t) => {
  const result = runRelease(t, ['patch']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.commands.filter(attemptedPublish), [
    `gh workflow run publish-npm.yml --repo mario-andreschak/FLUJO --ref main -f expected_sha=${'a'.repeat(40)} -f version=0.0.1`,
  ]);
  assert.match(result.stdout, /no release run was started for it; starting one now/);
  assert.match(result.stdout, /could not start its release run[\s\S]*The release supervisor starts it on GitHub/);
});

test('a checkout that is only behind main fast-forwards; one with its own commits stops (#1662)', (t) => {
  const behind = runRelease(t, ['patch'], { ...RELEASED, RELEASE_TEST_ORIGIN_MAIN: 'b'.repeat(40), RELEASE_TEST_BEHIND: '1' });
  assert.ok(behind.commands.includes('git merge --ff-only origin/main'));
  assert.ok(behind.commands.includes(BUMP));
  const ahead = runRelease(t, ['patch'], { ...RELEASED, RELEASE_TEST_ORIGIN_MAIN: 'b'.repeat(40) });
  assert.equal(ahead.status, 1);
  assert.match(ahead.stderr, /has commits that origin\/main does not/);
  assert.ok(!ahead.commands.some(attemptedPublish));
});

test('a pending record of a version another release command finished is dropped, and the release goes on (#1662)', (t) => {
  const record = JSON.stringify({ sha: 'a'.repeat(40), version: '0.0.2' });
  const result = runRelease(t, ['patch'], RELEASED, { 'flujo-release.json': record });
  assert.match(result.stdout, /Dropping the pending release of 0\.0\.2: v0\.0\.2 is already tagged at aaaaaaaa/);
  assert.ok(result.commands.includes('git reset --hard origin/main'));
  assert.equal(result.exists('flujo-release.json'), false);
  assert.ok(result.commands.includes(BUMP));
});
