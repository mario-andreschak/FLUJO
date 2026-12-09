import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { act, planRelease, planVersion, RETRY_PAUSES_MS } from './release-supervisor.mjs';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const S = 'a'.repeat(40);
const H = 'b'.repeat(40);
const ago = (minutes) => NOW - minutes * MINUTE;
const ctx = { now: NOW, mainSha: S, mainVersion: '3.50.0' };
const releaseRun = (fields = {}) => ({ id: 500, sha: S, titleSha: S, status: 'completed', conclusion: 'failure', attempt: 1,
  createdAt: ago(120), completedAt: ago(60), wrote: false, started: true, failedJobs: ['verify-main'], stoppedByPerson: false, label: 'Release run 500', ...fields });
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

test('a failed run is rerun with growing pauses, and an issue opens at the first long pause', () => {
  assert.deepEqual(kinds(planVersion(version({ runs: [releaseRun({ attempt: 1, completedAt: ago(1) })] }), ctx)), ['rerun']);
  assert.deepEqual(kinds(planVersion(version({ runs: [releaseRun({ attempt: 2, completedAt: ago(10) })] }), ctx)), ['wait']);
  assert.deepEqual(kinds(planVersion(version({ runs: [releaseRun({ attempt: 2, completedAt: ago(16) })] }), ctx)), ['rerun']);
  assert.deepEqual(kinds(planVersion(version({ runs: [releaseRun({ attempt: 3, completedAt: ago(20) })] }), ctx)), ['wait', 'issue']);
  assert.deepEqual(kinds(planVersion(version({ runs: [releaseRun({ attempt: 3, completedAt: ago(31) })] }), ctx)), ['rerun', 'issue']);
  assert.deepEqual(kinds(planVersion(version({ runs: [releaseRun({ attempt: 9, completedAt: ago(6 * 60 + 1) })] }), ctx)), ['rerun', 'issue']);
  assert.deepEqual(RETRY_PAUSES_MS.map((ms) => ms / MINUTE), [0, 15, 30, 60, 120, 240, 360]);
});

test('nothing on npm and part of the version on npm are retried the same way', () => {
  const partly = version({ npm: 3, runs: [releaseRun({ attempt: 4, wrote: true, completedAt: ago(61) })] });
  assert.deepEqual(kinds(planVersion(partly, ctx)), ['rerun', 'issue']);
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
  assert.deepEqual(kinds(planVersion(version({ runs: [{ ...failedTwice, attempt: 1 }] }), moved)), ['rerun'], 'one failure may be a flake: rerun first');
  assert.deepEqual(kinds(planVersion(version({ runs: [failedTwice], mainContainsOwner: false }), moved)), ['wait']);
  assert.deepEqual(kinds(planVersion(version({ runs: [failedTwice] }), { ...moved, mainVersion: '3.50.1' })), ['wait']);
});

test('a hidden accepted upload never lets the release move to a new commit', () => {
  const wrote = releaseRun({ attempt: 2, completedAt: ago(20), wrote: true });
  const actions = planVersion(version({ npm: 0, runs: [wrote] }), { ...ctx, mainSha: H });
  assert.deepEqual(kinds(actions), ['rerun'], 'the run that wrote owns the version even while npm shows nothing');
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
  assert.match(actions[0].problems[0], /#1700 has been open for 61 min/);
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
  assert.deepEqual(fresh.calls.map((args) => args.slice(0, 2)), [['issue', 'create']]);
  const created = fresh.calls[0];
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

test('the supervisor workflow runs on a schedule with only the permissions it needs', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/release-supervisor.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on.schedule, [{ cron: '7,22,37,52 * * * *' }], 'quarter hours off the full hour, when GitHub delays scheduled runs');
  assert.deepEqual(workflow.on.workflow_run, { workflows: ['Publish npm release'], types: ['completed'] });
  assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.type, 'boolean');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  const [job] = Object.values(workflow.jobs);
  assert.deepEqual(job.permissions, { contents: 'read', actions: 'write', issues: 'write', checks: 'read', 'pull-requests': 'read' });
  assert.ok(job['timeout-minutes'] <= 15);
  assert.ok(job.steps.some((step) => /node scripts\/release-supervisor\.mjs/.test(step.run ?? '')));
  const report = job.steps.find((step) => /Release supervisor fails/.test(step.run ?? ''));
  assert.equal(report?.if, 'failure() || cancelled()', 'a tick stopped by its time limit is reported too');
  assert.doesNotMatch(JSON.stringify(workflow), /secrets\./, 'the supervisor needs nothing but the built-in token');
});
