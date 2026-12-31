import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { ALERTS_JOB } from './nightly-full-check/report.mjs';
import { forgiveWhatFullCheckPassed, HEAD_CHECK_WAIT_MS, proveCommit, proveMain, readFullCheck, RED_EXIT_CODE, waitingBump, WAITING_EXIT_CODE, WAITING_JOB } from './release-readiness.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const HEAD = 'a'.repeat(40);
const EARLIER = 'b'.repeat(40);
const LATER = 'd'.repeat(40);
const NOW = Date.parse('2026-12-23T12:00:00Z');
const ago = (hours) => new Date(NOW - hours * 3_600_000).toISOString();
const NO_MACHINE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const TEST_LOG = '2026-12-23T11:00:00.0000000Z not ok 630 - a journey\n2026-12-23T11:00:01.0000000Z ##[error]Process completed with exit code 1.';
const GLITCH_LOG = '2026-12-23T11:00:00.0000000Z ##[error]read ECONNRESET';

const gate = (conclusion) => ({ name: 'verification', conclusion, runner_name: 'r', steps: [{ name: 'Refuse missing, skipped, cancelled or failed prerequisites', conclusion }] });
const green = () => [{ name: 'test', conclusion: 'success', runner_name: 'r', steps: [{ name: 'Run', conclusion: 'success' }] }, gate('success')];
const red = (name = 'First-use journey', log = TEST_LOG) => [{ name, conclusion: 'failure', runner_name: 'r', steps: [{ name: 'Walk it', conclusion: 'failure' }], log }, gate('failure')];
const lacked = (name) => [{ name, conclusion: 'cancelled', runner_name: '', started_at: ago(2), completed_at: ago(1), steps: [], note: NO_MACHINE }, gate('failure')];
const running = () => [{ name: 'test', status: 'in_progress', conclusion: null, runner_name: 'r', steps: [] }];

let ids = 1000;
const item = (path, { jobs, at = 1, sha = EARLIER, ...fields }) => ({ id: ids++, path: `.github/workflows/${path}`, event: 'workflow_dispatch', head_branch: 'main', head_sha: sha,
  status: 'completed', conclusion: 'success', created_at: ago(at), updated_at: ago(at), run_attempt: 1, jobs, ...fields });
const mainCheck = (fields = {}) => item('verify.yml', { event: 'push', jobs: green(), ...fields });
const fullCheck = (fields = {}) => item('verify-full.yml', { jobs: green(), ...fields });
const failure = (jobs) => ({ conclusion: 'failure', jobs });
const going = { status: 'in_progress', conclusion: null, jobs: running() };

const withoutJobs = (value) => JSON.stringify(value, (key, entry) => (key === 'jobs' ? undefined : entry));
/** GitHub holding these runs. `tick(github)` runs after every pause, so runs can end and main can move. */
function github({ verify = [], full = [], cadence = [], head = HEAD, notInMain = [], since = ['Fix the flow list (#12)'], tick = () => {} }) {
  const state = { verify, full, cadence, head, time: NOW, writes: [], paused: 0 };
  const jobsOf = (run) => run.jobs.map((job, index) => ({ id: run.id * 100 + index, ...job }));
  const every = () => [...state.verify, ...state.full, ...state.cadence];
  const lists = { 'verify.yml': 'verify', 'verify-full.yml': 'full', 'release-cadence.yml': 'cadence' };
  const run = (command, args) => {
    assert.equal(command, 'gh');
    if (args[0] === 'workflow') {
      state.writes.push(args);
      state.full.push(fullCheck({ ...going, sha: state.head, at: 0 }));
      return '';
    }
    if (args[0] === 'run' && args[1] === 'rerun') {
      state.writes.push(args);
      Object.assign(every().find(({ id }) => String(id) === args[2]), { ...going, run_attempt: 2 });
      return '';
    }
    assert.equal(args[0], 'api');
    const endpoint = args[1].replace(`repos/${REPOSITORY}/`, '');
    if (endpoint === 'git/ref/heads/main') return state.head;
    const compare = /^compare\/(\w+)\.\.\.(\w+)$/.exec(endpoint);
    if (compare) {
      assert.notEqual(compare[1], compare[2], 'a commit is not compared with itself');
      return JSON.stringify(notInMain.includes(compare[1]) ? { status: 'diverged', total: 3, messages: since } : { status: 'ahead', total: since.length, messages: since });
    }
    const workflow = /^actions\/workflows\/([\w.-]+)\/runs/.exec(endpoint)?.[1];
    if (workflow) return withoutJobs(state[lists[workflow]]);
    const job = /^(?:check-runs|actions\/jobs)\/(\d+)\/(annotations|logs)/.exec(endpoint);
    if (job) {
      const found = every().flatMap(jobsOf).find(({ id }) => id === Number(job[1]));
      return job[2] === 'logs' ? found.log ?? '' : JSON.stringify(found.note ? [{ message: found.note }] : []);
    }
    const byId = every().find(({ id }) => endpoint.startsWith(`actions/runs/${id}`));
    assert.ok(byId, `unexpected read ${endpoint}`);
    if (endpoint.includes('jobs?filter=all')) return JSON.stringify({ jobs: (byId.earlier ?? []).map((entry) => ({ id: 1, run_attempt: 1, ...entry })) });
    if (endpoint.includes('/jobs?')) return JSON.stringify({ jobs: jobsOf(byId) });
    return withoutJobs(byId);
  };
  const clock = { now: () => state.time, wait: async (ms) => { state.time += ms; state.paused += ms; tick(state); } };
  return { ...state, state, run, clock, prove: (options = {}) => proveMain({ run, repository: REPOSITORY, log: () => {}, ...clock, ...options }),
    proveCommit: (sha, options = {}) => proveCommit({ run, sha, repository: REPOSITORY, ...clock, ...options }), verdict: (sha) => readFullCheck({ run, sha, repository: REPOSITORY, ...clock }) };
}
const starts = ({ state }) => state.writes.filter((args) => args[0] === 'workflow');

test('main is proven when its newest commit passed main\'s check and the full check', async () => {
  const hub = github({ verify: [mainCheck({ sha: HEAD })], full: [fullCheck({ sha: HEAD })] });
  const proof = await hub.prove();
  assert.equal(proof.state, 'proven');
  assert.match(proof.message, /^Main is proven at aaaaaaaa: its check passed at aaaaaaaa .* and the full check at aaaaaaaa/);
  assert.deepEqual(hub.state.writes, []);
  assert.equal(hub.state.paused, 0);
});

test('a full check of an older commit counts for a day, one of the newest commit for good, and one of a release tag counts too', async () => {
  const verify = () => [mainCheck({ sha: HEAD, at: 60 })];
  assert.equal((await github({ verify: verify(), full: [fullCheck({ at: 23 })] }).prove()).state, 'proven');
  assert.equal((await github({ verify: verify(), full: [fullCheck({ at: 60, sha: HEAD })] }).prove()).state, 'proven');
  assert.equal((await github({ verify: verify(), full: [fullCheck({ at: 5, head_branch: 'v3.51.4' })] }).prove()).state, 'proven');
  assert.equal((await github({ verify: verify(), full: [fullCheck({ at: 25 })] }).prove()).state, 'waiting');
  assert.equal((await github({ verify: verify(), full: [fullCheck({ at: 5, head_branch: 'feature' })] }).prove()).state, 'waiting', 'a branch is not main');
  assert.equal((await github({ verify: verify(), full: [fullCheck({ at: 5 })], notInMain: [EARLIER] }).prove()).state, 'waiting', 'a commit main no longer contains proves nothing');
});

test('without a full check one is started on main, once, and the release waits for it', async () => {
  const hub = github({ verify: [mainCheck({ sha: HEAD })] });
  const proof = await hub.prove();
  assert.equal(proof.state, 'waiting');
  assert.deepEqual(starts(hub), [['workflow', 'run', 'verify-full.yml', '--repo', REPOSITORY, '--ref', 'main']]);
  assert.match(proof.message, /No full check has passed on main in the last day, so nothing is released yet/);
  assert.equal((await hub.prove()).state, 'waiting');
  assert.equal(starts(hub).length, 1, 'a running one is waited for: starting another on main would cancel it');
});

test('a full check that passed with its verification job skipped proves nothing', async () => {
  const hub = github({ verify: [mainCheck({ sha: HEAD })], full: [fullCheck({ jobs: [gate('skipped')] })] });
  assert.equal((await hub.prove()).state, 'waiting');
});

test('an open security alert makes the run red but not main: the verification job decides, also while other jobs still go', async () => {
  const verify = [mainCheck({ sha: HEAD })];
  const [alerts] = red(ALERTS_JOB);
  const alone = fullCheck({ conclusion: 'failure', jobs: [...green(), alerts] });
  const proof = await github({ verify, full: [alone] }).prove();
  assert.equal(proof.state, 'proven');
  assert.match(proof.message, /Its look at the security alerts did not pass: run npm run check:security-response before this release goes out\.$/);
  const said = async (look) => (await github({ verify, full: [fullCheck({ jobs: [...green(), ...look] })] }).prove()).message;
  assert.match(await said([{ name: ALERTS_JOB, status: 'in_progress', conclusion: null }]), /security alerts has not finished yet/);
  for (const conclusion of ['success', 'skipped']) assert.doesNotMatch(await said([{ name: ALERTS_JOB, status: 'completed', conclusion }]), /alerts/);
  assert.doesNotMatch(await said([]), /alerts/);
  const ending = fullCheck({ status: 'in_progress', conclusion: null, jobs: [...green(), { name: 'Continue a release', status: 'queued', conclusion: null }] });
  assert.equal((await github({ verify, full: [ending] }).prove()).state, 'proven');
  const early = github({ verify, full: [fullCheck({ status: 'in_progress', conclusion: null, jobs: [alerts, ...running()] })] });
  assert.equal((await early.prove()).state, 'waiting', 'the alerts are read long before the check has decided');
  const mac = fullCheck({ conclusion: 'failure', jobs: [alerts, ...lacked('Claude Code (macos-latest)')] });
  assert.equal((await github({ verify, full: [mac] }).prove()).state, 'proven');
});

test('a red full check stops the release and names what failed; once main moved on, it is checked again', async () => {
  const onHead = github({ verify: [mainCheck({ sha: HEAD })], full: [fullCheck({ sha: HEAD, ...failure(red()) }), fullCheck({ at: 10 })] });
  const proof = await onHead.prove();
  assert.equal(proof.state, 'red');
  assert.match(proof.message, /The full check at aaaaaaaa failed for a real reason: First-use journey › Walk it: not ok 630 - a journey/);
  assert.deepEqual(starts(onHead), []);

  const fixed = github({ verify: [mainCheck({ sha: HEAD })], full: [fullCheck(failure(red()))] });
  assert.equal((await fixed.prove()).state, 'waiting');
  assert.equal(starts(fixed).length, 1);
});

test('the release commit needs a full check of its own: none, a red one and one older than a day refuse it, whatever proved main when the version was raised', async () => {
  const raisedFrom = fullCheck({ at: 30 });
  const moved = github({ full: [raisedFrom] });
  assert.equal((await moved.verdict(LATER)).state, 'open', 'merges landed since, and the check is older than a day');
  assert.equal((await moved.proveCommit(LATER)).state, 'waiting');
  assert.equal(starts(moved).length, 1);
  assert.equal((await github({}).verdict(LATER)).state, 'open');
  const redOne = await github({ full: [fullCheck(failure(red())), fullCheck({ at: 3 })] }).proveCommit(EARLIER);
  assert.equal(redOne.state, 'red');
  assert.match(redOne.message, /^Main is red, so nothing is released\. The full check at bbbbbbbb failed for a real reason/);
  const recent = await github({ full: [fullCheck({ at: 23 })] }).proveCommit(LATER);
  assert.match(recent.message, /^The release commit dddddddd is proven by the full check at bbbbbbbb/);
  assert.equal(recent.state, 'proven');
});

test('a full check goes on proving the commit it ran on while only the version was raised since', async () => {
  const full = [fullCheck({ at: 60 })];
  const proven = await github({ full, since: ['Bump version to 3.51.5 (#2100)'] }).verdict(LATER);
  assert.deepEqual([proven.state, proven.sameCode], ['green', true]);
  assert.equal((await github({ full: [fullCheck({ at: 2 })] }).verdict(HEAD)).sameCode, false);
  assert.equal((await github({ full, since: ['Bump version to 3.51.5 (#2100)', 'Fix the flow list (#12)'] }).verdict(LATER)).state, 'open');
});

test('a test that failed in main\'s check gets a second try only when a full check passed it with the same code', async () => {
  const failure = { glitch: false, summary: 'test part 4 of 4: a journey', jobs: [] };
  const seen = (proof, found = failure) => forgiveWhatFullCheckPassed(async () => found, proof)({ runId: 100 });
  assert.deepEqual(await seen(async () => ({ state: 'green', sameCode: true })),
    { ...failure, glitch: true, summary: 'test part 4 of 4: a journey; a full check passed the same tests with the same code' });
  assert.equal(await seen(async () => ({ state: 'green', sameCode: false })), failure);
  assert.equal(await seen(async () => ({ state: 'red', sameCode: true })), failure);
  assert.equal(await seen(async () => { throw new Error('GitHub does not answer'); }), failure);
  const unread = { glitch: false, undecided: true, summary: 'no log' };
  assert.equal(await seen(async () => assert.fail('the full check is not asked'), unread), unread);
});

test('a full check says nothing about a release commit that does not contain the commit it ran on, whether it passed or failed', async () => {
  for (const newer of [fullCheck({ sha: LATER, at: 0.5 }), fullCheck({ sha: LATER, at: 0.5, ...failure(red()) }), fullCheck({ sha: LATER, at: 0.5, ...going })]) {
    const verdict = await github({ full: [fullCheck({ at: 5 }), newer], notInMain: [LATER] }).verdict(HEAD);
    assert.deepEqual([verdict.state, verdict.run?.head_sha, verdict.going], ['green', EARLIER, null]);
  }
});

test('a cancelled full check counts for the jobs that had really failed by then, and for nothing else', async () => {
  const stopped = { name: 'Claude Code (macos-latest)', conclusion: 'cancelled', runner_name: 'r', steps: [{ name: 'Run', conclusion: 'cancelled' }] };
  const older = () => fullCheck({ at: 10 });
  const cancelled = (jobs) => fullCheck({ sha: HEAD, conclusion: 'cancelled', jobs });
  assert.equal((await github({ full: [cancelled([...red(), stopped]), older()] }).verdict(HEAD)).state, 'red');
  const summary = { ...gate('failure') };
  for (const jobs of [[], [stopped], [stopped, summary], [...red(ALERTS_JOB).slice(0, 1), stopped]]) {
    assert.equal((await github({ full: [cancelled(jobs), older()] }).verdict(HEAD)).state, 'green');
  }
});

test('a full check of main\'s newest commit that is still going is waited for, although an older one passed', async () => {
  const verify = [mainCheck({ sha: HEAD })];
  const newest = fullCheck({ sha: HEAD, at: 0.5, ...going });
  const proof = await github({ verify, full: [fullCheck({ at: 10 }), newest] }).prove();
  assert.equal(proof.state, 'waiting');
  assert.match(proof.message, /A full check of main's newest commit is going/);
  assert.equal((await github({ verify, full: [fullCheck({ at: 10 }), newest] }).prove({ continuing: true })).state, 'proven', 'the look after a full check never waits for the next one');
  assert.equal((await github({ verify, full: [fullCheck({ at: 10 }), fullCheck({ at: 0.5, sha: 'c'.repeat(40), ...going })] }).prove()).state, 'proven', 'main moved on, so it may never end on its newest commit');
});

test('the look after a full check never starts another one, so a red main cannot keep full checks going', async () => {
  for (const [jobs, state] of [[red(), 'red'], [red('test', GLITCH_LOG), 'waiting']]) {
    const hub = github({ verify: [mainCheck({ sha: HEAD })], full: [fullCheck(failure(jobs))] });
    assert.equal((await hub.prove({ continuing: true })).state, state);
    assert.deepEqual(starts(hub), []);
  }
});

test('a Mac GitHub never provided does not hold a release up; a Mac that failed, and any other missing machine, do', async () => {
  const verify = [mainCheck({ sha: HEAD })];
  const mac = 'Claude Code (macos-latest)';
  const without = await github({ verify, full: [fullCheck(failure(lacked(mac)))] }).prove();
  assert.equal(without.state, 'proven');
  assert.match(without.message, /GitHub had no Mac for Claude Code \(macos-latest\), so those did not run/);

  const failedBefore = fullCheck({ ...failure(lacked(mac)), sha: HEAD, run_attempt: 2, earlier: red(mac).slice(0, 1) });
  const hidden = await github({ verify, full: [failedBefore] }).prove();
  assert.equal(hidden.state, 'red');
  assert.match(hidden.message, /Claude Code \(macos-latest\) really failed in attempt 1/);

  assert.equal((await github({ verify, full: [fullCheck({ sha: HEAD, ...failure(red(mac)) })] }).prove()).state, 'red');
  assert.equal((await github({ verify, full: [fullCheck({ sha: HEAD, ...failure(lacked('Production build (windows-latest)')) })] }).prove()).state, 'waiting');
});

test('a check that is repeated only for a Mac GitHub did not provide does not hold a release up either', async () => {
  const verify = [mainCheck({ sha: HEAD })];
  const mac = 'Antigravity CLI (macos-latest)';
  const waits = { name: mac, status: 'queued', conclusion: null, steps: [] };
  const repeated = (fields = {}) => github({ verify, full: [fullCheck({ ...going, run_attempt: 3, jobs: [...green().slice(0, 1), waits], ...fields })] });
  for (const continuing of [false, true]) {
    const proof = await repeated().prove({ continuing });
    assert.equal(proof.state, 'proven');
    assert.match(proof.message, /GitHub had no Mac for Antigravity CLI \(macos-latest\), so those did not run/);
  }
  assert.equal((await repeated({ sha: HEAD }).prove()).state, 'proven');

  assert.equal((await repeated({ run_attempt: 1 }).prove()).state, 'waiting', 'the first time it may still get its Mac');
  assert.equal((await repeated({ earlier: red(mac).slice(0, 1) }).prove()).state, 'waiting', 'this Mac failed before');
  assert.equal((await repeated({ jobs: [...running(), waits] }).prove()).state, 'waiting', 'something else still runs');
});

test('main\'s own check that failed for a real reason stops the release, unless a newer one is already checking the fix', async () => {
  const full = [fullCheck()];
  const proof = await github({ verify: [mainCheck({ sha: HEAD, ...failure(red('test part 1 of 4')) })], full }).prove();
  assert.equal(proof.state, 'red');
  assert.match(proof.message, /Main's check at aaaaaaaa failed for a real reason: test part 1 of 4/);

  const fix = mainCheck({ sha: HEAD, ...going });
  const hub = github({ verify: [mainCheck({ at: 3, sha: LATER, ...failure(red()) }), fix], full, tick: () => Object.assign(fix, { status: 'completed', conclusion: 'success', jobs: green() }) });
  assert.equal((await hub.prove()).state, 'proven');
  const stays = github({ verify: [mainCheck({ at: 3, sha: LATER, ...failure(red()) }), mainCheck({ sha: HEAD, ...going })], full });
  assert.equal((await stays.prove()).state, 'red', 'the wait has an end');
  assert.equal(stays.state.paused, HEAD_CHECK_WAIT_MS);
});

test('a full check that passed for the same or the newest commit outvotes main\'s red check, because it holds the same tests', async () => {
  const same = await github({ verify: [mainCheck({ at: 3, ...failure(red('test part 3 of 4')) })], full: [fullCheck({ at: 2 })] }).prove();
  assert.equal(same.state, 'proven');
  assert.match(same.message, /Main's own check at bbbbbbbb failed for a real reason: test part 3 of 4/);
  const newest = await github({ verify: [mainCheck({ at: 3, ...failure(red()) })], full: [fullCheck({ sha: HEAD })] }).prove();
  assert.equal(newest.state, 'proven');
  const another = await github({ verify: [mainCheck({ sha: LATER, ...failure(red()) })], full: [fullCheck({ at: 2 })] }).prove();
  assert.equal(another.state, 'red');
});

test('the check of main\'s newest commit is waited for; on a busy main its newest finished check counts', async () => {
  const full = [fullCheck()];
  const newest = mainCheck({ sha: HEAD, at: 0.1, ...going });
  const quiet = github({ verify: [mainCheck({ at: 2 }), newest], full, tick: (state) => { if (state.paused >= 5 * 60_000) Object.assign(newest, { status: 'completed', conclusion: 'success', jobs: green() }); } });
  assert.match((await quiet.prove()).message, /its check passed at aaaaaaaa/);
  assert.equal(quiet.state.paused, 5 * 60_000);

  const turnsRed = mainCheck({ sha: HEAD, at: 0.1, ...going });
  assert.equal((await github({ verify: [mainCheck({ at: 2 }), turnsRed], full, tick: () => Object.assign(turnsRed, failure(red()), { status: 'completed' }) }).prove()).state, 'red');

  const busy = github({ verify: [mainCheck({ at: 2 }), mainCheck({ sha: HEAD, at: 0.1, ...going })], full, tick: (state) => { state.head = 'c'.repeat(40); } });
  const proof = await busy.prove();
  assert.equal(proof.state, 'proven');
  assert.match(proof.message, /its check passed at bbbbbbbb/);
  assert.equal(busy.state.paused, 60_000, 'main moved on, so waiting for its newest commit would never end');

  const slow = github({ verify: [mainCheck({ at: 2 }), mainCheck({ sha: HEAD, at: 0.1, ...going })], full });
  assert.equal((await slow.prove()).state, 'proven');
  assert.equal(slow.state.paused, HEAD_CHECK_WAIT_MS);
});

test('a newest check that only met a passing glitch or was cancelled is run again once, so a quiet main cannot block releases for good', async () => {
  for (const ended of [failure(red('test', GLITCH_LOG)), { conclusion: 'cancelled', jobs: [] }]) {
    const check = mainCheck({ sha: HEAD, at: 30, ...ended });
    const hub = github({ verify: [check], full: [fullCheck()], tick: () => { if (check.run_attempt === 2) Object.assign(check, { status: 'completed', conclusion: 'success', jobs: green() }); } });
    assert.equal((await hub.prove()).state, 'proven');
    assert.deepEqual(hub.state.writes, [['run', 'rerun', String(check.id), '--repo', REPOSITORY, '--failed']]);
  }
});

const cadenceRun = (waits, fields = {}) => item('release-cadence.yml', { jobs: [{ name: 'cut', conclusion: 'success' }, { name: waits ? `A ${waits} release waits until main is proven` : 'A  release waits until main is proven', conclusion: waits ? 'success' : 'skipped' }], ...fields });

test('a release waits only when the newest cadence run before this one left it waiting', async () => {
  const waiting = (...cadence) => { const hub = github({ cadence }); return waitingBump({ run: hub.run, repository: REPOSITORY, self: ids + 1, ...hub.clock }); };
  assert.equal(await waiting(), null);
  assert.equal(await waiting(cadenceRun('patch', { at: 3 }), cadenceRun('minor', { at: 2 })), 'minor');
  assert.equal(await waiting(cadenceRun('patch', { at: 3 }), cadenceRun(null, { at: 2 })), null, 'it was cut, or nothing was left to cut');
  assert.equal(await waiting(cadenceRun('minor', { at: 3, conclusion: 'failure' })), 'minor', 'a red main keeps it waiting for the fix');
  assert.equal(await waiting(cadenceRun('patch', { at: 3 }), cadenceRun(null, { at: 2, conclusion: 'cancelled' }), cadenceRun(null, { at: 1, conclusion: 'failure' })), 'patch',
    'a run that broke before it could tell loses nothing');
});

const workflow = (name) => YAML.parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'));

test('the cadence cuts only through the proof, says that a release waits, and is continued by the full check it waits for', () => {
  const { on, jobs } = workflow('release-cadence.yml');
  assert.deepEqual(Object.keys(on.workflow_dispatch.inputs), ['bump', 'full_check']);
  const cut = jobs.cut.steps.find((step) => step.run?.includes('npm run release -- "$BUMP"'));
  assert.equal(cut.env.RELEASE_CHECKS_TOKEN, '${{ github.token }}');
  assert.equal(cut.env.RELEASE_CONTINUES, "${{ inputs.full_check != '' }}");
  assert.doesNotMatch(JSON.stringify(jobs), /unproven/, 'only a person may release from an unproven main');
  assert.ok(cut.run.includes(`"${WAITING_EXIT_CODE}"`) && cut.run.includes(`"${RED_EXIT_CODE}"`));
  assert.ok(jobs.cut['timeout-minutes'] * 60_000 > HEAD_CHECK_WAIT_MS + 30 * 60_000, 'the wait for main fits inside the job');
  const decide = jobs.cut.steps.find((step) => step.id === 'decide');
  assert.equal(decide.env.FULL_CHECK, '${{ inputs.full_check }}');
  assert.match(decide.run, /node scripts\/release-readiness\.mjs "\$FULL_CHECK"/);
  assert.ok(decide.run.indexOf('release-hold.mjs') < decide.run.indexOf('release-readiness.mjs'), 'a hold comes first');

  const waits = jobs['release-waits'];
  assert.equal(waits.if, "${{ !cancelled() && needs.cut.outputs.waiting == 'true' }}");
  assert.equal(waits.needs, 'cut');
  for (const bump of ['patch', 'minor']) assert.equal(WAITING_JOB.exec(waits.name.replace('${{ needs.cut.outputs.bump }}', bump))?.[1], bump);

  const full = workflow('verify-full.yml').jobs;
  const next = full['release-continues'];
  assert.equal(next.needs, 'verification');
  assert.equal(next.if, "${{ !cancelled() && github.event_name == 'workflow_dispatch' && (github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/v')) }}");
  assert.equal(next['continue-on-error'], true);
  assert.deepEqual(next.permissions, { actions: 'write' });
  assert.match(next.steps[0].run, /gh workflow run "\$@" --repo "\$GITHUB_REPOSITORY" --ref main && return 0/);
  assert.match(next.steps[0].run, /^if \[ "\$GITHUB_REF" = "refs\/heads\/main" \]; then\n {2}start release-cadence\.yml -f full_check="\$GITHUB_RUN_ID" \|\| \{/m, 'the check of a tag proves nothing about main');
  assert.match(next.steps[0].run, /^start release-supervisor\.yml \|\| \{/m, 'a version already on main, or one whose tag was checked again by hand, goes on too');
  assert.equal(full.verification.needs.includes('release-continues'), false);
});
