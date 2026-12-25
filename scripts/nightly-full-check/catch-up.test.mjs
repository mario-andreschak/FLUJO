import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { isMainFullCheck, isReleaseFullCheck, main, NIGHTLY_UTC, nightOf, planCatchUp, SCHEDULE_GRACE_MS, WORKFLOW } from './catch-up.mjs';

const at = (iso) => Date.parse(iso);
const workflow = (file) => YAML.parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
let nextId = 100;
const fullCheck = (fields) => ({ id: nextId++, path: `.github/workflows/${WORKFLOW}`, head_branch: 'main', event: 'workflow_dispatch', status: 'completed',
  conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/1', ...fields });

// Dec 11 2026, the day #1704 was filed: the last full check on main was the late scheduled one of Dec 10.
const dec10Late = fullCheck({ event: 'schedule', created_at: '2026-12-10T16:56:37Z', conclusion: 'failure' });
const dec11Afternoon = at('2026-12-11T14:00:00Z');

test('the night begins at 02:23 UTC and a push starts its full check an hour later', () => {
  assert.deepEqual(NIGHTLY_UTC, { hour: 2, minute: 23 });
  assert.equal(workflow('verify-full.yml').on.schedule, undefined,
    'GitHub ran the schedule late, on commits already checked (#1704); a push to main starts the night instead');
  assert.equal(SCHEDULE_GRACE_MS, 60 * 60_000);
  assert.equal(nightOf(dec11Afternoon), at('2026-12-11T02:23:00Z'));
  assert.equal(nightOf(at('2026-12-12T03:22:59Z')), at('2026-12-11T02:23:00Z'), 'within the hour of grace the night before still counts');
  assert.equal(nightOf(at('2026-12-12T03:23:00Z')), at('2026-12-12T02:23:00Z'));
  assert.equal(nightOf(at('2026-12-12T00:30:00Z')), at('2026-12-11T02:23:00Z'));
  assert.equal(nightOf(at('2027-01-01T01:00:00Z')), at('2026-12-31T02:23:00Z'), 'the night before a new year');
});

test('a push to main starts the night\'s full check when GitHub skipped its schedule (#1704)', () => {
  const plan = planCatchUp({ runs: [dec10Late], now: dec11Afternoon });
  assert.equal(plan.start, true);
  assert.match(plan.why, /No full check on main started since 2026-12-11T02:23:00\.000Z/);
  assert.equal(planCatchUp({ runs: [], now: dec11Afternoon }).start, true, 'a repository without any full check on main starts one');
});

test('a full check on main that started since 02:23 UTC is the night\'s, whoever started it', () => {
  for (const event of ['schedule', 'workflow_dispatch']) {
    const plan = planCatchUp({ runs: [fullCheck({ event, created_at: '2026-12-11T02:40:00Z' }), dec10Late], now: dec11Afternoon });
    assert.equal(plan.start, false, event);
    assert.match(plan.why, /for the night of 2026-12-11 has run/);
  }
  const failed = fullCheck({ created_at: '2026-12-11T05:00:00Z', conclusion: 'failure' });
  assert.equal(planCatchUp({ runs: [failed], now: dec11Afternoon }).start, false, 'a failed night is reported, not started again');
});

test('a full check running on main is never cancelled by a new start, a rerun of an older night included', () => {
  for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
    const rerun = { ...dec10Late, status, conclusion: null };
    const plan = planCatchUp({ runs: [rerun], now: dec11Afternoon });
    assert.equal(plan.start, false, status);
    assert.match(plan.why, /is running .*starting another would cancel it/);
  }
});

test('runs on a pull-request branch, a release tag of an earlier night, and cancelled runs, do not count as the night\'s full check', () => {
  const others = [
    fullCheck({ head_branch: 'v3.49.6', created_at: '2026-12-10T23:00:00Z' }),
    fullCheck({ head_branch: 'v3.49.7', created_at: '2026-12-11T03:00:00Z', conclusion: 'cancelled' }),
    fullCheck({ head_branch: 'fix/1647-debugger-step-window', created_at: '2026-12-11T04:00:00Z' }),
    fullCheck({ path: '.github/workflows/scorecard-source.yml', created_at: '2026-12-11T04:00:00Z' }),
    fullCheck({ event: 'push', created_at: '2026-12-11T04:00:00Z' }),
    fullCheck({ created_at: '2026-12-11T05:00:00Z', conclusion: 'cancelled' }),
  ];
  assert.equal(planCatchUp({ runs: [...others, dec10Late], now: dec11Afternoon }).start, true);
  assert.equal(others.filter(isMainFullCheck).length, 1, 'only the cancelled run on main is a full check on main');
  const releaseRunning = fullCheck({ head_branch: 'v3.49.7', status: 'in_progress', conclusion: null, created_at: '2026-12-11T13:00:00Z' });
  assert.equal(planCatchUp({ runs: [releaseRunning, dec10Late], now: dec11Afternoon }).start, false, 'a running full check on the night\'s release tag covers it');
});

test('the full check of the night\'s release tag is the night\'s full check, so the same code is not checked twice', () => {
  for (const conclusion of ['success', 'failure']) {
    const release = fullCheck({ head_branch: 'v3.50.3', created_at: '2026-12-11T09:00:00Z', conclusion });
    const plan = planCatchUp({ runs: [release, dec10Late], now: dec11Afternoon });
    assert.equal(plan.start, false, conclusion);
    assert.match(plan.why, /The release v3\.50\.3 had its full check since 2026-12-11T02:23:00\.000Z/);
  }
  assert.equal(isReleaseFullCheck(fullCheck({ head_branch: 'v3.50.3' })), true);
  assert.equal(isReleaseFullCheck(fullCheck({ head_branch: 'main' })), false);
  for (const branch of ['v3-rewrite', 'v3.50.3-fix', 'v3.50']) assert.equal(isReleaseFullCheck(fullCheck({ head_branch: branch })), false, `${branch} is a branch, not a release`);
  assert.equal(isReleaseFullCheck(fullCheck({ head_branch: 'v3.50.3', path: '.github/workflows/verify.yml' })), false);
});

test('release tags cover main for a week at most, because only a check on main looks at the open security alerts', () => {
  const releases = [5, 6, 7, 8, 9, 10, 11].map((day) => fullCheck({ head_branch: `v3.50.${day}`, created_at: `2026-12-${String(day).padStart(2, '0')}T09:00:00Z` }));
  const onMain = (created_at, fields) => fullCheck({ created_at, ...fields });
  const plan = (...runs) => planCatchUp({ runs: [...releases, ...runs], now: dec11Afternoon });
  assert.equal(plan(onMain('2026-12-04T14:00:01Z')).start, false);
  const overdue = plan(onMain('2026-12-04T14:00:00Z'));
  assert.equal(overdue.start, true);
  assert.match(overdue.why, /main itself had no full check for a week/);
  assert.equal(plan(onMain('2026-12-10T05:00:00Z', { conclusion: 'cancelled' })).start, true, 'a cancelled run checked nothing');
  assert.equal(plan(onMain('2026-12-10T05:00:00Z', { conclusion: 'failure' })).start, false, 'a failed one was reported');
  assert.equal(planCatchUp({ runs: releases, now: dec11Afternoon, message: 'Bump version to 3.50.12 (#1900)' }).start, false);
});

test('GitHub\'s own schedule gets an hour after 02:23 UTC before a push starts the full check', () => {
  const runs = [fullCheck({ event: 'schedule', created_at: '2026-12-11T02:30:00Z' })];
  assert.equal(planCatchUp({ runs, now: at('2026-12-12T03:00:00Z') }).start, false);
  assert.equal(planCatchUp({ runs, now: at('2026-12-12T03:23:00Z') }).start, true);
});

test('a version commit leaves the start to the next push: its release tag gets a full check of the same commit', () => {
  const plan = planCatchUp({ runs: [dec10Late], now: dec11Afternoon, message: 'Bump version to 3.49.7 (#1710)' });
  assert.equal(plan.start, false);
  assert.match(plan.why, /checked in full on its release tag/);
  assert.equal(planCatchUp({ runs: [dec10Late], now: dec11Afternoon, message: 'Fix the flow editor (#1711)' }).start, true);
});

/** A stand-in for gh: the full check runs on main, and the run a start adds after `showAfter` more listings. */
function github({ runs = [dec10Late], showAfter = 1, fail } = {}) {
  const calls = [];
  const list = [...runs];
  let pending = null;
  const run = (command, args) => {
    assert.equal(command, 'gh');
    calls.push(args.join(' '));
    if (fail) throw fail;
    if (args[0] === 'api' && args[1] === `repos/o/r/actions/workflows/${WORKFLOW}/runs?per_page=60`) {
      if (pending && pending.left-- <= 0) { list.unshift(pending.run); pending = null; }
      return JSON.stringify({ workflow_runs: list });
    }
    if (args[0] === 'workflow' && args[1] === 'run') {
      pending = { left: showAfter, run: fullCheck({ id: 9000, status: 'queued', conclusion: null, created_at: '2026-12-11T14:00:05Z', html_url: 'https://github.com/o/r/actions/runs/9000' }) };
      return '';
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { run, calls };
}

const env = { GITHUB_REPOSITORY: 'o/r', HEAD_COMMIT_MESSAGE: 'Fix the flow editor (#1711)' };
const clock = (start = dec11Afternoon) => { let time = start; return { now: () => time, wait: async (ms) => { time += ms; } }; };

test('main starts the full check on main and waits until GitHub shows it, so the next push sees it running', async () => {
  const gh = github({ showAfter: 2 });
  const logs = [];
  const result = await main({ env, run: gh.run, ...clock(), log: (line) => logs.push(line) });
  assert.equal(result.start, true);
  assert.equal(result.runId, 9000);
  assert.deepEqual(gh.calls.filter((call) => call.startsWith('workflow')), [`workflow run ${WORKFLOW} --repo o/r --ref main`]);
  assert.match(logs.at(-1), /It started: https:\/\/github\.com\/o\/r\/actions\/runs\/9000\. Its last job hands the result to the nightly full check report/);
});

test('main starts nothing when the night\'s full check ran, and never fails when GitHub does not answer or show the run', async () => {
  const ran = github({ runs: [fullCheck({ event: 'schedule', created_at: '2026-12-11T02:30:00Z' })] });
  assert.equal((await main({ env, run: ran.run, ...clock(), log: () => {} })).start, false);
  assert.equal(ran.calls.some((call) => call.startsWith('workflow')), false);

  const logs = [];
  const down = github({ fail: Object.assign(new Error('Command failed: gh api'), { stderr: 'HTTP 403: Resource not accessible by integration' }) });
  const result = await main({ env, run: down.run, ...clock(), log: (line) => logs.push(line) });
  assert.equal(result.start, false);
  assert.match(logs.at(-1), /::warning::Could not check whether the nightly full check ran \(HTTP 403.*the next push to main checks again/);

  const hidden = github({ showAfter: Infinity });
  const quiet = [];
  const unseen = await main({ env, run: hidden.run, ...clock(), log: (line) => quiet.push(line), limitMs: 60_000 });
  assert.equal(unseen.start, true);
  assert.equal(unseen.runId, undefined);
  assert.match(quiet.at(-1), /::warning::GitHub accepted the start but showed no new full check on main within 60 seconds/);
});

test('every push to main runs the catch-up, which can start workflows, waits its turn and never fails the push', () => {
  const job = workflow('close-issues-on-push.yml').jobs['nightly-full-check-catch-up'];
  assert.ok(job, 'close-issues-on-push.yml needs the nightly-full-check-catch-up job');
  assert.match(job.if, /github\.ref == 'refs\/heads\/main'/);
  assert.equal(job.permissions.actions, 'write', 'starting verify-full.yml needs actions: write');
  assert.equal(job['continue-on-error'], true);
  assert.deepEqual(job.concurrency, { group: 'nightly-full-check-catch-up', 'cancel-in-progress': false });
  const step = job.steps.find((entry) => entry.run === 'node scripts/nightly-full-check/catch-up.mjs');
  assert.ok(step);
  assert.equal(step.env.HEAD_COMMIT_MESSAGE, '${{ github.event.head_commit.message }}');
});

test('a full check a push started hands its result to the report itself, on every rerun, without failing the run', () => {
  const full = workflow('verify-full.yml');
  assert.ok(full.concurrency['cancel-in-progress'], 'why a start must wait while a full check runs on main');
  const job = full.jobs['nightly-report'];
  assert.ok(job, 'verify-full.yml needs the nightly-report job: GitHub sends no workflow_run for a run the built-in token started');
  assert.deepEqual(job.needs, ['verification', 'security-alerts', 'windows-programs-and-files'], 'a rerun of failed jobs reruns verification, and with it this job; the report waits only minutes for jobs still going');
  for (const condition of ['!cancelled()', "github.event_name == 'workflow_dispatch'", "github.ref == 'refs/heads/main'", "github.actor == 'github-actions[bot]'"]) {
    assert.ok(job.if.includes(condition), condition);
  }
  assert.equal(job['continue-on-error'], true);
  assert.deepEqual(job.permissions, { actions: 'write' });
  assert.match(job.steps[0].run, /gh workflow run nightly-full-check-report\.yml --repo "\$GITHUB_REPOSITORY" --ref main -f run_id="\$GITHUB_RUN_ID" -f run_attempt="\$GITHUB_RUN_ATTEMPT"/);
  assert.equal(full.jobs.verification.needs.includes('nightly-report'), false);
});
