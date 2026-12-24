#!/usr/bin/env node
/**
 * Whether main is known to be good enough to cut a release from it (docs/npm-release.md, "A release is only cut from a
 * proven main"): its check passed, and the full check passed on it or on a commit less than a day older. Everything is
 * read from GitHub, so asking again is always safe.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { attemptFailures, attemptJobs, failedBefore, failedBeforeText, onlyLackedMachine, readGitHub, rerunFailedJobs, writeGitHub } from './github-run-watch.mjs';
import { isMainFullCheck, isReleaseFullCheck } from './nightly-full-check/catch-up.mjs';
import { ALERTS_JOB, finishedAttempt, GATE_JOB } from './nightly-full-check/report.mjs';
import { runReleaseCommand } from './npm-release.mjs';
import { describeFailure, readAttemptFailure } from './release-failure.mjs';
import { RELEASE_REPOSITORY } from './release-github.mjs';

const MINUTE = 60_000;
/** A check of an older commit proves main for this long; a check of main's newest commit proves it for good. */
export const PROOF_LASTS_MS = 24 * 60 * MINUTE;
/** How long the release waits for the check of main's newest commit; then main's newest finished check counts. */
export const HEAD_CHECK_WAIT_MS = 30 * MINUTE;
const SHOWS_WITHIN_MS = 3 * MINUTE;
/** What `npm run release` ends with when it cut nothing: the proof is still being made, or main is red. */
export const WAITING_EXIT_CODE = 4;
export const RED_EXIT_CODE = 5;
/** The job of a release cadence run that says a release waits for the proof, and which one. */
export const WAITING_JOB = /^A (patch|minor) release waits until main is proven$/;

const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
const RUN_FIELDS = '[.workflow_runs[] | {id, path, event, status, conclusion, head_branch, head_sha, created_at, run_attempt, html_url}]';
const isActive = (item) => ACTIVE.includes(item.status);
const short = (sha) => sha.slice(0, 8);
const newestFirst = (runs) => [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);

/** What the release reads from GitHub. `run` only reads; `write` may start and rerun checks. */
function reader({ run, write = run, repository, wait, now }) {
  const api = (endpoint, what, ...options) => readGitHub(() => run('gh', ['api', `repos/${repository}/${endpoint}`, ...options]), { what, wait, now });
  const onMain = new Map();
  return {
    run, write, repository, wait, now,
    head: async () => (await api('git/ref/heads/main', 'reading main', '--jq', '.object.sha')).trim(),
    runs: async (workflow, query, what) => newestFirst(JSON.parse(await api(`actions/workflows/${workflow}/runs?${query}`, what, '--jq', RUN_FIELDS))),
    jobs: (item) => attemptJobs({ run, repository, runId: item.id, attempt: item.run_attempt ?? 1, wait, now }),
    isInMain: async (sha, head) => {
      if (sha === head) return true;
      const key = `${sha}...${head}`;
      if (!onMain.has(key)) onMain.set(key, ['ahead', 'identical'].includes((await api(`compare/${key}`, `comparing ${short(sha)} with main`, '--jq', '.status')).trim()));
      return onMain.get(key);
    },
  };
}

/**
 * What failed in a run so far: `real` in words, `missing` when GitHub only had no machine for those jobs, or nothing
 * that decides. A job that waits for a machine now but really failed in an earlier attempt is a real failure. An open
 * security alert says nothing about whether main works, so its job does not count here, as it does not for the gate.
 */
async function whatFailed(github, item, workflow) {
  const { run, repository, wait, now } = github;
  const [runId, attempt] = [item.id, item.run_attempt ?? 1];
  const jobs = (await github.jobs(item)).filter((job) => job.name !== ALERTS_JOB);
  const found = await attemptFailures({ run, repository, runId, attempt, workflow, jobs, wait });
  if (onlyLackedMachine(found)) {
    const before = await failedBefore({ run, repository, runId, attempt, names: found.noMachine, wait });
    return before.length > 0 ? { real: failedBeforeText(before) } : { missing: found.noMachine };
  }
  if (found.failed.length === 0) return {};
  const failure = await readAttemptFailure({ run, repository, runId, attempt, jobs, wait, now });
  if (failure.glitch) return { glitch: failure.summary };
  const red = failure.jobs.filter((job) => !job.glitch);
  return { real: red.length > 0 ? describeFailure(red) : failure.summary };
}
/** The gate decides, not the run: jobs outside it (the security alerts, the reports) may still go or be red. */
const passed = async (github, item) => (await github.jobs(item)).some((job) => job.name === GATE_JOB && job.conclusion === 'success');
const counts = (item, { head, at }) => item.head_sha === head || at - Date.parse(item.created_at) <= PROOF_LASTS_MS;

/**
 * Main's check (verify.yml): green, red, or open while nothing decides. `going` is a check newer than the one that
 * decided, `headRun` the check of main's newest commit.
 */
export async function mainCheckVerdict(github, head) {
  const at = github.now();
  const runs = await github.runs('verify.yml', 'branch=main&event=push&per_page=50', 'listing main\'s checks');
  const headRun = runs.find((item) => item.head_sha === head) ?? null;
  let going = null;
  for (const item of runs) {
    if (!counts(item, { head, at })) break;
    if (item.conclusion === 'cancelled') continue;
    if (await passed(github, item)) return { state: 'green', run: item, going, headRun };
    if (item.conclusion === 'success') continue;
    const { real } = await whatFailed(github, item, 'verify.yml');
    if (real) return { state: 'red', run: item, why: real, going, headRun };
    if (isActive(item)) going ??= item;
  }
  return { state: 'open', going, headRun };
}

/**
 * The newest full check (verify-full.yml) on main or on a release tag that decides: green or red, else open. A Mac GitHub
 * never provided does not hold a release up; any other machine it did not provide proves nothing.
 */
export async function fullCheckVerdict(github, head) {
  const at = github.now();
  const runs = (await github.runs('verify-full.yml', 'per_page=100', 'listing the full checks')).filter((item) => isMainFullCheck(item) || isReleaseFullCheck(item));
  let going = null;
  for (const item of runs) {
    if (item.conclusion === 'cancelled' || !counts(item, { head, at })) continue;
    if (await passed(github, item)) {
      if (await github.isInMain(item.head_sha, head)) return { state: 'green', run: item, going };
      continue;
    }
    if (item.conclusion === 'success') continue;
    const { real, missing } = await whatFailed(github, item, 'verify-full.yml');
    if (real) return { state: 'red', run: item, why: real, going };
    if (isActive(item)) {
      if (isMainFullCheck(item)) going ??= item;
    } else if (missing?.every((name) => name.includes('macos')) && await github.isInMain(item.head_sha, head)) {
      return { state: 'green', run: item, going, missing };
    }
  }
  return { state: 'open', going };
}

async function startFullCheck(github) {
  const { write, repository, wait = sleep, now } = github;
  const onMain = async () => (await github.runs('verify-full.yml', 'branch=main&per_page=20', 'listing the full checks on main')).filter(isMainFullCheck);
  const before = await onMain();
  const running = before.find(isActive);
  if (running) return running;
  const newest = Math.max(0, ...before.map(({ id }) => id));
  const started = async () => (await onMain()).find(({ id }) => id > newest) ?? null;
  await writeGitHub(() => write('gh', ['workflow', 'run', 'verify-full.yml', '--repo', repository, '--ref', 'main']),
    { what: 'starting the full check on main', done: async () => Boolean(await started()), wait, now });
  for (const stopAt = now() + SHOWS_WITHIN_MS; ;) {
    const shown = await started();
    if (shown || now() >= stopAt) return shown;
    await wait(5_000);
  }
}

const redText = (what, { run, why }) => `Main is red, so nothing is cut. ${what} at ${short(run.head_sha)} failed for a real reason: ${why}. See ${run.html_url}. Fix it on main.`;
const waitText = (item) => `No full check has passed on main in the last day, so nothing is cut yet. The full check ${item ? `${item.html_url} is` : 'was started and is'} on its way.`;

/**
 * Decides whether a release may be cut from main now:
 * - proven: main's check and a full check passed;
 * - waiting: the proof is being made. The full check is started when none runs, unless this is already the look after one;
 * - red: something really failed, and the message names it.
 */
export async function proveMain({ run, write, repository = RELEASE_REPOSITORY, continuing = false, wait = sleep, now = Date.now, log = console.log, pause = MINUTE, limitMs = HEAD_CHECK_WAIT_MS }) {
  const github = reader({ run, write, repository, wait, now });
  const stopAt = now() + limitMs;
  let first = null;
  let asked = false;
  let said = null;
  for (;;) {
    const head = await github.head();
    first ??= head;
    const main = await mainCheckVerdict(github, head);
    if (main.state === 'red' && !main.going) return { state: 'red', message: redText('Main\'s check', main) };
    const full = await fullCheckVerdict(github, head);
    if (full.state !== 'green') {
      if (full.going) return { state: 'waiting', message: waitText(full.going) };
      if (full.state === 'red' && (continuing || full.run.head_sha === head)) return { state: 'red', message: redText('The full check', full) };
      if (continuing) return { state: 'waiting', message: 'The full check that just ended decided nothing (a passing glitch, or GitHub had no machine), so nothing is cut yet. The next full check on main that passes continues this release.' };
      return { state: 'waiting', message: waitText(await startFullCheck(github)) };
    }
    const headGoing = main.headRun && isActive(main.headRun);
    if (main.state === 'green' && (main.run.head_sha === head || !headGoing || head !== first || now() >= stopAt)) {
      const missing = full.missing ? ` (GitHub had no Mac for ${full.missing.join(', ')}, so those did not run)` : '';
      return { state: 'proven', message: `Main is proven at ${short(head)}: its check passed at ${short(main.run.head_sha)} (${main.run.html_url}), and the full check at ${short(full.run.head_sha)}${missing} (${full.run.html_url}).` };
    }
    if (now() >= stopAt) {
      return main.state === 'red' ? { state: 'red', message: redText('Main\'s check', main) }
        : { state: 'waiting', message: 'No check of main has passed in the last day, and the newest one has not finished. Nothing is cut yet.' };
    }
    if (!main.going) {
      if (asked || !main.headRun) return { state: 'waiting', message: 'No check of main has passed in the last day, and none is running. Nothing is cut yet.' };
      asked = true;
      log(`Main's newest check ended without a verdict; running its unfinished jobs again: ${main.headRun.html_url}`);
      await rerunFailedJobs({ run: github.write, repository, runId: main.headRun.id, attempt: main.headRun.run_attempt ?? 1, wait, now });
    } else if (said !== main.going.id) {
      said = main.going.id;
      log(`Waiting for main's check of ${short(main.going.head_sha)}, at most ${Math.ceil((stopAt - now()) / MINUTE)} minutes: ${main.going.html_url}`);
    }
    await wait(pause);
  }
}

/** Which release waits for the proof, as the newest release cadence run before this one left it; null when none does. */
export async function waitingBump({ run, repository = RELEASE_REPOSITORY, self, wait, now = Date.now }) {
  const github = reader({ run, repository, wait, now });
  const runs = await github.runs('release-cadence.yml', 'per_page=20', 'listing the release cadence runs');
  for (const item of runs.filter(({ id, status, conclusion }) => id < Number(self) && status === 'completed' && conclusion !== 'cancelled')) {
    const waits = (await github.jobs(item)).filter((job) => job.conclusion === 'success').map((job) => WAITING_JOB.exec(job.name)?.[1]).find(Boolean);
    if (waits) return waits;
    if (item.conclusion === 'success') return null;
  }
  return null;
}

/** Prints which release waits for the full check that just ended, once GitHub has finished that check. */
async function printWaiting(fullCheck) {
  if (!/^[1-9]\d*$/.test(fullCheck ?? '')) throw new Error('Give the full check run that just ended.');
  const bump = await waitingBump({ run: runReleaseCommand, self: process.env.GITHUB_RUN_ID });
  if (!bump) return console.error('No release waits for a full check.');
  console.error(`A ${bump} release waits for a full check; reading how run ${fullCheck} ended.`);
  const { run_attempt: attempt } = JSON.parse(await readGitHub(() => runReleaseCommand('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/runs/${fullCheck}`]), { what: `reading run ${fullCheck}` }));
  await finishedAttempt({ run: runReleaseCommand, repository: RELEASE_REPOSITORY, runId: fullCheck, attempt });
  console.log(bump);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  printWaiting(process.argv[2]).catch((error) => { console.error(`::error::${error.message}`); process.exitCode = 1; });
}
