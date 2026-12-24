import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { machineRetryAt, triesUsedUp } from './github-run-watch.mjs';
import { PROOF_JOB } from './release-github.mjs';
import { RELEASE_HOLD_LABEL } from './release-hold.mjs';
import { act, ATTACHES_APPS, attemptFailures, SUPERVISOR_LOGIN, checkSupervisorAwake, COMPLETE_WITHIN_MS, flakyNoteText, FAR_STEP_MS, FULL_CHECK_ATTEMPTS, FULL_CHECK_PAUSE_MS, MAX_RUN_ATTEMPTS, nextWake, planRelease, planVersion, readReleaseFacts, RELEASE_RERUNS, RERUN_WINDOW_MS, WAKE_MS } from './release-supervisor.mjs';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const S = 'a'.repeat(40);
const H = 'b'.repeat(40);
const ago = (minutes) => NOW - minutes * MINUTE;
/** What release-readiness.mjs says about the full checks of main; `minutes` ago the newest one began. */
const fullCheck = (state, { sha = S, minutes = 90, ...fields } = {}) => {
  const run = { id: 70, head_sha: sha, html_url: 'https://github.com/run/70', created_at: new Date(ago(minutes)).toISOString(), updated_at: new Date(ago(minutes - 60)).toISOString() };
  return { state, going: null, ended: run, ...(state === 'open' ? {} : { run }), ...(state === 'red' ? { why: 'First-use journey › Walk it: not ok 3' } : {}), ...fields };
};
const ctx = { now: NOW, mainSha: S, mainVersion: '3.50.0', fullCheck: fullCheck('green') };
const GLITCH = { glitch: true, summary: 'verify-main › Require successful exact-commit main-push verification (passing glitch: ECONNRESET)' };
const REAL = { glitch: false, summary: 'verify-main › Require successful exact-commit main-push verification: FAIL __tests__/flow.test.ts' };
const releaseRun = (fields = {}) => ({ id: 500, sha: S, titleSha: S, status: 'completed', conclusion: 'failure', attempt: 1,
  createdAt: ago(120), completedAt: ago(60), wrote: false, started: true, failedJobs: ['verify-main'], stoppedByPerson: false, label: 'Release run 500',
  failure: GLITCH, ...fields });
const version = (fields = {}) => ({ version: '3.50.0', tag: null, npm: 0, mainContainsOwner: true, runs: [], newerTag: null, issue: null,
  releasePr: null, evidence: [], sweeps: [], flakyNoted: false, bumpAgeMs: 60 * MINUTE, ...fields });
const kinds = (actions) => actions.map((action) => action.kind);
const green = (fields = {}) => ({ id: 1, status: 'completed', conclusion: 'success', attempt: 1, createdAt: ago(100), completedAt: ago(50), ...fields });
const released = (fields = {}) => version({
  tag: S, npm: 5,
  runs: [releaseRun({ status: 'completed', conclusion: 'success', wrote: true, completedAt: ago(60), failedJobs: [] })],
  children: { installer: green({ id: 601 }), image: green({ id: 602 }) },
  fullChecks: { 'verify-full.yml': green({ id: 701 }), 'scorecard-source.yml': green({ id: 702 }) },
  assets: ['flujo-setup.exe', 'source-lock.sbom.cdx.json', 'release-evidence.json', 'SHA256SUMS'],
  evidence: [{ ...green({ id: 801, createdAt: ago(55), completedAt: ago(20) }), ran: true }],
  sweeps: [{ ...green({ id: 901, createdAt: ago(55), completedAt: ago(20) }), ran: true }],
  ...fields,
});

test('rule 1: a version commit on main with no release run gets one once the release command had its chance', () => {
  assert.deepEqual(planVersion(version(), ctx).map(({ kind, sha }) => [kind, sha]), [['dispatch-release', S]]);
  assert.deepEqual(kinds(planVersion(version({ bumpAgeMs: 5 * MINUTE }), ctx)), ['wait']);
});

test('a release starts only from a commit a full check proved: it waits for a running one, and starts the missing one with a pause between them', () => {
  const moved = (check) => planVersion(version({ runs: [releaseRun({ attempt: 2, completedAt: ago(1), failure: REAL })] }), { ...ctx, mainSha: H, fullCheck: check });
  assert.deepEqual(kinds(moved(fullCheck('green'))), ['dispatch-release']);
  const old = moved(fullCheck('open', { minutes: 26 * 60 }));
  assert.deepEqual(old.map(({ kind, workflow, ref }) => [kind, workflow, ref]), [['dispatch', 'verify-full.yml', 'main'], ['wait', undefined, undefined]]);
  assert.deepEqual(kinds(planVersion(version(), { ...ctx, fullCheck: fullCheck('open', { ended: null }) })), ['dispatch', 'wait'], 'the same for a version whose run was never started');
  const going = moved(fullCheck('open', { going: { html_url: 'https://github.com/run/71' } }));
  assert.deepEqual(kinds(going), ['wait']);
  assert.match(going[0].why, /waits for a full check of main: https:\/\/github\.com\/run\/71 is going/);
  const justEnded = moved(fullCheck('open', { minutes: 70 }));
  assert.deepEqual(justEnded.map(({ kind, dueAt }) => [kind, dueAt]), [['wait', ago(70) + FULL_CHECK_PAUSE_MS]], 'it decided nothing, so the next one waits a little');
  assert.deepEqual(kinds(planVersion(version(), { ...ctx, fullCheck: undefined })), ['wait'], 'never on a guess');
});

test('a red full check of main is reported and holds the release back; once main moved on, the newest commit is checked again', () => {
  const plan = (check, mainSha) => planVersion(version(), { ...ctx, mainSha, fullCheck: check });
  const red = plan(fullCheck('red', { minutes: 200 }), S);
  assert.deepEqual(kinds(red), ['issue'], 'nothing changed, so another full check would say the same');
  assert.match(red[0].problems[0], /Main is red, so 3\.50\.0 is not released yet\. The full check at aaaaaaaa failed for a real reason: First-use journey › Walk it: not ok 3\..* Fix it on main\. The supervisor then/);
  assert.deepEqual(kinds(plan(fullCheck('red', { minutes: 60 }), H)), ['wait', 'issue']);
  assert.deepEqual(kinds(plan(fullCheck('red', { minutes: 130 }), H)), ['dispatch', 'wait', 'issue']);
  assert.deepEqual(kinds(plan(fullCheck('red', { going: { html_url: 'x' } }), H)), ['wait'], 'the check of the fix is going');
  const late = planVersion(version({ bumpAgeMs: COMPLETE_WITHIN_MS }), { ...ctx, fullCheck: fullCheck('open', { minutes: 30 }) });
  assert.match(late.find(({ kind }) => kind === 'issue').problems[0], /has been on main for more than 6 hours, and no full check has proved main since/);
});

test('a release run that only lacked the full check runs again once that check has passed, not before and not twice', () => {
  const refused = (fields = {}) => version({ runs: [releaseRun({ failedJobs: [PROOF_JOB], failure: REAL, completedAt: ago(60), ...fields })] });
  assert.deepEqual(planVersion(refused(), { ...ctx, fullCheck: fullCheck('green') }).map(({ kind, runId }) => [kind, runId]), [['rerun', 500]]);
  assert.deepEqual(kinds(planVersion(refused(), { ...ctx, fullCheck: fullCheck('open', { minutes: 26 * 60 }) })), ['dispatch', 'wait']);
  assert.deepEqual(kinds(planVersion(refused({ completedAt: ago(10) }), { ...ctx, fullCheck: fullCheck('green') })), ['issue'], 'it refused although the check had passed: running it again would not help');
  assert.deepEqual(kinds(planVersion(refused({ failedJobs: [PROOF_JOB, 'Refuse a red main'] }), { ...ctx, fullCheck: fullCheck('green') })), ['issue']);
});

test('never dispatches when any run exists for the version or npm holds part of it', () => {
  assert.equal(kinds(planVersion(version({ npm: 2 }), ctx)).includes('dispatch-release'), false);
  assert.equal(kinds(planVersion(version({ tag: S }), ctx)).includes('dispatch-release'), false);
  assert.equal(kinds(planVersion(version({ runs: [releaseRun({ status: 'in_progress', conclusion: null })] }), ctx)).includes('dispatch-release'), false);
  assert.deepEqual(kinds(planVersion(version({ npm: 2 }), ctx)), ['issue'], 'npm holding part of it with no run to finish it is reported');
});

test('rule 0: a second run for the version that has not started a job is cancelled', () => {
  const actions = planVersion(version({ runs: [releaseRun({ id: 501, status: 'queued', started: false }), releaseRun({ id: 500, status: 'in_progress' })] }), ctx);
  assert.deepEqual(actions.filter((action) => action.kind === 'cancel').map((action) => action.runId), [501]);
  assert.ok(kinds(actions).includes('wait'));
});

test('never reruns a run whose commit differs from its title: it starts the right one instead (#1616)', () => {
  const actions = planVersion(version({ bumpAgeMs: 2 * MINUTE, runs: [releaseRun({ sha: H, titleSha: S })] }), { ...ctx, mainSha: H });
  assert.deepEqual(actions.map(({ kind, sha }) => [kind, sha]), [['dispatch-release', H]]);
});

test('a failed run is rerun once, at once, and only for a passing glitch; a real failure opens an issue at once (#1823)', () => {
  assert.equal(RELEASE_RERUNS, 1);
  assert.deepEqual(kinds(planVersion(version({ runs: [releaseRun({ attempt: 1, completedAt: ago(1) })] }), ctx)), ['rerun']);
  const real = planVersion(version({ runs: [releaseRun({ attempt: 1, completedAt: ago(1), failure: REAL })] }), ctx);
  assert.deepEqual(kinds(real), ['issue'], 'the same step fails with the same error however often it runs');
  assert.match(real[0].problems[0], /failed for a real reason, so a rerun would fail the same way: verify-main .*FAIL __tests__\/flow\.test\.ts/);
  const unread = planVersion(version({ runs: [releaseRun({ attempt: 1, completedAt: ago(1), failure: undefined })] }), ctx);
  assert.deepEqual(kinds(unread), ['issue'], 'a failure that could not be read is never rerun on a guess');
  const twice = planVersion(version({ runs: [releaseRun({ attempt: 2, completedAt: ago(1) })] }), ctx);
  assert.deepEqual(kinds(twice), ['issue'], 'a glitch that comes back is not bad luck');
  assert.match(twice[0].problems[0], /already rerun once and failed again: verify-main ›/);
  const undecided = planVersion(version({ runs: [releaseRun({ attempt: 1, completedAt: ago(1), failure: { glitch: false, undecided: true, summary: 'test (its log could not be read: HTTP 404)' } })] }), ctx);
  assert.deepEqual(kinds(undecided), ['issue']);
  assert.match(undecided[0].problems[0], /Why it failed could not be read, and nothing is rerun on a guess; .*: test \(its log could not be read: HTTP 404\)/);
});

test('a half-published version is rerun only for a glitch too, never moved to another commit (#1823)', () => {
  const partly = version({ npm: 3, runs: [releaseRun({ attempt: 1, wrote: true, completedAt: ago(1) })] });
  assert.deepEqual(kinds(planVersion(partly, { ...ctx, mainSha: H })), ['rerun']);
  const real = version({ npm: 3, runs: [releaseRun({ attempt: 1, wrote: true, completedAt: ago(1), failure: REAL })] });
  assert.deepEqual(kinds(planVersion(real, { ...ctx, mainSha: H })), ['issue']);
});

test('a run past GitHub\'s rerun limits is reported for a person, not retried', () => {
  for (const run of [releaseRun({ attempt: 50 }), releaseRun({ attempt: 4, createdAt: NOW - 30 * 24 * 60 * MINUTE })]) {
    const actions = planVersion(version({ runs: [run] }), ctx);
    assert.deepEqual(kinds(actions), ['issue']);
    assert.match(actions[0].problems[0], /cannot be rerun any more/);
  }
});

test('a run a person cancelled is not restarted', () => {
  const actions = planVersion(version({ runs: [releaseRun({ conclusion: 'cancelled', stoppedByPerson: true })] }), ctx);
  assert.deepEqual(kinds(actions), ['issue']);
  assert.match(actions[0].problems[0], /cancelled, not stopped by a time limit, so it is not restarted/);
});

test('follows main to a fix only when nothing is on npm and no run ever started publishing', () => {
  const failedTwice = releaseRun({ attempt: 2, completedAt: ago(1) });
  const moved = { ...ctx, mainSha: H };
  assert.deepEqual(planVersion(version({ runs: [failedTwice] }), moved).map(({ kind, sha }) => [kind, sha]), [['dispatch-release', H]]);
  assert.deepEqual(kinds(planVersion(version({ runs: [{ ...failedTwice, attempt: 1 }] }), moved)), ['rerun'], 'a passing glitch is rerun first');
  assert.deepEqual(planVersion(version({ runs: [{ ...failedTwice, attempt: 1, failure: REAL }] }), moved).map(({ kind, sha }) => [kind, sha]), [['dispatch-release', H]],
    'a real failure moves to main at once, which may carry the fix');
  assert.deepEqual(kinds(planVersion(version({ runs: [failedTwice], mainContainsOwner: false }), moved)), ['issue']);
  assert.deepEqual(kinds(planVersion(version({ runs: [failedTwice] }), { ...moved, mainVersion: '3.50.1' })), [], 'main moved past the version: it is left unfinished');
  assert.equal(kinds(planVersion(version({ npm: 1, runs: [failedTwice] }), moved)).includes('dispatch-release'), false, 'npm showing any of it keeps it on its own commit');
});

test('a hidden accepted upload never lets the release move to a new commit', () => {
  const wrote = releaseRun({ attempt: 1, completedAt: ago(20), wrote: true });
  const actions = planVersion(version({ npm: 0, runs: [wrote] }), { ...ctx, mainSha: H });
  assert.deepEqual(kinds(actions), ['rerun'], 'the run that wrote owns the version even while npm shows nothing');
  assert.deepEqual(kinds(planVersion(version({ npm: 0, runs: [{ ...wrote, attempt: 2 }] }), { ...ctx, mainSha: H })), ['issue']);
});

test('the run that wrote to npm is the one acted on, never a newer one', () => {
  const actions = planVersion(version({ npm: 5, runs: [releaseRun({ id: 510, attempt: 1, completedAt: ago(1) }), releaseRun({ id: 500, attempt: 1, wrote: true, completedAt: ago(1) })] }), ctx);
  assert.deepEqual(actions.filter((action) => action.kind === 'rerun').map((action) => action.runId), [500]);
});

test('a release that went green on a supervisor rerun, with only skipped evidence runs, gets evidence and sweep dispatched', () => {
  const skipped = { ...green({ id: 800, createdAt: ago(200), completedAt: ago(200), conclusion: 'skipped' }), ran: false };
  const v = released({ evidence: [skipped], sweeps: [{ ...skipped, id: 900 }], fullChecks: {} });
  assert.deepEqual(planVersion(v, ctx).filter((action) => action.kind === 'dispatch').map((action) => action.workflow), ['release-evidence.yml', 'release-sweep.yml']);
});

test('a skipped evidence run from a failed attempt does not count, and a run that ran before the success does not either', () => {
  const before = { ...green({ id: 800, createdAt: ago(90), completedAt: ago(80) }), ran: true };
  const v = released({ evidence: [before], sweeps: [], fullChecks: {} });
  assert.deepEqual(planVersion(v, ctx).filter((action) => action.kind === 'dispatch').map((action) => action.workflow), ['release-evidence.yml', 'release-sweep.yml']);
  assert.deepEqual(kinds(planVersion(released({ evidence: [], sweeps: [], runs: [releaseRun({ conclusion: 'success', status: 'completed', wrote: true, completedAt: ago(5) })] }), ctx))
    .filter((kind) => kind === 'dispatch'), [], 'the release run starts them itself; the supervisor waits ten minutes first');
});

test('a full check on the tag that met a passing glitch is rerun, and evidence is collected again once it turns green', () => {
  const check = (fields) => released({ fullChecks: { 'verify-full.yml': green({ id: 701, conclusion: 'failure', attempt: 1, ...fields }), 'scorecard-source.yml': green({ id: 702 }) } });
  assert.deepEqual(planVersion(check({ failure: GLITCH }), ctx).filter((action) => action.kind === 'rerun').map((action) => action.runId), [701]);
  assert.deepEqual(kinds(planVersion(check({ failure: GLITCH, attempt: 3 }), ctx)), ['issue'], 'trouble that comes back three times is reported');
  const healed = released({ fullChecks: { 'verify-full.yml': green({ id: 701, attempt: 2, completedAt: ago(10) }), 'scorecard-source.yml': green({ id: 702 }) } });
  assert.deepEqual(planVersion(healed, ctx).filter((action) => action.kind === 'dispatch').map((action) => action.workflow), ['release-evidence.yml']);
  const collected = released({ fullChecks: healed.fullChecks, evidence: [{ ...green({ id: 802, createdAt: ago(5), completedAt: ago(1) }), ran: true }] });
  assert.equal(kinds(planVersion(collected, ctx)).includes('dispatch'), false, 'evidence collected after the green check is not started again');
});

test('a full check that failed for a real reason, or for one that could not be read, is reported at once and never rerun (#2004)', () => {
  const problem = (failure) => {
    const actions = planVersion(released({ fullChecks: { 'verify-full.yml': green({ id: 701, conclusion: 'failure', failedNow: ['Contributor guide (macos-latest)'], failure }), 'scorecard-source.yml': green({ id: 702 }) } }), ctx);
    assert.deepEqual(kinds(actions), ['issue']);
    return actions[0].problems.at(-1);
  };
  assert.match(problem({ glitch: false, summary: 'Contributor guide (macos-latest) › Follow it: not ok 630 - Jest suites that start a script' }),
    /ended failure after 1 attempt: .*Failed jobs: Contributor guide \(macos-latest\)\. It is not rerun: it failed for a real reason, .* only a newer version with the fix can pass .*: .*not ok 630/);
  assert.match(problem({ glitch: false, undecided: true, summary: 'test (its log could not be read: HTTP 404)' }), /Why it failed could not be read, .* reads it again on its next run: test \(its log/);
  assert.match(problem(undefined), /Why it failed could not be read/);
});

test('the full check selected is the one on the tag, so a nightly run on the same commit is never touched', () => {
  const v = released();
  assert.equal(kinds(planVersion(v, ctx)).includes('rerun'), false);
});

test('red evidence is rerun once, then kept loud in one issue until an evidence run passes', () => {
  const redOnce = released({ evidence: [{ ...green({ id: 801, createdAt: ago(55), conclusion: 'failure', attempt: 1 }), ran: true }] });
  assert.deepEqual(planVersion(redOnce, ctx).filter((action) => action.kind === 'rerun').map((action) => action.runId), [801]);
  const redTwice = released({ evidence: [{ ...green({ id: 801, createdAt: ago(55), conclusion: 'failure', attempt: 2 }), ran: true }] });
  const facts = { ...ctx, versions: [redTwice], evidenceRedIssue: null };
  assert.deepEqual(planRelease(facts).filter((action) => action.kind === 'evidence-red').map((action) => action.runId), [801]);
  assert.equal(kinds(planRelease(facts)).includes('close-issue'), false, 'the release issue does not close while its evidence is red');
  const passed = { ...ctx, versions: [released()], evidenceRedIssue: 77 };
  assert.deepEqual(planRelease(passed).filter((action) => action.kind === 'close-issue').map((action) => action.issue), [77]);
});

test('a complete release closes its issue and notes the checks that needed a rerun, once', () => {
  const v = released({ issue: { number: 42, hash: 'x' }, children: { installer: green({ id: 601, attempt: 2, label: 'installer.yml run 601', earlierFailures: ['Compile flujo-setup.exe'] }), image: green({ id: 602 }) } });
  const actions = planVersion(v, ctx);
  assert.deepEqual(kinds(actions), ['close-issue', 'flaky-note']);
  assert.match(actions[1].lines[0], /installer\.yml run 601 needed 2 attempts \(failed before: Compile flujo-setup\.exe\)/);
  assert.deepEqual(kinds(planVersion({ ...v, flakyNoted: true, issue: null }, ctx)), []);
  const missingAsset = released({ issue: { number: 42, hash: 'x' }, assets: ['flujo-setup.exe'] });
  assert.equal(kinds(planVersion(missingAsset, ctx)).includes('close-issue'), false);
});

test('an untagged version with nothing on npm is closed as superseded once a newer version is tagged', () => {
  const actions = planVersion(version({ newerTag: 'v3.50.1', issue: { number: 9, hash: 'x' }, runs: [releaseRun({ attempt: 9 })] }), { ...ctx, mainVersion: '3.50.1' });
  assert.deepEqual(actions.map(({ kind, issue }) => [kind, issue]), [['close-issue', 9]]);
  assert.deepEqual(kinds(planVersion(version({ newerTag: 'v3.50.1', npm: 2 }), ctx)), ['issue'], 'a half-published version is never dropped');
});

test('a release pull request left open for an hour is reported', () => {
  const pr = { number: 1700, headRefName: 'release/3.50.1', createdAt: ago(61) };
  const actions = planVersion(version({ version: '3.50.1', releasePr: pr }), ctx);
  assert.deepEqual(kinds(actions), ['issue']);
  assert.match(actions[0].problems[0], /#1700 has been open for more than an hour \(since 2026-12-10T10:59:00\.000Z\)/);
  const later = planVersion(version({ version: '3.50.1', releasePr: pr }), { ...ctx, now: NOW + 45 * MINUTE });
  assert.equal(later[0].hash, actions[0].hash, 'the issue changes only when what is wrong changes, not every quarter hour');
  assert.deepEqual(kinds(planVersion(version({ version: '3.50.1', releasePr: { ...pr, createdAt: ago(20) } }), ctx)), []);
});

test('the stop switch and a low GitHub allowance make a tick do nothing', () => {
  const busy = { ...ctx, versions: [version()] };
  assert.deepEqual(planRelease({ ...busy, hold: { held: true, reason: 'Releases are on hold by #1690.' } }), [{ kind: 'wait', why: 'Releases are on hold by #1690.' }]);
  assert.deepEqual(kinds(planRelease({ ...busy, callsLeft: 50 })), ['wait']);
  assert.deepEqual(kinds(planRelease({ ...busy, callsLeft: 4000 })), ['dispatch-release']);
});

function recorder() {
  const calls = [];
  return { calls, run: (command, args) => { calls.push(args); return ''; } };
}

test('comments only when what is wrong changes, assigns the owner, and a dry run writes nothing', async () => {
  const action = planVersion(version({ runs: [releaseRun({ attempt: 3, completedAt: ago(20) })] }), ctx).find(({ kind }) => kind === 'issue');
  const fresh = recorder();
  await act({ run: fresh.run, facts: { versions: [version()] }, actions: [action], log: () => {} });
  assert.deepEqual(fresh.calls.map((args) => args.slice(0, 2)), [['label', 'create'], ['issue', 'create']], 'the label is made first, so creating the issue cannot fail on it');
  assert.ok(fresh.calls[0].includes('--force'), 'making a label that exists is harmless');
  const created = fresh.calls[1];
  assert.equal(created[created.indexOf('--assignee') + 1], 'mario-andreschak');
  assert.equal(created[created.indexOf('--label') + 1], 'release-attention');
  assert.equal(created[created.indexOf('--title') + 1], 'Release 3.50.0 needs attention');
  assert.doesNotMatch(created[created.indexOf('--body') + 1], /@mario/, 'the owner is assigned, never @-mentioned');

  const same = recorder();
  await act({ run: same.run, facts: { versions: [version({ issue: { number: 42, hash: action.hash } })] }, actions: [action], log: () => {} });
  assert.deepEqual(same.calls, []);
  const changed = recorder();
  await act({ run: changed.run, facts: { versions: [version({ issue: { number: 42, hash: 'old' } })] }, actions: [action], log: () => {} });
  assert.deepEqual(changed.calls.map((args) => args.slice(0, 3)), [['issue', 'edit', '42'], ['issue', 'comment', '42']]);

  const dry = recorder();
  const printed = [];
  await act({ run: dry.run, facts: { versions: [version()] }, actions: planRelease({ ...ctx, versions: [version()] }), dryRun: true, log: (line) => printed.push(line) });
  assert.deepEqual(dry.calls, []);
  assert.match(printed[0], /^\[dry run\] dispatch-release 3\.50\.0/);
});

function actionsGitHub(attempts = {}) {
  const calls = [];
  const runs = new Map(Object.entries(attempts).map(([id, attempt]) => [id, { id: Number(id), status: 'completed', conclusion: 'failure', run_attempt: attempt }]));
  const run = (command, args) => {
    if (args[0] === 'api') return JSON.stringify(runs.get(args[1].split('/').at(-1)));
    calls.push(args);
    if (args[1] === 'rerun') Object.assign(runs.get(args[2]), { status: 'queued', conclusion: null, run_attempt: runs.get(args[2]).run_attempt + 1 });
    return '';
  };
  return { calls, run };
}

test('a rerun waits until GitHub shows the new attempt, and a run already past the planned attempt is not rerun again (#1662)', async () => {
  const fresh = actionsGitHub({ 500: 1 });
  await act({ run: fresh.run, facts: { versions: [] }, log: () => {}, wait: async () => {}, actions: [{ kind: 'rerun', runId: 500, attempt: 1, version: '3.50.0' }] });
  assert.deepEqual(fresh.calls, [['run', 'rerun', '500', '--repo', 'mario-andreschak/FLUJO', '--failed']]);
  const moved = actionsGitHub({ 500: 2 });
  const logs = [];
  await act({ run: moved.run, facts: { versions: [] }, log: (line) => logs.push(line), wait: async () => {}, actions: [{ kind: 'rerun', runId: 500, attempt: 1, version: '3.50.0' }] });
  assert.deepEqual(moved.calls, []);
  assert.match(logs.join('\n'), /Run 500 already moved past attempt 1; nothing to rerun/);
});

test('the actions carried out use the official repository and rerun only failed jobs', async () => {
  const github = actionsGitHub({ 500: 1 });
  await act({ run: github.run, facts: { versions: [] }, log: () => {}, wait: async () => {}, actions: [
    { kind: 'rerun', runId: 500, attempt: 1, version: '3.50.0' }, { kind: 'cancel', runId: 501, version: '3.50.0' },
    { kind: 'dispatch', workflow: 'release-sweep.yml', version: '3.50.0' }, { kind: 'dispatch', workflow: 'verify-full.yml', ref: 'main', version: '3.50.0' }, { kind: 'dispatch-release', version: '3.50.0', sha: S },
  ] });
  assert.deepEqual(github.calls, [
    ['run', 'rerun', '500', '--repo', 'mario-andreschak/FLUJO', '--failed'],
    ['run', 'cancel', '501', '--repo', 'mario-andreschak/FLUJO'],
    ['workflow', 'run', 'release-sweep.yml', '--repo', 'mario-andreschak/FLUJO', '--ref', 'main', '-f', 'version=3.50.0'],
    ['workflow', 'run', 'verify-full.yml', '--repo', 'mario-andreschak/FLUJO', '--ref', 'main'],
    ['workflow', 'run', 'publish-npm.yml', '--repo', 'mario-andreschak/FLUJO', '--ref', 'main', '-f', `expected_sha=${S}`, '-f', 'version=3.50.0'],
  ]);
});

test('the supervisor workflow keeps the schedule only as a backup and has only the permissions it needs', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/release-supervisor.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on.schedule, [{ cron: '7,22,37,52 * * * *' }], 'quarter hours off the full hour, when GitHub delays scheduled runs');
  assert.equal(workflow.on.workflow_run, undefined, 'release workflows start it from their own last job, reruns included');
  assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.type, 'boolean');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const job = workflow.jobs.supervise;
  assert.deepEqual(job.concurrency, { group: 'release-supervisor', 'cancel-in-progress': false }, 'only the tick waits in line, never the wait for the next run');
  assert.deepEqual(job.permissions, { contents: 'read', actions: 'write', issues: 'write', checks: 'read', 'pull-requests': 'read' });
  assert.ok(job['timeout-minutes'] <= 15);
  assert.ok(job.steps.some((step) => /node scripts\/release-supervisor\.mjs/.test(step.run ?? '')));
  const report = job.steps.find((step) => /Release supervisor fails/.test(step.run ?? ''));
  assert.equal(report?.if, 'failure() || cancelled()', 'a tick stopped by its time limit is reported too');
  assert.doesNotMatch(JSON.stringify(workflow), /secrets\./, 'the supervisor needs nothing but the built-in token');
});

test('a run the supervisor or the GitHub queue cancelled before it started never reads as stopped by a person (#1662)', () => {
  const cancelled = releaseRun({ id: 510, conclusion: 'cancelled', stoppedByPerson: true, started: false, completedAt: ago(14) });
  const working = releaseRun({ id: 500, status: 'in_progress', conclusion: null });
  assert.deepEqual(kinds(planVersion(version({ runs: [cancelled, working] }), ctx)), ['wait'], 'the next tick follows the run that is working');
  const failedLater = releaseRun({ id: 500, attempt: 1, completedAt: ago(1) });
  assert.deepEqual(planVersion(version({ runs: [cancelled, failedLater] }), ctx).map(({ kind, runId }) => [kind, runId]), [['rerun', 500]]);
});

test('a version main moved past with nothing published is left unfinished at once, and its issue is closed (#1662)', () => {
  const actions = planVersion(version({ issue: { number: 9, hash: 'x' }, runs: [releaseRun({ attempt: 4, completedAt: ago(120) })] }), { ...ctx, mainVersion: '3.50.1' });
  assert.deepEqual(actions.map(({ kind, issue }) => [kind, issue]), [['close-issue', 9]]);
  assert.match(actions[0].comment, /Left unfinished: main moved on to 3\.50\.1/);
  const running = planVersion(version({ runs: [releaseRun({ status: 'in_progress', conclusion: null })] }), { ...ctx, mainVersion: '3.50.1' });
  assert.deepEqual(kinds(running), ['wait'], 'a run still going may publish, so it is left alone');
});

test('a release whose run passed but whose installer, image or full checks never finished is reported, and an old issue is brought up to date (#1662)', () => {
  const late = released({ children: { installer: null, image: green({ id: 602 }) }, runs: [releaseRun({ conclusion: 'success', wrote: true, completedAt: NOW - COMPLETE_WITHIN_MS - MINUTE, failedJobs: [] })] });
  const reported = planVersion(late, ctx).find(({ kind }) => kind === 'issue');
  assert.match(reported.problems[0], /passed more than 6 hours ago, but these are still not done: the installer run\./);
  const fresh = released({ issue: { number: 42, hash: 'old' }, children: { installer: null, image: green({ id: 602 }) } });
  const updated = planVersion(fresh, ctx).find(({ kind }) => kind === 'issue');
  assert.match(updated.problems[0], /passed; still waiting for: the installer run\./);
  assert.equal(planVersion(released({ children: { installer: null, image: green({ id: 602 }) } }), ctx).some(({ kind }) => kind === 'issue'), false, 'normal progress opens no issue');
});

test('one failing step does not stop the others in the tick, and the tick still fails so it is reported (#1662)', async () => {
  const calls = [];
  const run = (command, args) => {
    calls.push(args);
    if (args[0] === 'workflow') throw new Error('HTTP 422: Workflow does not have workflow_dispatch trigger');
    return '';
  };
  await assert.rejects(act({ run, facts: { versions: [] }, log: () => {}, wait: async () => {}, actions: [
    { kind: 'dispatch', workflow: 'release-sweep.yml', version: '3.50.0' }, { kind: 'cancel', runId: 501, version: '3.50.0' },
  ] }), /1 of the planned steps failed; the others were carried out\. dispatch 3\.50\.0: HTTP 422/);
  assert.ok(calls.some((args) => args[1] === 'cancel'), 'the cancel after the failed dispatch still ran');
});

test('once the waiting budget of a tick is spent, a rerun that shows late is not waited for (#1662)', async () => {
  let clock = 0;
  const github = actionsGitHub({ 500: 1 });
  const stale = (command, args) => {
    if (args[0] === 'api') return JSON.stringify({ id: 500, status: 'completed', conclusion: 'failure', run_attempt: 1 });
    return github.run(command, args);
  };
  const logs = [];
  await act({ run: stale, facts: { versions: [] }, log: (line) => logs.push(line), now: () => clock, wait: async (ms) => { clock += ms; },
    actions: [{ kind: 'rerun', runId: 500, attempt: 1, version: '3.50.0' }, { kind: 'rerun', runId: 500, attempt: 1, version: '3.50.0' }] });
  assert.ok(clock <= 8 * MINUTE + 10_000, `the tick waited ${clock} ms, inside its budget`);
  assert.match(logs.join('\n'), /::warning::Run 500 was rerun, but GitHub did not show attempt 2/);
});

test('the supervisor failure issue closes itself on a green tick and is not commented on every failing one', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/release-supervisor.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs.supervise;
  const close = job.steps.find((step) => /gh issue close/.test(step.run ?? ''));
  assert.equal(close?.if, 'success() && !inputs.dry_run');
  const report = job.steps.find((step) => /Release supervisor fails/.test(step.run ?? ''));
  assert.doesNotMatch(report.run, /gh issue comment/);
});

test('a release whose tag GitHub refused opens one issue with the exact step and is not rerun until the tag exists (#1683)', () => {
  const refused = releaseRun({ wrote: true, failedJobs: ['finalize'], tagRefused: true, completedAt: ago(90) });
  const actions = planVersion(version({ npm: 5, runs: [refused] }), ctx);
  assert.deepEqual(kinds(actions), ['issue'], 'a rerun would be refused the same way');
  assert.ok(actions[0].problems[0].includes(`gh api repos/mario-andreschak/FLUJO/git/refs --method POST -f ref=refs/tags/v3.50.0 -f sha=${S}`));
  assert.match(actions[0].problems[0], /GitHub refused to create the release tag v3\.50\.0/);
  const tagged = planVersion(version({ npm: 5, tag: S, runs: [refused], issue: { number: 9, hash: actions[0].hash } }), ctx);
  assert.deepEqual(tagged.filter(({ kind }) => kind === 'rerun').map(({ runId }) => runId), [500], 'once the tag exists, finalize is rerun and finishes from it');
});

// --- Reading GitHub: every recent tag, and cancels by the queue or by a person (#1684) -----

const REPO = 'repos/mario-andreschak/FLUJO/';
const iso = (minutes) => new Date(ago(minutes)).toISOString();
const job = (fields = {}) => ({ id: 1, name: 'verify-main', status: 'completed', conclusion: 'success', started_at: iso(100), completed_at: iso(90), steps: [{}], ...fields });
const listed = (fields = {}) => ({ id: 500, status: 'completed', conclusion: 'failure', run_attempt: 1, head_sha: S, head_branch: 'main', event: 'workflow_dispatch',
  display_title: `Release FLUJO 3.50.0 at ${S}`, created_at: iso(120), run_started_at: iso(120), updated_at: iso(60), ...fields });

const MAIN_FULL_CHECK = { id: 70, path: '.github/workflows/verify-full.yml', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: S, run_attempt: 1,
  created_at: iso(200), updated_at: iso(140), html_url: 'https://github.com/run/70' };
/** A read-only GitHub that answers from tables; any endpoint it does not know fails the test. */
function readOnlyGitHub({ tags = {}, runs = {}, jobs = {}, attempts = {}, annotations = {}, assets = {}, logs = {}, mainVersion = '3.50.0', issues = {}, closedBy = {}, mainFullChecks = [MAIN_FULL_CHECK] }) {
  const calls = [];
  const run = (command, args) => {
    assert.equal(command, 'gh');
    calls.push(args.join(' '));
    if (args[0] === 'issue') return JSON.stringify(issues[`${args[args.indexOf('--label') + 1]}/${args[args.indexOf('--state') + 1]}`] ?? []);
    if (args[0] === 'pr') return '[]';
    const endpoint = args[1].replace(REPO, '');
    if (/\/issues\/\d+\/comments/.test(args.at(-1))) return '[[]]';
    const issue = /^issues\/(\d+)$/.exec(endpoint);
    if (issue) {
      const { login, reason = 'completed' } = typeof closedBy[issue[1]] === 'string' ? { login: closedBy[issue[1]] } : closedBy[issue[1]] ?? {};
      return JSON.stringify({ closed_by: { login }, state_reason: reason });
    }
    if (endpoint === 'rate_limit') return JSON.stringify({ remaining: 5000 });
    if (endpoint === 'labels/release-hold') return JSON.stringify({ name: 'release-hold' });
    if (endpoint === 'git/ref/heads/main') return S;
    if (endpoint.startsWith('contents/package.json')) return JSON.stringify({ content: Buffer.from(JSON.stringify({ version: mainVersion })).toString('base64') });
    if (endpoint === 'git/matching-refs/tags/v') return JSON.stringify(Object.keys(tags).map((name) => ({ ref: `refs/tags/${name}` })));
    if (endpoint.startsWith('git/ref/tags/')) {
      const tag = tags[endpoint.slice('git/ref/tags/'.length)];
      if (!tag) throw Object.assign(new Error('gh: Not Found'), { stderr: 'gh: Not Found (HTTP 404)' });
      return JSON.stringify({ object: { type: 'commit', sha: tag.sha } });
    }
    if (endpoint.startsWith('commits/')) return JSON.stringify({ commit: { committer: { date: Object.values(tags).find((tag) => tag.sha === endpoint.slice(8)).date } } });
    if (endpoint.startsWith('commits?')) return '[]';
    if (endpoint.startsWith('compare/')) return 'identical';
    const list = /^actions\/workflows\/([\w-]+\.yml)\/runs\?/.exec(endpoint);
    if (list && args.includes('--jq')) return JSON.stringify(mainFullChecks);
    if (list) return JSON.stringify({ workflow_runs: runs[list[1]] ?? [] });
    const attempt = /^actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(endpoint);
    if (attempt?.[1] === String(MAIN_FULL_CHECK.id)) return JSON.stringify({ jobs: [job({ id: 70, name: 'verification' })] });
    if (attempt) return JSON.stringify({ jobs: attempts[`${attempt[1]}/${attempt[2]}`] ?? [] });
    const all = /^actions\/runs\/(\d+)\/jobs/.exec(endpoint);
    if (all && args.includes('--paginate')) {
      return Object.entries(attempts).filter(([key]) => key.startsWith(`${all[1]}/`)).flatMap(([key, list]) => list.map((entry) => ({ ...entry, run_attempt: Number(key.split('/')[1]) })))
        .filter((entry) => ['failure', 'timed_out', 'cancelled'].includes(entry.conclusion)).map((entry) => JSON.stringify(entry)).join('\n');
    }
    if (all) return JSON.stringify({ jobs: jobs[all[1]] ?? [] });
    const log = /^actions\/jobs\/(\d+)\/logs/.exec(endpoint);
    if (log) return logs[log[1]] ?? '';
    const notes = /^check-runs\/(\d+)\/annotations/.exec(endpoint);
    if (notes) return JSON.stringify(annotations[notes[1]] ?? []);
    if (endpoint.startsWith('releases/tags/')) return JSON.stringify({ assets: (assets[endpoint.slice('releases/tags/'.length)] ?? []).map((name) => ({ name })) });
    throw new Error(`unexpected GitHub call: ${args.join(' ')}`);
  };
  return { run, calls };
}
const readFacts = (github, options = {}) => readReleaseFacts({ run: github.run, onNpm: () => [], published: () => [], wait: async () => {}, now: NOW, ...options });

test('every recent tag stays watched, not only the newest: an older one still missing its installer is reported (#1684)', async () => {
  const T = 'c'.repeat(40);
  const passed = (version, sha, id) => listed({ id, conclusion: 'success', head_sha: sha, display_title: `Release FLUJO ${version} at ${sha}` });
  const onTag = (tag, id) => ({ id, status: 'completed', conclusion: 'success', run_attempt: 1, head_branch: tag, created_at: iso(500), updated_at: iso(400) });
  const github = readOnlyGitHub({
    mainVersion: '3.50.1',
    tags: { 'v3.50.1': { sha: T, date: iso(60) }, 'v3.50.0': { sha: S, date: iso(10 * 60) }, 'v3.49.0': { sha: H, date: iso(5 * 24 * 60) } },
    runs: {
      'publish-npm.yml': [passed('3.50.1', T, 520), passed('3.50.0', S, 500)],
      'installer.yml': [onTag('v3.50.1', 611)],
      'publish-image.yml': [onTag('v3.50.1', 621), onTag('v3.50.0', 622)],
      'verify-full.yml': [onTag('v3.50.1', 711), onTag('v3.50.0', 712)],
      'scorecard-source.yml': [onTag('v3.50.1', 721), onTag('v3.50.0', 722)],
    },
    jobs: { 500: [job({ name: 'publish', steps: [{ name: 'Publish packages', started_at: iso(100), conclusion: 'success' }] })] },
  });
  const facts = await readFacts(github);
  assert.deepEqual(facts.versions.map((v) => v.version), ['3.50.1', '3.50.0'], 'a tag older than a day past the newest is left alone');
  const older = facts.versions.find((v) => v.version === '3.50.0');
  assert.equal(older.children.installer, null);
  const late = planVersion({ ...older, runs: older.runs.map((entry) => ({ ...entry, completedAt: NOW - COMPLETE_WITHIN_MS - MINUTE })) }, facts);
  assert.match(late.find(({ kind }) => kind === 'issue').problems[0], /still not done: the installer run, source-lock/);
});

test('a release run GitHub\'s queue cancelled before it started counts as no run, or reruns the attempt before it (#1684)', async () => {
  // First attempt cancelled in the queue: GitHub lists no job at all.
  const first = readOnlyGitHub({ runs: { 'publish-npm.yml': [listed({ id: 510, conclusion: 'cancelled' })] } });
  const fresh = await readFacts(first);
  assert.deepEqual(fresh.versions[0].runs.map(({ queueCancelled, stoppedByPerson }) => [queueCancelled, stoppedByPerson]), [[true, false]]);
  assert.deepEqual(planRelease(fresh).map(({ kind }) => kind), ['dispatch-release'], 'nothing ran, so a new run is started');

  // A rerun cancelled in the queue: the job it took over started before the attempt did, and the rerun job never ran.
  const rerun = listed({ id: 500, conclusion: 'cancelled', run_attempt: 2, run_started_at: iso(30), updated_at: iso(1) });
  const second = readOnlyGitHub({
    runs: { 'publish-npm.yml': [rerun] },
    jobs: { 500: [job({ id: 1, name: 'prepare' }), job({ id: 2, conclusion: 'failure' })] },
    attempts: { '500/2': [job({ id: 3, name: 'prepare', started_at: iso(100) }), job({ id: 4, conclusion: 'cancelled', started_at: iso(1), completed_at: iso(1), steps: [] })] },
  });
  const facts = await readFacts(second);
  assert.equal(facts.versions[0].runs[0].stoppedByPerson, false);
  assert.deepEqual(planRelease(facts).map(({ kind, runId, attempt }) => [kind, runId, attempt]), [['rerun', 500, 2]], 'rerun at once, without another pause');
  assert.deepEqual(kinds(planRelease({ ...facts, releaseQueued: true })), ['wait'], 'never while another release run waits in the queue, which the rerun would cancel');
  assert.equal(second.calls.some((call) => call.includes('annotations')), false, 'a cancel in the queue needs no annotations');
});

test('a release run that stopped itself because main was red goes on at main\'s next commit, also when its job reads "cancelled" (#1842)', async () => {
  const stopped = [job({ id: 7, name: 'verify-main', conclusion: 'cancelled', steps: [{ name: 'Require successful exact-commit main-push verification', conclusion: 'failure' }] }),
    job({ id: 8, name: 'publish', conclusion: 'cancelled', steps: [] })];
  const github = readOnlyGitHub({
    runs: { 'publish-npm.yml': [listed({ id: 500, conclusion: 'cancelled', head_sha: 'c'.repeat(40), updated_at: iso(1) })] },
    jobs: { 500: stopped }, attempts: { '500/1': stopped },
  });
  const facts = await readFacts(github);
  assert.equal(facts.versions[0].runs[0].stoppedByPerson, false);
  assert.deepEqual(kinds(planRelease(facts)), ['dispatch-release']);
  assert.equal(facts.fullCheck.state, 'green');

  const unchecked = readOnlyGitHub({ runs: { 'publish-npm.yml': [listed({ id: 500, conclusion: 'cancelled', head_sha: 'c'.repeat(40), updated_at: iso(1) })] }, jobs: { 500: stopped }, attempts: { '500/1': stopped }, mainFullChecks: [] });
  const later = planRelease(await readFacts(unchecked));
  assert.deepEqual(kinds(later), ['dispatch', 'wait'], 'main\'s next commit is released only after a full check');
  assert.equal(nextWake({ now: NOW, versions: [] }, later), WAKE_MS, 'the release stays in flight meanwhile');
});

test('a person who cancels a release run after one of its jobs hit its time limit still stops it (#1684)', async () => {
  const github = readOnlyGitHub({
    runs: { 'publish-npm.yml': [listed({ id: 500, conclusion: 'cancelled', updated_at: iso(1) })] },
    jobs: { 500: [job({ id: 7, conclusion: 'cancelled' }), job({ id: 8, name: 'prepare', conclusion: 'cancelled' })] },
    attempts: { '500/1': [job({ id: 7, conclusion: 'cancelled' }), job({ id: 8, name: 'prepare', conclusion: 'cancelled' })] },
    annotations: {
      7: [{ message: 'The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 90 minutes.' }],
      8: [{ message: 'The run was canceled by @flujo-app.' }],
    },
  });
  const facts = await readFacts(github);
  assert.equal(facts.versions[0].runs[0].stoppedByPerson, true);
  const actions = planRelease(facts);
  assert.deepEqual(kinds(actions), ['issue']);
  assert.match(actions[0].problems[0], /cancelled, not stopped by a time limit, so it is not restarted/);
});

test('an older tag stays watched for a day after its release passed, not after its commit (#1684)', async () => {
  const [T, U] = ['c'.repeat(40), 'd'.repeat(40)];
  const passed = (version, sha, id, minutes) => listed({ id, conclusion: 'success', head_sha: sha, display_title: `Release FLUJO ${version} at ${sha}`, updated_at: iso(minutes) });
  const github = readOnlyGitHub({
    mainVersion: '3.50.2',
    tags: { 'v3.50.2': { sha: T, date: iso(60) }, 'v3.50.1': { sha: U, date: iso(48 * 60) }, 'v3.50.0': { sha: S, date: iso(47 * 60) } },
    runs: { 'publish-npm.yml': [passed('3.50.2', T, 530, 30), passed('3.50.1', U, 520, 5 * 60), passed('3.50.0', S, 500, 30 * 60)] },
  });
  const facts = await readFacts(github);
  assert.deepEqual(facts.versions.map((v) => v.version), ['3.50.2', '3.50.1'], 'reruns made 3.50.1 pass 5 hours ago; 3.50.0 passed 30 hours ago');
});

test('once the tag stands on a run that passed, the runs that failed before it are not read again (#1684)', async () => {
  const github = readOnlyGitHub({
    tags: { 'v3.50.0': { sha: S, date: iso(60) } },
    runs: { 'publish-npm.yml': [listed({ id: 501, conclusion: 'success' }), listed({ id: 500, conclusion: 'failure', head_sha: H, display_title: `Release FLUJO 3.50.0 at ${H}` })] },
    jobs: { 501: [job({ name: 'publish' })] },
  });
  const facts = await readFacts(github);
  assert.deepEqual(facts.versions[0].runs.map((entry) => entry.id), [501]);
  assert.equal(github.calls.some((call) => call.includes('actions/runs/500/')), false);
});

test('a first attempt whose jobs GitHub lists but never ran counts as no run, and a person stopping a later attempt that runs stops it (#1684)', async () => {
  const listedOnly = readOnlyGitHub({
    runs: { 'publish-npm.yml': [listed({ id: 510, conclusion: 'cancelled' })] },
    jobs: { 510: [job({ id: 5, conclusion: 'cancelled', started_at: iso(1), completed_at: iso(1), steps: [] })] },
    attempts: { '510/1': [job({ id: 5, conclusion: 'cancelled', started_at: iso(1), completed_at: iso(1), steps: [] })] },
  });
  const fresh = await readFacts(listedOnly);
  assert.deepEqual(fresh.versions[0].runs.map(({ started, queueCancelled }) => [started, queueCancelled]), [[true, true]], 'only the attempt\'s own jobs tell');
  assert.deepEqual(kinds(planRelease(fresh)), ['dispatch-release']);

  const stopped = readOnlyGitHub({
    runs: { 'publish-npm.yml': [listed({ id: 500, conclusion: 'cancelled', run_attempt: 2, run_started_at: iso(30), updated_at: iso(1) })] },
    jobs: { 500: [job({ id: 1, name: 'prepare' }), job({ id: 2, conclusion: 'failure' })] },
    attempts: { '500/2': [job({ id: 3, name: 'prepare' }), job({ id: 4, conclusion: 'cancelled', started_at: iso(29), completed_at: iso(1) })] },
    annotations: { 4: [{ message: 'The run was canceled by @flujo-app.' }] },
  });
  const facts = await readFacts(stopped);
  assert.deepEqual(facts.versions[0].runs.map(({ queueCancelled, stoppedByPerson }) => [queueCancelled, stoppedByPerson]), [[false, true]]);
  assert.deepEqual(kinds(planRelease(facts)), ['issue']);
});

test('a release run waiting in the queue holds back every rerun or start that would cancel it, and one joins per tick (#1684)', async () => {
  const github = readOnlyGitHub({
    runs: { 'publish-npm.yml': [listed({ id: 600, status: 'pending', conclusion: null, display_title: `Release FLUJO 3.49.9 at ${H}` }), listed({ id: 500, completedAt: iso(30) })] },
    jobs: { 500: [job({ conclusion: 'failure' })] },
    attempts: { '500/1': [job({ conclusion: 'failure' })] },
  });
  const facts = await readFacts(github);
  assert.equal(facts.publishing, 600, 'a release run waiting in the queue is a release going (#1823)');
  assert.deepEqual(kinds(planRelease(facts)), ['wait']);
  assert.deepEqual(kinds(planRelease({ ...ctx, versions: [version({ runs: [releaseRun({ completedAt: ago(1) })] })], releaseQueued: true })), ['wait']);
  const two = planRelease({ ...ctx, versions: [version({ runs: [releaseRun({ completedAt: ago(1) })] }), version({ version: '3.49.9', npm: 2, runs: [releaseRun({ id: 499, wrote: true, completedAt: ago(1) })] })] });
  assert.deepEqual(kinds(two), ['rerun', 'wait'], 'the second would cancel the first in the queue');
});

test('a release run with work left stops the supervisor; one whose only job left is its wake-up job does not (#1823)', async () => {
  const going = listed({ id: 600, status: 'in_progress', conclusion: null });
  const busy = readOnlyGitHub({ runs: { 'publish-npm.yml': [going] }, jobs: { 600: [job({ name: 'prepare', status: 'in_progress', conclusion: null })] } });
  const facts = await readFacts(busy);
  assert.equal(facts.publishing, 600);
  assert.deepEqual(facts.versions, []);
  assert.match(planRelease(facts)[0].why, /release run 600 is going .* it starts the supervisor when it ends/);
  assert.equal(nextWake(facts, planRelease(facts)), null, 'the chain stops; the run\'s wake-up job restarts it');
  const ending = readOnlyGitHub({ runs: { 'publish-npm.yml': [going] }, jobs: { 600: [job({ name: 'finalize' }), job({ id: 2, name: 'Wake the release supervisor', status: 'in_progress', conclusion: null })] } });
  assert.equal((await readFacts(ending)).publishing, undefined, 'the wake-up job of the run that just ended is what started this tick');
});

test('the follow-up workflows and the next-run job leave the supervisor alone while a release run is going (#1823)', () => {
  for (const name of ['installer', 'publish-image']) {
    assert.match(workflowFile(name).jobs['wake-release-supervisor'].steps[0].run, /publish-npm\.yml.*\n.*if \[ "\$going" != "0" \]; then .*exit 0; fi/, name);
  }
  assert.match(workflowFile('release-supervisor').jobs['next-run'].steps[0].run, /if \[ "\$\(releasing\)" != "0" \]; then .*exit 0; fi/);
});

// --- The supervisor starts itself while a release is in flight (#1684) -----

test('while a release is in flight the next run starts when the next step is due, and at least every 15 minutes (#1684)', () => {
  const at = (v, facts = {}) => { const all = { ...ctx, versions: [v], ...facts }; return nextWake(all, planRelease(all)); };
  assert.equal(at(version({ runs: [releaseRun({ attempt: 2, completedAt: ago(10) })] })), null, 'a run that failed after its one rerun waits on a person or main\'s next commit (#1823)');
  assert.equal(at(version({ runs: [releaseRun({ attempt: 1, completedAt: ago(10), failure: REAL })] }), { mainSha: S }), null, 'so does a real failure');
  assert.equal(at(version({ runs: [releaseRun({ status: 'in_progress', conclusion: null })] }), { publishing: 500 }), null,
    'while a release run is going, its own wake-up job starts the supervisor, nothing else does (#1823)');
  assert.equal(at(version({ runs: [releaseRun({ status: 'in_progress', conclusion: null })] })), WAKE_MS);
  assert.equal(at(version({ bumpAgeMs: 12 * MINUTE })), 3 * MINUTE, 'the release command has 15 minutes to start the run');
  const justPassed = released({ runs: [releaseRun({ conclusion: 'success', wrote: true, completedAt: ago(2), failedJobs: [] })], evidence: [], sweeps: [] });
  assert.equal(at(justPassed), 8 * MINUTE, 'evidence and sweep are started 10 minutes after the release run passed');
  assert.equal(at(released({ children: { installer: { ...green({ id: 601 }), status: 'in_progress', conclusion: null }, image: green({ id: 602 }) } })), WAKE_MS);
  assert.equal(at(version({ runs: [releaseRun({ attempt: 1, completedAt: ago(1) })] })), WAKE_MS, 'a run rerun now wakes the supervisor itself when it ends');
  assert.equal(at(released()), null, 'a finished release waits on nobody');
  const sweepNeverShows = released({ runs: [releaseRun({ conclusion: 'success', wrote: true, completedAt: ago(120), failedJobs: [] })], sweeps: [] });
  assert.equal(at(sweepNeverShows), WAKE_MS, 'a follow-up started but never shown is looked at again in 15 minutes, not every minute');
  assert.equal(at({ ...sweepNeverShows, runs: [releaseRun({ conclusion: 'success', wrote: true, completedAt: NOW - COMPLETE_WITHIN_MS - MINUTE, failedJobs: [] })] }), null,
    'after 6 hours the issue says what is missing, and the chain stops');
  assert.equal(at(version({ runs: [releaseRun({ conclusion: 'cancelled', stoppedByPerson: true })] })), null, 'only a person can move a cancelled release on');
  assert.equal(nextWake({ ...ctx, versions: [], hold: { held: true, reason: 'held' } }, planRelease({ ...ctx, versions: [], hold: { held: true, reason: 'held' } })), null, 'a hold can last for days, and closing its issue starts the supervisor');
});

test('a full check that stays red keeps no machine asleep: only a newer version can turn it green (3.51.4)', () => {
  const at = (v) => { const all = { ...ctx, versions: [v] }; return nextWake(all, planRelease(all)); };
  const red = (fields) => released({ fullChecks: { 'verify-full.yml': { ...green({ id: 701, conclusion: 'failure' }), failedNow: ['Contributor guide (macos-latest)'], ...fields }, 'scorecard-source.yml': green({ id: 702 }) } });
  assert.equal(at(red({ failure: REAL })), null, 'it failed for a real reason, and the tag runs the same code again');
  assert.equal(at(red({ failure: GLITCH, attempt: FULL_CHECK_ATTEMPTS })), null, 'its tries are used up');
  assert.equal(at(red({ stoppedByPerson: true })), null, 'a person stopped it');
  assert.equal(at(red({ failure: GLITCH })), WAKE_MS, 'it is rerun now');
  assert.equal(at(red({ failure: { glitch: false, undecided: true, summary: 'its log could not be read' } })), WAKE_MS, 'its log is read again');
  assert.equal(at({ ...red({ failure: REAL }), assets: [] }), WAKE_MS, 'the release files are still coming');
  assert.equal(at({ ...red({ failure: REAL }), desktopApp: { ...green({ id: 603 }), status: 'in_progress', conclusion: null } }), WAKE_MS, 'the desktop apps are still being built');
});

test('lifting a hold starts the supervisor, whether its issue is closed, deleted or loses the label', () => {
  const { on, permissions, jobs } = workflowFile('release-hold-lifted');
  assert.deepEqual(on, { issues: { types: ['closed', 'deleted', 'unlabeled'] } });
  assert.deepEqual(permissions, {});
  const { start } = jobs;
  const starts = (event) => new Function('github', 'contains', `return ${start.if.replaceAll('issue.labels.*.name', 'issue.labels.map((label) => label.name)')}`)(
    { repository: 'mario-andreschak/FLUJO', event }, (list, value) => list.includes(value));
  const labels = (...names) => names.map((name) => ({ name }));
  assert.equal(starts({ action: 'closed', issue: { labels: labels('NEW ISSUE', RELEASE_HOLD_LABEL) } }), true);
  assert.equal(starts({ action: 'unlabeled', label: { name: RELEASE_HOLD_LABEL }, issue: { labels: labels('NEW ISSUE') } }), true);
  assert.equal(starts({ action: 'closed', issue: { labels: labels('bug') } }), false);
  assert.equal(starts({ action: 'unlabeled', label: { name: 'bug' }, issue: { labels: labels('NEW ISSUE') } }), false);
  assert.deepEqual(start.permissions, { actions: 'write' });
  assert.match(start.steps[0].run, /gh workflow run release-supervisor\.yml --repo "\$GITHUB_REPOSITORY" --ref main/);
});

test('a release run cancelled before it started counts as no run even though its wake-up job ran (#1684)', async () => {
  const github = readOnlyGitHub({
    runs: { 'publish-npm.yml': [listed({ id: 510, conclusion: 'cancelled' })] },
    jobs: { 510: [job({ id: 9, name: 'Wake the release supervisor' })] },
    attempts: { '510/1': [job({ id: 9, name: 'Wake the release supervisor' })] },
  });
  const facts = await readFacts(github);
  assert.deepEqual(facts.versions[0].runs.map(({ started, queueCancelled }) => [started, queueCancelled]), [[false, true]]);
  assert.deepEqual(kinds(planRelease(facts)), ['dispatch-release']);
});

const RELEASE_WORKFLOWS = ['publish-npm', 'publish-image', 'installer', 'scorecard-source', 'release-evidence'];
const workflowFile = (name) => YAML.parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('every release workflow wakes the supervisor when it ends, however it ended, and never turns red for it (#1684)', () => {
  for (const name of RELEASE_WORKFLOWS) {
    const { jobs } = workflowFile(name);
    const wake = jobs['wake-release-supervisor'];
    assert.equal(wake?.name, 'Wake the release supervisor', name);
    assert.match(wake.if, /^always\(\) && github\.repository == 'mario-andreschak\/FLUJO'/, name);
    const others = Object.keys(jobs).filter((id) => id !== 'wake-release-supervisor');
    const upstream = (id, seen = new Set()) => { for (const need of [jobs[id].needs ?? []].flat()) if (!seen.has(need)) { seen.add(need); upstream(need, seen); } return seen; };
    assert.deepEqual(others.filter((id) => !upstream('wake-release-supervisor').has(id)), [], `${name}: it waits for every other job`);
    assert.deepEqual(wake.permissions, { actions: 'write' }, name);
    assert.ok(wake['timeout-minutes'] <= 5, name);
    const [step] = wake.steps;
    assert.match(step.run, /gh workflow run release-supervisor\.yml --repo "\$GITHUB_REPOSITORY" --ref main/, name);
    assert.doesNotMatch(step.run, /exit 1/, `${name}: a red wake-up would make the release run red and rerun it`);
  }
});

test('each supervisor run that leaves a release in flight starts the next one, and steps aside for a newer run (#1684)', () => {
  const workflow = workflowFile('release-supervisor');
  assert.equal(workflow['run-name'], "${{ inputs.dry_run && 'Release supervisor dry run' || 'Release supervisor' }}", 'a dry run never carries the chain');
  const next = workflow.jobs['next-run'];
  assert.equal(next.name, 'Start the next supervisor run');
  assert.equal(next.needs, 'supervise');
  assert.equal(next.if, "always() && !inputs.dry_run && needs.supervise.outputs.in_flight != 'false'", 'a run that failed before it could tell still starts the next');
  assert.equal(workflow.jobs.supervise.outputs.wake_after_seconds, '${{ steps.tick.outputs.wake_after_seconds }}');
  assert.ok(next['timeout-minutes'] * 60 > WAKE_MS / 1000 + 5 * 60, 'the longest wait fits inside its time limit');
  assert.match(next.steps[0].run, /select\(\.id > \$RUN_ID and \.display_title == \\"Release supervisor\\"\)/);
  assert.match(next.steps[0].run, /gh workflow run release-supervisor\.yml --repo "\$GITHUB_REPOSITORY" --ref main/);
});

test('every push to main starts the supervisor again when it stopped waking up, and never fails for it (#1684)', () => {
  const workflow = workflowFile('close-issues-on-push');
  assert.deepEqual(workflow.on.push.branches, ['main']);
  const job = workflow.jobs['release-supervisor-awake'];
  assert.equal(job.if, "github.repository == 'mario-andreschak/FLUJO'");
  assert.equal(job['continue-on-error'], true);
  assert.deepEqual(job.permissions, { contents: 'read', actions: 'write', issues: 'write' });
  assert.ok(job.steps.some((step) => step.run === 'node scripts/release-supervisor.mjs --check-awake'));
});

function supervisorGitHub({ runs, jobs = [], jobsOf = {}, openIssues = [], fail = null }) {
  const calls = [];
  const run = (command, args) => {
    calls.push(args);
    if (fail && args[0] === fail) throw new Error('HTTP 422: Unprocessable Entity');
    if (args[0] === 'api' && args[1].includes('/workflows/release-supervisor.yml/runs')) return JSON.stringify({ workflow_runs: runs });
    const runJobs = /\/actions\/runs\/(\d+)\/jobs/.exec(args[1]);
    if (args[0] === 'api' && runJobs) return JSON.stringify({ jobs: jobsOf[runJobs[1]] ?? jobs });
    if (args[0] === 'issue' && args[1] === 'list') {
      const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : null;
      return JSON.stringify(openIssues.filter((issue) => !label || (issue.labels ?? []).includes(label)));
    }
    return '';
  };
  return { run, writes: () => calls.filter((args) => args[0] !== 'api' && args[1] !== 'list') };
}
const tick = (fields) => ({ id: 900, display_title: 'Release supervisor', status: 'completed', conclusion: 'success', created_at: iso(70), updated_at: iso(50), ...fields });
const started = [{ name: 'Start the next supervisor run', conclusion: 'success' }];
const awake = async (github, logs = [], push = {}) => { await checkSupervisorAwake({ run: github.run, now: NOW, wait: async () => {}, log: (line) => logs.push(line), push }); return logs; };

test('a supervisor that stopped waking up during a release is started again and reported in one assigned issue (#1684)', async () => {
  const silent = supervisorGitHub({ runs: [tick()], jobs: started });
  const logs = await awake(silent);
  assert.deepEqual(silent.writes().map((args) => args.slice(0, 3)), [['workflow', 'run', 'release-supervisor.yml'], ['issue', 'create', '--repo']]);
  const created = silent.writes()[1];
  assert.equal(created[created.indexOf('--title') + 1], 'Release supervisor fails', 'its green run closes the issue by itself');
  assert.equal(created[created.indexOf('--assignee') + 1], 'mario-andreschak');
  assert.match(logs[0], /No release supervisor run has ended since .* \(50 min ago\), although a release was in flight then/);

  const reported = supervisorGitHub({ runs: [tick()], jobs: started, openIssues: [{ number: 5, title: 'Release supervisor fails' }] });
  await awake(reported);
  assert.deepEqual(reported.writes().map((args) => args.slice(0, 2)), [['workflow', 'run']], 'one issue, however often main is pushed');
});

test('a supervisor that is awake, idle or only just quiet is left alone, and a GitHub error never fails the push check (#1684)', async () => {
  for (const [why, github] of [
    ['nothing was in flight when it last ended', supervisorGitHub({ runs: [tick()], jobs: [{ name: 'Start the next supervisor run', conclusion: 'skipped' }] })],
    ['its last run ended 20 minutes ago', supervisorGitHub({ runs: [tick({ updated_at: iso(20) })], jobs: started })],
    ['a run is going', supervisorGitHub({ runs: [tick({ id: 901, status: 'in_progress', conclusion: null, created_at: iso(5) }), tick()], jobs: started })],
  ]) {
    await awake(github);
    assert.deepEqual(github.writes(), [], why);
  }
  for (const [why, github] of [
    ['a run stuck in the queue for 45 minutes', supervisorGitHub({ runs: [tick({ id: 901, status: 'queued', conclusion: null, created_at: iso(60) }), tick()], jobs: started })],
    ['a dry run going', supervisorGitHub({ runs: [tick({ id: 901, display_title: 'Release supervisor dry run', status: 'in_progress', conclusion: null, created_at: iso(5) }), tick()], jobs: started })],
    ['a dry run that ended since', supervisorGitHub({ runs: [tick({ id: 901, display_title: 'Release supervisor dry run', updated_at: iso(5) }), tick()],
      jobsOf: { 901: [{ name: 'Start the next supervisor run', conclusion: 'skipped' }], 900: started } })],
  ]) {
    await awake(github);
    assert.equal(github.writes()[0]?.[1], 'run', `${why} does not keep it awake`);
  }
  const logs = await awake(supervisorGitHub({ runs: [tick()], jobs: started, fail: 'workflow' }));
  assert.match(logs.at(-1), /::warning::Could not check whether the release supervisor is awake/);
});

test('a version commit or a release tag starts the supervisor at once, even with no chain going (#1684)', async () => {
  for (const push of [{ refType: 'branch', message: 'Bump version to 3.50.1' }, { refType: 'tag', message: '' }]) {
    const github = supervisorGitHub({ runs: [tick({ updated_at: iso(5) })], jobs: [{ name: 'Start the next supervisor run', conclusion: 'skipped' }] });
    await awake(github, [], push);
    assert.deepEqual(github.writes().map((args) => args.slice(0, 3)), [['workflow', 'run', 'release-supervisor.yml']], push.refType);
  }
  const workflow = workflowFile('close-issues-on-push');
  assert.deepEqual(workflow.on.push.tags, ['v*']);
  assert.equal(workflow.jobs['mark-live'].if, "github.ref_type == 'branch'");
  assert.equal(workflow.jobs['release-supervisor-awake'].steps.at(-1).env.HEAD_COMMIT_MESSAGE, '${{ github.event.head_commit.message }}');
  const close = workflowFile('release-supervisor').jobs.supervise.steps.find((step) => /gh issue close/.test(step.run ?? ''));
  assert.equal(close.if, 'success() && !inputs.dry_run', 'a dry run never closes the issue that says the chain stopped');
});

test('any push to main starts the supervisor while a release waits for a fix on main, so the release moves to that commit (3.50.4)', async () => {
  const idle = [{ name: 'Start the next supervisor run', conclusion: 'skipped' }];
  const waiting = supervisorGitHub({ runs: [tick({ updated_at: iso(5) })], jobs: idle,
    openIssues: [{ number: 1907, title: 'Release 3.50.4 needs attention', labels: ['release-attention'] }] });
  const logs = await awake(waiting, [], { refType: 'branch', message: 'Merge pull request #1911' });
  assert.deepEqual(waiting.writes().map((args) => args.slice(0, 3)), [['workflow', 'run', 'release-supervisor.yml']]);
  assert.match(logs.at(-1), /#1907 waits for a fix on main/);

  const quiet = supervisorGitHub({ runs: [tick({ updated_at: iso(5) })], jobs: idle,
    openIssues: [{ number: 5, title: 'Release supervisor fails', labels: [] }] });
  await awake(quiet, [], { refType: 'branch', message: 'Merge pull request #1912' });
  assert.deepEqual(quiet.writes(), [], 'an issue without the release-attention label starts nothing');
});

// --- A newer complete release supersedes older releases' red checks (#1695) -----

const older = (fields = {}) => released({
  runs: [releaseRun({ conclusion: 'success', wrote: true, completedAt: ago(8 * 60), failedJobs: [] })],
  fullChecks: { 'verify-full.yml': green({ id: 701, conclusion: 'failure', attempt: 3, label: 'verify-full.yml run 701' }), 'scorecard-source.yml': green({ id: 702 }) },
  issue: { number: 1692, hash: 'x' }, ...fields });
const newer = (fields = {}) => released({ version: '3.50.1', tag: H,
  runs: [releaseRun({ id: 510, sha: H, titleSha: H, conclusion: 'success', wrote: true, completedAt: ago(60), failedJobs: [], label: 'Release run 510' })],
  fullChecks: { 'verify-full.yml': green({ id: 711, label: 'verify-full.yml run 711' }), 'scorecard-source.yml': green({ id: 712 }) },
  evidence: [{ ...green({ id: 811, createdAt: ago(55), completedAt: ago(20) }), ran: true }], ...fields });

test('an older release whose checks can never pass is closed as superseded once a newer release is complete, and stays open until then (#1695)', () => {
  const closed = planRelease({ ...ctx, versions: [newer(), older()] });
  assert.deepEqual(closed.map(({ kind, issue }) => [kind, issue]), [['close-issue', 1692]]);
  assert.match(closed[0].comment, /Superseded by 3\.50\.1, which is complete/);
  assert.match(closed[0].comment, /actions\/runs\/711/);
  assert.match(closed[0].comment, /actions\/runs\/811/);

  const inFlight = { ...ctx, versions: [newer({ evidence: [{ ...green({ id: 811, status: 'in_progress', conclusion: null, createdAt: ago(5) }), ran: true }] }), older()] };
  assert.deepEqual(planRelease(inFlight).filter(({ version: v }) => v === '3.50.0').map(({ kind }) => kind), ['issue'], 'the newer release is still in flight');
  const redNewer = { ...ctx, versions: [newer({ fullChecks: { 'verify-full.yml': green({ id: 711, conclusion: 'failure', attempt: 3 }), 'scorecard-source.yml': green({ id: 712 }) } }), older()] };
  assert.deepEqual(planRelease(redNewer).filter(({ version: v }) => v === '3.50.0').map(({ kind }) => kind), ['issue'], 'a newer release that is red supersedes nothing');
});

test('a superseded release\'s checks are no longer rerun, its flaky note is kept, and it keeps no wake-up going (#1695)', () => {
  const rerunnable = older({ runs: [releaseRun({ conclusion: 'success', wrote: true, completedAt: ago(60), failedJobs: [] })],
    fullChecks: { 'verify-full.yml': green({ id: 701, conclusion: 'failure', attempt: 1, failure: GLITCH }), 'scorecard-source.yml': green({ id: 702 }) },
    children: { installer: green({ id: 601, attempt: 2, label: 'installer.yml run 601' }), image: green({ id: 602 }) }, issue: null });
  assert.ok(kinds(planVersion(rerunnable, ctx)).includes('rerun'), 'on its own the red check is rerun');
  const facts = { ...ctx, versions: [newer(), rerunnable] };
  const actions = planRelease(facts);
  assert.deepEqual(kinds(actions), ['flaky-note']);
  assert.match(actions[0].lines[0], /installer\.yml run 601 needed 2 attempts/);
  assert.equal(nextWake(facts, actions), null, 'nothing is left to wait for');
});

test('red evidence of a superseded release no longer opens or keeps the evidence issue (#1695)', () => {
  const redEvidence = older({ issue: null, evidence: [{ ...green({ id: 801, createdAt: ago(10), conclusion: 'failure', attempt: 2 }), ran: true }] });
  assert.deepEqual(kinds(planRelease({ ...ctx, versions: [redEvidence], evidenceRedIssue: null })), ['issue', 'evidence-red'], 'on its own it is reported');
  const actions = planRelease({ ...ctx, versions: [newer(), redEvidence], evidenceRedIssue: 77 });
  assert.deepEqual(actions.map(({ kind, issue }) => [kind, issue]), [['close-issue', 77]]);
  assert.match(actions[0].comment, /Release evidence for 3\.50\.1 passed: .*It supersedes the red evidence of 3\.50\.0/);
});

test('a newer release stays complete when a later evidence run fails, and supersedes only tagged releases that are older (#1695)', () => {
  const laterRed = newer({ evidence: [{ ...green({ id: 812, createdAt: ago(10), conclusion: 'failure', attempt: 2 }), ran: true }, { ...green({ id: 811, createdAt: ago(55), completedAt: ago(20) }), ran: true }] });
  assert.deepEqual(planRelease({ ...ctx, versions: [laterRed, older()] }).filter(({ version: v }) => v === '3.50.0').map(({ kind, issue }) => [kind, issue]), [['close-issue', 1692]],
    'an issue closed as superseded is not opened again');
  const halfPublished = version({ npm: 3, runs: [releaseRun({ attempt: 1, wrote: true, completedAt: ago(20) })] });
  assert.deepEqual(kinds(planRelease({ ...ctx, versions: [newer(), halfPublished] })), ['rerun'], 'a version without its tag keeps being finished');
  const failedNewer = newer({ runs: [releaseRun({ id: 510, sha: H, titleSha: H, attempt: 2, wrote: true, completedAt: ago(5) })] });
  assert.ok(kinds(planRelease({ ...ctx, versions: [failedNewer, older()] })).includes('issue'), 'a newer release that failed supersedes nothing');
  const newest = released({ version: '3.50.2', tag: 'c'.repeat(40), issue: { number: 1700, hash: 'x' }, runs: [releaseRun({ id: 520, sha: 'c'.repeat(40), titleSha: 'c'.repeat(40), conclusion: 'success', wrote: true, completedAt: ago(8 * 60), failedJobs: [] })],
    fullChecks: { 'verify-full.yml': green({ id: 721, conclusion: 'failure', attempt: 3 }), 'scorecard-source.yml': green({ id: 722 }) } });
  assert.deepEqual(planRelease({ ...ctx, versions: [newest, newer()] }).map(({ kind }) => kind), ['issue'], 'a version newer than the complete one is not superseded');
});

test('the evidence issue names only superseded releases whose evidence was red (#1695)', () => {
  const actions = planRelease({ ...ctx, versions: [newer(), older({ issue: null })], evidenceRedIssue: 77 });
  assert.deepEqual(actions.map(({ kind, issue }) => [kind, issue]), [['close-issue', 77]]);
  assert.doesNotMatch(actions[0].comment, /supersedes/);
});

// --- A job GitHub found no machine for is not a race (#1697) -----

const NOT_ACQUIRED = [{ message: 'The job was not acquired by Runner of type hosted even after multiple attempts' },
  { message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.' }];

test('a job that never got a machine is told apart from a job that ran and failed, and the summary job it failed does not count (#1697)', async () => {
  const waited = { id: 11, name: 'Antigravity CLI (macos-latest)', status: 'completed', conclusion: 'cancelled', runner_name: '', steps: [] };
  const summary = { id: 12, name: 'verification', status: 'completed', conclusion: 'failure', runner_name: 'GitHub Actions 1',
    steps: [{ name: 'Verify exact official Node runtime', conclusion: 'success' }, { name: 'Refuse missing, skipped, cancelled or failed prerequisites', conclusion: 'failure' }] };
  const summaryBroke = { ...summary, steps: [{ name: 'Verify exact official Node runtime', conclusion: 'failure' }] };
  const stopped = { id: 13, name: 'Claude Code (macos-latest)', status: 'completed', conclusion: 'cancelled', runner_name: '', steps: [] };
  const ranRed = { id: 14, name: 'test', status: 'completed', conclusion: 'failure', runner_name: 'GitHub Actions 2', steps: [{}] };
  const fake = (jobs, annotations) => {
    const calls = [];
    return { calls, run: (_command, args) => {
      calls.push(args[1]);
      if (/\/attempts\/1\/jobs/.test(args[1])) return JSON.stringify({ jobs });
      const id = /check-runs\/(\d+)\/annotations/.exec(args[1])?.[1];
      if (id) return JSON.stringify(annotations[id] ?? []);
      throw new Error(`unexpected ${args.join(' ')}`);
    } };
  };
  const read = (github, workflow = 'verify-full.yml') => attemptFailures({ run: github.run, runId: 900, attempt: 1, workflow, wait: async () => {} });

  assert.deepEqual(await read(fake([waited, summary], { 11: NOT_ACQUIRED })), { failed: [], noMachine: ['Antigravity CLI (macos-latest)'] });
  assert.deepEqual(await read(fake([waited, summary, ranRed], { 11: NOT_ACQUIRED })), { failed: ['test'], noMachine: ['Antigravity CLI (macos-latest)'] });
  const joining = { ...summary, id: 15, name: 'test', steps: [{ name: 'Refuse test parts that did not pass', conclusion: 'failure' }] };
  assert.deepEqual(await read(fake([{ ...waited, name: 'test part 2 of 4' }, joining, summary], { 11: NOT_ACQUIRED })), { failed: [], noMachine: ['test part 2 of 4'] },
    'the job that joins the test parts only reports the part that never got a machine');
  assert.deepEqual(await read(fake([stopped, summary], { 13: [{ message: 'The run was canceled by @someone.' }, NOT_ACQUIRED[1]] })), { failed: ['Claude Code (macos-latest)', 'verification'], noMachine: [], neverStarted: [{ name: 'Claude Code (macos-latest)', why: 'GitHub says: The run was canceled by @someone.' }] },
    'a job cancelled before it started for another reason still counts as failed, although GitHub notes its Mac capacity on every Mac job');
  assert.deepEqual(await read(fake([waited, summaryBroke], { 11: NOT_ACQUIRED })), { failed: ['verification'], noMachine: ['Antigravity CLI (macos-latest)'] },
    'the summary job is left out only when it failed in the step that reports the others');
  const missing = { calls: [], run: (_command, args) => {
    if (/\/attempts\/1\/jobs/.test(args[1])) return JSON.stringify({ jobs: [waited, summary] });
    throw Object.assign(new Error('gh: Not Found'), { stderr: 'gh: Not Found (HTTP 404)' });
  } };
  assert.deepEqual(await read(missing), { failed: ['Antigravity CLI (macos-latest)', 'verification'], noMachine: [], neverStarted: [{ name: 'Antigravity CLI (macos-latest)', why: 'GitHub\'s reason could not be read' }] }, 'when GitHub cannot say why, the job counts as failed and the pass goes on');
  const github = fake([ranRed, summary], {});
  assert.deepEqual(await read(github), { failed: ['test', 'verification'], noMachine: [] });
  assert.equal(github.calls.some((call) => call.includes('annotations')), false, 'jobs that started are never asked about');
});

test('the flaky report lists a job GitHub found no machine for apart, in plain words and never as a possible race (#1697)', () => {
  const owner = { conclusion: 'success', wrote: true, completedAt: ago(60), failedJobs: [] };
  const v = released({ runs: [releaseRun({ ...owner, attempt: 2, earlierFailures: ['verify-main'] })],
    fullChecks: { 'verify-full.yml': green({ id: 701, attempt: 3, label: 'verify-full.yml run 701', earlierFailures: [], noMachine: ['Claude Code (macos-latest)'] }),
      'scorecard-source.yml': green({ id: 702, attempt: 2, label: 'scorecard-source.yml run 702', earlierFailures: ['scan'], noMachine: ['scan-mac'] }) } });
  const [note] = planVersion(v, ctx).filter(({ kind }) => kind === 'flaky-note');
  assert.deepEqual(note.lines.map((line) => line.split(':')[0]), ['Release run 500 needed 2 attempts (failed before', 'scorecard-source.yml run 702 needed 2 attempts (failed before']);
  assert.match(note.lines[1], /scan; besides, GitHub had no machine free for scan-mac/);
  assert.deepEqual(note.noMachine, ['verify-full.yml run 701 needed 3 attempts: GitHub had no machine free for Claude Code (macos-latest): https://github.com/mario-andreschak/FLUJO/actions/runs/701']);

  const text = flakyNoteText(note);
  const [race, notRace] = text.split('Not a race:');
  assert.match(race, /may hide a real race/);
  assert.doesNotMatch(race, /run 701/);
  assert.match(notRace, /GitHub had no machine free\. These jobs waited for a machine until GitHub gave up, so they never started and no FLUJO code ran in them/);
  assert.match(text, /<!-- release-flaky:3\.50\.0 -->$/);

  const onlyWaited = flakyNoteText({ version: '3.50.0', lines: [], noMachine: note.noMachine });
  assert.doesNotMatch(onlyWaited, /may hide a real race/, 'a release whose only reruns were waits for a machine says nothing about races');
  assert.match(onlyWaited, /^Release 3\.50\.0 needed reruns to go green\.\n\nNot a race: GitHub had no machine free/);
});

// --- An issue someone else closed too early comes back (#1697) -----

test('a release issue someone else closed while its problem still holds is reopened, never opened twice, and one the supervisor closed stays closed (#1697)', async () => {
  const body = 'Release 3.49.2 needs attention.\n<!-- release-supervisor:0b761d52de75 -->';
  const closedIssue = (number, closedMinutesAgo = 5) => ({ number, title: 'Release 3.50.0 needs attention', body, closedAt: iso(closedMinutesAgo) });
  const stillRed = { runs: { 'publish-npm.yml': [listed({ id: 500, conclusion: 'failure', run_attempt: 3, updated_at: iso(20) })] },
    jobs: { 500: [job({ conclusion: 'failure' })] }, attempts: { '500/3': [job({ conclusion: 'failure' })] } };

  const byPr = readOnlyGitHub({ ...stillRed, issues: { 'release-attention/closed': [closedIssue(1692)] }, closedBy: { 1692: 'flujo-app' } });
  const facts = await readFacts(byPr);
  assert.deepEqual(facts.versions[0].issue, { number: 1692, hash: '0b761d52de75', closed: true });
  const actions = planRelease(facts);
  assert.ok(kinds(actions).includes('issue'));
  const written = recorder();
  await act({ run: written.run, facts, actions: actions.filter(({ kind }) => kind === 'issue'), log: () => {} });
  assert.deepEqual(written.calls.map((args) => args.slice(0, 3)), [['issue', 'reopen', '1692'], ['issue', 'edit', '1692'], ['issue', 'comment', '1692']]);
  assert.match(written.calls[0][written.calls[0].indexOf('--comment') + 1], /^Reopened by the release supervisor: this was closed while what it reports still holds/);

  const bySupervisor = await readFacts(readOnlyGitHub({ ...stillRed, issues: { 'release-attention/closed': [closedIssue(1692)] }, closedBy: { 1692: SUPERVISOR_LOGIN } }));
  assert.equal(bySupervisor.versions[0].issue, null, 'an issue the supervisor closed itself is not brought back; a new problem gets a new issue');
  const longAgo = await readFacts(readOnlyGitHub({ ...stillRed, issues: { 'release-attention/closed': [closedIssue(1692, 4 * 24 * 60)] }, closedBy: { 1692: 'flujo-app' } }));
  assert.equal(longAgo.versions[0].issue, null, 'only issues closed in the last few days are looked at');
  const dismissed = await readFacts(readOnlyGitHub({ ...stillRed, issues: { 'release-attention/closed': [closedIssue(1692)] }, closedBy: { 1692: { login: 'flujo-app', reason: 'not_planned' } } }));
  assert.equal(dismissed.versions[0].issue, null, 'an issue a person closed as "not planned" stays closed');
  const finishing = released({ issue: { number: 1692, hash: 'x', closed: true }, children: { installer: { ...green({ id: 601 }), status: 'in_progress', conclusion: null }, image: green({ id: 602 }) } });
  assert.equal(kinds(planRelease({ ...ctx, versions: [finishing] })).includes('issue'), false, 'a release that is only still finishing does not reopen its closed issue');

  const fixed = planRelease({ ...ctx, versions: [released({ issue: { number: 1692, hash: 'x', closed: true } })] });
  assert.equal(kinds(fixed).includes('close-issue'), false, 'an issue that is already closed is not closed again');
});

test('the rerun issue someone closed gets the next note after being reopened, instead of a second issue (#1697)', async () => {
  const github = readOnlyGitHub({ issues: { 'release-flaky/closed': [{ number: 1697, title: 'Checks that needed a rerun during a release', body: '<!-- release-flaky:3.49.6 -->', closedAt: iso(30) }] },
    closedBy: { 1697: 'flujo-app' } });
  const facts = await readFacts(github);
  assert.deepEqual([facts.flakyIssue, facts.flakyIssueClosed], [1697, true]);
  const written = recorder();
  await act({ run: written.run, facts, actions: [{ kind: 'flaky-note', version: '3.50.0', lines: ['Release run 500 needed 2 attempts: x'] }], log: () => {} });
  await act({ run: written.run, facts, actions: [{ kind: 'flaky-note', version: '3.50.1', lines: ['Release run 510 needed 2 attempts: y'] }], log: () => {} });
  assert.deepEqual(written.calls.map((args) => args.slice(0, 3)), [['issue', 'reopen', '1697'], ['issue', 'comment', '1697'], ['issue', 'comment', '1697']], 'reopened once');
  assert.match(written.calls[0][written.calls[0].indexOf('--comment') + 1], /^Reopened by the release supervisor for a new note about checks that needed a rerun/);
});

// --- GitHub has no machine free: an attempt that only waited for one is no try of the check ------------

const at = (clock) => `2026-12-22T${clock}Z`;
const ranJob = (id, name, conclusion, step = 'Run the check') => ({ id, name, status: 'completed', conclusion, runner_name: 'GitHub Actions 1', started_at: at('17:03:28'), completed_at: at('17:06:06'),
  steps: [{ name: 'Set up job', conclusion: 'success' }, { name: step, conclusion }] });
const waitedJob = (id, name, from, to) => ({ id, name, status: 'completed', conclusion: 'cancelled', runner_name: '', started_at: at(from), completed_at: at(to), steps: [] });
const summaryJob = (id) => ranJob(id, 'verification', 'failure', 'Refuse missing, skipped, cancelled or failed prerequisites');
/** The full check of release 3.51.3 as GitHub kept it (run 51117618982), without the jobs that passed. */
const REAL_RUN = 51117618982;
const REAL_ATTEMPTS = [
  { started: at('17:03:24'), ended: at('17:44:17'), jobs: [
    ranJob(157854421650, 'Release safety (ubuntu-latest)', 'failure'), waitedJob(157854421741, 'Release safety (windows-latest)', '17:03:26', '17:06:06'),
    waitedJob(157854421756, 'Contributor guide (macos-latest)', '17:03:26', '17:24:46'), waitedJob(157854421834, 'Antigravity CLI (macos-latest)', '17:03:26', '17:21:50'),
    waitedJob(157854421880, 'System key store (macos-latest)', '17:03:26', '17:25:10'), waitedJob(157854422177, 'Claude Code (macos-latest)', '17:03:26', '17:26:03'), summaryJob(157886011357)] },
  { started: at('17:45:17'), ended: at('18:00:41'), jobs: [
    waitedJob(157887062915, 'System key store (macos-latest)', '17:45:21', '18:00:22'), waitedJob(157887063173, 'Antigravity CLI (macos-latest)', '17:45:21', '18:00:22'),
    waitedJob(157887063306, 'Contributor guide (macos-latest)', '17:45:21', '18:00:22'), summaryJob(157898472908)] },
  { started: at('18:04:23'), ended: at('18:35:09'), jobs: [waitedJob(157901630101, 'Antigravity CLI (macos-latest)', '18:04:27', '18:19:44'), summaryJob(157924778822)] },
];
const REAL_NOTES = Object.fromEntries(REAL_ATTEMPTS.flatMap(({ jobs }) => jobs).filter((entry) => entry.steps.length === 0)
  .map((entry) => [entry.id, entry.name === 'Release safety (windows-latest)'
    ? [{ message: 'The strategy configuration was canceled because "release-safety.ubuntu-latest" failed' }] : NOT_ACQUIRED]));
const redAttempt = (number, name = 'First-use journey') => ({ started: at('19:00:00'), ended: at('19:30:00'), jobs: [ranJob(9000 + number, name, 'failure'), summaryJob(9100 + number)] });
/** The end of a job's log: the network failed under it, which passes, or a test failed, which does not. */
const NETWORK_LOG = 'npm error code ECONNRESET\n##[error]Process completed with exit code 1.';
const TEST_LOG = 'not ok 630 - Jest suites that start a script using a change run too\n##[error]Process completed with exit code 1.';
const MAC_ISSUE = { number: 1998, title: 'Release 3.51.3 needs attention', body: '<!-- release-supervisor:ca7a276f98e3 -->' };

/** What the supervisor reads and plans `minutes` after the newest of these attempts of 3.51.3's full check ended. */
async function planAfter(attempts, { log = NETWORK_LOG, minutes = 2, going = false, conclusion = 'failure', annotations = {}, runs = {}, moreAttempts = {}, issue = MAC_ISSUE, createdAt = at('17:03:24') } = {}) {
  const newest = attempts.at(-1);
  const number = attempts.length + (going ? 1 : 0);
  const fullCheck = { id: REAL_RUN, run_attempt: number, head_branch: 'v3.51.3', event: 'workflow_dispatch', display_title: 'verify-full', created_at: createdAt,
    ...(going ? { status: 'in_progress', conclusion: null, run_started_at: newest.ended, updated_at: newest.ended }
      : { status: 'completed', conclusion, run_started_at: newest.started, updated_at: newest.ended }) };
  const passed = (id, extra = {}) => ({ id, status: 'completed', conclusion: 'success', run_attempt: 1, head_branch: 'v3.51.3', event: 'workflow_dispatch', created_at: at('15:35:00'), updated_at: at('17:03:00'), ...extra });
  const github = readOnlyGitHub({
    mainVersion: '3.51.3', tags: { 'v3.51.3': { sha: S, date: at('14:50:00') } },
    runs: {
      'publish-npm.yml': [passed(500, { head_branch: 'main', head_sha: S, display_title: `Release FLUJO 3.51.3 at ${S}` })],
      'installer.yml': [passed(601)], 'publish-image.yml': [passed(602)], 'scorecard-source.yml': [passed(702)], 'verify-full.yml': [fullCheck], 'desktop-app.yml': [passed(603)],
      'release-evidence.yml': [passed(801, { head_branch: 'main', display_title: 'Release evidence 3.51.3', created_at: at('17:03:30') })],
      'release-sweep.yml': [passed(901, { head_branch: 'main', display_title: 'Release sweep 3.51.3', created_at: at('17:03:30') })], ...runs,
    },
    attempts: { ...Object.fromEntries(attempts.map(({ jobs }, index) => [`${REAL_RUN}/${index + 1}`, jobs])), ...moreAttempts }, annotations: { ...REAL_NOTES, ...annotations },
    logs: Object.fromEntries(attempts.flatMap(({ jobs }) => jobs).map(({ id }) => [id, log])),
    assets: { 'v3.51.3': ['source-lock.sbom.cdx.json', 'release-evidence.json', 'SHA256SUMS'] },
    issues: { 'release-attention/open': issue ? [issue] : [] },
  });
  const now = Date.parse(newest.ended) + minutes * MINUTE;
  const facts = await readFacts(github, { now });
  const actions = planRelease(facts);
  return { github, facts, actions, now, rerun: actions.find(({ kind }) => kind === 'rerun'), wait: actions.find(({ kind }) => kind === 'wait'), issue: actions.find(({ kind }) => kind === 'issue'), wake: nextWake(facts, actions),
    readAttempts: github.calls.filter((call) => call.includes(`actions/runs/${REAL_RUN}/attempts/`)).map((call) => Number(/attempts\/(\d+)/.exec(call)[1])) };
}

test('the full check of 3.51.3: attempts in which GitHub only had no Mac free use up none of the three tries, and the issue says so', async () => {
  const first = await planAfter(REAL_ATTEMPTS.slice(0, 1));
  assert.deepEqual([first.rerun.runId, first.rerun.attempt], [REAL_RUN, 1], 'the network failed under a job, so its first try is over and it is rerun at once');

  const second = await planAfter(REAL_ATTEMPTS.slice(0, 2));
  assert.equal(second.rerun, undefined, 'no rerun in the same minute: GitHub just looked for a Mac for a quarter of an hour');
  assert.equal(new Date(second.wait.dueAt).toISOString(), '2026-12-22T18:15:00.250Z', 'a quarter of the 57 minutes the run has taken');
  assert.equal((await planAfter(REAL_ATTEMPTS.slice(0, 2), { minutes: 15 })).rerun.attempt, 2);

  const third = await planAfter(REAL_ATTEMPTS);
  assert.equal(third.issue.problems.some((problem) => /after 3 attempts/.test(problem)), false, 'only one try failed, so the supervisor does not give up');
  assert.deepEqual(third.issue.problems, ['Release run 500 passed; still waiting for: verify-full.yml.']);
  assert.deepEqual(third.issue.notes, ['GitHub had no machine free for Antigravity CLI (macos-latest) of verify-full.yml on attempt 3, so nothing ran there and no FLUJO code failed in that attempt. '
    + 'Attempt 4 starts after 2026-12-22 18:58 UTC.']);
  assert.equal(third.wake, WAKE_MS, 'the supervisor stays awake for it');
  assert.deepEqual([...new Set(third.readAttempts)], [3], 'the newest attempt alone decides');
  assert.equal(third.github.calls.filter((call) => call.includes('jobs?filter=all') && call.includes('--paginate')).length, 1, 'one listing of all attempts tells what failed before');
  const due = await planAfter(REAL_ATTEMPTS, { minutes: 25 });
  assert.deepEqual([due.rerun.runId, due.rerun.attempt], [REAL_RUN, 3]);
  assert.match(due.rerun.why, /GitHub had no machine free for Antigravity CLI \(macos-latest\) .* no FLUJO code failed there; asking again/);
});

test('while the rerun goes the issue keeps saying what it waits for, and the changing time sends no comment', async () => {
  const waiting = await planAfter(REAL_ATTEMPTS);
  const going = await planAfter(REAL_ATTEMPTS, { going: true });
  assert.deepEqual(kinds(going.actions), ['issue']);
  assert.match(going.issue.notes[0], /Attempt 4 is trying again now\.$/);
  assert.equal(going.issue.hash, waiting.issue.hash);
  const written = async (existing, action) => {
    const github = recorder();
    await act({ run: github.run, facts: { versions: [{ version: '3.51.3', issue: existing }] }, actions: [action], log: () => {} });
    return github.calls;
  };
  const known = { number: 1998, hash: waiting.issue.hash, notesHash: waiting.issue.notesHash };
  assert.deepEqual(await written(known, waiting.issue), [], 'nothing changed');
  const edited = await written(known, going.issue);
  assert.deepEqual(edited.map((args) => args.slice(0, 3)), [['issue', 'edit', '1998']], 'only the text is brought up to date');
  const body = edited[0].at(-1);
  assert.match(body, /on attempt 3, so nothing ran there .* Attempt 4 is trying again now\./);
  const read = await planAfter(REAL_ATTEMPTS, { going: true, issue: { ...MAC_ISSUE, body } });
  assert.deepEqual(read.facts.versions[0].issue, { number: 1998, hash: going.issue.hash, notesHash: going.issue.notesHash }, 'and it reads its own text back');
  assert.equal(kinds((await planAfter(REAL_ATTEMPTS, { issue: null })).actions).includes('issue'), false, 'a short wait opens no issue of its own');
});

test('a full check whose test failed is never rerun: the first look at it reports the job, the step and the test (#2004)', async () => {
  const plan = await planAfter([redAttempt(1, 'Contributor guide (macos-latest)')], { log: TEST_LOG });
  assert.equal(plan.rerun, undefined, 'the tag runs the same code again, and two more rounds said the same for 3.51.4');
  assert.match(plan.issue.problems.join('\n'), /after 1 attempt: .* It is not rerun: .*Contributor guide \(macos-latest\) › Run the check: not ok 630 - Jest suites/);
  const mixed = await planAfter(REAL_ATTEMPTS.slice(0, 1), { log: TEST_LOG });
  assert.equal(mixed.rerun, undefined, 'nor when other jobs of that attempt got no machine: one failed test already decides');
  const lacked = await planAfter(REAL_ATTEMPTS.slice(0, 2), { log: TEST_LOG, minutes: 15 });
  assert.equal(lacked.rerun?.attempt, 2, 'an attempt in which nothing but a machine was missing goes on as before');
});

test('a check that keeps failing on passing trouble stops after three tries, however many attempts only lacked a machine, and the issue names it', async () => {
  const [mixed, onlyMac] = REAL_ATTEMPTS;
  const twice = await planAfter([mixed, onlyMac, onlyMac, redAttempt(4)]);
  assert.equal(twice.rerun?.attempt, 4, 'the second failure, in attempt 4, leaves one try');
  const spent = await planAfter([mixed, onlyMac, redAttempt(3), onlyMac, redAttempt(5)]);
  assert.equal(spent.rerun, undefined);
  assert.equal(spent.wait, undefined);
  assert.ok(spent.issue.problems.includes(`verify-full.yml on v3.51.3 ended failure after 5 attempts: https://github.com/mario-andreschak/FLUJO/actions/runs/${REAL_RUN}. `
    + 'Failed jobs: First-use journey. It failed 3 times, so it is not rerun again: First-use journey › Run the check (passing glitch: ECONNRESET). Attempts in which GitHub only had no machine free are not counted as tries.'), spent.issue.problems.join('\n'));
  assert.deepEqual(spent.issue.notes, []);
  const early = await planAfter([redAttempt(1), redAttempt(2), redAttempt(3)]);
  assert.match(early.issue.problems.join('\n'), /ended failure after 3 attempts: .* Failed jobs: First-use journey\. It failed 3 times, so it is not rerun again: .*ECONNRESET\)\.$/);
  const together = await planAfter([redAttempt(1), redAttempt(2), mixed]);
  assert.equal(together.rerun, undefined, 'a failed test beside jobs without a machine is a failed try');
  const many = await planAfter([...Array(20).fill(onlyMac), redAttempt(21), redAttempt(22), redAttempt(23)]);
  assert.deepEqual([...new Set(many.readAttempts)].sort((a, b) => a - b), [21, 22, 23], 'attempts are read backwards and only until three tries are found');
});

test('a person stopping the wait for a machine stops it for good, and so does a release hold', async () => {
  const waited = waitedJob(9201, 'Antigravity CLI (macos-latest)', '19:00:01', '19:03:00');
  for (const jobs of [[waited, { ...summaryJob(9202), started_at: at('19:03:01') }], [waited, waitedJob(9203, 'verification', '19:03:00', '19:03:00')]]) {
    const plan = await planAfter([...REAL_ATTEMPTS, { started: at('19:00:00'), ended: at('19:03:10'), jobs }], { conclusion: 'cancelled', annotations: { 9201: [{ message: 'The run was canceled by @flujo-app.' }] } });
    assert.equal(plan.facts.versions[0].fullChecks['verify-full.yml'].stoppedByPerson, true);
    assert.equal(plan.rerun, undefined);
    assert.match(plan.issue.problems.join('\n'), /verify-full\.yml on v3\.51\.3 ended cancelled after 4 attempts/);
  }
  assert.deepEqual(kinds(planRelease({ ...(await planAfter(REAL_ATTEMPTS, { minutes: 60 })).facts, hold: { held: true, reason: 'held' } })), ['wait']);
});

test('the pauses reach the end of the time GitHub allows reruns without using up its 50 attempts, and are short at first', () => {
  for (const givesUpAfter of [15, 45]) {
    let attempts = 1;
    let endedAt = givesUpAfter * MINUTE;
    assert.ok(machineRetryAt({ createdAt: 0, endedAt }) - endedAt <= 12 * MINUTE, 'the first pause is minutes');
    while (endedAt < RERUN_WINDOW_MS) {
      const next = machineRetryAt({ createdAt: 0, endedAt });
      assert.ok(next > endedAt && next - endedAt <= 24 * 60 * MINUTE);
      attempts++;
      endedAt = next + givesUpAfter * MINUTE;
    }
    assert.ok(attempts <= MAX_RUN_ATTEMPTS - FULL_CHECK_ATTEMPTS, `${attempts} attempts`);
  }
});

test('a run that can no longer be rerun is reported with the one step that starts it afresh', async () => {
  const over = await planAfter(REAL_ATTEMPTS, { createdAt: '2026-11-22T17:03:24Z' });
  assert.equal(over.rerun, undefined);
  assert.match(over.issue.problems.join('\n'), /It cannot be rerun any more .* start it afresh with `gh workflow run verify-full\.yml --repo mario-andreschak\/FLUJO --ref v3\.51\.3`/);
});

test('counting tries costs no call while the attempt number alone answers it', async () => {
  const never = () => assert.fail('nothing is read');
  assert.equal(await triesUsedUp({ run: never, repository: 'x', runId: 1, attempt: 2, tries: 3 }), false);
});

test('a release run and its evidence keep their one rerun when GitHub only had no machine free', async () => {
  const lacked = { lackedMachine: ['attest'], failure: { glitch: true, noMachine: true, summary: 'attest (passing glitch: not acquired by Runner)' } };
  const waiting = planVersion(version({ npm: 3, runs: [releaseRun({ attempt: 2, wrote: true, completedAt: ago(1), ...lacked })] }), ctx);
  assert.deepEqual(kinds(waiting), ['wait']);
  assert.equal(waiting[0].dueAt, ago(1) + (119 * MINUTE) / 4);
  const due = planVersion(version({ npm: 3, runs: [releaseRun({ attempt: 7, wrote: true, completedAt: ago(40), ...lacked })] }), ctx);
  assert.deepEqual(due.map(({ kind, runId, attempt, joinsQueue }) => [kind, runId, attempt, joinsQueue]), [['rerun', 500, 7, true]]);
  const long = planVersion(version({ npm: 3, issue: { number: 9, hash: 'x' }, runs: [releaseRun({ attempt: 7, wrote: true, completedAt: ago(1), ...lacked })] }), ctx).find(({ kind }) => kind === 'issue');
  assert.match(long.notes[0], /no FLUJO code failed in that attempt\. Attempt 8 starts after 2026-12-10 12:28 UTC\./);

  const waited = { ...waitedJob(41, 'attest', '01:00:00', '01:20:00'), started_at: iso(90), completed_at: iso(60) };
  const read = async (conclusion, attempts, attempt) => (await readFacts(readOnlyGitHub({ runs: { 'publish-npm.yml': [listed({ conclusion, run_attempt: attempt, run_started_at: iso(95) })] },
    jobs: { 500: [job({ name: 'prepare' })] }, attempts, annotations: { 41: NOT_ACQUIRED } }))).versions[0].runs[0];
  const cancelled = await read('cancelled', { '500/1': [job({ name: 'prepare' }), waited] }, 1);
  assert.deepEqual([cancelled.stoppedByPerson, cancelled.queueCancelled, cancelled.lackedMachine], [false, false, ['attest']], 'GitHub giving up on a machine is no person\'s cancel');
  const later = await read('failure', { '500/1': [waited], '500/2': [job({ id: 42, conclusion: 'failure' })] }, 2);
  assert.equal(later.triesUsedUp, false, 'the attempt before only waited');
  assert.deepEqual(kinds(planVersion(version({ npm: 3, runs: [{ ...later, failure: GLITCH }] }), ctx)), ['rerun']);

  const evidence = (fields) => released({ evidence: [{ ...green({ id: 801, conclusion: 'failure', attempt: 2, createdAt: ago(55), completedAt: ago(20) }), ran: true, ...fields }] });
  assert.deepEqual(kinds(planRelease({ ...ctx, versions: [evidence({ lackedMachine: ['soak'] })] })), ['rerun']);
  assert.deepEqual(kinds(planRelease({ ...ctx, versions: [evidence({ lackedMachine: [], triesUsedUp: true })] })), ['evidence-red']);
});

test('the note about reruns is the only thing that reads every earlier attempt, and only once it is due', async () => {
  const passedCheck = { started: at('18:04:23'), ended: at('18:35:09'), jobs: [] };
  const done = await planAfter([...REAL_ATTEMPTS, passedCheck], { conclusion: 'success' });
  assert.deepEqual([...new Set(done.readAttempts)], [1, 2, 3]);
  assert.match(done.actions.find(({ kind }) => kind === 'flaky-note').lines[0], /failed before: Release safety \(ubuntu-latest\)/);
  const unfinished = await planAfter([...REAL_ATTEMPTS, passedCheck], { conclusion: 'success', runs: { 'scorecard-source.yml': [] } });
  assert.deepEqual(unfinished.readAttempts, [], 'nothing is read on every tick while the release still misses something');
});

test('desktop apps GitHub had no Mac for are built again by themselves; a build that failed is left to its own report', async () => {
  const passedCheck = { started: at('18:04:23'), ended: at('18:35:09'), jobs: [] };
  const desktop = (jobs, conclusion) => planAfter([passedCheck], { conclusion: 'success', issue: null, moreAttempts: { '603/1': jobs }, annotations: { 9301: NOT_ACQUIRED },
    runs: { 'desktop-app.yml': [{ id: 603, status: 'completed', conclusion, run_attempt: 1, head_branch: 'v3.51.3', event: 'workflow_dispatch', created_at: at('17:03:00'), updated_at: at('17:33:00') }] } });
  const mac = waitedJob(9301, 'Desktop app (mac-x64)', '17:03:02', '17:20:00');
  for (const conclusion of ['failure', 'cancelled']) {
    const lacking = await desktop([mac, ranJob(9302, 'Desktop app (linux)', 'success')], conclusion);
    assert.deepEqual([lacking.rerun?.runId, lacking.rerun?.attempt], [603, 1], conclusion);
    assert.equal(lacking.issue, undefined, 'the release itself is complete');
    assert.equal(lacking.wake, WAKE_MS);
  }
  const broken = await desktop([mac, ranJob(9303, 'Desktop app (windows)', 'failure')], 'failure');
  assert.equal(broken.rerun, undefined);
});

test('apps that were ready before the release existed are attached once the installer run passed, and only then', async () => {
  const passedCheck = { started: at('18:04:23'), ended: at('18:35:09'), jobs: [] };
  const plan = (name, gaveUp, ended = gaveUp) => planAfter([passedCheck], { conclusion: 'success', issue: null, moreAttempts: { '603/1': [{ ...ranJob(9304, name, 'failure'), completed_at: gaveUp }] },
    runs: { 'desktop-app.yml': [{ id: 603, status: 'completed', conclusion: 'failure', run_attempt: 1, head_branch: 'v3.51.3', event: 'workflow_dispatch', created_at: at('15:35:00'), updated_at: ended }] } });
  const early = await plan(ATTACHES_APPS, at('16:30:00'));
  assert.deepEqual([early.rerun?.runId, early.rerun?.attempt], [603, 1]);
  assert.match(early.rerun.why, /stopped waiting before its installer run had passed/);
  assert.equal((await plan(ATTACHES_APPS, at('16:30:00'), at('17:20:00'))).rerun?.runId, 603, 'another app was still being built when the release appeared; the run is red and stays so without this');
  assert.equal((await plan(ATTACHES_APPS, at('17:20:00'))).rerun, undefined, 'the release was there, so this is a real failure with a report of its own');
  assert.equal((await plan('Desktop app (windows)', at('16:30:00'))).rerun, undefined, 'an app that cannot be built is not rerun');
  assert.equal(workflowFile('desktop-app').jobs['keep-links'].name, ATTACHES_APPS);
});

test('a release whose desktop apps were never started gets them from the supervisor, on its tag', async () => {
  const passedCheck = { started: at('17:03:24'), ended: at('17:35:09'), jobs: [] };
  const { actions } = await planAfter([passedCheck], { conclusion: 'success', issue: null, runs: { 'desktop-app.yml': [] } });
  const start = actions.find(({ workflow }) => workflow === 'desktop-app.yml');
  assert.deepEqual([start?.kind, start?.ref], ['dispatch', 'v3.51.3']);
  const github = recorder();
  await act({ run: github.run, facts: { versions: [] }, actions: [start], log: () => {} });
  assert.ok(github.calls.some((call) => /workflow run desktop-app\.yml .*--ref v3\.51\.3$/.test([call].flat().join(' '))), JSON.stringify(github.calls));
  const late = await planAfter([passedCheck], { conclusion: 'success', issue: null, minutes: 24 * 60, runs: { 'desktop-app.yml': [] } });
  assert.equal(late.actions.some(({ workflow }) => workflow === 'desktop-app.yml'), false);
});

test('a job that really failed stays named while it waits for a machine, and the issue never says that nothing failed', async () => {
  const waitingJob = 'Claude Code (macos-latest)';
  const waitedAttempt = (number) => ({ started: at('20:00:00'), ended: at('20:20:00'), jobs: [waitedJob(9400 + number, waitingJob, '20:00:00', '20:19:00'), summaryJob(9450 + number)] });
  const attempts = [redAttempt(1, waitingJob), redAttempt(2, waitingJob), waitedAttempt(3)];
  const annotations = { 9403: NOT_ACQUIRED, 9404: NOT_ACQUIRED };
  const waiting = await planAfter(attempts, { annotations });
  assert.equal(waiting.rerun, undefined);
  assert.match(waiting.issue.notes[0], /on attempt 3, so nothing ran there and no FLUJO code failed in that attempt\. But before that, Claude Code \(macos-latest\) really failed in attempts 1 and 2, so it may well be red again/);
  assert.doesNotMatch(waiting.issue.notes[0], /nothing of FLUJO failed/);
  const going = await planAfter(attempts, { annotations, going: true });
  assert.match(going.issue.notes[0], /on attempt 3, .* really failed in attempts 1 and 2, .* Attempt 4 is trying again now\.$/);
  const passedSince = await planAfter(REAL_ATTEMPTS);
  assert.doesNotMatch(passedSince.issue.notes[0], /really failed/, 'the test that failed in attempt 1 passed in attempt 2');
  const spent = await planAfter([...attempts, redAttempt(4, waitingJob)], { annotations });
  assert.equal(spent.rerun, undefined);
  assert.match(spent.issue.problems.join('\n'), /after 4 attempts: .* Failed jobs: Claude Code \(macos-latest\)\./);
});

test('a job that ran into its time limit counts as failed before, one stopped because another job failed does not', async () => {
  const cut = (id, name) => ({ ...ranJob(id, name, 'cancelled'), conclusion: 'cancelled' });
  const attempts = [{ started: at('19:00:00'), ended: at('19:30:00'), jobs: [cut(9501, 'slow'), cut(9502, 'stopped'), ranJob(9503, 'test', 'failure')] },
    { started: at('20:00:00'), ended: at('20:20:00'), jobs: [waitedJob(9504, 'slow', '20:00:00', '20:19:00'), waitedJob(9505, 'stopped', '20:00:00', '20:19:00')] }];
  const plan = await planAfter(attempts, { annotations: { 9501: [{ message: 'The job has exceeded the maximum execution time of 90 minutes.' }], 9502: [{ message: 'The strategy configuration was canceled because "test" failed' }], 9504: NOT_ACQUIRED, 9505: NOT_ACQUIRED } });
  assert.match(plan.issue.notes[0], /But before that, slow really failed in attempt 1, so/);
});

test('a wait for a machine that is more than an hour away keeps no chain of supervisor runs going, and a nearer one does', async () => {
  const createdAt = '2026-12-13T17:03:24Z';
  const far = await planAfter(REAL_ATTEMPTS, { createdAt, runs: { 'publish-npm.yml': [{ id: 500, status: 'completed', conclusion: 'success', run_attempt: 1, head_branch: 'main', head_sha: S, event: 'workflow_dispatch',
    display_title: `Release FLUJO 3.51.3 at ${S}`, created_at: createdAt, updated_at: createdAt }] } });
  assert.equal(far.wait.dueAt - Date.parse(REAL_ATTEMPTS.at(-1).ended), 24 * 60 * MINUTE);
  assert.equal(far.wake, null, 'the schedule, a push to main or a workflow that ends starts the next look');
  const near = { ...far.facts, now: far.wait.dueAt - FAR_STEP_MS };
  assert.equal(nextWake(near, planRelease(near)), WAKE_MS, 'the last hour before the attempt is followed closely');
  const due = { ...far.facts, now: far.wait.dueAt + 5 * 60 * MINUTE };
  assert.deepEqual(kinds(planRelease(due)).filter((kind) => kind === 'rerun'), ['rerun'], 'a look that comes late still starts it');
  assert.equal(nextWake(due, planRelease(due)), WAKE_MS);
  const other = version({ version: '3.51.4', bumpAgeMs: 12 * MINUTE });
  const both = { ...far.facts, mainVersion: '3.51.4', versions: [other, ...far.facts.versions] };
  assert.equal(nextWake(both, planRelease(both)), 3 * MINUTE, 'another release in flight is still followed');
});

test('evidence and a sweep that GitHub calls cancelled but that only got no machine wait and run again, instead of being started anew', async () => {
  const passedCheck = { started: at('18:04:23'), ended: at('18:35:09'), jobs: [] };
  for (const [workflow, title, id] of [['release-evidence.yml', 'Release evidence 3.51.3', 801], ['release-sweep.yml', 'Release sweep 3.51.3', 901]]) {
    const read = (minutes, note) => planAfter([passedCheck], { minutes, conclusion: 'success', annotations: { 9601: note }, moreAttempts: { [`${id}/1`]: [waitedJob(9601, 'work', '18:10:00', '18:34:00')] },
      runs: { [workflow]: [{ id, status: 'completed', conclusion: 'cancelled', run_attempt: 1, head_branch: 'main', event: 'workflow_dispatch', display_title: title, created_at: at('17:14:00'), updated_at: at('18:34:00') }] } });
    const waiting = await read(1, NOT_ACQUIRED);
    assert.deepEqual([kinds(waiting.actions).includes('dispatch'), waiting.wait?.dueAt], [false, Date.parse(at('18:54:00'))], workflow);
    const due = await read(25, NOT_ACQUIRED);
    assert.deepEqual([kinds(due.actions).includes('dispatch'), due.rerun?.runId], [false, id], workflow);
    const queue = await read(1, []);
    assert.deepEqual(queue.actions.filter(({ kind }) => kind === 'dispatch').map((action) => action.workflow), [workflow], 'one cancelled for another reason never ran, so it is started');
  }
});

test('a last release step that failed only because the image got no machine uses up no try later either', async () => {
  const step = (id) => job({ id, name: 'finalize', conclusion: 'failure', runner_name: 'GitHub Actions 1', steps: [{ name: 'Finish', conclusion: 'failure' }] });
  const read = (first) => readFacts(readOnlyGitHub({ runs: { 'publish-npm.yml': [listed({ run_attempt: 2, run_started_at: iso(95) })] }, jobs: { 500: [job({ name: 'publish', steps: [{ name: 'Publish packages', started_at: iso(100), conclusion: 'success' }] })] },
    attempts: { '500/1': [step(61)], '500/2': [step(62)] }, logs: { 61: `##[error]${first}`, 62: '##[error]Error: read ECONNRESET' } }));
  const after = await read('Error: Image run 602 did not finish in time. GitHub had no machine free for build (not acquired by Runner), so no FLUJO code failed there.');
  assert.equal(after.versions[0].runs[0].triesUsedUp, false);
  assert.deepEqual(kinds(planRelease(after)), ['rerun']);
  const twice = await read('Error: read ECONNRESET');
  assert.equal(twice.versions[0].runs[0].triesUsedUp, true, 'two glitches still use up the one rerun');
});

test('a job that never started for a reason the supervisor does not know stops the check, but the issue does not call it failed', async () => {
  const unknown = { started: at('19:00:00'), ended: at('19:30:00'), jobs: [waitedJob(9701, 'Antigravity CLI (macos-latest)', '19:00:00', '19:20:00')] };
  const plan = await planAfter([unknown, unknown, unknown], { annotations: { 9701: [{ message: 'No hosted runner was available for this job' }] } });
  assert.equal(plan.rerun, undefined);
  const text = plan.issue.problems.join('\n');
  assert.match(text, /Never started, so no FLUJO code ran there: Antigravity CLI \(macos-latest\) \(GitHub says: No hosted runner was available for this job\)\./);
  assert.doesNotMatch(text, /Failed jobs:/);
});

test('a person who cancels a check in which a job had already failed stops it, and a run that stopped itself does not count as a person', async () => {
  const jobs = [ranJob(9801, 'test', 'failure'), { ...ranJob(9802, 'build', 'cancelled'), conclusion: 'cancelled' }];
  const read = (login) => planAfter([{ started: at('19:00:00'), ended: at('19:30:00'), jobs }], { conclusion: 'cancelled', annotations: { 9802: [{ message: `The run was canceled by @${login}.` }] } });
  const person = await read('flujo-app');
  assert.equal(person.rerun, undefined);
  assert.match(person.issue.problems.join('\n'), /Failed jobs: test, build\. A person cancelled it, so it is not rerun\./);
  assert.equal((await read('github-actions[bot]')).rerun?.runId, REAL_RUN);
});
