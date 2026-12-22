import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { act, attemptFailures, SUPERVISOR_LOGIN, checkSupervisorAwake, COMPLETE_WITHIN_MS, flakyNoteText, nextWake, planRelease, planVersion, readReleaseFacts, RELEASE_RERUNS, WAKE_MS } from './release-supervisor.mjs';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const S = 'a'.repeat(40);
const H = 'b'.repeat(40);
const ago = (minutes) => NOW - minutes * MINUTE;
const ctx = { now: NOW, mainSha: S, mainVersion: '3.50.0' };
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

test('a red full check on the tag is rerun, and evidence is collected again once it turns green', () => {
  const red = released({ fullChecks: { 'verify-full.yml': green({ id: 701, conclusion: 'failure', attempt: 1 }), 'scorecard-source.yml': green({ id: 702 }) } });
  assert.deepEqual(planVersion(red, ctx).filter((action) => action.kind === 'rerun').map((action) => action.runId), [701]);
  const stillRed = released({ fullChecks: { 'verify-full.yml': green({ id: 701, conclusion: 'failure', attempt: 3 }), 'scorecard-source.yml': green({ id: 702 }) } });
  assert.deepEqual(kinds(planVersion(stillRed, ctx)), ['issue']);
  const healed = released({ fullChecks: { 'verify-full.yml': green({ id: 701, attempt: 2, completedAt: ago(10) }), 'scorecard-source.yml': green({ id: 702 }) } });
  assert.deepEqual(planVersion(healed, ctx).filter((action) => action.kind === 'dispatch').map((action) => action.workflow), ['release-evidence.yml']);
  const collected = released({ fullChecks: healed.fullChecks, evidence: [{ ...green({ id: 802, createdAt: ago(5), completedAt: ago(1) }), ran: true }] });
  assert.equal(kinds(planVersion(collected, ctx)).includes('dispatch'), false, 'evidence collected after the green check is not started again');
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
    { kind: 'dispatch', workflow: 'release-sweep.yml', version: '3.50.0' }, { kind: 'dispatch-release', version: '3.50.0', sha: S },
  ] });
  assert.deepEqual(github.calls, [
    ['run', 'rerun', '500', '--repo', 'mario-andreschak/FLUJO', '--failed'],
    ['run', 'cancel', '501', '--repo', 'mario-andreschak/FLUJO'],
    ['workflow', 'run', 'release-sweep.yml', '--repo', 'mario-andreschak/FLUJO', '--ref', 'main', '-f', 'version=3.50.0'],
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

/** A read-only GitHub that answers from tables; any endpoint it does not know fails the test. */
function readOnlyGitHub({ tags = {}, runs = {}, jobs = {}, attempts = {}, annotations = {}, assets = {}, mainVersion = '3.50.0', issues = {}, closedBy = {} }) {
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
    if (list) return JSON.stringify({ workflow_runs: runs[list[1]] ?? [] });
    const attempt = /^actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(endpoint);
    if (attempt) return JSON.stringify({ jobs: attempts[`${attempt[1]}/${attempt[2]}`] ?? [] });
    const all = /^actions\/runs\/(\d+)\/jobs/.exec(endpoint);
    if (all) return JSON.stringify({ jobs: jobs[all[1]] ?? [] });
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
  assert.equal(nextWake({ ...ctx, versions: [], hold: { held: true, reason: 'held' } }, planRelease({ ...ctx, versions: [], hold: { held: true, reason: 'held' } })), WAKE_MS, 'a hold is looked at again, so lifting it needs nobody');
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
    fullChecks: { 'verify-full.yml': green({ id: 701, conclusion: 'failure', attempt: 1 }), 'scorecard-source.yml': green({ id: 702 }) },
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
  assert.deepEqual(await read(fake([stopped, summary], { 13: [{ message: 'The run was canceled by @someone.' }, NOT_ACQUIRED[1]] })), { failed: ['Claude Code (macos-latest)', 'verification'], noMachine: [] },
    'a job cancelled before it started for another reason still counts as failed, although GitHub notes its Mac capacity on every Mac job');
  assert.deepEqual(await read(fake([waited, summaryBroke], { 11: NOT_ACQUIRED })), { failed: ['verification'], noMachine: ['Antigravity CLI (macos-latest)'] },
    'the summary job is left out only when it failed in the step that reports the others');
  const missing = { calls: [], run: (_command, args) => {
    if (/\/attempts\/1\/jobs/.test(args[1])) return JSON.stringify({ jobs: [waited, summary] });
    throw Object.assign(new Error('gh: Not Found'), { stderr: 'gh: Not Found (HTTP 404)' });
  } };
  assert.deepEqual(await read(missing), { failed: ['Antigravity CLI (macos-latest)', 'verification'], noMachine: [] }, 'when GitHub cannot say why, the job counts as failed and the pass goes on');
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
