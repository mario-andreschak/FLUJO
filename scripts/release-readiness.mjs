#!/usr/bin/env node
/**
 * Whether main is known to be good enough to cut a release from it (docs/npm-release.md, "A release is only cut from a
 * proven main"): its check passed, and the full check passed on it or on a commit less than a day older. The release run
 * asks the same about the exact commit it releases, because that is often a later one. Everything is read from GitHub, so
 * asking again is always safe.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { attemptFailures, attemptJobs, failedBefore, failedBeforeText, onlyLackedMachine, onlyReports, readGitHub, rerunFailedJobs, writeGitHub } from './github-run-watch.mjs';
import { isMainFullCheck, isReleaseFullCheck } from './nightly-full-check/catch-up.mjs';
import { ALERTS_JOB, besideTheGate, finishedAttempt, GATE_JOB } from './nightly-full-check/report.mjs';
import { runReleaseCommand } from './npm-release.mjs';
import { describeFailure, readAttemptFailure } from './release-failure.mjs';
import { RELEASE_REPOSITORY } from './release-github.mjs';

const MINUTE = 60_000;
/** A check of an older commit proves main for this long; a check of the same code proves it for good. */
export const PROOF_LASTS_MS = 24 * 60 * MINUTE;
/** How long the release waits for the check of main's newest commit; then main's newest finished check counts. */
export const HEAD_CHECK_WAIT_MS = 30 * MINUTE;
const SHOWS_WITHIN_MS = 3 * MINUTE;
/** What `npm run release` ends with when it cut nothing: the proof is still being made, or main is red. */
export const WAITING_EXIT_CODE = 4;
export const RED_EXIT_CODE = 5;
/** The job of a release cadence run that says a release waits for the proof, and which one. */
export const WAITING_JOB = /^A (patch|minor) release waits until main is proven$/;
/** A commit that only raises the version, so what was checked before it still holds. */
export const VERSION_COMMIT = /^Bump version to \d+\.\d+\.\d+/;

const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
const RUN_FIELDS = '[.workflow_runs[] | {id, path, event, status, conclusion, head_branch, head_sha, created_at, updated_at, run_attempt, html_url}]';
const COMPARE_FIELDS = '{status, total: .total_commits, messages: [.commits[].commit.message | split("\n")[0]]}';
const isActive = (item) => ACTIVE.includes(item.status);
const short = (sha) => sha.slice(0, 8);
const newestFirst = (runs) => [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);

/** What the release reads from GitHub. `run` only reads; `write` may start and rerun checks. */
function reader({ run, write = run, repository, wait, now }) {
  const api = (endpoint, what, ...options) => readGitHub(() => run('gh', ['api', `repos/${repository}/${endpoint}`, ...options]), { what, wait, now });
  const compared = new Map();
  return {
    run, write, repository, wait, now,
    head: async () => (await api('git/ref/heads/main', 'reading main', '--jq', '.object.sha')).trim(),
    runs: async (workflow, query, what) => newestFirst(JSON.parse(await api(`actions/workflows/${workflow}/runs?${query}`, what, '--jq', RUN_FIELDS))),
    jobs: (item) => attemptJobs({ run, repository, runId: item.id, attempt: item.run_attempt ?? 1, wait, now }),
    /** Whether `sha` contains the commit `from`, and whether it is the same code: only versions were raised since. */
    since: async (from, sha) => {
      if (from === sha) return { contained: true, sameCode: true };
      const key = `${from}...${sha}`;
      if (!compared.has(key)) {
        const { status, total, messages } = JSON.parse(await api(`compare/${key}`, `comparing ${short(from)} with ${short(sha)}`, '--jq', COMPARE_FIELDS));
        const contained = ['ahead', 'identical'].includes(status);
        // GitHub lists at most 250 commits, so a longer list proves nothing.
        compared.set(key, { contained, sameCode: contained && messages.length === total && messages.every((message) => VERSION_COMMIT.test(message)) });
      }
      return compared.get(key);
    },
  };
}

/**
 * What failed in a run so far: `real` in words, `missing` when GitHub only had no machine for those jobs, or nothing
 * that decides. A job that waits for a machine now but really failed in an earlier attempt is a real failure. A job
 * the gate does not ask (an open security alert, a Windows test at night) does not count here either.
 * In a cancelled run only the jobs that had failed by then say something; the stopped ones say nothing.
 */
async function whatFailed(github, item, workflow) {
  const { run, repository, wait, now } = github;
  const [runId, attempt] = [item.id, item.run_attempt ?? 1];
  const cancelled = item.conclusion === 'cancelled';
  const jobs = (await github.jobs(item)).filter((job) => !besideTheGate(job.name) && (!cancelled || (['failure', 'timed_out'].includes(job.conclusion) && !onlyReports(job))));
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
const isMac = (name) => name.includes('macos');
/** The Macs that are all a repeated check still waits for: none of them ever ran and failed, and everything else passed. */
async function onlyMacsLeft(github, item) {
  const { run, repository, wait } = github;
  const attempt = item.run_attempt ?? 1;
  const left = (await github.jobs(item)).filter(({ name, conclusion }) => name !== GATE_JOB && !besideTheGate(name) && !['success', 'skipped'].includes(conclusion)).map(({ name }) => name);
  if (attempt === 1 || left.length === 0 || !left.every(isMac)) return undefined;
  return (await failedBefore({ run, repository, runId: item.id, attempt, names: left, wait })).length === 0 ? left : undefined;
}
/** The gate decides, not the run: jobs outside it (the security alerts, the reports) may still go or be red. */
const passed = async (github, item) => (await github.jobs(item)).some((job) => job.name === GATE_JOB && job.conclusion === 'success');
/** How the look at the security alerts ended in this check: `null` while it goes on, `skipped` in the check of a release tag. */
const alertsLook = async (github, item) => (await github.jobs(item)).find((job) => job.name === ALERTS_JOB)?.conclusion;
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
    if (await passed(github, item)) return { state: 'green', run: item, going, headRun };
    if (item.conclusion === 'success') continue;
    const { real } = await whatFailed(github, item, 'verify.yml');
    if (real) return { state: 'red', run: item, why: real, going, headRun };
    if (isActive(item)) going ??= item;
  }
  return { state: 'open', going, headRun };
}

/**
 * Whether a full check (verify-full.yml) on main or on a release tag proves the commit `sha`: green or red, else open. Only
 * a check of a commit that `sha` contains counts, the newest one that decides, for PROOF_LASTS_MS or as long as only
 * versions were raised since. A Mac GitHub never provided does not hold a release up, also while the check asks for it
 * again; any other machine it did not provide proves nothing. `sameCode` says that only versions were raised since. `going` is a check on main newer than the one that decided, `ended` the newest one that is over.
 */
export async function fullCheckVerdict(github, sha) {
  const at = github.now();
  const runs = (await github.runs('verify-full.yml', 'per_page=100', 'listing the full checks')).filter((item) => isMainFullCheck(item) || isReleaseFullCheck(item));
  const ended = runs.find((item) => isMainFullCheck(item) && !isActive(item)) ?? null;
  let going = null;
  for (const item of runs) {
    const { contained, sameCode } = await github.since(item.head_sha, sha);
    if (!contained) continue;
    if (!sameCode && at - Date.parse(item.created_at) > PROOF_LASTS_MS) {
      // The checks on main before this one are of older commits still.
      if (isMainFullCheck(item)) break;
      continue;
    }
    if (await passed(github, item)) return { state: 'green', run: item, sameCode, going, ended, alerts: await alertsLook(github, item) };
    if (item.conclusion === 'success') continue;
    const { real, missing } = await whatFailed(github, item, 'verify-full.yml');
    if (real) return { state: 'red', run: item, why: real, going, ended };
    const macs = isActive(item) ? await onlyMacsLeft(github, item) : missing?.every(isMac) && missing;
    if (macs) return { state: 'green', run: item, sameCode, going, ended, missing: macs, alerts: await alertsLook(github, item) };
    if (isActive(item) && isMainFullCheck(item)) going ??= item;
  }
  return { state: 'open', going, ended };
}

/** fullCheckVerdict of one commit for a caller that only wants the answer: the release run and the release supervisor. */
export const readFullCheck = ({ run, sha, repository = RELEASE_REPOSITORY, wait = sleep, now = Date.now }) => fullCheckVerdict(reader({ run, repository, wait, now }), sha);

/** A test of main's check that a full check passed with the same code met something that passes by, so it gets the one second try of a glitch. */
export const forgiveWhatFullCheckPassed = (readFailure, readProof) => async (options) => {
  const failure = await readFailure(options);
  if (failure.glitch || failure.undecided) return failure;
  const full = await readProof().catch(() => undefined);
  if (full?.state !== 'green' || !full.sameCode) return failure;
  return { ...failure, glitch: true, summary: `${failure.summary}; a full check passed the same tests with the same code` };
};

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

export const failedText = (what, { run, why }) => `${what} at ${short(run.head_sha)} failed for a real reason: ${why}. See ${run.html_url}.`;
const redText = (what, verdict) => `Main is red, so nothing is released. ${failedText(what, verdict)} Fix it on main.`;
const waitText = (item) => `No full check has passed on main in the last day, so nothing is released yet. The full check ${item ? `${item.html_url} is` : 'was started and is'} on its way.`;
const alertsText = (look) => {
  if ([undefined, 'success', 'skipped'].includes(look)) return '';
  return `. Its look at the security alerts ${look === null ? 'has not finished yet' : 'did not pass'}: run npm run check:security-response before this release goes out`;
};
/** The full check that proves a commit, in words, with the Macs it had to do without and what it says about the security alerts. */
export const provenText = ({ run, missing, alerts }) => `the full check at ${short(run.head_sha)}${missing ? ` (GitHub had no Mac for ${missing.join(', ')}, so those did not run)` : ''} (${run.html_url})${alertsText(alerts)}`;

/**
 * What a full check that did not prove the commit means for its release: red, or waiting. The missing one is started,
 * unless this is already the look after one: a red main must not keep full checks going.
 */
async function withoutFullCheck(github, full, { sha, continuing }) {
  if (full.going) return { state: 'waiting', message: waitText(full.going) };
  if (full.state === 'red' && (continuing || full.run.head_sha === sha)) return { state: 'red', message: redText('The full check', full) };
  if (continuing) return { state: 'waiting', message: 'The full check that just ended decided nothing (a passing glitch, or GitHub had no machine), so nothing is released yet. The next full check on main that passes continues this release.' };
  return { state: 'waiting', message: waitText(await startFullCheck(github)) };
}

/** Decides whether a version that is already on main may be released from the commit `sha`; the answers are proveMain's. */
export async function proveCommit({ run, write, sha, repository = RELEASE_REPOSITORY, continuing = false, wait = sleep, now = Date.now }) {
  const github = reader({ run, write, repository, wait, now });
  const full = await fullCheckVerdict(github, sha);
  return full.state === 'green' ? { state: 'proven', message: `The release commit ${short(sha)} is proven by ${provenText(full)}.` } : withoutFullCheck(github, full, { sha, continuing });
}

/** The full check holds every part of main's check. Once it passed for the same or the newest commit, a red check only met something that passes by or is repaired. */
const isOutvoted = (main, full, head) => main.state === 'red' && full.state === 'green' && [main.run.head_sha, head].includes(full.run.head_sha);

/**
 * Decides whether a release may be cut from main now:
 * - proven: main's check and a full check passed, or a full check outvotes main's red check;
 * - waiting: the proof is being made, or a full check of main's newest commit is going and will tell more than the last one;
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
    const full = await fullCheckVerdict(github, head);
    const outvoted = isOutvoted(main, full, head);
    if (main.state === 'red' && !main.going && !outvoted) return { state: 'red', message: redText('Main\'s check', main) };
    if (full.state !== 'green') return withoutFullCheck(github, full, { sha: head, continuing });
    if (!continuing && full.going?.head_sha === head) return { state: 'waiting', message: `A full check of main's newest commit is going: ${full.going.html_url}. Its result decides, so nothing is released yet.` };
    if (outvoted) return { state: 'proven', message: `Main is proven at ${short(head)} by ${provenText(full)}. ${failedText('Main\'s own check', main)} The full check holds the same tests and passed them.` };
    const headGoing = main.headRun && isActive(main.headRun);
    if (main.state === 'green' && (main.run.head_sha === head || !headGoing || head !== first || now() >= stopAt)) {
      return { state: 'proven', message: `Main is proven at ${short(head)}: its check passed at ${short(main.run.head_sha)} (${main.run.html_url}), and ${provenText(full)}.` };
    }
    if (now() >= stopAt) {
      return main.state === 'red' ? { state: 'red', message: redText('Main\'s check', main) }
        : { state: 'waiting', message: 'No check of main has passed in the last day, and the newest one has not finished. Nothing is released yet.' };
    }
    if (!main.going) {
      if (asked || !main.headRun) return { state: 'waiting', message: 'No check of main has passed in the last day, and none is running. Nothing is released yet.' };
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
