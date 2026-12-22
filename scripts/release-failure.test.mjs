import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyFailure, classifyJob, describeFailure, readAttemptFailure, sameFailure } from './release-failure.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';

test('a runner or network failure is a passing glitch; a red test is real, whatever else the log says (#1823)', () => {
  assert.equal(classifyJob({ name: 'build', notes: ['The runner has received a shutdown signal.'] }).glitch, true);
  assert.equal(classifyJob({ name: 'build', log: 'npm error code ECONNRESET\nnpm error network aborted' }).glitch, true);
  assert.equal(classifyJob({ name: 'build', notes: ['The job was not acquired by Runner of type hosted even after multiple attempts'] }).glitch, true);
  const red = classifyJob({ name: 'test', step: 'Run tests', log: 'FAIL __tests__/flow.test.ts\n  ● runs a flow › saves\nError: read ECONNRESET\nTests: 1 failed, 20 passed' });
  assert.equal(red.glitch, false, 'a test that failed is a bug even when the network hiccuped too');
  assert.deepEqual(red.telling.slice(0, 2), ['FAIL __tests__/flow.test.ts', '● runs a flow › saves']);
  assert.equal(classifyJob({ name: 'installer', notes: ['Process completed with exit code 1.'], log: 'Compile failed: setup.iss(12): unknown identifier' }).glitch, false);
});

test('an image upload the registry lost is a passing glitch; an upload it refuses is not', () => {
  const upload = (answer) => classifyJob({
    name: 'candidate',
    step: 'Push only the tested revision and verify registry bytes',
    notes: ['Process completed with exit code 1.'],
    log: `manifest unknown\n${answer}\nImage publication refused: Command failed: docker push ghcr.io/mario-andreschak/flujo:sha-a6c057dd3beb56169df1c88d88d5576fa9aab1d1\n${answer}\n\n##[error]Process completed with exit code 1.\n##[group]Run actions/upload-artifact\n${'Post job cleanup.\n'.repeat(85)}`,
  });
  assert.equal(upload('unknown blob').glitch, true, 'the log of image run 51097533492 (3.51.3)');
  assert.equal(upload('denied: permission_denied: write_package').glitch, false);
  assert.equal(classifyJob({ name: 'build', log: `ETIMEDOUT\n${'built a file\n'.repeat(80)}##[error]Process completed with exit code 1.` }).glitch, false, 'an outage long before the error did not cause it');
});

test('an outage the step already survived is not why it failed (#1823)', () => {
  const job = classifyJob({ name: 'finalize', log: 'GitHub was briefly unavailable while reading run 5 (HTTP 502); trying again in 2s.\n::error::Installer run 7 concluded failure after 1 attempt' });
  assert.equal(job.glitch, false);
});

test('only an attempt whose failed jobs are all glitches is a glitch, and none found is never one (#1823)', () => {
  const glitch = classifyJob({ name: 'a', log: 'ETIMEDOUT' });
  const real = classifyJob({ name: 'b', step: 'Run', log: 'AssertionError: expected 1 to equal 2' });
  assert.equal(classifyFailure([glitch]).glitch, true);
  assert.equal(classifyFailure([glitch, real]).glitch, false);
  assert.equal(classifyFailure([]).glitch, false);
  assert.match(describeFailure([glitch, real]), /^a \(passing glitch: ETIMEDOUT\); b › Run: AssertionError: expected 1 to equal 2$/);
});

test('the same jobs failing in the same steps is the same failure (#1823)', () => {
  const once = classifyFailure([classifyJob({ name: 'a', step: 'x', log: 'boom' })]);
  assert.equal(sameFailure(once, classifyFailure([classifyJob({ name: 'a', step: 'x', log: 'boom again' })])), true);
  assert.equal(sameFailure(once, classifyFailure([classifyJob({ name: 'a', step: 'y', log: 'boom' })])), false);
});

test('reads the failed jobs of one attempt: their notes and logs, a job with no machine, and never a passing job (#1823)', async () => {
  const calls = [];
  const run = (command, args) => {
    calls.push(args[1]);
    const endpoint = args[1].replace(`repos/${REPOSITORY}/`, '');
    if (endpoint === 'actions/runs/5/attempts/2/jobs?per_page=100') {
      return JSON.stringify({ jobs: [
        { id: 1, name: 'lint', conclusion: 'success', steps: [{ name: 'Lint', conclusion: 'success' }] },
        { id: 2, name: 'test', conclusion: 'failure', runner_name: 'r', steps: [{ name: 'Setup', conclusion: 'success' }, { name: 'Run tests', conclusion: 'failure' }] },
        { id: 3, name: 'mac', conclusion: 'cancelled', runner_name: '', steps: [] },
      ] });
    }
    if (endpoint === 'check-runs/2/annotations?per_page=100') return JSON.stringify([{ message: 'Process completed with exit code 1.' }]);
    if (endpoint === 'check-runs/3/annotations?per_page=100') return JSON.stringify([{ message: 'The job was not acquired by Runner of type hosted' }]);
    if (endpoint === 'actions/jobs/2/logs') return '2026-12-14T10:00:00.1234567Z FAIL scripts/x.test.mjs\n2026-12-14T10:00:01.0000000Z not ok 3 - saves the flow';
    throw new Error(`unexpected ${args[1]}`);
  };
  const failure = await readAttemptFailure({ run, repository: REPOSITORY, runId: 5, attempt: 2, wait: async () => {} });
  assert.equal(failure.glitch, false);
  assert.deepEqual(failure.jobs.map(({ name, step, glitch }) => [name, step, glitch]), [['test', 'Run tests', false], ['mac', null, true]]);
  assert.match(failure.summary, /test › Run tests: FAIL scripts\/x\.test\.mjs \| not ok 3 - saves the flow/);
  assert.equal(calls.some((call) => call.includes('jobs/1/')), false, 'a passing job is not read');
  assert.equal(calls.includes(`repos/${REPOSITORY}/actions/jobs/3/logs`), false, 'a job that never ran has no log');
});

test('a log with colour codes is read although gh refuses to print one, and a coloured test failure is still real', async () => {
  const refusal = 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway';
  const attempt = async (log) => {
    const run = (command, args) => {
      if (args[1].endsWith('/jobs?per_page=100')) return JSON.stringify({ jobs: [{ id: 2, name: 'candidate', conclusion: 'failure', steps: [] }] });
      if (args[1].includes('/annotations')) return '[]';
      if (!args.includes('--allow-escape-sequences')) throw Object.assign(new Error('Command failed: gh api'), { stderr: refusal });
      return log;
    };
    return readAttemptFailure({ run, repository: REPOSITORY, runId: 5, attempt: 1, wait: async () => {} });
  };
  assert.equal((await attempt('\u001b[36;1mnode scripts/image-release.mjs candidate\u001b[0m\nunknown blob')).glitch, true);
  const red = await attempt('\u001b[31mFAIL\u001b[39m __tests__/flow.test.ts\nError: read ECONNRESET');
  assert.equal(red.glitch, false);
  assert.match(red.summary, /^candidate: FAIL __tests__\/flow\.test\.ts/);
});

test('a log that cannot be read leaves the job real, so nothing is rerun on a guess (#1823)', async () => {
  const run = (command, args) => {
    if (args[1].endsWith('/jobs?per_page=100')) return JSON.stringify({ jobs: [{ id: 2, name: 'test', conclusion: 'failure', steps: [] }] });
    throw new Error('gh: Not Found (HTTP 404)');
  };
  const failure = await readAttemptFailure({ run, repository: REPOSITORY, runId: 5, attempt: 1, wait: async () => {} });
  assert.equal(failure.glitch, false);
  assert.equal(failure.summary, 'test (its log could not be read: gh: Not Found (HTTP 404))');
});
