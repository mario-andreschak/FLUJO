#!/usr/bin/env node
// GitHub runs this repository's schedules rarely and late: in two days the nightly full check ran once, 14.5 hours late
// (#1704). So every push to main asks whether the night's full check on main has started, and starts it when GitHub has
// not. GitHub starts no workflow_run follow-up for a run started with the built-in token, so the run's last job hands
// its result to the nightly report instead (nightly-report in verify-full.yml). On a day without a push to main nothing
// new needs checking. See docs/corrections/nightly-full-check-catches-up.md.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readGitHub, reasonOf } from '../github-run-watch.mjs';

export const WORKFLOW = 'verify-full.yml';
/** When the nightly full check falls due, in UTC. */
export const NIGHTLY_UTC = Object.freeze({ hour: 2, minute: 23 });
/** How long after the night falls due a push to main starts its full check. */
export const SCHEDULE_GRACE_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/**
 * How long the full checks on release tags may stand in for main's own. Only a check on main looks at the open security
 * alerts, and docs/security/vulnerability-response.md asks for that once a week.
 */
export const MAIN_CHECK_MS = 7 * DAY_MS;
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
const VERSION_COMMIT = 'Bump version to ';

/**
 * A full check run on main counts as a nightly one, whether the schedule, a person or a push to main started it. A run
 * on a release tag belongs to that release, and a run on a pull-request branch checks only that branch.
 */
export const isMainFullCheck = (run) => run?.path === `.github/workflows/${WORKFLOW}` && run.head_branch === 'main'
  && ['schedule', 'workflow_dispatch'].includes(run.event);

/** A full check on a release tag checks what main held when the release was cut. */
export const isReleaseFullCheck = (run) => run?.path === `.github/workflows/${WORKFLOW}` && /^v\d+\.\d+\.\d+$/.test(run.head_branch ?? '');

/** The night a full check started now belongs to: the newest 02:23 UTC whose hour of grace has passed. */
export function nightOf(now) {
  const graceOver = new Date(now - SCHEDULE_GRACE_MS);
  const slot = Date.UTC(graceOver.getUTCFullYear(), graceOver.getUTCMonth(), graceOver.getUTCDate(), NIGHTLY_UTC.hour, NIGHTLY_UTC.minute);
  return slot <= graceOver.getTime() ? slot : slot - DAY_MS;
}

/**
 * Whether this push to main starts the full check on main. Never while one runs on main, a rerun of jobs GitHub found
 * no machine for included: a new run on main cancels it. Not when one started since the night's 02:23 UTC, unless each
 * such run was cancelled. A version commit is checked in full on its release tag, so it leaves the start to the next push.
 * @param {{ runs: object[], now: number, message?: string }} input
 */
export function planCatchUp({ runs, now, message = '' }) {
  const onMain = runs.filter(isMainFullCheck);
  const running = onMain.find((run) => ACTIVE.includes(run.status));
  if (running) return { start: false, why: `A full check on main is running (${running.html_url}); starting another would cancel it.` };
  const night = nightOf(now);
  const since = new Date(night).toISOString();
  const tonight = onMain.find((run) => Date.parse(run.created_at) >= night && run.conclusion !== 'cancelled');
  if (tonight) return { start: false, why: `The full check on main for the night of ${since.slice(0, 10)} has run: ${tonight.html_url}` };
  const checkedMain = onMain.some((run) => Date.parse(run.created_at) > now - MAIN_CHECK_MS && run.conclusion !== 'cancelled');
  const release = checkedMain && runs.find((run) => isReleaseFullCheck(run) && Date.parse(run.created_at) >= night && run.conclusion !== 'cancelled');
  if (release) return { start: false, why: `The release ${release.head_branch} had its full check since ${since}, which covers the night: ${release.html_url}` };
  if (message.startsWith(VERSION_COMMIT)) {
    return { start: false, why: 'This version commit is checked in full on its release tag; the next push to main starts the nightly full check.' };
  }
  if (!checkedMain) return { start: true, why: 'main itself had no full check for a week; this push starts it.' };
  return { start: true, why: `No full check on main started since ${since}, when GitHub's schedule was due; this push starts it.` };
}

const runCommand = (command, args) => execFileSync(command, args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });

/**
 * Runs on every push to main. Starts the night's full check on main when GitHub skipped it, then waits until GitHub
 * shows the new run, so the next push sees it running. Never fails: the next push checks again.
 */
export async function main({ env = process.env, run = runCommand, now = Date.now, wait = sleep, log = console.log, pause = 10_000, limitMs = 3 * 60_000 } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const list = async () => (await readGitHub(() => JSON.parse(run('gh', ['api', `repos/${repo}/actions/workflows/${WORKFLOW}/runs?per_page=60`])),
    { what: 'listing the full check runs', wait, now })).workflow_runs ?? [];
  try {
    const runs = await list();
    const plan = planCatchUp({ runs, now: now(), message: env.HEAD_COMMIT_MESSAGE ?? '' });
    log(plan.why);
    if (!plan.start) return plan;
    const newest = Math.max(0, ...runs.map((item) => item.id));
    await readGitHub(() => run('gh', ['workflow', 'run', WORKFLOW, '--repo', repo, '--ref', 'main']), { what: 'starting the full check on main', wait, now });
    const stopAt = now() + limitMs;
    for (;;) {
      const started = (await list()).find((item) => item.id > newest && isMainFullCheck(item));
      if (started) {
        log(`It started: ${started.html_url}. Its last job hands the result to the nightly full check report.`);
        return { ...plan, runId: started.id };
      }
      if (now() >= stopAt) {
        log(`::warning::GitHub accepted the start but showed no new full check on main within ${limitMs / 1000} seconds; the next push to main checks again.`);
        return plan;
      }
      await wait(pause);
    }
  } catch (error) {
    log(`::warning::Could not check whether the nightly full check ran (${reasonOf(error)}); the next push to main checks again.`);
    return { start: false, why: reasonOf(error) };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
