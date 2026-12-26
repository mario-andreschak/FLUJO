#!/usr/bin/env node
// After the nightly full check (verify-full.yml on its schedule), keep one GitHub issue in step with it:
// open it when the run fails, add a comment when it fails again, close it when a run passes. Before this,
// the journeys and the scripted pilot ran only on a release tag, so a wording change broke the release
// hours later (#1640). See docs/corrections/full-check-runs-nightly.md.
//
// A job GitHub found no machine for never started, so no FLUJO code failed in it. When that is all that went wrong,
// the failed jobs run again instead, and the rerun reports itself when it ends (#1700). See
// docs/corrections/nightly-full-check-reruns-no-machine.md.
//
// GitHub skips most of this repository's scheduled runs, so a push to main starts the night's full check when GitHub did
// not (catch-up.mjs). GitHub sends no workflow_run for such a run, so its last job starts this report by hand, while it
// is still finishing (#1704). Either way the report reads the run from GitHub, waits until it has finished, and reports
// only on a full check on main. See docs/corrections/nightly-full-check-catches-up.md.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { attemptFailures, attemptJobs, failedTests, GitHubLoginError, onlyLackedMachine, readGitHub, reasonOf, rerunFailedJobs } from '../github-run-watch.mjs';
import { isMainFullCheck, WORKFLOW } from './catch-up.mjs';

export const LABEL = 'nightly-full-check';
export const TITLE = 'Nightly full check fails on main';
/** The job in verify-full.yml that passes only when every check it needs passed. Only a run in which it passed closes the issue. */
export const GATE_JOB = 'verification';
/** The job in verify-full.yml that fails while an open security alert is neither fixed nor has a written reason. */
export const ALERTS_JOB = 'Open security alerts (npm run check:security-response)';
/** What the names of the jobs in verify-full.yml start with that run the tests about programs and files on Windows. */
export const WINDOWS_JOB = 'Tests about programs and files on Windows';
/** What the names of the jobs in verify-full.yml start with that use apps the way a person does. */
export const APPS_JOB = 'Apps end to end';
/** Jobs the night reports but the gate does not ask: red, they say nothing about whether main can be released. */
export const besideTheGate = (name) => name === ALERTS_JOB || name.startsWith(WINDOWS_JOB) || name.startsWith(APPS_JOB);
/** How long the report waits for the run it was handed to finish: its last job hands it over a few seconds before the end. */
export const FINISH_WAIT_MS = 20 * 60_000;
/**
 * Attempts in all for a run whose only trouble is that GitHub found no machine. GitHub gives up on such a job after
 * waiting 15 to 45 minutes, so this keeps trying for one to four hours. Past that the issue says so, the next night's
 * run tries again, and the issue closes by itself once a run passes.
 */
export const NO_MACHINE_ATTEMPTS = 5;
const FAILED = ['failure', 'timed_out', 'startup_failure'];
const bullets = (names) => names.map((name) => `- ${name}`).join('\n');

function failedBody({ failed, tests, noMachine, unread, runUrl, commit }) {
  const alerts = failed.includes(ALERTS_JOB);
  const holdsRelease = failed.filter((name) => !besideTheGate(name));
  const jobs = unread ? `- (GitHub did not say which: ${unread})` : failed.length ? failed.map((name) => [`- ${name}`, ...(tests[name] ?? []).map((test) => `  - ${test}`)].join('\n')).join('\n') : '- (the run failed before any job finished)';
  return [
    `The nightly full check (\`verify-full.yml\`) failed on main at ${commit}.`, '',
    'Failed jobs:', jobs, '',
    ...(noMachine.length ? ['GitHub also had no machine free for these jobs, so they never started and no FLUJO code ran in them:', bullets(noMachine), ''] : []),
    `Run, logs and evidence: ${runUrl}`,
    ...(alerts ? ['', `The log of the security alerts job says which alerts need a fix or a written reason. What to do: ${runUrl.split('/actions/')[0]}/blob/main/docs/security/vulnerability-response.md`] : []),
    ...(failed.length > 0 && holdsRelease.length === 0 ? [] : ['', `Fix ${holdsRelease.length < failed.length ? 'the other failed jobs' : 'it'} before the next release: the release runs the same check on its tag.`]),
  ].join('\n');
}

function noMachineBody({ attempt, noMachine, rerunFailed, runUrl, commit }) {
  const next = rerunFailed
    ? `Running them again did not work: ${rerunFailed}\n\nRun the failed jobs again from the run page. This issue closes by itself once they pass.`
    : `They were tried ${attempt} times. Nothing in FLUJO needs fixing for this. The next nightly run tries again, and this issue closes by itself `
      + 'once a nightly run passes. If GitHub never finds a machine for a job, check its `runs-on` label in `verify-full.yml`.';
  return [
    `The nightly full check (\`verify-full.yml\`) could not finish on main at ${commit}. GitHub had no machine free for these jobs, `
      + 'so they never started and no FLUJO code failed in them:',
    bullets(noMachine), '',
    next, '',
    `Run: ${runUrl}`,
  ].join('\n');
}

/**
 * What to do with the one tracking issue. A cancelled run (a newer run on main replaced it) changes nothing. A passing run
 * closes the issue only when its verification job passed, so a run whose checks were skipped never counts as passed. A
 * run whose only trouble is that GitHub found no machine for some jobs runs those again, until it has used its attempts
 * or a rerun did not work; then the issue says that no FLUJO code failed. What the gate does not ask (open security
 * alerts, a red Windows test) does not hold that rerun back; the last attempt reports it.
 * @param {{ conclusion: string, attempt?: number, verified?: boolean, failed: string[], noMachine?: string[], unread?: string,
 *   tests?: Record<string, string[]>, rerunFailed?: string, runUrl: string, sha: string, open?: { number: number } }} input
 */
export function planReport({ conclusion, attempt = 1, verified = false, failed, tests = {}, noMachine = [], unread, rerunFailed, runUrl, sha, open }) {
  const commit = sha.slice(0, 8);
  if (conclusion === 'success') {
    if (!verified) return { type: 'none', why: `its ${GATE_JOB} job did not pass, so it is no proof that the full check passed` };
    return open ? { type: 'close', number: open.number, body: `The nightly full check passed on ${commit}: ${runUrl}` } : { type: 'none' };
  }
  if (!FAILED.includes(conclusion)) return { type: 'none' };
  const onlyNoMachine = !unread && onlyLackedMachine({ failed, noMachine });
  const rerunHelps = !unread && onlyLackedMachine({ failed: failed.filter((name) => !besideTheGate(name)), noMachine });
  if (rerunHelps && !rerunFailed && attempt < NO_MACHINE_ATTEMPTS) return { type: 'rerun', attempt };
  const body = onlyNoMachine ? noMachineBody({ attempt, noMachine, rerunFailed, runUrl, commit }) : failedBody({ failed, tests, noMachine, unread, runUrl, commit });
  return open ? { type: 'comment', number: open.number, body } : { type: 'create', title: TITLE, body };
}

// stderr is kept on the error, so readGitHub can tell a brief GitHub outage from a real refusal.
const runCommand = (command, args, options = {}) => execFileSync(command, args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...options });

/** One attempt of a run once GitHub has finished it. A run handed over by its own last job is still finishing then. */
export async function finishedAttempt({ run, repository, runId, attempt, wait = sleep, now = Date.now, pause = 15_000, limitMs = FINISH_WAIT_MS }) {
  const stopAt = now() + limitMs;
  for (;;) {
    const state = await readGitHub(() => JSON.parse(run('gh', ['api', `repos/${repository}/actions/runs/${runId}/attempts/${attempt}`])),
      { what: `reading attempt ${attempt} of run ${runId}`, wait, now });
    if (state?.status === 'completed') return state;
    if (now() >= stopAt) {
      throw new Error(`Attempt ${attempt} of run ${runId} is still ${state?.status} after ${limitMs / 60_000} minutes: https://github.com/${repository}/actions/runs/${runId}`);
    }
    await wait(pause);
  }
}

export async function main({ env = process.env, run = runCommand, wait, now, log = console.log } = {}) {
  const { GITHUB_REPOSITORY: repo, RUN_ID: runId } = env;
  const attempt = Number(env.RUN_ATTEMPT);
  if (!repo || !runId || !(Number.isSafeInteger(attempt) && attempt >= 1)) throw new Error('Set GITHUB_REPOSITORY, RUN_ID and RUN_ATTEMPT.');
  const state = await finishedAttempt({ run, repository: repo, runId, attempt, wait, now });
  if (!isMainFullCheck(state)) {
    log(`Run ${runId} is no full check on main (${state.path}, ${state.event} on ${state.head_branch}); nothing to report.`);
    return { type: 'none' };
  }
  const { conclusion, head_sha: sha, html_url: runUrl } = state;
  let found = { failed: [], noMachine: [] };
  let verified = false;
  if (conclusion === 'success') {
    try {
      verified = (await attemptJobs({ run, repository: repo, runId, attempt, wait })).some((job) => job.name === GATE_JOB && job.conclusion === 'success');
    } catch (error) {
      if (error instanceof GitHubLoginError) throw error;
      log(`::warning::Could not read the jobs of run ${runId} (${reasonOf(error)}), so it does not count as passed.`);
    }
  } else if (FAILED.includes(conclusion)) {
    try {
      const jobs = await attemptJobs({ run, repository: repo, runId, attempt, wait });
      found = await attemptFailures({ run, repository: repo, runId, attempt, workflow: WORKFLOW, jobs, wait });
      const tests = {};
      for (const job of jobs.filter(({ name }) => name.startsWith(WINDOWS_JOB) && found.failed.includes(name))) tests[job.name] = await failedTests({ run, repository: repo, job, wait });
      found = { ...found, tests };
    } catch (error) {
      if (error instanceof GitHubLoginError) throw error;
      found = { failed: [], noMachine: [], unread: reasonOf(error) };
    }
  }
  const [open] = JSON.parse(await readGitHub(() => run('gh', ['issue', 'list', '--repo', repo, '--label', LABEL, '--state', 'open', '--json', 'number', '--limit', '1']),
    { what: 'listing the open nightly full check issue', wait }));
  const plan = (extra = {}) => planReport({ conclusion, attempt, verified, ...found, ...extra, runUrl, sha, open });
  let action = plan();
  if (action.type === 'rerun') {
    try {
      const rerun = await rerunFailedJobs({ run, repository: repo, runId, attempt, wait });
      log(rerun ? `GitHub had no machine free for ${found.noMachine.join(', ')}; their jobs run again as attempt ${attempt + 1} of at most ${NO_MACHINE_ATTEMPTS}.`
        : `Run ${runId} already moved past attempt ${attempt}; nothing to rerun.`);
      return action;
    } catch (error) {
      if (error instanceof GitHubLoginError) throw error;
      action = plan({ rerunFailed: reasonOf(error) });
    }
  }
  const gh = (args) => run('gh', args);
  if (action.type === 'create') {
    gh(['label', 'create', LABEL, '--repo', repo, '--force', '--color', 'B60205', '--description', 'The nightly full check failed on main']);
    gh(['issue', 'create', '--repo', repo, '--title', action.title, '--label', LABEL, '--body', action.body]);
  } else if (action.type === 'comment') {
    gh(['issue', 'comment', String(action.number), '--repo', repo, '--body', action.body]);
  } else if (action.type === 'close') {
    gh(['issue', 'close', String(action.number), '--repo', repo, '--comment', action.body]);
  }
  log(action.type === 'none' ? `Nothing to report (${conclusion}${action.why ? `: ${action.why}` : ''}).` : `${action.type}${action.number ? ` #${action.number}` : ''}`);
  return action;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`The nightly full check report failed: ${error.message}`);
    process.exitCode = 1;
  });
}
