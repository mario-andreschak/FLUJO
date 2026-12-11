#!/usr/bin/env node
// After the nightly full check (verify-full.yml on its schedule), keep one GitHub issue in step with it:
// open it when the run fails, add a comment when it fails again, close it when a run passes. Before this,
// the journeys and the scripted pilot ran only on a release tag, so a wording change broke the release
// hours later (#1640). See docs/corrections/full-check-runs-nightly.md.
//
// A job GitHub found no machine for never started, so no FLUJO code failed in it. When that is all that went wrong,
// the failed jobs run again instead, and the rerun reports itself when it ends (#1700). See
// docs/corrections/nightly-full-check-reruns-no-machine.md.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attemptFailures, GitHubLoginError, readGitHub, reasonOf, rerunFailedJobs } from '../github-run-watch.mjs';

export const LABEL = 'nightly-full-check';
export const TITLE = 'Nightly full check fails on main';
const WORKFLOW = 'verify-full.yml';
/**
 * Attempts in all for a run whose only trouble is that GitHub found no machine. GitHub gives up on such a job after
 * waiting 15 to 45 minutes, so this keeps trying for one to four hours. Past that the issue says so, the next night's
 * run tries again, and the issue closes by itself once a run passes.
 */
export const NO_MACHINE_ATTEMPTS = 5;
const FAILED = ['failure', 'timed_out', 'startup_failure'];
const bullets = (names) => names.map((name) => `- ${name}`).join('\n');

function failedBody({ failed, noMachine, unread, runUrl, commit }) {
  const jobs = unread ? `- (GitHub did not say which: ${unread})` : failed.length ? bullets(failed) : '- (the run failed before any job finished)';
  return [
    `The nightly full check (\`verify-full.yml\`) failed on main at ${commit}.`, '',
    'Failed jobs:', jobs, '',
    ...(noMachine.length ? ['GitHub also had no machine free for these jobs, so they never started and no FLUJO code ran in them:', bullets(noMachine), ''] : []),
    `Run, logs and evidence: ${runUrl}`, '',
    'Fix it before the next release: the release runs the same check on its tag.',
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
 * What to do with the one tracking issue. A cancelled run (a newer run on main replaced it) changes nothing. A run whose
 * only trouble is that GitHub found no machine for some jobs runs those again, until it has used its attempts or a
 * rerun did not work; then the issue says that no FLUJO code failed.
 * @param {{ conclusion: string, attempt?: number, failed: string[], noMachine?: string[], unread?: string, rerunFailed?: string,
 *   runUrl: string, sha: string, open?: { number: number } }} input
 */
export function planReport({ conclusion, attempt = 1, failed, noMachine = [], unread, rerunFailed, runUrl, sha, open }) {
  const commit = sha.slice(0, 8);
  if (conclusion === 'success') {
    return open ? { type: 'close', number: open.number, body: `The nightly full check passed on ${commit}: ${runUrl}` } : { type: 'none' };
  }
  if (!FAILED.includes(conclusion)) return { type: 'none' };
  const onlyNoMachine = !unread && failed.length === 0 && noMachine.length > 0;
  if (onlyNoMachine && !rerunFailed && attempt < NO_MACHINE_ATTEMPTS) return { type: 'rerun', attempt };
  const body = onlyNoMachine ? noMachineBody({ attempt, noMachine, rerunFailed, runUrl, commit }) : failedBody({ failed, noMachine, unread, runUrl, commit });
  return open ? { type: 'comment', number: open.number, body } : { type: 'create', title: TITLE, body };
}

// stderr is kept on the error, so readGitHub can tell a brief GitHub outage from a real refusal.
const runCommand = (command, args, options = {}) => execFileSync(command, args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...options });

export async function main({ env = process.env, run = runCommand, wait, log = console.log } = {}) {
  const { GITHUB_REPOSITORY: repo, RUN_ID: runId, CONCLUSION: conclusion, HEAD_SHA: sha, RUN_URL: runUrl } = env;
  const attempt = Number(env.RUN_ATTEMPT);
  if (!repo || !runId || !(Number.isSafeInteger(attempt) && attempt >= 1) || !conclusion || !sha || !runUrl) {
    throw new Error('Set GITHUB_REPOSITORY, RUN_ID, RUN_ATTEMPT, CONCLUSION, HEAD_SHA and RUN_URL.');
  }
  let found = { failed: [], noMachine: [] };
  if (FAILED.includes(conclusion)) {
    try {
      found = await attemptFailures({ run, repository: repo, runId, attempt, workflow: WORKFLOW, wait });
    } catch (error) {
      if (error instanceof GitHubLoginError) throw error;
      found = { failed: [], noMachine: [], unread: reasonOf(error) };
    }
  }
  const [open] = JSON.parse(await readGitHub(() => run('gh', ['issue', 'list', '--repo', repo, '--label', LABEL, '--state', 'open', '--json', 'number', '--limit', '1']),
    { what: 'listing the open nightly full check issue', wait }));
  const plan = (extra = {}) => planReport({ conclusion, attempt, ...found, ...extra, runUrl, sha, open });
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
  log(action.type === 'none' ? `Nothing to report (${conclusion}).` : `${action.type}${action.number ? ` #${action.number}` : ''}`);
  return action;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`The nightly full check report failed: ${error.message}`);
    process.exitCode = 1;
  });
}
