import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { attemptFailures, failedJobsText, followRunToSuccess, isLoginError, isTransientGitHubError, jobsOf, readGitHub, readJobLog, reasonOf, watchRunToSuccess, writeGitHub } from './github-run-watch.mjs';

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
  await assert.rejects(readGitHub(() => { reads++; throw badGateway(); }, { what: 'listing runs', budgetMs: 60_000, ...time }), /Command failed: [^\n]*\nThis is trouble that usually passes\.$/);
  assert.deepEqual(time.waits, [2_000, 4_000, 8_000, 16_000]);
  assert.equal(reads, 5);
  assert.equal(await readGitHub(() => (reads++ < 6 ? (() => { throw badGateway(); })() : 'ok'), { what: 'listing runs', ...clock() }), 'ok');
});

test('a not-found or other client error is not retried', async () => {
  const time = clock();
  const notFound = Object.assign(new Error('Command failed: gh api x'), { stderr: 'HTTP 404: Not Found' });
  await assert.rejects(readGitHub(() => { throw notFound; }, { what: 'reading', ...time }), /^Error: Command failed: gh api x$/);
  assert.deepEqual(time.waits, []);
});

test('error kinds: server errors, timeouts and resets retry; login errors never do', () => {
  for (const stderr of ['HTTP 502: Server Error', 'HTTP 503: Service Unavailable', 'HTTP 504', 'read: connection reset by peer',
    'stream error: stream ID 1; CANCEL; received from peer', 'net/http: TLS handshake timeout', 'dial tcp: i/o timeout', 'unexpected EOF', 'API rate limit exceeded',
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

// One GitHub Actions run whose attempts end with the given conclusions; each attempt is seen running once first.
function actionsRun({ conclusions, attempt = 1, annotations = [], laterAnnotations = [], rerun = () => {}, staleReads = 0 }) {
  const calls = [];
  let fresh = attempt === 1;
  let stale = 0;
  const state = { attempt };
  const run = (command, args) => {
    calls.push(args);
    assert.equal(command, 'gh');
    if (args[0] === 'run' && args[1] === 'rerun') {
      rerun(args, state);
      state.attempt++;
      fresh = true;
      stale = staleReads;
      return '';
    }
    if (args[1] === `repos/${REPOSITORY}/actions/runs/7` && stale > 0) {
      stale--;
      return JSON.stringify({ status: 'completed', conclusion: conclusions[state.attempt - 2], run_attempt: state.attempt - 1 });
    }
    if (args[1] === `repos/${REPOSITORY}/actions/runs/7`) {
      if (fresh) { fresh = false; return JSON.stringify({ status: 'in_progress', conclusion: null, run_attempt: state.attempt }); }
      return JSON.stringify({ status: 'completed', conclusion: conclusions[state.attempt - 1], run_attempt: state.attempt });
    }
    if (args[1].startsWith(`repos/${REPOSITORY}/actions/runs/7/attempts/${state.attempt}/jobs`)) {
      return JSON.stringify({ jobs: [
        { id: 70, name: 'build', conclusion: 'cancelled', started_at: '2026-12-09T01:00:00Z', completed_at: '2026-12-09T04:00:00Z' },
        { id: 71, name: 'publish', conclusion: 'cancelled', started_at: '2026-12-09T04:00:00Z', completed_at: '2026-12-09T04:00:00Z' },
      ] });
    }
    if (args[1] === `repos/${REPOSITORY}/check-runs/71/annotations?per_page=100`) return JSON.stringify(laterAnnotations);
    assert.equal(args[1], `repos/${REPOSITORY}/check-runs/70/annotations?per_page=100`);
    return JSON.stringify(annotations);
  };
  return { run, state, reruns: () => calls.filter((args) => args[1] === 'rerun') };
}

const follow = (github, options = {}) => followRunToSuccess({ run: github.run, repository: REPOSITORY, runId: 7, label: 'Installer run 7',
  deadline: 5 * 60 * 60_000, reruns: 2, log: () => {}, ...clock(), ...options });

test('a failed run is rerun at most twice and the watch follows the new attempt (#1660)', async () => {
  const github = actionsRun({ conclusions: ['failure', 'failure', 'success'] });
  assert.deepEqual(await follow(github), { attempts: 3 });
  assert.equal(github.reruns().length, 2);
  assert.deepEqual(github.reruns()[0], ['run', 'rerun', '7', '--repo', REPOSITORY, '--failed']);
});

test('a run still failed after its last attempt ends the watch with the attempt count (#1660)', async () => {
  const github = actionsRun({ conclusions: ['failure', 'failure', 'failure'] });
  await assert.rejects(follow(github), new RegExp(`^Error: Installer run 7 concluded failure after 3 attempts: https://github.com/${REPOSITORY}/actions/runs/7$`));
  assert.equal(github.reruns().length, 2);
});

test('reruns are counted per watch, so a resumed finalize reruns a child that already failed three times (#1660)', async () => {
  const github = actionsRun({ conclusions: ['failure', 'failure', 'failure', 'success'], attempt: 3 });
  assert.deepEqual(await follow(github), { attempts: 4 });
  assert.equal(github.reruns().length, 1);
});

test('without reruns a failed run ends the watch at once', async () => {
  const github = actionsRun({ conclusions: ['failure'] });
  await assert.rejects(follow(github, { reruns: 0 }), /concluded failure after 1 attempt:/);
  assert.equal(github.reruns().length, 0);
});

test('a run that hit its time limit is rerun, whether GitHub calls it timed out or cancelled (#1660)', async () => {
  assert.deepEqual(await follow(actionsRun({ conclusions: ['timed_out', 'success'] })), { attempts: 2 });
  const limited = actionsRun({ conclusions: ['cancelled', 'success'],
    annotations: [{ annotation_level: 'failure', message: 'The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 180 minutes.' }] });
  assert.deepEqual(await follow(limited), { attempts: 2 });
});

test('a run a person cancelled is never rerun: cancelling still stops a release (#1660)', async () => {
  const github = actionsRun({ conclusions: ['cancelled'], annotations: [{ annotation_level: 'failure', message: 'The run was canceled by @flujo-app.' }] });
  await assert.rejects(follow(github), /concluded cancelled after 1 attempt: .* It is not rerun: it was cancelled, not stopped by a time limit\./);
  assert.equal(github.reruns().length, 0);
});

test('a person who cancels a run after one of its jobs hit its time limit still stops it: the run is not rerun (#1684)', async () => {
  const github = actionsRun({ conclusions: ['cancelled', 'success'],
    annotations: [{ annotation_level: 'failure', message: 'The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 180 minutes.' }],
    laterAnnotations: [{ annotation_level: 'failure', message: 'The run was canceled by @flujo-app.' }] });
  await assert.rejects(follow(github), /concluded cancelled after 1 attempt: .* It is not rerun: it was cancelled, not stopped by a time limit./);
  assert.equal(github.reruns().length, 0);
});

test('a refusal from the caller, such as a release hold, ends the watch with its reason and no rerun (#1660)', async () => {
  const github = actionsRun({ conclusions: ['failure'] });
  const seen = [];
  await assert.rejects(follow(github, { whyNotRerun: async (state) => { seen.push(state.run_attempt); return 'Releases are on hold by #1690.'; } }),
    /concluded failure after 1 attempt: .* It is not rerun: Releases are on hold by #1690\./);
  assert.deepEqual(seen, [1]);
  assert.equal(github.reruns().length, 0);
});

test('a run that failed again after its last rerun ends with what is red', async () => {
  const github = actionsRun({ conclusions: ['failure', 'failure'] });
  await assert.rejects(follow(github, { reruns: 1, whyNotRerun: async (state) => (state.run_attempt > 1 ? 'it was already rerun once, and it failed again: push: denied' : null) }),
    /concluded failure after 2 attempts: .* It is not rerun: it was already rerun once, and it failed again: push: denied$/);
  assert.equal(github.reruns().length, 1);
});

test('the reason of an error never carries the signature of a storage link', () => {
  const signed = Object.assign(new Error('Command failed'), { stderr: 'failed to get logs (https://a.blob.core.windows.net/l/job.txt?sv=1&sig=abc%3D): and "https://b.example/x?sig=def": dial tcp: i/o timeout' });
  assert.equal(reasonOf(signed), 'failed to get logs (https://a.blob.core.windows.net/l/job.txt): and "https://b.example/x": dial tcp: i/o timeout');
});

test('a rerun GitHub already started counts as started even when the rerun call itself failed', async () => {
  // GitHub moved the run to its next attempt before the rerun call failed, as when two reruns race.
  const github = actionsRun({ conclusions: ['failure', 'success'], rerun: (args, state) => {
    state.attempt++;
    throw Object.assign(new Error('Command failed: gh run rerun 7'), { stderr: 'run 7 cannot be rerun; This workflow is already running' });
  } });
  assert.deepEqual(await follow(github), { attempts: 2 });
});

test('a rerun that GitHub refused and never started ends the watch with its error', async () => {
  const github = actionsRun({ conclusions: ['failure'], rerun: () => {
    throw Object.assign(new Error('Command failed: gh run rerun 7'), { stderr: 'HTTP 403: Unable to retry this workflow run because it was created over a month ago' });
  } });
  await assert.rejects(follow(github), /concluded failure after 1 attempt: .* Its rerun failed: HTTP 403: Unable to retry this workflow run because it was created over a month ago/);
});

test('the run is polled once a minute, and the deadline ends a run that never finishes', async () => {
  const calls = [];
  const time = clock();
  const run = (command, args) => { calls.push(args); return JSON.stringify({ status: 'in_progress', run_attempt: 1 }); };
  await assert.rejects(followRunToSuccess({ run, repository: REPOSITORY, runId: 7, label: 'Image run 7', deadline: 150_000, log: () => {}, ...time }),
    /Image run 7 did not finish in time/);
  assert.deepEqual(time.waits, [60_000, 60_000, 30_000]);
  assert.equal(calls.some((args) => args[1] === 'watch'), false, 'no long gh run watch blocks the other child');
});

test('two runs followed together take turns, so one never waits for the other (#1660)', async () => {
  const order = [];
  const time = clock();
  const runFor = (id, polls) => () => {
    order.push(id);
    return JSON.stringify(--polls > 0 ? { status: 'in_progress', run_attempt: 1 } : { status: 'completed', conclusion: 'success', run_attempt: 1 });
  };
  await Promise.all([
    followRunToSuccess({ run: runFor('a', 3), repository: REPOSITORY, runId: 1, deadline: 60 * 60_000, log: () => {}, ...time }),
    followRunToSuccess({ run: runFor('b', 3), repository: REPOSITORY, runId: 2, deadline: 60 * 60_000, log: () => {}, ...time }),
  ]);
  assert.deepEqual(order, ['a', 'b', 'a', 'b', 'a', 'b']);
});

test('a rerun GitHub shows late is waited for, never rerun twice (#1660)', async () => {
  const github = actionsRun({ conclusions: ['failure', 'success'], staleReads: 3 });
  assert.deepEqual(await follow(github), { attempts: 2 });
  assert.equal(github.reruns().length, 1, 'the old failed attempt, still shown after the rerun, is not rerun again');
});

test('a rerun GitHub never starts ends the watch after ten minutes, not at the deadline', async () => {
  const github = actionsRun({ conclusions: ['failure', 'success'], staleReads: 1000 });
  const time = clock();
  await assert.rejects(follow(github, time), /Installer run 7 was rerun, but GitHub did not start attempt 2 within ten minutes/);
  assert.ok(time.now() > 10 * 60_000 && time.now() < 15 * 60_000);
  assert.equal(github.reruns().length, 1);
});

test('a run at the last attempt GitHub allows is not rerun', async () => {
  const github = actionsRun({ conclusions: Array(50).fill('failure'), attempt: 50 });
  await assert.rejects(follow(github), /concluded failure after 50 attempts: .* It is not rerun: GitHub allows at most 50 attempts./);
  assert.equal(github.reruns().length, 0);
});

const NOT_ACQUIRED = [{ message: 'The job was not acquired by Runner of type hosted even after multiple attempts' }];
/**
 * A run on a clock, whose attempts each go on for `minutes` and end with one job: 'waited' never got a machine, 'red' ran
 * and failed, 'green' passed. GitHub calls an attempt without a machine `lackedAs`.
 */
function runOnClock(attempts, { minutes = 20, lackedAs = 'failure' } = {}) {
  const time = clock();
  const iso = (ms) => new Date(ms).toISOString();
  const reruns = [];
  let started = 0;
  const jobOf = (kind, number) => ({ id: number, name: 'candidate', conclusion: { waited: 'cancelled', red: 'failure', green: 'success' }[kind], runner_name: kind === 'waited' ? '' : 'GitHub Actions 1',
    started_at: iso(0), completed_at: iso(1), steps: kind === 'waited' ? [] : [{ name: 'Build', conclusion: kind === 'red' ? 'failure' : 'success' }] });
  const run = (command, args) => {
    if (args[1] === 'rerun') { reruns.push(time.now() / 60_000); started = time.now(); return ''; }
    const number = reruns.length + 1;
    const kind = attempts[number - 1];
    if (args[1] === `repos/${REPOSITORY}/actions/runs/7`) {
      const endedAt = started + minutes * 60_000;
      const done = time.now() >= endedAt;
      return JSON.stringify({ run_attempt: number, created_at: iso(0), updated_at: iso(Math.min(endedAt, time.now())), status: done ? 'completed' : 'in_progress',
        conclusion: done ? { waited: lackedAs, red: 'failure', green: 'success' }[kind] : null });
    }
    const read = /attempts\/(\d+)\/jobs/.exec(args[1]);
    if (read) return JSON.stringify({ jobs: [jobOf(attempts[read[1] - 1], Number(read[1]))] });
    const notes = /check-runs\/(\d+)\/annotations/.exec(args[1]);
    return JSON.stringify(attempts[notes[1] - 1] === 'waited' ? NOT_ACQUIRED : []);
  };
  return { run, time, reruns };
}

test('an attempt in which GitHub only had no machine free uses up no rerun, whatever GitHub calls it, and the next one waits a little longer', async () => {
  for (const lackedAs of ['failure', 'cancelled']) {
    const github = runOnClock(['waited', 'red', 'waited', 'waited', 'green'], { lackedAs });
    const asked = [];
    assert.deepEqual(await follow(github, { ...github.time, reruns: 1, whyNotRerun: async (state, { lackedMachine }) => { asked.push(lackedMachine); return null; } }), { attempts: 5 });
    assert.deepEqual(asked, [true, false, true, true]);
    // Each pause is a quarter of the time so far (20, then 65 and 101 minutes); a failed job is rerun at once.
    assert.deepEqual(github.reruns, [25, 45, 81.25, 126.5625]);
  }
  const red = runOnClock(['waited', 'red', 'red', 'green']);
  await assert.rejects(follow(red, { ...red.time, reruns: 1 }), /concluded failure after 3 attempts:/);
});

test('a hold stops the wait for a machine, and the deadline ends it in GitHub\'s own words, which a later run reads as nobody\'s failure', async () => {
  const held = runOnClock(['waited', 'green']);
  await assert.rejects(follow(held, { ...held.time, whyNotRerun: async () => 'Releases are on hold by #1690.' }), /It is not rerun: Releases are on hold by #1690\./);
  assert.deepEqual(held.reruns, []);
  const long = runOnClock(Array(40).fill('waited'));
  await assert.rejects(follow(long, long.time), /did not finish in time: \S+ GitHub had no machine free for candidate \(not acquired by Runner\), so no FLUJO code failed there\./);
  assert.ok(long.reruns.length >= 5 && long.reruns.length <= 12, `${long.reruns.length} reruns in five hours`);
});

test('a job that never started for a reason the release does not know counts as a try, but is never said to have failed', async () => {
  const jobs = [['mac', 'No hosted runner was available for this job'], ['silent', null], ['unreadable', 'broken']]
    .map(([name], id) => ({ id, name, conclusion: 'cancelled', runner_name: '', started_at: '2026-12-22T17:00:00Z', completed_at: '2026-12-22T17:20:00Z', steps: [] }));
  const notes = [[{ annotation_level: 'notice', message: 'Due to capacity constraints' }, { annotation_level: 'failure', message: 'No hosted runner was available for this job' }], []];
  const run = (_command, args) => {
    const id = Number(/check-runs\/(\d+)/.exec(args[1])[1]);
    if (!notes[id]) throw new Error('HTTP 404');
    return JSON.stringify(notes[id]);
  };
  const found = await attemptFailures({ run, repository: REPOSITORY, runId: 7, attempt: 1, jobs });
  assert.deepEqual([found.failed, found.noMachine], [['mac', 'silent', 'unreadable'], []]);
  assert.equal(failedJobsText({ ...found, failed: ['test', ...found.failed] }), 'Failed jobs: test. Never started, so no FLUJO code ran there: mac (GitHub says: No hosted runner was available for this job); '
    + 'silent (GitHub gives no reason); unreadable (GitHub\'s reason could not be read).');
});

test('a refusal check that fails names the run it was about', async () => {
  const github = actionsRun({ conclusions: ['failure'] });
  await assert.rejects(follow(github, { whyNotRerun: async () => { throw new Error('Could not read the release-hold issues, so releases count as held.'); } }),
    /Installer run 7 concluded failure after 1 attempt: .* It is not rerun: Could not read the release-hold issues/);
  assert.equal(github.reruns().length, 0);
});

test('a write is retried through outages and rate limits, but never repeated once it took effect', async () => {
  const time = clock();
  let writes = 0;
  const limited = () => Object.assign(new Error('Command failed: gh workflow run'), { stderr: 'HTTP 403: API rate limit exceeded for installation' });
  assert.equal(await writeGitHub(() => { if (++writes < 3) throw limited(); return 'ok'; }, { what: 'starting a run', ...time }), 'ok');
  assert.equal(writes, 3);
  writes = 0;
  await writeGitHub(() => { writes++; throw badGateway(); }, { what: 'tagging', done: () => writes === 1, ...time });
  assert.equal(writes, 1, 'the tag the failed answer hid is found, so it is not written again');
  const conflict = () => Object.assign(new Error('Command failed'), { stderr: 'HTTP 422: Reference already exists' });
  await assert.rejects(writeGitHub(() => { throw conflict(); }, { what: 'tagging', ...time }), /Command failed/);
  await assert.rejects(writeGitHub(() => { throw badLogin(); }, { what: 'tagging', ...time }), /GitHub refused the login while tagging/);
  const outage = clock();
  await assert.rejects(writeGitHub(() => { throw badGateway(); }, { what: 'uploading', ...outage }), /Command failed/);
  assert.ok(outage.now() > 30 * 60_000 && outage.now() <= 65 * 60_000, 'a write waits long enough for an hourly rate limit to reset');
});

test('a job log with colour codes is read with a gh that refuses to print one and with a gh that does not know the option', async () => {
  const coloured = '\u001b[36;1mnode scripts/image-release.mjs candidate\u001b[0m\nunknown blob';
  const reads = (gh) => {
    const calls = [];
    return { calls, read: () => readJobLog({ repository: REPOSITORY, jobId: 9, ...clock(), run: (command, args) => { calls.push(args); return gh(args); } }) };
  };
  const newer = reads((args) => {
    if (args.includes('--allow-escape-sequences')) return coloured;
    throw Object.assign(new Error('Command failed: gh api'), { stderr: 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway\n' });
  });
  assert.equal(await newer.read(), 'node scripts/image-release.mjs candidate\nunknown blob');
  assert.equal(newer.calls.length, 2);
  const older = reads((args) => {
    if (args.includes('--allow-escape-sequences')) throw Object.assign(new Error('Command failed: gh api'), { stderr: 'unknown flag: --allow-escape-sequences' });
    return coloured;
  });
  assert.equal(await older.read(), 'node scripts/image-release.mjs candidate\nunknown blob');
  assert.equal(older.calls.length, 1);
  const missing = reads(() => { throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)' }); });
  await assert.rejects(missing.read(), /Command failed/);
  assert.equal(missing.calls.length, 1);
});

const root = new URL('../', import.meta.url);
const scriptsAndWorkflows = () => ['scripts/', '.github/'].flatMap((folder) => readdirSync(new URL(folder, root), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(?:[cm]?[jt]s|ya?ml|sh|ps1)$/.test(entry.name) && !/\.test\./.test(entry.name))
  .map((entry) => `${entry.parentPath}/${entry.name}`));

test('the jobs of a run are asked for in small groups, because GitHub gives up on a long answer', () => {
  const jobs = Array.from({ length: 66 }, (_, id) => ({ id }));
  const asked = [];
  const run = (_command, [, url]) => {
    const { searchParams } = new URL(`https://api/${url}`);
    const [size, page] = [Number(searchParams.get('per_page')), Number(searchParams.get('page'))];
    asked.push([searchParams.get('filter'), size, page]);
    return JSON.stringify({ total_count: jobs.length, jobs: jobs.slice((page - 1) * size, page * size) });
  };
  assert.deepEqual(jobsOf(run, `repos/${REPOSITORY}/actions/runs/7/jobs?filter=all`), jobs);
  assert.deepEqual(asked, [['all', 30, 1], ['all', 30, 2], ['all', 30, 3]]);
  assert.deepEqual(jobsOf(run, `repos/${REPOSITORY}/actions/runs/7/attempts/2/jobs`), jobs);
  assert.throws(() => jobsOf(() => '{}', 'repos/x/actions/runs/7/jobs'), /GitHub listed no jobs/);
});

test('scripts and workflows never ask GitHub for a hundred jobs at once', () => {
  const asksForMany = (source) => /\/jobs\?[^'"`\s]*per_page=(?!30\b|1\b)/.test(source);
  assert.equal(asksForMany('`repos/x/actions/runs/7/jobs?filter=all&per_page=100`'), true);
  const readers = scriptsAndWorkflows().filter((file) => asksForMany(readFileSync(file, 'utf8'))).map((file) => file.replaceAll('\\', '/').split('/').at(-1));
  assert.deepEqual(readers, [], 'List the jobs of a run with jobsOf or attemptJobs from scripts/github-run-watch.mjs: GitHub answers "502" when a long list takes it ten seconds.');
});

test('scripts and workflows read a job log only with readJobLog', () => {
  const files = scriptsAndWorkflows();
  // Quotes, commas, brackets, plus signs and line breaks are only how a call is written, so they do not hide it.
  const readsLog = (source) => /\brun view (?:[^;]{0,200}? )?--log(?:-failed)?\b|\bactions\/(?:jobs|runs)\/[^;]{0,120}?\/logs\b/.test(source.replace(/['"`\s,+()[\]{}$\\]+/g, ' '));
  for (const call of ["gh(['run', 'view', id, '--log-failed'])", "run('gh', [\n  'run', 'view', String(id),\n  '--repo', repo, '--log',\n]);", "'actions/jobs/' + id + '/logs'",
    '`repos/${repo}/actions/jobs/${job.id}/logs`', 'gh run view "$RUN" --log', '`${base}/actions/runs/${id}/attempts/${n}/logs`']) assert.equal(readsLog(call), true, call);
  for (const call of ["gh(['run', 'view', id, '--json', 'jobs'])", '`repos/${repo}/actions/jobs/${job.id}`', "gh(['run', 'view', id]); gh(['release', 'view', '--log'])"]) assert.equal(readsLog(call), false, call);
  const readers = files.filter((file) => readsLog(readFileSync(file, 'utf8'))).map((file) => file.replaceAll('\\', '/').split('/').at(-1));
  assert.deepEqual(readers, ['github-run-watch.mjs'], `Read a job log with readJobLog from ${fileURLToPath(new URL('scripts/github-run-watch.mjs', root))}: gh refuses to print one with colour codes.`);
});
