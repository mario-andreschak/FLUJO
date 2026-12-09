import assert from 'node:assert/strict';
import test from 'node:test';
import { isLoginError, isTransientGitHubError, readGitHub, watchRunToSuccess } from './github-run-watch.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const badGateway = () => Object.assign(new Error('Command failed: gh run watch 7'),
  { stderr: 'failed to get jobs: HTTP 502: Server Error (https://api.github.com/repos/x/actions/runs/7/jobs?per_page=100)' });
const badLogin = () => Object.assign(new Error('Command failed: gh api repos/x/actions/runs/7'), { stderr: 'HTTP 401: Bad credentials' });

function github({ watches, states }) {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    assert.equal(command, 'gh');
    if (args[0] === 'run' && args[1] === 'watch') {
      const next = watches.shift();
      if (next) throw next();
      return '';
    }
    assert.equal(args[1], `repos/${REPOSITORY}/actions/runs/7`);
    const next = states.shift();
    if (typeof next === 'function') throw next();
    return JSON.stringify(next);
  };
  return { run, calls, watched: () => calls.filter(({ args }) => args[1] === 'watch').length };
}

const clock = () => {
  let time = 0;
  const waits = [];
  return { now: () => time, wait: async (ms) => { waits.push(ms); time += ms; }, waits };
};

test('a 502 inside the watch while the run is still going keeps watching, and the release continues (#1624)', async () => {
  const gh = github({ watches: [badGateway, null], states: [{ status: 'in_progress', conclusion: null }] });
  const time = clock();
  await watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 60 * 60_000, ...time });
  assert.equal(gh.watched(), 2);
  const watch = gh.calls.find(({ args }) => args[1] === 'watch');
  assert.ok(watch.args.includes('--exit-status'));
  assert.deepEqual(watch.options.stdio, ['ignore', 'inherit', 'pipe'], 'progress stays in the log; the error is kept to explain a retry');
  assert.ok(watch.options.timeout > 0 && watch.options.timeout <= 60 * 60_000);
});

test('a 502 that hid a run which then finished green counts as success', async () => {
  const gh = github({ watches: [badGateway], states: [badGateway, { status: 'completed', conclusion: 'success' }] });
  const time = clock();
  await watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 60 * 60_000, ...time });
  assert.equal(gh.watched(), 1);
  assert.deepEqual(time.waits, [2_000], 'the status read is retried after a short pause');
});

for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
  test(`a run that really ended ${conclusion} is refused`, async () => {
    const gh = github({ watches: [badGateway], states: [{ status: 'completed', conclusion }] });
    await assert.rejects(watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, label: 'Installer run 7', deadline: 60_000, ...clock() }),
      new RegExp(`Installer run 7 concluded ${conclusion}: https://github.com/${REPOSITORY}/actions/runs/7`));
    assert.equal(gh.watched(), 1);
  });
}

test('a login error stops at once with its own message', async () => {
  const gh = github({ watches: [badGateway], states: [badLogin] });
  const time = clock();
  await assert.rejects(watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 60 * 60_000, ...time }),
    { message: 'GitHub refused the login while reading Run 7 (HTTP 401: Bad credentials). Sign in again with gh auth login, or give the job a valid GH_TOKEN.' });
  assert.deepEqual(time.waits, [], 'no retry on a login error');
  assert.equal(gh.watched(), 1);
});

test('the deadline still ends a run that never finishes', async () => {
  const gh = github({ watches: [badGateway, badGateway, badGateway], states: Array(3).fill({ status: 'in_progress' }) });
  const time = clock();
  await assert.rejects(watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 40_000, late: 'Verification wait exceeded two hours.', ...time }),
    /^Error: Verification wait exceeded two hours\.$/);
  assert.equal(gh.watched(), 3);
  assert.deepEqual(time.waits, [15_000, 15_000, 10_000], 'the pause never runs past the deadline');
});

test('an unknown run status is refused rather than watched forever', async () => {
  const gh = github({ watches: [badGateway], states: [{ status: 'mystery' }] });
  await assert.rejects(watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 60_000, ...clock() }), /unexpected status mystery/);
});

test('reads retry server errors with a growing pause, bounded by the budget', async () => {
  const time = clock();
  let reads = 0;
  await assert.rejects(readGitHub(() => { reads++; throw badGateway(); }, { what: 'listing runs', budgetMs: 60_000, ...time }), /Command failed/);
  assert.deepEqual(time.waits, [2_000, 4_000, 8_000, 16_000]);
  assert.equal(reads, 5);
  assert.equal(await readGitHub(() => (reads++ < 6 ? (() => { throw badGateway(); })() : 'ok'), { what: 'listing runs', ...clock() }), 'ok');
});

test('a not-found or other client error is not retried', async () => {
  const time = clock();
  const notFound = Object.assign(new Error('Command failed: gh api x'), { stderr: 'HTTP 404: Not Found' });
  await assert.rejects(readGitHub(() => { throw notFound; }, { what: 'reading', ...time }), /Command failed/);
  assert.deepEqual(time.waits, []);
});

test('error kinds: server errors, timeouts and resets retry; login errors never do', () => {
  for (const stderr of ['HTTP 502: Server Error', 'HTTP 503: Service Unavailable', 'HTTP 504', 'read: connection reset by peer',
    'net/http: TLS handshake timeout', 'dial tcp: i/o timeout', 'unexpected EOF', 'API rate limit exceeded',
    'dial tcp 140.82.112.6:443: connect: connection refused', 'error connecting to api.github.com', 'lookup api.github.com: no such host',
    'context deadline exceeded', 'net/http: request canceled (Client.Timeout exceeded while awaiting headers)', 'Get "https://api.github.com/x": EOF']) {
    assert.equal(isTransientGitHubError({ message: 'Command failed', stderr }), true, stderr);
  }
  assert.equal(isTransientGitHubError({ message: 'spawnSync gh ETIMEDOUT', code: 'ETIMEDOUT' }), true);
  for (const stderr of ['HTTP 401: Bad credentials', 'To get started with GitHub CLI, please run:  gh auth login',
    'gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable.']) {
    assert.equal(isLoginError({ message: 'Command failed', stderr }), true, stderr);
    assert.equal(isTransientGitHubError({ message: 'Command failed', stderr }), false, stderr);
  }
  assert.equal(isTransientGitHubError({ message: 'Command failed', stderr: 'HTTP 404: Not Found' }), false);
});

test('a GitHub outage longer than ten minutes is waited out while the run has time left', async () => {
  const gh = github({ watches: [badGateway], states: [...Array(20).fill(badGateway), { status: 'completed', conclusion: 'success' }] });
  const time = clock();
  await watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 2 * 60 * 60_000, ...time });
  assert.ok(time.now() > 10 * 60_000, 'the outage outlasted the ordinary read budget');
  assert.equal(gh.watched(), 1);
});

test('an outage that runs into the deadline ends with the deadline message, not the raw GitHub error', async () => {
  const gh = github({ watches: [badGateway], states: Array(50).fill(badGateway) });
  await assert.rejects(watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 5 * 60_000, late: 'Verification wait exceeded two hours.', ...clock() }),
    /^Error: Verification wait exceeded two hours\. Last GitHub error: failed to get jobs: HTTP 502/);
});

test('a watch that keeps failing for a reason other than an outage stops instead of retrying for hours', async () => {
  const forbidden = () => Object.assign(new Error('Command failed: gh run watch 7'), { stderr: 'HTTP 403: Resource not accessible by integration' });
  const gh = github({ watches: [forbidden, forbidden, forbidden], states: Array(3).fill({ status: 'in_progress' }) });
  await assert.rejects(watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 5 * 60 * 60_000, ...clock() }),
    /Watching Run 7 failed 3 times in a row for a reason other than a GitHub outage \(HTTP 403: Resource not accessible by integration\)/);
  assert.equal(gh.watched(), 3);
});

test('an outage between other watch failures resets the count', async () => {
  const forbidden = () => Object.assign(new Error('Command failed: gh run watch 7'), { stderr: 'HTTP 403' });
  const gh = github({ watches: [forbidden, forbidden, badGateway, forbidden, forbidden, null], states: Array(5).fill({ status: 'in_progress' }) });
  await watchRunToSuccess({ run: gh.run, repository: REPOSITORY, runId: 7, deadline: 5 * 60 * 60_000, ...clock() });
  assert.equal(gh.watched(), 6);
});
