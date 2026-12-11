import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { LABEL, main, NO_MACHINE_ATTEMPTS, planReport, TITLE } from './report.mjs';

const runUrl = 'https://github.com/o/r/actions/runs/7';
const sha = 'abcdef0123456789';
const env = { GITHUB_REPOSITORY: 'o/r', RUN_ID: '7', RUN_ATTEMPT: '1', CONCLUSION: 'failure', HEAD_SHA: sha, RUN_URL: runUrl };
const quiet = { log: () => {}, wait: async () => {} };

test('a failed nightly run opens the issue, names the failed jobs and links the run', () => {
  const action = planReport({ conclusion: 'failure', failed: ['First-use journey', 'Scripted pilot (windows-latest)'], runUrl, sha });
  assert.equal(action.type, 'create');
  assert.equal(action.title, TITLE);
  assert.match(action.body, /- First-use journey\n- Scripted pilot \(windows-latest\)/);
  assert.match(action.body, /abcdef01/);
  assert.ok(action.body.includes(runUrl));
});

test('failing again comments on the open issue; passing closes it; a cancelled run changes nothing', () => {
  const open = { number: 12 };
  assert.deepEqual(planReport({ conclusion: 'failure', failed: [], runUrl, sha, open }).type, 'comment');
  assert.deepEqual(planReport({ conclusion: 'success', failed: [], runUrl, sha, open }), { type: 'close', number: 12, body: `The nightly full check passed on abcdef01: ${runUrl}` });
  assert.deepEqual(planReport({ conclusion: 'success', failed: [], runUrl, sha }), { type: 'none' });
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
  assert.ok(action.body.includes(runUrl));
  assert.equal(planReport({ conclusion: 'failure', attempt: NO_MACHINE_ATTEMPTS, failed: [], noMachine: macs, runUrl, sha, open: { number: 12 } }).type, 'comment');
});

test('a real failure is reported at once, with the jobs GitHub found no machine for listed apart', () => {
  const action = planReport({ conclusion: 'failure', failed: ['First-use journey'], noMachine: macs, runUrl, sha });
  assert.equal(action.type, 'create');
  assert.match(action.body, /Failed jobs:\n- First-use journey\n\nGitHub also had no machine free for these jobs, so they never started and no FLUJO code ran in them:\n- Claude Code/);
  assert.match(action.body, /Fix it before the next release/);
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

/** A stand-in for gh: run 7 at attempt 1, whose jobs, annotations, open issues and rerun the test chooses. */
function github({ jobs, annotations = {}, open = [], rerun = () => {} }) {
  const calls = [];
  let attempt = 1;
  const run = (command, args) => {
    assert.equal(command, 'gh');
    calls.push(args.join(' '));
    const [verb, target] = args;
    if (verb === 'api' && target === 'repos/o/r/actions/runs/7/attempts/1/jobs?per_page=100') return typeof jobs === 'function' ? jobs() : JSON.stringify({ jobs });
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

test('main needs the attempt it reports on, and a passing run closes the open issue without reading its jobs', async () => {
  await assert.rejects(main({ env: { ...env, RUN_ATTEMPT: '' }, run: github({ jobs: [] }).run, ...quiet }), /RUN_ATTEMPT/);
  const gh = github({ jobs: [], open: [{ number: 12 }] });
  const action = await main({ env: { ...env, RUN_ATTEMPT: '2', CONCLUSION: 'success' }, run: gh.run, ...quiet });
  assert.equal(action.type, 'close');
  assert.deepEqual(gh.calls.map((call) => call.split(' ').slice(0, 2).join(' ')), ['issue list', 'issue close']);
});

test('verify-full runs every night on main and the report workflow files, or reruns, only after a scheduled run', () => {
  const full = YAML.parse(readFileSync(new URL('../../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  assert.ok(full.on.schedule?.length, 'verify-full.yml needs a schedule, so a broken journey shows up the next morning');
  const report = YAML.parse(readFileSync(new URL('../../.github/workflows/nightly-full-check-report.yml', import.meta.url), 'utf8'));
  assert.deepEqual(report.on.workflow_run.workflows, [full.name]);
  const job = report.jobs.report;
  assert.match(job.if, /github\.event\.workflow_run\.event == 'schedule'/);
  assert.equal(job.permissions.issues, 'write');
  assert.equal(job.permissions.actions, 'write', 'the report reruns the jobs GitHub found no machine for');
  assert.equal(job.permissions.checks, 'read', 'GitHub says why a job never started in its check run annotations');
  const step = job.steps.find((entry) => entry.run?.includes('scripts/nightly-full-check/report.mjs'));
  assert.ok(step);
  assert.equal(step.env.RUN_ATTEMPT, '${{ github.event.workflow_run.run_attempt }}');
  assert.equal(LABEL, 'nightly-full-check');
});
