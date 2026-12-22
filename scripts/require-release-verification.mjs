import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { attemptFailures, onlyLackedMachine, readGitHub, watchRunToSuccess } from './github-run-watch.mjs';
import { runReleaseCommand } from './npm-release.mjs';
import { describeFailure, readAttemptFailure } from './release-failure.mjs';
import { releaseHold } from './release-hold.mjs';
import { assertVerificationAttempt, assertVerificationJobs } from './verification-contract.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const WORKFLOW_PATH = '.github/workflows/verify.yml';

export function validateVerificationWorkflow(workflow) {
  // Administrative pause stops future triggers; it does not invalidate the
  // exact release run, whose current attempt and required jobs are checked below.
  if (workflow?.path !== WORKFLOW_PATH || !Number.isSafeInteger(workflow.id) || workflow.id <= 0
      || !['active', 'disabled_manually'].includes(workflow.state)) {
    throw new Error('The authoritative verification workflow could not be identified.');
  }
  return workflow.id;
}

export function validatePublicationContext({ repository, revision, checkout, ref, publication, version, expectedRevision, expectedVersion }) {
  if (repository?.toLowerCase() !== REPOSITORY.toLowerCase()) throw new Error('Publication is restricted to the official FLUJO repository.');
  if (!/^[a-f0-9]{40}$/.test(revision || '') || checkout !== revision) throw new Error('Publication checkout must match the exact GitHub commit.');
  if ((expectedRevision || expectedVersion) && (expectedRevision !== revision || expectedVersion !== version)) {
    throw new Error('Publication moved away from the requested npm release revision or version.');
  }
  if (publication === 'npm' && ref === 'refs/heads/main') return;
  // The image and installer follow the npm release on its tag, so merges into main after it cannot move them (#1600).
  if (['image', 'installer'].includes(publication) && /^\d+\.\d+\.\d+$/.test(version || '') && ref === `refs/tags/v${version}`) return;
  throw new Error('Publication ref is not the expected main branch or matching release tag.');
}

export function selectVerificationRun(runs, revision, workflowId) {
  if (!Array.isArray(runs)) throw new Error('Invalid verification run response.');
  return runs.filter((run) => run.headSha === revision && run.headBranch === 'main'
    && run.event === 'push' && run.workflowDatabaseId === workflowId
    && Number.isSafeInteger(run.databaseId) && run.databaseId > 0)
    .sort((left, right) => right.databaseId - left.databaseId)[0];
}

const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
// A cancelled check is rerun only when a newer merge replaced it before it started a job (#1679).
const RERUNNABLE = ['failure', 'timed_out'];

/** Main's check failed for a real reason: the gate refuses at once, without a rerun and without waiting for the rest (#1823). */
export class MainIsRedError extends Error {
  constructor(runId, summary) {
    super(`Exact-commit verification ${runId} failed for a real reason, so it is not rerun: ${summary}; publication refused.`);
    this.name = 'MainIsRedError';
  }
}

const refused = (run, why = '') => new Error(`Exact-commit verification ${run.databaseId} concluded ${run.conclusion}${why}; publication refused.`);
const jobList = (jobs) => (jobs.length ? jobs.join(', ') : 'none named');

export async function requireSuccessfulVerification({
  revision, workflowId, listRuns, watchRun, readRunEvidence, wait = setTimeout, attempts = 12,
  now = Date.now, searchDeadline, searchPause = 30_000, workflowPaused = false,
  maxAttempts = 1, rerun, readFailedJobs = async () => [], releaseHold, report = (line) => console.warn(line),
  wasReplaced = async () => false, firstTryNeverRan = async () => false, readFailure = async () => ({ glitch: true, summary: '' }),
  triesWithoutMachine = async () => 0,
}) {
  const canRerun = maxAttempts > 1 && typeof rerun === 'function';
  const replaced = new Map();
  let restarted = false;
  let rounds = 0;
  let last;
  let watched;
  const giveUp = () => {
    if (last && ACTIVE.includes(last.status)) {
      return new Error(`Exact-commit verification ${last.databaseId} was still ${last.status} when the publication gate ran out of time; publication refused.`);
    }
    if (last?.status === 'completed' && last.conclusion !== 'success') {
      if ((replaced.get(last.databaseId) ?? 0) >= (last.attempt ?? 1)) {
        return new Error(`GitHub never started the rerun of exact-commit verification ${last.databaseId} within the publication gate budget; publication refused.`);
      }
      return refused(last, ' and the publication gate ran out of time before it could be rerun');
    }
    if (workflowPaused) return new Error('No exact-commit verification run appeared, and the verify workflow is disabled in GitHub Actions, so none will start. Enable it, then rerun this release; publication refused.');
    return new Error('No successful exact-commit verification appeared within the publication gate budget.');
  };
  const pause = async () => {
    if (searchDeadline === undefined) return rounds < attempts ? wait(5000) : undefined;
    return wait(Math.max(0, Math.min(searchPause, searchDeadline - now())));
  };
  for (;;) {
    if (searchDeadline === undefined ? rounds++ >= attempts : now() >= searchDeadline) throw giveUp();
    const run = selectVerificationRun(await listRuns(), revision, workflowId);
    last = run ?? last;
    if (!run) {
      await pause();
      continue;
    }
    if (ACTIVE.includes(run.status)) {
      const key = `${run.databaseId}:${run.attempt ?? 1}`;
      // The watch already ended but the run list still says running: give the list time to catch up.
      if (watched === key) await pause();
      watched = key;
      try {
        await watchRun(run.databaseId);
      } catch (error) {
        if (error instanceof MainIsRedError) throw error;
        if (!canRerun || (searchDeadline !== undefined && now() >= searchDeadline)) throw error;
        // The usual path: the check is still running when the gate starts, then fails (#1656).
        // The run list can lag behind the run itself, so a list that still says running is read again.
        const settled = selectVerificationRun(await listRuns(), revision, workflowId);
        if (settled?.databaseId !== run.databaseId || settled.conclusion === 'success') throw error;
      }
      // Re-read the API after watch: never trust an old success, a mocked title,
      // an unrelated check name, or a newer failed run for this same revision.
      continue;
    }
    if (run.status !== 'completed') throw new Error(`Unsupported verification status ${run.status}.`);
    if (run.conclusion === 'success') {
      if (typeof readRunEvidence !== 'function') throw new Error('Current-attempt verification job evidence is required; publication refused.');
      const evidence = await readRunEvidence(run.databaseId);
      assertVerificationAttempt(evidence?.run, { revision, workflowId, runId: run.databaseId });
      assertVerificationJobs(evidence.jobs);
      const latest = selectVerificationRun(await listRuns(), revision, workflowId);
      if (latest?.databaseId !== run.databaseId || latest.status !== 'completed' || latest.conclusion !== 'success') {
        throw new Error('Verification changed while reading job evidence; publication refused.');
      }
      return run.databaseId;
    }
    const attempt = run.attempt ?? 1;
    if ((replaced.get(run.databaseId) ?? 0) >= attempt) {
      // GitHub still lists the attempt that was already rerun: wait for the new one instead of asking twice.
      await pause();
      continue;
    }
    // Ordinary main pushes share one group (#1679): a newer merge replaces the check still waiting there.
    // A rerun gets a group of its own, so only a first attempt can be replaced, and starting it again costs no retry.
    const restart = canRerun && run.conclusion === 'cancelled' && attempt === 1 && await wasReplaced(run);
    if (!canRerun || !(restart || RERUNNABLE.includes(run.conclusion))) {
      throw refused(run, run.conclusion === 'cancelled' && canRerun ? ' and a cancelled check is never rerun automatically; rerun it yourself if nobody stopped it on purpose' : '');
    }
    const jobs = restart ? [] : await readFailedJobs(run.databaseId, attempt);
    let lackedMachine = false;
    if (!restart) {
      const failure = await readFailure(run.databaseId, attempt);
      lackedMachine = failure.noMachine === true;
      if (failure.undecided) throw refused(run, `, and why it failed could not be read, so it was not rerun on a guess (${failure.summary})`);
      if (!failure.glitch) throw new MainIsRedError(run.databaseId, failure.summary);
    }
    // Read from GitHub, not only remembered, so a resumed release run counts the same tries.
    const ran = attempt - (!restart && attempt >= 2 && (restarted || await firstTryNeverRan(run)) ? 1 : 0);
    // A try in which GitHub only had no machine free is no try of the check; those go on until the gate's time is over.
    const tries = lackedMachine || ran < maxAttempts ? ran : ran - await triesWithoutMachine(run.databaseId, attempt - 1);
    if (!restart && !lackedMachine && tries >= maxAttempts) {
      throw new Error(`Exact-commit verification ${run.databaseId} failed on all ${maxAttempts} attempts (jobs: ${jobList(jobs)}); publication refused.`);
    }
    let hold;
    try {
      hold = typeof releaseHold === 'function' ? await releaseHold() : { held: false };
    } catch (error) {
      throw refused(run, `, and the release hold could not be read (${error.message}), so it was not rerun`);
    }
    if (hold?.held) {
      throw refused(run, ` and was not rerun: ${String(hold.reason || `release hold #${hold.issue} is open`).replace(/\.$/, '')}`);
    }
    await rerun(run.databaseId, { all: restart });
    replaced.set(run.databaseId, attempt);
    if (restart) {
      restarted = true;
      report(`Exact-commit verification ${run.databaseId} was waiting when a newer merge to main replaced it; starting all of its jobs again.`);
    } else {
      report(lackedMachine ? `GitHub had no machine free for exact-commit verification ${run.databaseId} on attempt ${attempt}, so no FLUJO code failed; asking again.`
        : `Exact-commit verification ${run.databaseId} concluded ${run.conclusion} on attempt ${attempt} (failed jobs: ${jobList(jobs)}); rerunning failed jobs of run ${run.databaseId} (attempt ${tries + 1} of ${maxAttempts}).`);
    }
  }
}

// GitHub records the cancel a few seconds after it creates the run that replaced it.
const REPLACEMENT_SLACK_MS = 60_000;
/** True when GitHub replaced this waiting first try with a newer ordinary merge (#1679), not when a person stopped it. */
export async function wasReplacedByNewerMerge(run, { firstTryNeverRan, readRun, listMainPushRuns }) {
  // GitHub cancels a replaced waiting run before it creates a job, so a run with jobs was stopped some other way.
  if (!await firstTryNeverRan(run)) return false;
  const cancelledAt = Date.parse((await readRun(run.databaseId))?.updated_at);
  if (!Number.isFinite(cancelledAt)) return false;
  const newer = await listMainPushRuns(new Date(cancelledAt + REPLACEMENT_SLACK_MS).toISOString());
  // The replacing run is an ordinary merge (a version commit has its own group), created by the time of the cancel.
  return Number.isFinite(cancelledAt) && Array.isArray(newer) && newer.some((entry) => entry.databaseId > run.databaseId
    && !String(entry.displayTitle ?? '').startsWith('Bump version to ')
    && Date.parse(entry.createdAt) <= cancelledAt + REPLACEMENT_SLACK_MS);
}

const waitText = (minutes) => (minutes === 120 ? 'two hours' : `${minutes} minutes`);

export const watchVerificationRun = ({ run, runId, deadline, wait, now, waitMinutes = 120 }) => watchRunToSuccess({
  run, repository: REPOSITORY, runId, label: `Exact-commit verification ${runId}`, deadline,
  late: `Verification wait exceeded ${waitText(waitMinutes)}.`, wait, now,
});

/**
 * Follows main's check until it ends, and refuses as soon as one of its jobs failed for a real reason: the other jobs
 * cannot make it green any more (#1823). A job that failed on a passing glitch is waited out, so the gate can rerun it, and
 * so is one whose log could not be read: the gate reads it again once the run has ended.
 */
export async function watchUntilDoneOrRed({ runId, readRun, readJobs, readFailure, deadline, waitMinutes = 120, wait = setTimeout, now = Date.now, pause = 30_000 }) {
  const judged = new Set();
  for (;;) {
    if (now() >= deadline) throw new Error(`Verification wait exceeded ${waitText(waitMinutes)}.`);
    const state = await readRun();
    if (state?.status === 'completed') return;
    const attempt = state?.run_attempt ?? 1;
    const jobs = await readJobs(attempt);
    const failed = jobs.filter((job) => ['failure', 'timed_out'].includes(job.conclusion)).map((job) => job.id).sort().join();
    if (failed && !judged.has(`${attempt}:${failed}`)) {
      judged.add(`${attempt}:${failed}`);
      const failure = await readFailure(attempt, jobs);
      if (!failure.glitch && !failure.undecided) throw new MainIsRedError(runId, describeFailure(failure.jobs.filter((job) => !job.glitch)));
    }
    await wait(Math.max(0, Math.min(pause, deadline - now())));
  }
}

async function main() {
  const publication = process.argv[2];
  const revision = process.env.GITHUB_SHA;
  const exec = (command, args, options = {}) => runReleaseCommand(command, args, { timeout: 30_000, ...options });
  validatePublicationContext({
    repository: process.env.GITHUB_REPOSITORY, revision,
    checkout: exec('git', ['rev-parse', 'HEAD']), ref: process.env.GITHUB_REF,
    publication, version: JSON.parse(readFileSync('package.json', 'utf8')).version,
    expectedRevision: process.env.RELEASE_SHA, expectedVersion: process.env.RELEASE_VERSION,
  });
  const read = (args, what) => readGitHub(() => JSON.parse(exec('gh', args)), { what });
  // Job logs of the main check run to many megabytes.
  const readLogs = (command, args) => exec(command, args, { timeout: 120_000, maxBuffer: 256 * 1024 * 1024 });
  const workflow = await read(['api', `repos/${REPOSITORY}/actions/workflows/verify.yml`], 'reading the verification workflow');
  validateVerificationWorkflow(workflow);
  const waitMinutes = Number(process.env.RELEASE_VERIFICATION_WAIT_MINUTES || 120);
  const reruns = Number(process.env.RELEASE_VERIFICATION_RERUNS || 0);
  if (!Number.isSafeInteger(waitMinutes) || waitMinutes <= 0 || !Number.isSafeInteger(reruns) || reruns < 0 || reruns > 5) {
    throw new Error('RELEASE_VERIFICATION_WAIT_MINUTES must be a positive whole number and RELEASE_VERIFICATION_RERUNS a whole number from 0 to 5.');
  }
  const deadline = Date.now() + waitMinutes * 60 * 1000;
  const runEndpoint = (id) => `repos/${REPOSITORY}/actions/runs/${id}`;
  const firstTryNeverRan = async (run) => (await read(['api', `${runEndpoint(run.databaseId)}/attempts/1/jobs?per_page=1`],
    `reading jobs of verification run ${run.databaseId}`))?.total_count === 0;
  const runId = await requireSuccessfulVerification({
    revision, workflowId: workflow.id, workflowPaused: workflow.state === 'disabled_manually',
    // Only the gate that may rerun (npm verify-main) waits this long for GitHub to create the push run;
    // the later npm jobs and the image and installer gates keep a short search and refuse clearly.
    searchDeadline: publication === 'npm' && reruns > 0 ? deadline : undefined,
    maxAttempts: reruns + 1,
    listRuns: () => read(['run', 'list', '--repo', REPOSITORY,
      '--workflow', String(workflow.id), '--commit', revision, '--branch', 'main', '--event', 'push', '--limit', '10',
      '--json', 'databaseId,workflowDatabaseId,headSha,headBranch,event,status,conclusion,attempt'], 'listing verification runs'),
    readFailedJobs: async (id, attempt) => {
      const pages = await read(['api', `${runEndpoint(id)}/attempts/${attempt}/jobs?per_page=100`, '--paginate', '--slurp'], `reading failed jobs of verification run ${id}`);
      return (Array.isArray(pages) ? pages : []).flatMap((page) => page?.jobs ?? [])
        .filter((job) => ['failure', 'timed_out'].includes(job?.conclusion)).map((job) => job.name);
    },
    releaseHold: () => releaseHold({ repo: REPOSITORY, run: exec }),
    triesWithoutMachine: async (id, attempts) => {
      let count = 0;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        if (onlyLackedMachine(await attemptFailures({ run: exec, repository: REPOSITORY, runId: id, attempt, workflow: 'verify.yml' }))) count++;
      }
      return count;
    },
    firstTryNeverRan,
    wasReplaced: (run) => wasReplacedByNewerMerge(run, {
      firstTryNeverRan,
      readRun: (id) => read(['api', runEndpoint(id)], `reading verification run ${id}`),
      // Only runs created by the cancel, newest first, so later merges cannot push the replacing run off the page.
      listMainPushRuns: async (createdBy) => {
        const page = await read(['api', '--method', 'GET', `repos/${REPOSITORY}/actions/workflows/${workflow.id}/runs`,
          '-f', 'branch=main', '-f', 'event=push', '-f', `created=<=${createdBy}`, '-f', 'per_page=30'], 'listing newer main checks');
        return (page?.workflow_runs ?? []).map((entry) => ({ databaseId: entry.id, displayTitle: entry.display_title, createdAt: entry.created_at }));
      },
    }),
    rerun: async (id, { all = false } = {}) => {
      try {
        await readGitHub(() => exec('gh', ['run', 'rerun', String(id), '--repo', REPOSITORY, ...(all ? [] : ['--failed'])]), { what: `rerunning verification run ${id}` });
      } catch (error) {
        // A rerun whose answer was lost, retried, then refused as already running has still started.
        const state = await read(['api', runEndpoint(id)], `reading verification run ${id}`);
        if (state?.status === 'completed') throw error;
      }
    },
    // A rerun can hide a real race, so every one is written where the release run's page shows it.
    report: (line) => {
      console.log(`::warning title=Main check rerun::${line}`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
    },
    readRunEvidence: async (id) => {
      const endpoint = `repos/${REPOSITORY}/actions/runs/${id}`;
      const run = await read(['api', endpoint], `reading verification run ${id}`);
      assertVerificationAttempt(run, { revision, workflowId: workflow.id, runId: id });
      // Read this attempt explicitly. A previous successful attempt cannot
      // supply jobs omitted or skipped by the current attempt.
      const pages = await read(['api', `${endpoint}/attempts/${run.run_attempt}/jobs?per_page=100`, '--paginate', '--slurp'], `reading verification run ${id} jobs`);
      if (!Array.isArray(pages) || pages.some((page) => !Array.isArray(page.jobs))) throw new Error('Invalid paginated job evidence.');
      const current = await read(['api', endpoint], `reading verification run ${id}`);
      assertVerificationAttempt(current, { revision, workflowId: workflow.id, runId: id });
      if (current.run_attempt !== run.run_attempt) throw new Error('Verification was rerun while reading job evidence.');
      return { run, jobs: pages.flatMap((page) => page.jobs) };
    },
    readFailure: (id, attempt) => readAttemptFailure({ run: readLogs, repository: REPOSITORY, runId: id, attempt }),
    watchRun: (id) => watchUntilDoneOrRed({
      runId: id, deadline, waitMinutes,
      readRun: () => read(['api', runEndpoint(id)], `reading verification run ${id}`),
      readJobs: async (attempt) => (await read(['api', `${runEndpoint(id)}/attempts/${attempt}/jobs?per_page=100`], `reading verification run ${id} jobs`))?.jobs ?? [],
      readFailure: (attempt, jobs) => readAttemptFailure({ run: readLogs, repository: REPOSITORY, runId: id, attempt, jobs }),
    }),
  });
  console.log(`Verified ${revision}: https://github.com/${REPOSITORY}/actions/runs/${runId}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(`Publication refused: ${error.message}`); process.exitCode = 1; });
}
