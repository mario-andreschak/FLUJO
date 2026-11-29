import assert from 'node:assert/strict';
import test from 'node:test';
import { engineProblems, holdProblems, installsOnShippedCpu } from './check-dependency-engines.mjs';

const PROMISED = '^22.23.4 || ^24.22.1';
const lock = (entries) => ({ '': { name: 'flujo-ai', engines: { node: PROMISED } }, ...entries });
const npmIgnores = (ignore) => ({ updates: [{ 'package-ecosystem': 'github-actions', ignore: [] }, { 'package-ecosystem': 'npm', ignore }] });

test('packages that run on every promised Node version pass', () => {
  assert.deepEqual(engineProblems(PROMISED, lock({
    'node_modules/unpdf': { version: '1.9.1', engines: { node: '>=18' } },
    'node_modules/next': { version: '16.4.5', engines: { node: '^20.9.0 || >=22.0.0' } },
    'node_modules/old-style': { version: '1.0.0', engines: ['node >= 0.8'] },
    'node_modules/no-engines': { version: '1.0.0' },
    'mcp-servers/bash': { version: '3.48.10', engines: { node: PROMISED } },
  })), []);
});

test('the declined PDF reader update (#1455) fails with what to do instead', () => {
  const [problem, ...rest] = engineProblems(PROMISED, lock({ 'node_modules/unpdf': { version: '2.2.2', engines: { node: '>=24' } } }));
  assert.equal(rest.length, 0);
  assert.match(problem, /^unpdf@2\.2\.2 needs Node >=24, but FLUJO promises \^22\.23\.4 \|\| \^24\.22\.1/);
  assert.match(problem, /dependabot\.yml/);
  assert.match(problem, /dependency-holds\.json/);
});

test('a package that drops a promised patch range or a major version fails', () => {
  const problems = engineProblems(PROMISED, lock({
    'node_modules/a': { version: '1.0.0', engines: { node: '>=22.30.0' } },
    'node_modules/b': { version: '1.0.0', engines: { node: '^22.0.0' } },
    'node_modules/nested/node_modules/c': { name: 'c', version: '1.0.0', engines: { node: 'not a range' } },
  }));
  assert.deepEqual(problems.map((problem) => problem.split(' ')[0]), ['a@1.0.0', 'b@1.0.0', 'c@1.0.0']);
});

test('builds for processors FLUJO never installs on are skipped', () => {
  assert.equal(installsOnShippedCpu(['ia32']), false);
  assert.equal(installsOnShippedCpu(['x64']), true);
  assert.equal(installsOnShippedCpu(['!ia32']), true);
  assert.equal(installsOnShippedCpu(['!x64', '!arm64']), false);
  assert.equal(installsOnShippedCpu(undefined), true);
  assert.deepEqual(engineProblems(PROMISED, lock({
    'node_modules/@img/sharp-win32-ia32': { version: '0.35.5', cpu: ['ia32'], os: ['win32'], engines: { node: '^20.9.0' } },
  })), []);
});

test('a hold passes while it is needed and has its Dependabot rule', () => {
  const holds = [{ package: 'unpdf', versions: '2.x', needsNode: '>=24' }];
  assert.deepEqual(holdProblems(PROMISED, holds, npmIgnores([{ 'dependency-name': 'unpdf', versions: ['2.x'] }])), []);
});

test('a hold without its Dependabot rule fails', () => {
  const [problem] = holdProblems(PROMISED, [{ package: 'unpdf', versions: '2.x', needsNode: '>=24' }], npmIgnores([]));
  assert.match(problem, /has no ignore rule with versions \['2\.x'\]/);
});

test('a hold fails as soon as FLUJO drops the Node version it was waiting on', () => {
  const holds = [{ package: 'unpdf', versions: '2.x', needsNode: '>=24' }];
  const [problem] = holdProblems('^24.22.1', holds, npmIgnores([{ 'dependency-name': 'unpdf', versions: ['2.x'] }]));
  assert.match(problem, /unpdf 2\.x is no longer blocked/);
  assert.match(problem, /take the update/);
});

test('a hold needs a valid Node range', () => {
  const [problem] = holdProblems(PROMISED, [{ package: 'x', versions: '3.x', needsNode: 'newest' }], npmIgnores([]));
  assert.match(problem, /valid "needsNode" range/);
});
