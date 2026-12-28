import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyFailure, classifyJob, describeFailure, readAttemptFailure, rerunCanHelp, sameFailure } from './release-failure.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';

test('a runner or network failure is a passing glitch; a red test is real, whatever else the log says (#1823)', () => {
  assert.equal(classifyJob({ name: 'build', notes: ['The runner has received a shutdown signal.'] }).glitch, true);
  assert.equal(classifyJob({ name: 'build', log: 'npm error code ECONNRESET\nnpm error network aborted' }).glitch, true);
  assert.equal(classifyJob({ name: 'cadence', log: 'Release aborted: stream error: stream ID 1; CANCEL; received from peer' }).glitch, true);
  assert.equal(classifyJob({ name: 'build', notes: ['The job was not acquired by Runner of type hosted even after multiple attempts'] }).glitch, true);
  const red = classifyJob({ name: 'test', step: 'Run tests', log: 'FAIL __tests__/flow.test.ts\n  ● runs a flow › saves\nError: read ECONNRESET\nTests: 1 failed, 20 passed' });
  assert.equal(red.glitch, false, 'a test that failed is a bug even when the network hiccuped too');
  assert.deepEqual(red.telling.slice(0, 2), ['FAIL __tests__/flow.test.ts', '● runs a flow › saves']);
  assert.equal(classifyJob({ name: 'installer', notes: ['Process completed with exit code 1.'], log: 'Compile failed: setup.iss(12): unknown identifier' }).glitch, false);
});

test('a failure is only a missing machine when that is what every failed job says', () => {
  const lacked = classifyJob({ name: 'attest', notes: ['The job was not acquired by Runner of type hosted even after multiple attempts'] });
  const lost = classifyJob({ name: 'build', notes: ['The runner has received a shutdown signal.'] });
  assert.equal(classifyFailure([lacked]).noMachine, true);
  assert.equal(classifyFailure([lacked, lost]).noMachine, false, 'a machine that went away had started the job');
  assert.equal(classifyFailure([]).noMachine, false);
});

test('a rerun can help only when every failed job met a passing glitch or never started', () => {
  const lost = classifyJob({ name: 'build', notes: ['The runner has received a shutdown signal.'] });
  const waited = classifyJob({ name: 'mac', notes: ['No hosted runner was available for this job'], unread: 'it never started, so it has none', started: false });
  const unread = classifyJob({ name: 'lint', unread: 'HTTP 404' });
  const red = classifyJob({ name: 'test', log: 'not ok 630 - a test' });
  assert.equal(rerunCanHelp(classifyFailure([lost, waited])), true);
  assert.equal(rerunCanHelp(classifyFailure([waited])), true, 'no FLUJO code ran in it');
  for (const jobs of [[red], [lost, red], [waited, red], [unread], []]) assert.equal(rerunCanHelp(classifyFailure(jobs)), false);
  assert.equal(rerunCanHelp(undefined), false);
});

test('an image upload the registry lost is a passing glitch; an upload it refuses is not', () => {
  const upload = (answer) => classifyJob({
    name: 'candidate',
    step: 'Push only the tested revision and verify registry bytes',
    notes: ['Process completed with exit code 1.'],
    log: `manifest unknown\n${answer}\nImage publication refused: Command failed: docker push ghcr.io/mario-andreschak/flujo:sha-a6c057dd3beb56169df1c88d88d5576fa9aab1d1\n${answer}\n\n##[error]Process completed with exit code 1.\n##[group]Run actions/upload-artifact\n${'Post job cleanup.\n'.repeat(85)}`,
  });
  assert.equal(upload('unknown blob').glitch, true, 'the log of image run 51097533492 (3.51.3)');
  for (const answer of ['blob upload unknown: blob upload unknown to registry', 'manifest blob unknown: blob unknown to registry', 'toomanyrequests: retry-after: 30s',
    'Get "https://ghcr.io/v2/": net/http: request canceled (Client.Timeout exceeded while awaiting headers)']) assert.equal(upload(answer).glitch, true, answer);
  assert.equal(upload('denied: permission_denied: write_package').glitch, false);
});

test('only trouble in the sixty lines up to the last error counts: an outage long before it did not cause it', () => {
  const outage = (linesBetween) => classifyJob({ name: 'build', log: `ETIMEDOUT\n${'built a file\n'.repeat(linesBetween)}##[error]Process completed with exit code 1.` });
  assert.equal(outage(58).glitch, true);
  assert.equal(outage(59).glitch, false);
});

/** A job as GitHub shows it: steps with whole-second times and one log for all of them. `steps` are [name, conclusion, seconds, lines]. */
function githubJob(steps, { conclusion = 'failure', notes = [], ...job } = {}) {
  const time = (ms) => new Date(Date.parse('2026-12-22T16:00:00Z') + ms).toISOString();
  let at = 0;
  const shown = [];
  const log = [];
  for (const [name, result, seconds, lines] of steps) {
    const first = at;
    lines.forEach((line, index) => { log.push(`${time(first + (seconds * 1000 * index) / lines.length).replace('Z', '1234Z')} ${line}`); });
    at += seconds * 1000;
    const second = (ms) => time(Math.floor(ms / 1000) * 1000).replace('.000Z', 'Z');
    shown.push({ name, conclusion: result, started_at: second(first), completed_at: second(at) });
  }
  return { jobs: { jobs: [{ id: 2, name: 'candidate', conclusion, runner_name: 'GitHub Actions 7', started_at: '2026-12-22T16:00:00Z', completed_at: '2026-12-22T19:00:00Z', steps: shown, ...job }] },
    notes, log: `\uFEFF${log.join('\n')}\n` };
}
const instantClock = () => {
  let time = 0;
  return { now: () => time, wait: async (ms) => { time += ms; } };
};
const readJob = ({ jobs, notes, log }) => readAttemptFailure({ repository: REPOSITORY, runId: 5, attempt: 1, ...instantClock(), run: (command, args) => {
  if (args[1].endsWith('/jobs?per_page=100')) return JSON.stringify(jobs);
  if (args[1].includes('/annotations')) return JSON.stringify(notes);
  if (log instanceof Error) throw log;
  return log;
} });
const exitCode = (code) => `##[error]Process completed with exit code ${code}.`;
const push = (answer) => ['Push the image', 'failure', 1.2, ['##[group]Run node scripts/image-release.mjs candidate', '##[endgroup]', `Image publication refused: Command failed: docker push x\n${answer}`, exitCode(1)]];
const DENIED = 'denied: permission_denied: write_package';
const checkout = ['Post Run actions/checkout', 'success', 0.3, ['Post job cleanup.', 'Cleaning up orphan processes']];

test('only the step that failed first says why: trouble of the steps around it, even in the same second, is not the cause', async () => {
  const build = (lines) => ['Build the image', 'success', 2.4, ['##[group]Run docker/build-push-action', ...lines]];
  const inventory = (result, lines) => ['Keep the inventory', result, 0.3, ['##[group]Run actions/upload-artifact', ...lines]];
  const real = {
    'a later step for failures ends in a dropped connection': [build([]), push(DENIED), inventory('failure', ['##[error]read ECONNRESET']), checkout],
    'the cleanup meets a dropped connection': [build([]), push(DENIED), ['Post cache', 'success', 0.3, ['Post job cleanup.', 'Error: read ECONNRESET']]],
    'the step before it got past a dropped connection': [build(['pulled a layer', 'read ECONNRESET', 'built']), push(DENIED), checkout],
  };
  for (const [what, steps] of Object.entries(real)) {
    const failure = await readJob(githubJob(steps));
    assert.equal(failure.glitch, false, what);
    assert.match(failure.summary, /^candidate › Push the image: Image publication refused: Command failed: docker push x \| denied: permission_denied: write_package$/, 'and it says what is red');
  }
  const lost = await readJob(githubJob([build(['FAIL a.test.ts', 'the second try passed']), push('unknown blob'), inventory('failure', ['##[error]No files were found']), checkout]));
  assert.equal(lost.glitch, true, 'what fails after a passing glitch is only its consequence, and what an earlier step got past is not the cause');
  assert.equal(lost.jobs[0].why, 'unknown blob');
});

test('a note counts only when GitHub lost the machine under a step that had not failed by itself', async () => {
  const note = (message, annotation_level = 'failure') => ({ message, annotation_level });
  const denied = [push(DENIED), checkout];
  for (const other of [note('Failed to save: connect ETIMEDOUT 20.0.0.1:443', 'warning'), note('read ECONNRESET'), note('The runner has received a shutdown signal.'),
    note('The hosted runner lost communication with the server.')]) {
    assert.equal((await readJob(githubJob(denied, { notes: [note('Process completed with exit code 1.'), other] }))).glitch, false, other.message);
  }
  const running = ['Build the image', null, 5, ['##[group]Run docker/build-push-action', 'building']];
  const lostMachine = githubJob([running], { notes: [note('The hosted runner lost communication with the server.')] });
  assert.equal((await readJob(lostMachine)).glitch, true);
  assert.equal((await readJob({ ...lostMachine, log: new Error('gh: Not Found (HTTP 404)') })).glitch, true, 'a machine GitHub lost often leaves no log');
  const killed = ['Build the image', 'failure', 5, ['##[group]Run docker/build-push-action', 'building', exitCode(143)]];
  assert.equal((await readJob(githubJob([killed, checkout], { notes: [note('The runner has received a shutdown signal.')] }))).glitch, true);
  assert.equal((await readJob(githubJob([killed, checkout], { notes: [note('The runner has received a shutdown signal.', 'notice')] }))).glitch, false);
});

test('what the release says about a run it follows is not trouble of its own', () => {
  const finalize = (...lines) => classifyJob({ name: 'finalize', step: 'Tag', log: [...lines, exitCode(1)].join('\n') });
  const rerun = '##[warning]Image run 7 failed on a passing glitch, so it is rerun once: candidate › Push (passing glitch: unknown blob): denied';
  const ended = 'Installer run 5 concluded failure after 1 attempt: https://github.com/x/y/actions/runs/5 It is not rerun:';
  assert.equal(finalize(rerun, '##[error]Image run 7 concluded failure after 2 attempts: https://github.com/x/y/actions/runs/7').glitch, false);
  assert.equal(finalize(`##[error]${ended} it failed for a real reason, and a rerun would fail the same way: test: AssertionError | Error: read ECONNRESET`).glitch, false);
  assert.equal(finalize(`##[error]${ended} it was already rerun once, and it failed again: test (passing glitch: ECONNRESET)`).glitch, false);
  assert.equal(finalize('Publication refused: Exact-commit verification 9 failed for a real reason, so it is not rerun: test: Compile failed | Error: read ECONNRESET').glitch, false);
  assert.equal(finalize(`##[error]${ended} why it failed could not be read, and nothing is rerun on a guess: test (its log could not be read: gh: HTTP 502)`).glitch, true,
    'the release step itself met the outage, so running it again reads the log again');
});

test('a warning, or a watch that went on, is trouble a step got past; a step stopped while it still tried again did not get past it', () => {
  const failedAfter = (line) => classifyJob({ name: 'finalize', step: 'Tag', log: `${line}\nCompile failed\n${exitCode(1)}` }).glitch;
  assert.equal(failedAfter('Watching Run 7 stopped (HTTP 502: Server Error) while it is still in_progress; watching it again.'), false);
  assert.equal(failedAfter('##[warning]Failed to restore: connect ETIMEDOUT 20.0.0.1:443'), false);
  assert.equal(failedAfter('npm warn registry Using stale data because of ETIMEDOUT'), false);
  const retry = 'docker push failed (unknown blob); trying again in 120 s (try 3 of 4).';
  assert.equal(classifyJob({ name: 'candidate', step: 'Push', log: `${retry}\n##[error]The operation was canceled.` }).glitch, true);
  const named = classifyJob({ name: 'test', step: 'Run', log: `FAIL __tests__/retrying.test.ts\nread ECONNRESET\n${exitCode(1)}` });
  assert.equal(named.glitch, false, 'a test whose name speaks of retrying is still a failed test');
});

test('the console output Jest prints for passing tests is not a failed test', () => {
  const log = (extra) => `  ● Console\n\n    console.warn\n      slow\n${extra}##[error]read ECONNRESET`;
  const killed = classifyJob({ name: 'test', step: 'Run tests', log: log('') });
  assert.equal(killed.glitch, true);
  assert.deepEqual(killed.telling, ['read ECONNRESET']);
  assert.equal(classifyJob({ name: 'test', step: 'Run tests', log: log('  ● Console view › opens\n') }).glitch, false);
});

test('a connection refused by this machine is the tested app being down, not the network', () => {
  const refused = (address) => classifyJob({ name: 'candidate', step: 'Smoke', log: `Error: connect ECONNREFUSED ${address}\n${exitCode(1)}` }).glitch;
  for (const address of ['127.0.0.1:4200', '::1:4200', 'localhost:4200']) assert.equal(refused(address), false, address);
  assert.equal(refused('104.16.3.34:443'), true);
});

test('a job stopped by its time limit is a failed job, named with its step, and no reason to rerun by itself', async () => {
  const hung = (line) => githubJob([['Build', 'success', 2, ['##[group]Run build']], ['Push the image', 'cancelled', 9, ['##[group]Run push', line, '##[error]The operation was canceled.']], checkout],
    { conclusion: 'cancelled', notes: [{ annotation_level: 'failure', message: 'The job running on runner GitHub Actions 7 has exceeded the maximum execution time of 180 minutes.' }] });
  const stuck = await readJob(hung('pushing'));
  assert.equal(stuck.glitch, false);
  assert.match(stuck.summary, /^candidate › Push the image: The operation was canceled\. \| The job running on runner GitHub Actions 7 has exceeded the maximum execution time of 180 minutes\.$/);
  assert.equal((await readJob(hung('docker push failed (unknown blob); trying again in 120 s (try 4 of 4).'))).glitch, true, 'it was still in the outage');
  const byPerson = await readJob({ ...hung('pushing'), notes: [{ annotation_level: 'failure', message: 'The run was canceled by @flujo-app.' }] });
  assert.deepEqual(byPerson.jobs, [], 'a cancelled job is no failure of its own');
  const selfStopped = await readJob(githubJob([push(DENIED), checkout], { conclusion: 'cancelled' }));
  assert.match(selfStopped.summary, /denied: permission_denied/, 'a job whose step failed before the run was cancelled did fail');
});

test('the job that only reports that another one failed does not turn its passing glitch into a real failure', async () => {
  const { jobs, log } = githubJob([push('unknown blob'), checkout]);
  const reporter = { id: 3, name: 'verification', conclusion: 'failure', runner_name: 'r', steps: [{ name: 'Refuse missing, skipped, cancelled or failed prerequisites', conclusion: 'failure' }] };
  const both = await readJob({ jobs: { jobs: [...jobs.jobs, reporter] }, notes: [], log });
  assert.equal(both.glitch, true);
  assert.deepEqual(both.jobs.map(({ name }) => name), ['candidate']);
  assert.equal((await readJob({ jobs: { jobs: [reporter] }, notes: [], log: exitCode(1) })).glitch, false, 'alone it is a failure like any other');
  // The job that joins the test parts reports a failed part the same way, but what it finds itself is a real failure.
  const joining = (step) => ({ id: 4, name: 'test', conclusion: 'failure', runner_name: 'r', steps: [{ name: step, conclusion: 'failure' }] });
  const part = await readJob({ jobs: { jobs: [...jobs.jobs, joining('Refuse test parts that did not pass'), reporter] }, notes: [], log });
  assert.deepEqual([part.glitch, part.jobs.map(({ name }) => name)], [true, ['candidate']]);
  const lost = await readJob({ jobs: { jobs: [...jobs.jobs, joining('Join the parts and verify the published test baseline'), reporter] }, notes: [], log });
  assert.deepEqual(lost.jobs.map(({ name }) => name), ['candidate', 'test']);
});

test('test results GitHub did not move are a passing glitch, whatever words it used; results that do not add up are real', async () => {
  const attempt = (step) => readJob({ jobs: { jobs: [
    { id: 4, name: 'test', conclusion: 'failure', runner_name: 'r', steps: [{ name: step, conclusion: 'failure' }] },
    { id: 3, name: 'verification', conclusion: 'failure', runner_name: 'r', steps: [{ name: 'Refuse missing, skipped, cancelled or failed prerequisites', conclusion: 'failure' }] },
  ] }, notes: [], log: `##[error]Unable to download artifact(s): Artifact download failed after 5 retries.\n` });
  const collect = await attempt('Collect the results of every part');
  assert.equal(collect.glitch, true);
  assert.match(collect.summary, /^test › Collect the results of every part \(passing glitch: GitHub did not move the test results\): Unable to download artifact/);
  assert.equal((await attempt('Upload the Jest results and the plan of this part')).glitch, true);
  assert.equal((await attempt('Join the parts and verify the published test baseline')).glitch, false);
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
  assert.match(describeFailure([glitch, real]), /^b › Run: AssertionError: expected 1 to equal 2; a \(passing glitch: ETIMEDOUT\)$/);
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

test('a job that never started for a reason nobody knows is undecided, never called a real failure', async () => {
  const run = (_command, args) => (args[1].includes('/jobs?') ? JSON.stringify({ jobs: [{ id: 3, name: 'mac', conclusion: 'cancelled', runner_name: '', started_at: '2026-12-22T17:00:00Z', completed_at: '2026-12-22T17:20:00Z', steps: [] }] })
    : JSON.stringify([{ message: 'No hosted runner was available for this job' }]));
  const failure = await readAttemptFailure({ run, repository: REPOSITORY, runId: 5, attempt: 1, wait: async () => {} });
  assert.deepEqual([failure.glitch, failure.undecided], [false, true]);
  assert.match(failure.summary, /it never started, so it has none\): No hosted runner was available for this job/);
});

test('a failed run without any failed job is undecided: nobody knows yet that it failed for a real reason', async () => {
  const run = () => JSON.stringify({ jobs: [] });
  const failure = await readAttemptFailure({ run, repository: REPOSITORY, runId: 5, attempt: 1, wait: async () => {} });
  assert.deepEqual([failure.glitch, failure.undecided, failure.summary], [false, true, 'no failed job was found']);
});

test('a failed browser journey names the steps that failed, not the last one that passed', () => {
  const failure = classifyFailure([classifyJob({ name: 'First-use journey', step: 'Run every feature map step file on the same build', log: [
    '✗ fleet/see-the-empty-start (12.1s): no element with the text "Connect a machine"', '✓ chat/open (2s)', '✗ fleet/make-an-invite (12.4s): no button "Invite"',
    '✓ connected-apps/check-a-signed-bundle (5.3s)', 'Some feature map step files failed: 15 of 17 passed.', '##[error]Process completed with exit code 1.'].join('\n') })]);
  assert.equal(failure.glitch, false);
  assert.equal(failure.summary, 'First-use journey › Run every feature map step file on the same build: '
    + '✗ fleet/see-the-empty-start (12.1s): no element with the text "Connect a machine" | ✗ fleet/make-an-invite (12.4s): no button "Invite"');
});

test('a summary of many long failures still fits into a GitHub issue twice, says how many it left out, and drops passing trouble first', () => {
  const lost = classifyJob({ name: 'lost', notes: ['The runner has received a shutdown signal.'] });
  const red = Array.from({ length: 40 }, (_, index) => classifyJob({ name: `job ${index}`, step: 'Run tests', log: Array.from({ length: 6 }, (_, line) => `not ok ${line} - ${'x'.repeat(600)}`).join('\n') }));
  const { summary } = classifyFailure([lost, ...red]);
  assert.ok(summary.length * 2 < 65_536 - 10_000, `${summary.length} characters`);
  const named = red.filter(({ name }) => summary.includes(`${name} ›`)).length;
  assert.ok(named > 1);
  assert.ok(summary.endsWith(`; and ${41 - named} more failed jobs, which the run itself shows`), summary.slice(-80));
  assert.doesNotMatch(summary, /lost/);
  assert.match(describeFailure([lost, red[0]]), /^job 0 › .*; lost \(passing glitch/);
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
  assert.equal(failure.undecided, true, 'nor is it called a real failure');
  assert.equal(failure.summary, 'test (its log could not be read: gh: Not Found (HTTP 404))');
  const known = { name: 'lint', step: 'Lint', log: 'AssertionError: a' };
  const unknown = { name: 'test', unread: 'HTTP 404' };
  assert.equal(classifyFailure([classifyJob(known), classifyJob(unknown)]).undecided, false, 'one job that is known to have failed for real decides');
  assert.equal(classifyJob({ ...unknown, notes: ['Tests: 1 failed'] }).unread, null, 'and so do the notes of the job itself');
});

test('an unread log leaves no signed link in the summary, and the same outage reads the same every time', async () => {
  let reads = 0;
  const outage = () => {
    reads += 1;
    return Object.assign(new Error('Command failed: gh api'), { stderr: `Get "https://results.blob.core.windows.net/logs/job-logs.txt?se=2026-12-22&sig=secret${reads}": read tcp 10.1.0.${reads}:5${reads}718->20.60.1.1:443: read: connection reset by peer` });
  };
  const jobs = { jobs: [{ id: 2, name: 'test', conclusion: 'failure', steps: [] }] };
  const [first, second] = [await readJob({ jobs, notes: [], log: outage() }), await readJob({ jobs, notes: [], log: outage() })];
  assert.match(first.summary, /its log could not be read: Get "https:\/\/results\.blob\.core\.windows\.net\/logs\/job-logs\.txt": read tcp <address>-><address>: read: connection reset by peer \(trouble that usually passes\)\)$/);
  assert.doesNotMatch(first.summary, /sig|secret|\?/);
  assert.equal(first.summary, second.summary, 'the supervisor comments only when what is wrong changes');
});
