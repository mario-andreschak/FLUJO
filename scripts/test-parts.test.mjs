import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { parsePart, planPathFor, readParts } = require('./test-parts.cjs');
const { EXPECTED_TEST_FILES_ENV, selectionContract } = require('./run-local-jest.cjs');
const root = fileURLToPath(new URL('..', import.meta.url));

const suite = (name, status = 'passed') => ({ name: path.join(root, name), status, assertionResults: [{ status, fullName: `${name} works` }] });
const stage = ['a', 'b', 'c', 'd', 'e'].map((name) => `__tests__/${name}.test.ts`);
const planned = [stage.slice(0, 2), stage.slice(2, 4), stage.slice(4)];
const part = (number, { suites = stage, own = planned[number - 1], ran = own.map((name) => suite(name)), parts = 3 } = {}) => ({
  plan: { part: number, parts, suites, planned: own },
  results: { numTotalTests: ran.length, numPassedTests: ran.length, startTime: 1000 + number, success: true, testResults: ran },
});

function folder(t) {
  const directory = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'flujo-test-parts-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Joins these parts with the real script, against a baseline that wants all five suites and requires "c". */
function join(t, entries, { parts = 3, requiredSuites = [stage[2]], quarantined = [], args = [] } = {}) {
  const directory = folder(t);
  const collected = path.join(directory, 'parts');
  mkdirSync(collected);
  entries.forEach(({ plan, results }, index) => {
    const own = path.join(collected, `artifact-${index + 1}`);
    mkdirSync(own);
    if (results) writeFileSync(path.join(own, 'jest-results.json'), JSON.stringify(results));
    if (plan) writeFileSync(path.join(own, 'jest-results.part.json'), JSON.stringify(plan));
  });
  const baseline = path.join(directory, 'baseline.json');
  writeFileSync(baseline, JSON.stringify({ stages: { ci: { minSuites: 5, minTests: 5, requiredSuites } }, quarantined }));
  const output = path.join(directory, 'joined.json');
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/verify-test-baseline.cjs'), '--stage=ci', `--parts=${parts}`, `--results-dir=${collected}`,
    `--baseline=${baseline}`, `--output=${output}`, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  let joined;
  try { joined = JSON.parse(readFileSync(output, 'utf8')); } catch { /* the join stopped before it */ }
  return { ...run, text: run.stdout + run.stderr, joined };
}

test('all parts together count as one run, with the results the release evidence reads', (t) => {
  const run = join(t, [part(1), part(2), part(3)]);
  assert.equal(run.status, 0, run.text);
  assert.match(run.stdout, /\| Suites executed \| 5 \| 5 \|/);
  assert.equal(run.joined.numTotalTests, 5);
  assert.equal(run.joined.success, true);
  assert.equal(run.joined.startTime, 1001);
  assert.equal(run.joined.testResults.length, 5);
});

for (const [label, entries, why, options] of [
  ['a part that is missing', () => [part(1), part(3)], /Part 2 of 3 is missing/],
  ['no part at all', () => [], /Part 1 of 3 is missing/],
  ['a suite that ran in two parts', () => [part(1), part(2, { own: stage.slice(1, 4) }), part(3)], /1 suite\(s\) ran in more than one part: __tests__\/b\.test\.ts/],
  ['a suite no part was given', () => [part(1, { own: [stage[0]] }), part(2), part(3)], /1 suite\(s\) of the stage ran in no part: __tests__\/b\.test\.ts/],
  ['a planned suite that did not run', () => [part(1), part(2, { ran: [suite(stage[2])] }), part(3)], /Part 2 of 3: 1 planned suite\(s\) did not run: __tests__\/d\.test\.ts/],
  ['the same part twice in place of another', () => [part(1), part(1), part(3)], /Part 1 of 3 is there twice/],
  ['parts cut for another number of machines', () => [part(1, { parts: 4 }), part(2), part(3)], /part 1 of 4, but this stage runs in 3 parts/],
  ['a part whose results are gone', () => [part(1), { ...part(2), results: null }, part(3)], /the results beside it are missing/],
  ['a part without its plan', () => [part(1), { ...part(2), plan: null }, part(3)], /it has no plan beside it/],
  ['parts that saw different lists of suites', () => [part(1), part(2, { suites: stage.slice(0, 4) }), part(3)], /Part 2 of 3 saw another list of suites than part 1/],
  ['a critical suite that failed, even in quarantine', () => [part(1), part(2, { ran: [suite(stage[2], 'failed'), suite(stage[3])] }), part(3)],
    /Required suite did not run and pass: __tests__\/c\.test\.ts/, { quarantined: [stage[2]] }],
  ['a critical suite that is gone', () => [part(1), part(2), part(3)], /Required suite did not run and pass: __tests__\/gone\.test\.ts/, { requiredSuites: ['__tests__/gone.test.ts'] }],
]) {
  test(`joining refuses ${label}`, (t) => {
    const run = join(t, entries(), options);
    assert.equal(run.status, 1, run.text);
    assert.match(run.text, why);
  });
}

test('one part is judged by its own suites, and only as the part it is', (t) => {
  const directory = folder(t);
  const results = path.join(directory, 'jest-results.json');
  const judge = (entry, as = '2/3') => {
    writeFileSync(results, JSON.stringify(entry.results));
    writeFileSync(planPathFor(results), JSON.stringify(entry.plan));
    const run = spawnSync(process.execPath, [path.join(root, 'scripts/verify-test-baseline.cjs'), '--stage=ci', `--part=${as}`, `--results=${results}`],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
    return { status: run.status, text: run.stdout + run.stderr };
  };
  const passed = judge(part(2));
  assert.equal(passed.status, 0, passed.text);
  assert.match(passed.text, /part 2 of 3: PASS/);
  assert.match(judge(part(2, { ran: [suite(stage[2]), suite(stage[3], 'failed')] })).text, /Test suite failed: __tests__\/d\.test\.ts/);
  assert.match(judge(part(2, { ran: [suite(stage[2])] })).text, /1 planned suite\(s\) did not run/);
  const other = judge(part(1));
  assert.equal(other.status, 1);
  assert.match(other.text, /results of part 1 of 3, not of part 2 of 3/);
});

test('a part is written like 2/4', () => {
  assert.deepEqual(parsePart('2/4'), { part: 2, parts: 4 });
  for (const text of ['5/4', '0/4', '2', '', undefined, '2/4/1']) assert.throws(() => parsePart(text), /written like 2\/4/);
});

/** Runs real Jest over six small suites, one part at a time, the way npm run test:ci and test:isolated do. */
function runPart(directory, position, files, selected = []) {
  const own = path.join(directory, `part-${position[0]}`);
  mkdirSync(own, { recursive: true });
  const selection = selectionContract(['--config', JSON.stringify({ rootDir: directory, testEnvironment: 'node', transform: {}, testMatch: [`${directory.replaceAll('\\', '/')}/__tests__/**/*.test.js`] }),
    `--testSequencer=${path.join(root, 'scripts/isolated-test-sequencer.cjs')}`, '--runInBand', '--no-cache', `--shard=${position}`, '--json', `--outputFile=${path.join(own, 'jest-results.json')}`, ...selected], directory);
  return spawnSync(process.execPath, [path.join(root, 'node_modules/jest/bin/jest.js'), ...selection.args], { cwd: directory, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, [EXPECTED_TEST_FILES_ENV]: JSON.stringify(selection.expectedFiles) } });
}

test('real Jest runs every suite in exactly one part, also when the suites are named one by one', (t) => {
  for (const named of [false, true]) {
    const directory = folder(t);
    const files = Array.from({ length: 6 }, (_, index) => `__tests__/suite-${index}.test.js`);
    mkdirSync(path.join(directory, '__tests__'));
    for (const file of files) writeFileSync(path.join(directory, file), "test('runs', () => expect(1).toBe(1));\n");
    const selected = named ? files.slice(0, 5) : [];
    for (const position of ['1/3', '2/3', '3/3']) {
      const run = runPart(directory, position, files, selected);
      assert.equal(run.status, 0, run.stderr);
    }
    const parts = readParts(directory);
    const wanted = named ? selected : files;
    assert.equal(parts.length, 3);
    for (const { plan } of parts) assert.deepEqual([...plan.suites].sort(), wanted);
    assert.deepEqual(parts.flatMap(({ plan }) => plan.planned).sort(), wanted);
    assert.deepEqual(parts.flatMap(({ results }) => results.testResults.map(({ name }) => path.relative(directory, name).replaceAll('\\', '/'))).sort(), wanted);
  }
});

test('a named suite that does not exist stops a part instead of being left to the others', (t) => {
  const directory = folder(t);
  mkdirSync(path.join(directory, '__tests__'));
  for (const name of ['one', 'two']) writeFileSync(path.join(directory, `__tests__/${name}.test.js`), "test('runs', () => expect(1).toBe(1));\n");
  const run = runPart(directory, '1/2', [], ['__tests__/one.test.js', '__tests__/two.test.js', '__tests__/gone.test.js']);
  assert.notEqual(run.status, 0);
  assert.match(run.stdout + run.stderr, /Explicitly selected suites were not found by Jest: __tests__\/gone\.test\.js/);
});
