import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';

const { formatSlowest, slowestTests, tooSlow } = createRequire(import.meta.url)('./slowest-tests.cjs');

const suite = (name, seconds, tests = [seconds]) => ({ name, startTime: 1_000, endTime: 1_000 + seconds * 1_000,
  assertionResults: tests.map((duration, index) => ({ fullName: `test ${index}`, duration: duration * 1_000 })) });
const run = (factor = 1) => ({ testResults: [...Array.from({ length: 98 }, (_, index) => suite(`quick-${index}`, factor)), suite('slow', 6 * factor, [4 * factor, factor]), suite('middle', 2 * factor)] });
const limits = { file: 5, test: 3 };

test('names the file and the test that take more than their share, on a quick and on a slow machine alike', () => {
  for (const factor of [1, 9]) {
    const slowest = slowestTests(run(factor), (name) => name);
    assert.deepEqual(slowest.files.slice(0, 2).map(({ name, seconds }) => [name, seconds]), [['slow', 6 * factor], ['middle', 2 * factor]]);
    const failures = tooSlow(slowest, limits);
    assert.equal(failures.length, 2);
    assert.match(failures[0], /^Too slow: slow took .* 5\.66 % of all test time; one file may take 5\.00 %/);
    assert.match(failures[1], /^Too slow: slow — test 0 took .* 3\.77 % of all test time; one test may take 3\.00 %/);
  }
});

test('a file that a busy disk made three times slower than usual does not turn the run red', () => {
  const { stages } = JSON.parse(readFileSync(new URL('../test-baseline.json', import.meta.url), 'utf8'));
  const usual = [...Array.from({ length: 100 }, () => 30), 60];
  const onGitHub = (factor) => ({ testResults: usual.map((seconds, index) => suite(`file-${index}`, index === 100 ? seconds * factor : seconds, [seconds * factor / 4])) });
  const judged = (factor) => tooSlow(slowestTests(onGitHub(factor), (name) => name), stages.ci.maxTimePercent);
  assert.deepEqual(judged(3), []);
  assert.match(judged(5)[0], /^Too slow: file-100 /);
});

test('lists the slowest ten of both, and leaves out suites and tests without a time', () => {
  const results = run();
  results.testResults.push({ name: 'never-ran', startTime: 0, endTime: 0, assertionResults: [] }, suite('skipped | odd', 1, [0]));
  const lines = formatSlowest(slowestTests(results, (name) => name));
  assert.equal(lines.filter((line) => /^\| .* % \|$/.test(line)).length, 20);
  assert.ok(lines.includes('| slow | 6.0 | 5.61 % |'));
});

test('a whole run says it in its summary, and one part of a run is not judged by it', () => {
  const { compareToBaseline, formatReport, summarizeJestResults } = createRequire(import.meta.url)('./verify-test-baseline.cjs');
  const baseline = { stages: { ci: { minSuites: 1, minTests: 1, maxTimePercent: limits } } };
  const results = run();
  for (const { assertionResults } of results.testResults) for (const assertion of assertionResults) assertion.status = 'passed';
  const judge = (part) => compareToBaseline({ stage: 'ci', baseline, summary: summarizeJestResults(results), part });
  const whole = judge();
  assert.equal(whole.ok, process.platform !== 'linux');
  assert.equal([...whole.failures, ...whole.warnings].filter((line) => line.startsWith('Too slow: ')).length, 2);
  assert.match(formatReport(whole), /\| Slowest files \| Seconds \| Share of all test time \|\n.*\n\| .*slow \| 6\.0 \| 5\.66 % \|/);
  const part = judge({ part: 1, parts: 4 });
  assert.equal(part.ok, true);
  assert.doesNotMatch(formatReport(part), /Slowest/);
});
