import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { FORMAL_DIR, TLA_TOOLS, classifyExit, javaCommand, javaMajorVersion, parseExpectation, releasedUnchanged, run, UNLESS_RELEASED } from './check-formal.mjs';

test('reads the expectation from the first line only', () => {
  assert.equal(parseExpectation('\\* expect: ok\nCONSTANTS'), 'ok');
  assert.equal(parseExpectation('\\* expect: violation\r\nCONSTANTS'), 'violation');
  assert.equal(parseExpectation('CONSTANTS\n\\* expect: ok'), undefined);
  assert.equal(parseExpectation('\\* expect: maybe'), undefined);
});

test('maps TLC exit codes to outcomes', () => {
  assert.equal(classifyExit(0), 'ok');
  for (const code of [11, 12, 13, 14]) assert.equal(classifyExit(code), 'violation');
  for (const code of [1, 10, 150, 255, null]) assert.equal(classifyExit(code), 'error');
});

test('reads both old and new Java version strings', () => {
  assert.equal(javaMajorVersion('java version "1.8.0_151"'), 8);
  assert.equal(javaMajorVersion('openjdk version "17.0.12" 2024-07-16'), 17);
  assert.equal(javaMajorVersion('openjdk version "26" 2026-03-17'), 26);
  assert.equal(javaMajorVersion('command not found'), undefined);
});

test('prefers JAVA_HOME over PATH', () => {
  assert.equal(javaCommand({}), 'java');
  assert.match(javaCommand({ JAVA_HOME: path.join('opt', 'jdk') }), /opt[\\/]jdk[\\/]bin[\\/]java(?:\.exe)?$/);
});

test('pins the official TLA+ tools release by version and digest', () => {
  assert.match(TLA_TOOLS.url, /^https:\/\/github\.com\/tlaplus\/tlaplus\/releases\/download\/v\d+\.\d+\.\d+\/tla2tools\.jar$/);
  assert.ok(TLA_TOOLS.url.includes(`/${TLA_TOOLS.version}/`));
  assert.match(TLA_TOOLS.sha256, /^[0-9a-f]{64}$/);
});

test('every model configuration states what TLC must find, and the model keeps both kinds', async () => {
  const configs = (await readdir(FORMAL_DIR)).filter((name) => name.endsWith('.cfg'));
  const expectations = await Promise.all(configs.map(async (name) => parseExpectation(await readFile(path.join(FORMAL_DIR, name), 'utf8'))));
  assert.ok(expectations.every(Boolean), 'start every .cfg with "\\* expect: ok" or "\\* expect: violation"');
  assert.ok(expectations.includes('ok') && expectations.includes('violation'));
});

/**
 * A repository at GitHub with version 1.2.3 released, and a clone of the commit `change` adds: the shallow checkout CI
 * makes, or with other `clone` options a person's own clone.
 */
function checkout(t, change, { tagged = true, clone = ['--depth=2', '--no-tags'] } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'flujo-formal-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const origin = path.join(directory, 'origin');
  const git = (cwd) => (args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@test.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (files) => { for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(origin, file)), { recursive: true }); writeFileSync(path.join(origin, file), text); } };
  const commit = (files, message) => { write(files); git(origin)(['add', '-A']); git(origin)(['commit', '-q', '-m', message]); };
  mkdirSync(origin);
  git(origin)(['init', '-q', '-b', 'main']);
  commit({ 'package.json': '{"version":"1.2.2"}' }, 'before the release');
  commit({ 'package.json': '{"version":"1.2.3"}', 'docs/formal/Model.tla': 'one', 'scripts/check-formal.mjs': 'one', 'src/a.ts': 'one' }, 'Bump version to 1.2.3');
  if (tagged) git(origin)(['tag', 'v1.2.3']);
  commit({ 'src/a.ts': 'two' }, 'work since the release');
  commit(change, 'the commit under test');
  git(directory)(['clone', '-q', ...clone, `file://${origin.replaceAll('\\', '/')}`, 'ci']);
  return git(path.join(directory, 'ci'));
}

test('models unchanged since the last release are not checked again, also on the commit that names the next version', (t) => {
  assert.equal(releasedUnchanged({ git: checkout(t, { 'src/a.ts': 'three' }), log: () => {} }), 'v1.2.3');
  assert.equal(releasedUnchanged({ git: checkout(t, { 'docs/formal/README.md': 'explained better' }), log: () => {} }), 'v1.2.3', 'no model reads its documentation');
  assert.equal(releasedUnchanged({ git: checkout(t, { 'package.json': '{"version":"1.2.4"}' }), log: () => {} }), 'v1.2.3');
});

test("a person's full clone keeps its whole history, whether it has the tag or not", (t) => {
  for (const clone of [[], ['--no-tags']]) {
    const git = checkout(t, { 'src/a.ts': 'three' }, { clone });
    const history = () => [git(['rev-list', '--count', 'HEAD']).trim(), git(['rev-parse', '--is-shallow-repository']).trim()];
    assert.equal(releasedUnchanged({ git, log: () => {} }), 'v1.2.3');
    assert.deepEqual(history(), ['4', 'false'], `cloned with [${clone}]`);
    assert.equal(git(['rev-list', '--count', 'v1.2.3']).trim(), '2', 'the release still has its own history');
  }
});

test('a changed model, a changed checker or a release that cannot be found means the check runs', (t) => {
  for (const change of [{ 'docs/formal/Model.tla': 'two' }, { 'docs/formal/New.cfg': 'new' }, { 'scripts/check-formal.mjs': 'two' }]) {
    assert.equal(releasedUnchanged({ git: checkout(t, change), log: () => {} }), null);
  }
  const said = [];
  assert.equal(releasedUnchanged({ git: checkout(t, { 'src/a.ts': 'three' }, { tagged: false }), log: (line) => said.push(line) }), null);
  assert.match(said.join(), /could not be compared .* so the models are checked/);
});

test('the skip says which release already passed this check', async (t) => {
  const said = [];
  assert.equal(await run({ only: [UNLESS_RELEASED], git: checkout(t, { 'src/a.ts': 'three' }), log: (line) => said.push(line) }), 0);
  assert.match(said.join(), /unchanged since v1\.2\.3, which was released with this check passed/);
});
