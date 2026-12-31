#!/usr/bin/env node
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { appendFileSync } from 'node:fs';
import { attemptJobs, readGitHub } from './github-run-watch.mjs';
import { describeFailure, readAttemptFailure } from './release-failure.mjs';
import { RELEASE_REPOSITORY } from './release-github.mjs';
import { runReleaseCommand } from './npm-release.mjs';
import { failedText, forgiveWhatFullCheckPassed, provenText, readFullCheck, VERSION_COMMIT } from './release-readiness.mjs';

/**
 * The first jobs of a release run (publish-npm.yml), so a release that cannot pass ends in minutes (#1823):
 * - claim: a second run for a version whose run is still going steps aside by cancelling itself, before any work;
 * - main-green: the release refuses at once when main's check is already red, and names what is red;
 * - full-check: the release refuses a commit no full check proved. The version may have been raised from a proven main and
 *   still be released from a later commit, so only the run itself knows which commit people will get.
 */
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
const FAILED = ['failure', 'timed_out'];
const runUrl = (id) => `https://github.com/${RELEASE_REPOSITORY}/actions/runs/${id}`;

/** An older run for the same version that was still going when this one was created: this run is its duplicate. */
export function earlierRunOfVersion(runs, self, version) {
  const title = `Release FLUJO ${version} at `;
  const created = Date.parse(self.created_at);
  return runs.filter((item) => item.id < self.id && String(item.display_title ?? '').startsWith(title) && item.conclusion !== 'cancelled'
    && (ACTIVE.includes(item.status) || Date.parse(item.updated_at) > created)).sort((a, b) => a.id - b.id)[0] ?? null;
}

/**
 * The check that tells whether main is red for this release: the release commit's own check once a job of it failed or
 * it finished, else main's newest finished check before it, when only version commits came after that one.
 */
export function checkToJudge({ runs, sha, onlyVersionCommitsSince }) {
  const onMain = runs.filter((item) => item.head_branch === 'main' && item.event === 'push').sort((a, b) => b.id - a.id);
  const exact = onMain.find((item) => item.head_sha === sha) ?? null;
  const [newest] = onMain.filter((item) => item.status === 'completed' && item.id !== exact?.id && (!exact || item.id < exact.id));
  return { exact, earlier: newest && onlyVersionCommitsSince(newest.head_sha) ? newest : null };
}

export async function claim({ run, runId, attempt, version, wait, settle = () => sleep(2 * 60_000), log = console.log }) {
  if (attempt > 1) return log(`Attempt ${attempt} of a run that already claimed ${version}; going on.`);
  const api = (endpoint, what) => readGitHub(() => JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/${endpoint}`])), { what, wait });
  const self = await api(`actions/runs/${runId}`, 'reading this run');
  const { workflow_runs: runs = [] } = await api('actions/workflows/publish-npm.yml/runs?event=workflow_dispatch&per_page=50', 'listing release runs');
  const earlier = earlierRunOfVersion(runs, self, version);
  if (!earlier) return log(`No other release run of ${version} was going when this one started; this run releases it.`);
  log(`::notice title=Second release run::Release run ${earlier.id} of ${version} was already going when this run started (${runUrl(earlier.id)}), so this run steps aside without doing anything. The release supervisor takes the next step once that run ends.`);
  await readGitHub(() => run('gh', ['run', 'cancel', String(runId), '--repo', RELEASE_REPOSITORY]), { what: 'cancelling this run', wait });
  await settle();
  return 'stepped-aside';
}

export async function requireGreenMain({ run, sha, wait, log = console.log }) {
  const api = (endpoint, what) => readGitHub(() => JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/${endpoint}`])), { what, wait });
  const { workflow_runs: runs = [] } = await api('actions/workflows/verify.yml/runs?branch=main&event=push&per_page=30', 'listing main checks');
  const candidate = checkToJudge({ runs, sha, onlyVersionCommitsSince: () => true }).earlier;
  let onlyVersionCommits = false;
  if (candidate) {
    const compare = await api(`compare/${candidate.head_sha}...${sha}`, `comparing ${candidate.head_sha.slice(0, 8)} with the release`);
    onlyVersionCommits = ['ahead', 'identical'].includes(compare.status) && (compare.commits ?? []).every((commit) => VERSION_COMMIT.test(commit.commit?.message ?? ''));
  }
  const { exact, earlier } = checkToJudge({ runs, sha, onlyVersionCommitsSince: () => onlyVersionCommits });
  const readFailure = forgiveWhatFullCheckPassed(readAttemptFailure, () => readFullCheck({ run, sha, wait }));
  const judge = async (item, which) => {
    if (!item) return;
    const jobs = await attemptJobs({ run, repository: RELEASE_REPOSITORY, runId: item.id, attempt: item.run_attempt ?? 1, wait });
    if (!jobs.some((job) => FAILED.includes(job.conclusion))) return;
    const failure = await readFailure({ run, repository: RELEASE_REPOSITORY, runId: item.id, attempt: item.run_attempt ?? 1, jobs, wait });
    if (failure.glitch) return log(`::warning::${which} ${runUrl(item.id)} failed only on a passing glitch (${failure.summary}); the main check gate reruns it once.`);
    if (failure.undecided) return log(`::warning::Why ${which} ${runUrl(item.id)} failed could not be read (${failure.summary}); the main check gate reads it again.`);
    const red = failure.jobs.filter((job) => !job.glitch);
    throw new Error(`Main is red, so this release stops before building anything. ${which} ${runUrl(item.id)} failed for a real reason: ${describeFailure(red)}. `
      + 'Fix it on main; the release supervisor starts the release again at main\'s next commit.');
  };
  await judge(exact, 'The release commit\'s own check');
  if (exact?.status === 'completed' && exact.conclusion === 'success') return log(`The release commit's own check passed: ${runUrl(exact.id)}`);
  await judge(earlier, 'Main\'s newest finished check, with only version commits after it,');
  log(`Main is not red${exact ? `; the release commit's check ${runUrl(exact.id)} is ${exact.status}, and the main check gate waits for it` : ''}.`);
}

const NOBODY_TRIED = 'no check has walked the journeys through the app or installed the packages on Windows and Mac machines as they are now';

/** Refuses a commit no full check proved. `unproven` is a person's decision to go on anyway, and the run says so where everybody sees it. */
export async function requireFullCheck({ run, sha, unproven = false, wait, now, log = console.log, summary = () => {} }) {
  const verdict = await readFullCheck({ run, sha, wait, now });
  if (verdict.state === 'green') return log(`The release commit ${sha.slice(0, 8)} is proven by ${provenText(verdict)}.`);
  const why = verdict.state === 'red' ? failedText('The full check', verdict) : `No full check in the last day proved the release commit ${sha.slice(0, 8)}, so ${NOBODY_TRIED}.`;
  if (!unproven) throw new Error(`${why} Nothing was built or published. The release supervisor goes on once a full check on main has passed, and starts that check if none is going.`);
  const text = `A person started this release with --unproven. ${why} Main's own check of this commit is still required.`;
  log(`::warning title=Released without a full check::${text}`);
  summary(`### Released without a full check\n\n${text}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_STEP_SUMMARY: page, RELEASE_SHA: sha, RELEASE_VERSION: version, RELEASE_UNPROVEN: unproven } = process.env;
  const run = (command, args, options) => runReleaseCommand(command, args, options);
  const steps = {
    claim: () => claim({ run, runId, attempt: Number(attempt || 1), version }),
    'main-green': () => requireGreenMain({ run, sha }),
    'full-check': () => requireFullCheck({ run, sha, unproven: unproven === 'true', summary: (text) => { if (page) appendFileSync(page, text); } }),
  };
  const step = steps[process.argv[2]];
  if (!step) throw new Error(`Unknown step ${process.argv[2]}; use ${Object.keys(steps).join(', ')}.`);
  step().catch((error) => { console.log(`::error::${error.message}`); process.exitCode = 1; });
}
