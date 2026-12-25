import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { ALERTS_JOB, APPS_JOB, besideTheGate, FINISH_WAIT_MS, GATE_JOB, LABEL, main, NO_MACHINE_ATTEMPTS, planReport, TITLE, WINDOWS_JOB } from './report.mjs';

const runUrl = 'https://github.com/o/r/actions/runs/7';
const sha = 'abcdef0123456789';
const env = { GITHUB_REPOSITORY: 'o/r', RUN_ID: '7', RUN_ATTEMPT: '1' };
const quiet = { log: () => {}, wait: async () => {} };

test('a failed nightly run opens the issue, names the failed jobs and links the run', () => {
  const action = planReport({ conclusion: 'failure', failed: ['First-use journey', 'Scripted pilot (windows-latest)'], runUrl, sha });
  assert.equal(action.type, 'create');
  assert.equal(action.title, TITLE);
  assert.match(action.body, /- First-use journey\n- Scripted pilot \(windows-latest\)/);
  assert.match(action.body, /abcdef01/);
  assert.ok(action.body.split('\n').includes(`Run, logs and evidence: ${runUrl}`));
});

test('failing again comments on the open issue; passing closes it; a cancelled run changes nothing', () => {
  const open = { number: 12 };
  assert.deepEqual(planReport({ conclusion: 'failure', failed: [], runUrl, sha, open }).type, 'comment');
  assert.deepEqual(planReport({ conclusion: 'success', verified: true, failed: [], runUrl, sha, open }), { type: 'close', number: 12, body: `The nightly full check passed on abcdef01: ${runUrl}` });
  assert.deepEqual(planReport({ conclusion: 'success', verified: true, failed: [], runUrl, sha }), { type: 'none' });
  assert.deepEqual(planReport({ conclusion: 'cancelled', failed: [], runUrl, sha, open }), { type: 'none' });
  assert.equal(planReport({ conclusion: 'startup_failure', failed: [], runUrl, sha }).type, 'create', 'a workflow that cannot even start is reported');
});

// --- A job GitHub found no machine for is run again, not reported as a failure (#1700) -----

const macs = ['Claude Code (macos-latest)', 'Contributor guide (macos-latest)'];

test('a run whose only trouble is that GitHub found no machine runs again instead of opening or updating the issue (#1700)', () => {
  for (let attempt = 1; attempt < NO_MACHINE_ATTEMPTS; attempt += 1) {
    assert.deepEqual(planReport({ conclusion: 'failure', attempt, failed: [], noMachine: macs, runUrl, sha }), { type: 'rerun', attempt });
    assert.deepEqual(planReport({ conclusion: 'failure', attempt, failed: [], noMachine: macs, runUrl, sha, open: { number: 12 } }), { type: 'rerun', attempt });
  }
});

test('after its last attempt the issue says GitHub had no machine free and that no FLUJO code failed', () => {
  const action = planReport({ conclusion: 'failure', attempt: NO_MACHINE_ATTEMPTS, failed: [], noMachine: macs, runUrl, sha });
  assert.equal(action.type, 'create');
  assert.match(action.body, /GitHub had no machine free for these jobs, so they never started and no FLUJO code failed in them:\n- Claude Code \(macos-latest\)\n- Contributor guide \(macos-latest\)/);
  assert.match(action.body, new RegExp(`tried ${NO_MACHINE_ATTEMPTS} times\\. Nothing in FLUJO needs fixing`));
  assert.match(action.body, /closes by itself once a nightly run passes/);
  assert.doesNotMatch(action.body, /Failed jobs|Fix it before the next release/);
  assert.ok(action.body.split('\n').includes(`Run: ${runUrl}`));
  assert.equal(planReport({ conclusion: 'failure', attempt: NO_MACHINE_ATTEMPTS, failed: [], noMachine: macs, runUrl, sha, open: { number: 12 } }).type, 'comment');
});

test('a real failure is reported at once, with the jobs GitHub found no machine for listed apart', () => {
  const action = planReport({ conclusion: 'failure', failed: ['First-use journey'], noMachine: macs, runUrl, sha });
  assert.equal(action.type, 'create');
  assert.match(action.body, /Failed jobs:\n- First-use journey\n\nGitHub also had no machine free for these jobs, so they never started and no FLUJO code ran in them:\n- Claude Code/);
  assert.match(action.body, /Fix it before the next release/);
});

test('open security alerts are reported with what to do about them, and never keep the other jobs from their rerun', () => {
  const full = YAML.parse(readFileSync(new URL('../../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  assert.equal(full.jobs['security-alerts'].name, ALERTS_JOB);
  const alone = planReport({ conclusion: 'failure', failed: [ALERTS_JOB], runUrl, sha });
  assert.equal(alone.type, 'create');
  assert.match(alone.body, /which alerts need a fix or a written reason\. What to do: https:\/\/github\.com\/o\/r\/blob\/main\/docs\/security\/vulnerability-response\.md$/);
  assert.match(planReport({ conclusion: 'failure', failed: [ALERTS_JOB, 'lint'], runUrl, sha }).body, /vulnerability-response\.md\n\nFix the other failed jobs before the next release/);
  assert.deepEqual(planReport({ conclusion: 'failure', failed: [ALERTS_JOB], noMachine: macs, runUrl, sha }), { type: 'rerun', attempt: 1 });
  const last = planReport({ conclusion: 'failure', attempt: NO_MACHINE_ATTEMPTS, failed: [ALERTS_JOB], noMachine: macs, runUrl, sha });
  assert.match(last.body, /Open security alerts[^]*no machine free for these jobs[^]*Claude Code \(macos-latest\)/);
});

test('a rerun that did not work, or jobs GitHub would not list, are reported instead of dropped', () => {
  const refused = planReport({ conclusion: 'failure', failed: [], noMachine: macs, rerunFailed: 'HTTP 403: Resource not accessible by integration', runUrl, sha });
  assert.equal(refused.type, 'create');
  assert.match(refused.body, /Running them again did not work: HTTP 403: Resource not accessible by integration/);
  assert.match(refused.body, /closes by itself once they pass/);
  const unread = planReport({ conclusion: 'failure', failed: [], noMachine: [], unread: 'HTTP 404: Not Found', runUrl, sha });
  assert.equal(unread.type, 'create');
  assert.match(unread.body, /Failed jobs:\n- \(GitHub did not say which: HTTP 404: Not Found\)/);
});

const NOT_ACQUIRED = [{ message: 'The job was not acquired by Runner of type hosted even after multiple attempts' },
  { message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.' }];
const waited = (id, name) => ({ id, name, status: 'completed', conclusion: 'cancelled', runner_name: '', steps: [] });
const summary = { id: 90, name: 'verification', status: 'completed', conclusion: 'failure', runner_name: 'GitHub Actions 1',
  steps: [{ name: 'Verify exact official Node runtime', conclusion: 'success' }, { name: 'Refuse missing, skipped, cancelled or failed prerequisites', conclusion: 'failure' }] };
const passed = { id: 91, name: 'test', status: 'completed', conclusion: 'success', runner_name: 'GitHub Actions 2', steps: [{ name: 'Run tests', conclusion: 'success' }] };
const lastNight = [passed, waited(11, macs[0]), waited(12, macs[1]), waited(13, 'System key store (macos-latest)'), summary];

const nightly = { path: '.github/workflows/verify-full.yml', head_branch: 'main', event: 'schedule', status: 'completed', conclusion: 'failure',
  head_sha: sha, html_url: runUrl };

/**
 * A stand-in for gh: run 7 at attempt 1 (`state`, or one state per read while it finishes), whose jobs, annotations,
 * open issues and rerun the test chooses.
 */
function github({ jobs, state = nightly, annotations = {}, open = [], rerun = () => {} }) {
  const calls = [];
  const states = [state].flat();
  let attempt = 1;
  const run = (command, args) => {
    assert.equal(command, 'gh');
    calls.push(args.join(' '));
    const [verb, target] = args;
    const attemptRead = /^repos\/o\/r\/actions\/runs\/7\/attempts\/(\d+)$/.exec(verb === 'api' ? target : '');
    if (attemptRead) return JSON.stringify({ run_attempt: Number(attemptRead[1]), ...(states.length > 1 ? states.shift() : states[0]) });
    if (verb === 'api' && /^repos\/o\/r\/actions\/runs\/7\/attempts\/\d+\/jobs\?per_page=100$/.test(target)) return typeof jobs === 'function' ? jobs() : JSON.stringify({ jobs });
    const job = /^repos\/o\/r\/check-runs\/(\d+)\/annotations/.exec(target ?? '')?.[1];
    if (job) return JSON.stringify(annotations[job] ?? []);
    if (verb === 'api' && target === 'repos/o/r/actions/runs/7') return JSON.stringify({ run_attempt: attempt, status: attempt > 1 ? 'queued' : 'completed' });
    if (verb === 'run' && target === 'rerun') {
      rerun();
      attempt += 1;
      return '';
    }
    if (verb === 'issue' && target === 'list') return JSON.stringify(open);
    return '';
  };
  return { run, calls, wrote: () => calls.filter((call) => /^(issue (create|comment|close)|label create)/.test(call)) };
}

test('last night on main: three Mac jobs got no machine, so their jobs run again and no issue is written (#1700)', async () => {
  const gh = github({ jobs: lastNight, annotations: { 11: NOT_ACQUIRED, 12: NOT_ACQUIRED, 13: NOT_ACQUIRED }, open: [{ number: 1700 }] });
  const action = await main({ env, run: gh.run, ...quiet });
  assert.deepEqual(action, { type: 'rerun', attempt: 1 });
  assert.ok(gh.calls.includes('run rerun 7 --repo o/r --failed'));
  assert.deepEqual(gh.wrote(), []);
  assert.equal(gh.calls.filter((call) => call.includes('annotations')).length, 3, 'only the jobs that never started are asked about');
});

test('every check of the apps starts by itself each night and is named in the issue when it fails', () => {
  const full = YAML.parse(readFileSync(new URL('../../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  const { name, strategy, steps } = full.jobs['apps-end-to-end'];
  const started = strategy.matrix.include.map(({ run }) => run).join('\n');
  const programs = readdirSync(new URL('..', import.meta.url)).filter((file) => /^smoke-mcp-.*\.mjs$/.test(file) && !file.endsWith('.test.mjs') && file !== 'smoke-mcp-artifacts.mjs');
  for (const program of [...programs, 'mcp-cimd-acceptance.mjs']) {
    const source = readFileSync(new URL(`../${program}`, import.meta.url), 'utf8');
    assert.ok(started.includes(`scripts/${program}`) || /^(?:#!.*\n)?\/\/ Needs a real /.test(source), `${program}: start it in apps-end-to-end, or say in its first line which account or paid AI it needs`);
  }
  assert.ok(steps.at(-1).run.includes('${{ matrix.run }}'));
  const red = strategy.matrix.include.map(({ check }) => name.replace('${{ matrix.check }}', check));
  assert.ok(red.every((job) => job.startsWith(APPS_JOB) && besideTheGate(job)));
  assert.match(planReport({ conclusion: 'failure', failed: [red[0]], runUrl, sha }).body, new RegExp(red[0]));
});

test('a test that is red on Windows is named in the issue, although the check that a release needs passed', async () => {
  const full = YAML.parse(readFileSync(new URL('../../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  assert.ok(full.jobs['windows-programs-and-files'].name.startsWith(WINDOWS_JOB));
  assert.ok(!full.jobs.verification.needs.includes('windows-programs-and-files'));
  assert.ok(besideTheGate(WINDOWS_JOB) && !besideTheGate(GATE_JOB));

  const part = `${WINDOWS_JOB}, part 2 of 4`;
  const red = { id: 21, name: part, conclusion: 'failure', runner_name: 'GitHub Actions 1', steps: [{ name: 'Run', conclusion: 'failure' }] };
  const notes = [
    { annotation_level: 'failure', path: '.github', title: '', message: 'Process completed with exit code 1.' },
    { annotation_level: 'failure', path: '__tests__/process/killProcessTree.test.ts', title: 'stop › ends every program', message: 'Expected 0' },
    { annotation_level: 'warning', path: '.github', title: 'Slow', message: 'slow' },
  ];
  const named = github({ jobs: [red], annotations: { 21: notes } });
  const { body } = await main({ env, run: named.run, ...quiet });
  assert.ok(body.includes(`- ${part}\n  - __tests__/process/killProcessTree.test.ts: stop › ends every program\n\n`), body);
  assert.doesNotMatch(body, /before the next release/, 'a release does not run these tests');

  const unreadable = github({ jobs: [red], annotations: { 21: null } });
  const run = (command, args) => { if (String(args[1]).includes('annotations')) throw new Error('HTTP 404: Not Found'); return unreadable.run(command, args); };
  assert.match((await main({ env, run, ...quiet })).body, new RegExp(`- ${part}\n\n`), 'the job is named even when its notes cannot be read');
});

test('a rerun that has already started is not started twice', async () => {
  const gh = github({ jobs: lastNight, annotations: { 11: NOT_ACQUIRED, 12: NOT_ACQUIRED, 13: NOT_ACQUIRED } });
  await main({ env, run: gh.run, ...quiet });
  const again = await main({ env, run: gh.run, ...quiet });
  assert.deepEqual(again, { type: 'rerun', attempt: 1 });
  assert.equal(gh.calls.filter((call) => call.startsWith('run rerun')).length, 1);
});

test('a job cancelled for another reason still fails the night, and a real failure files the issue without a rerun', async () => {
  const stopped = github({ jobs: [passed, waited(11, macs[0]), summary], annotations: { 11: [{ message: 'The operation was canceled.' }] } });
  const action = await main({ env, run: stopped.run, ...quiet });
  assert.equal(action.type, 'create');
  assert.match(action.body, /Failed jobs:\n- Claude Code \(macos-latest\)\n- verification/);
  assert.equal(stopped.calls.some((call) => call.startsWith('run rerun')), false);
  assert.deepEqual(stopped.wrote().map((call) => call.split(' ').slice(0, 2).join(' ')), ['label create', 'issue create']);

  const red = { ...passed, conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] };
  const mixed = github({ jobs: [red, waited(11, macs[0]), summary], annotations: { 11: NOT_ACQUIRED }, open: [{ number: 12 }] });
  const comment = await main({ env, run: mixed.run, ...quiet });
  assert.equal(comment.type, 'comment');
  assert.match(comment.body, /Failed jobs:\n- test\n\nGitHub also had no machine free/);
  assert.equal(mixed.calls.some((call) => call.startsWith('run rerun')), false);
});

test('when the rerun is refused, the issue is filed with the reason', async () => {
  const forbidden = () => {
    throw Object.assign(new Error('Command failed: gh run rerun 7'), { stderr: 'HTTP 403: Resource not accessible by integration' });
  };
  const gh = github({ jobs: lastNight, annotations: { 11: NOT_ACQUIRED, 12: NOT_ACQUIRED, 13: NOT_ACQUIRED }, rerun: forbidden });
  const action = await main({ env, run: gh.run, ...quiet });
  assert.equal(action.type, 'create');
  assert.match(action.body, /Running them again did not work: HTTP 403/);
  assert.ok(gh.calls.some((call) => call.startsWith('issue create')));
});

test('when GitHub will not list the jobs, the failure is still filed', async () => {
  const missing = () => {
    throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)' });
  };
  const gh = github({ jobs: missing });
  const action = await main({ env, run: gh.run, ...quiet });
  assert.equal(action.type, 'create');
  assert.match(action.body, /GitHub did not say which: gh: Not Found \(HTTP 404\)/);
});

const gatePassed = { id: 92, name: GATE_JOB, status: 'completed', conclusion: 'success', runner_name: 'GitHub Actions 3', steps: [] };

test('main needs the attempt it reports on, and a passing run closes the open issue once its verification job passed', async () => {
  await assert.rejects(main({ env: { ...env, RUN_ATTEMPT: '' }, run: github({ jobs: [] }).run, ...quiet }), /RUN_ATTEMPT/);
  const gh = github({ jobs: [passed, gatePassed], state: { ...nightly, conclusion: 'success' }, open: [{ number: 12 }] });
  const action = await main({ env: { ...env, RUN_ATTEMPT: '2' }, run: gh.run, ...quiet });
  assert.equal(action.type, 'close');
  assert.deepEqual(gh.calls.map((call) => call.split(' ').slice(0, 2).join(' ')),
    ['api repos/o/r/actions/runs/7/attempts/2', 'api repos/o/r/actions/runs/7/attempts/2/jobs?per_page=100', 'issue list', 'issue close']);
});

// --- A full check a push to main started reaches the report, and only full checks on main count (#1704) -----

test('a passing run whose verification job was skipped, or whose jobs GitHub would not list, never closes the issue as passed', async () => {
  assert.equal(planReport({ conclusion: 'success', failed: [], runUrl, sha, open: { number: 12 } }).type, 'none', 'passed only when proven');
  const skipped = github({ jobs: [passed, { ...gatePassed, conclusion: 'skipped' }], state: { ...nightly, conclusion: 'success' }, open: [{ number: 12 }] });
  const logs = [];
  assert.equal((await main({ env, run: skipped.run, wait: async () => {}, log: (line) => logs.push(line) })).type, 'none');
  assert.deepEqual(skipped.wrote(), []);
  assert.match(logs.at(-1), /Nothing to report \(success: its verification job did not pass/);
  const unlisted = github({ jobs: () => { throw Object.assign(new Error('gh api'), { stderr: 'gh: Not Found (HTTP 404)' }); },
    state: { ...nightly, conclusion: 'success' }, open: [{ number: 12 }] });
  assert.equal((await main({ env, run: unlisted.run, ...quiet })).type, 'none');
  assert.deepEqual(unlisted.wrote(), []);
});

test('a run on a release tag, a pull-request branch or another workflow is no nightly run, and nothing is read or written for it', async () => {
  for (const state of [{ ...nightly, event: 'workflow_dispatch', head_branch: 'v3.49.6' }, { ...nightly, event: 'workflow_dispatch', head_branch: 'fix/1647' },
    { ...nightly, path: '.github/workflows/scorecard-source.yml' }]) {
    const gh = github({ jobs: lastNight, state });
    assert.deepEqual(await main({ env, run: gh.run, ...quiet }), { type: 'none' });
    assert.deepEqual(gh.calls, ['api repos/o/r/actions/runs/7/attempts/1']);
  }
});

test('a full check a push to main started is handed over while it still finishes, and the report waits for its end (#1704)', async () => {
  const finishing = { ...nightly, event: 'workflow_dispatch', status: 'in_progress', conclusion: null };
  const gh = github({ jobs: lastNight, annotations: { 11: NOT_ACQUIRED, 12: NOT_ACQUIRED, 13: NOT_ACQUIRED },
    state: [finishing, finishing, { ...nightly, event: 'workflow_dispatch' }] });
  let waited = 0;
  const action = await main({ env, run: gh.run, log: () => {}, wait: async (ms) => { waited += ms; } });
  assert.deepEqual(action, { type: 'rerun', attempt: 1 }, 'a push-started run reruns jobs GitHub found no machine for like a scheduled one');
  assert.equal(gh.calls.filter((call) => call === 'api repos/o/r/actions/runs/7/attempts/1').length, 3);
  assert.ok(waited >= 30_000);

  let time = 0;
  const stuck = github({ jobs: [], state: finishing });
  await assert.rejects(main({ env, run: stuck.run, log: () => {}, now: () => time, wait: async (ms) => { time += ms; } }),
    new RegExp(`Attempt 1 of run 7 is still in_progress after ${FINISH_WAIT_MS / 60_000} minutes`));
  assert.deepEqual(stuck.wrote(), []);
});

test('the report hears of every full check on main exactly once', () => {
  const full = YAML.parse(readFileSync(new URL('../../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  const report = YAML.parse(readFileSync(new URL('../../.github/workflows/nightly-full-check-report.yml', import.meta.url), 'utf8'));
  assert.deepEqual(report.on.workflow_run.workflows, [full.name]);
  assert.deepEqual(Object.keys(report.on.workflow_dispatch.inputs), ['run_id', 'run_attempt'], 'nightly-report in verify-full.yml starts it with these');
  const job = report.jobs.report;
  assert.match(job.if, /github\.event_name == 'workflow_dispatch'/);
  assert.match(job.if, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(job.if, /github\.event\.workflow_run\.event == 'schedule' \|\| github\.event\.workflow_run\.event == 'workflow_dispatch'/);
  assert.match(job.if, /github\.event\.workflow_run\.actor\.login != 'github-actions\[bot\]'/, 'a run the built-in token started reports through nightly-report');
  assert.match(full.jobs['nightly-report'].if, /github\.actor == 'github-actions\[bot\]'/, 'the same runs, from the other side');
  assert.equal(report.concurrency, undefined, 'skipped reports must not take the queue');
  assert.deepEqual(job.concurrency, { group: 'nightly-full-check-report', 'cancel-in-progress': false });
  assert.ok(job['timeout-minutes'] * 60_000 > FINISH_WAIT_MS + 10 * 60_000, 'the job outlasts waiting for the run and for a rerun to start');
  assert.equal(job.permissions.issues, 'write');
  assert.equal(job.permissions.actions, 'write', 'the report reruns the jobs GitHub found no machine for');
  assert.equal(job.permissions.checks, 'read', 'GitHub says why a job never started in its check run annotations');
  const step = job.steps.find((entry) => entry.run?.includes('scripts/nightly-full-check/report.mjs'));
  assert.ok(step);
  assert.equal(step.env.RUN_ID, '${{ inputs.run_id || github.event.workflow_run.id }}');
  assert.equal(step.env.RUN_ATTEMPT, '${{ inputs.run_attempt || github.event.workflow_run.run_attempt }}');
  assert.equal(LABEL, 'nightly-full-check');
});
