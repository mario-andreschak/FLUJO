import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { LABEL, TITLE, failedJobs, main, planReport } from './report.mjs';

const runUrl = 'https://github.com/o/r/actions/runs/7';
const sha = 'abcdef0123456789';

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

test('only failed or timed-out jobs count', () => {
  assert.deepEqual(failedJobs([
    { name: 'b', conclusion: 'failure' }, { name: 'a', conclusion: 'timed_out' },
    { name: 'c', conclusion: 'success' }, { name: 'd', conclusion: 'cancelled' }, { name: 'e', conclusion: 'skipped' },
  ]), ['a', 'b']);
});

test('main asks gh for the jobs and the open issue, then files one issue with the label', () => {
  const calls = [];
  const run = (command, args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'run') return JSON.stringify({ jobs: [{ name: 'First-use journey', conclusion: 'failure' }] });
    if (args[0] === 'issue' && args[1] === 'list') return '[]';
    return '';
  };
  const env = { GITHUB_REPOSITORY: 'o/r', RUN_ID: '7', CONCLUSION: 'failure', HEAD_SHA: sha, RUN_URL: runUrl };
  const action = main({ env, run, log: () => {} });
  assert.equal(action.type, 'create');
  assert.deepEqual(calls, ['run view', 'issue list', 'label create', 'issue create']);
});

test('verify-full runs every night on main and the report workflow files only after a scheduled run', () => {
  const full = YAML.parse(readFileSync(new URL('../../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  assert.ok(full.on.schedule?.length, 'verify-full.yml needs a schedule, so a broken journey shows up the next morning');
  const report = YAML.parse(readFileSync(new URL('../../.github/workflows/nightly-full-check-report.yml', import.meta.url), 'utf8'));
  assert.deepEqual(report.on.workflow_run.workflows, [full.name]);
  const job = report.jobs.report;
  assert.match(job.if, /github\.event\.workflow_run\.event == 'schedule'/);
  assert.equal(job.permissions.issues, 'write');
  assert.ok(job.steps.some((step) => step.run?.includes('scripts/nightly-full-check/report.mjs')));
  assert.equal(LABEL, 'nightly-full-check');
});
