import { setTimeout } from 'node:timers/promises';
import { jobsOf, readGitHub, rerunFailedJobs, writeGitHub } from './github-run-watch.mjs';
import { readPublishedIntegrity, releaseTagCommit, runReleaseCommand } from './npm-release.mjs';
import { PUBLIC_PACKAGES } from './release-packages.mjs';

export const RELEASE_REPOSITORY = 'mario-andreschak/FLUJO';
export const RELEASE_WORKFLOW = 'publish-npm.yml';
export const ATTENTION_LABEL = 'release-attention';
/** Failed attempts after which the supervisor's quick retries are used up and a person is asked to look. */
export const QUIET_ATTEMPTS = 3;
/** The last job of every release workflow, which starts the supervisor; it says nothing about the run itself. */
export const WAKE_JOB = 'Wake the release supervisor';
/** The first job of a release run: a second run for the same version cancels itself there, before any work (#1823). */
export const CLAIM_JOB = 'Step aside for a release already going';
/** The job of a release run that refuses a commit no full check proved, before anything is built (release-readiness.mjs). */
export const PROOF_JOB = 'Refuse a commit no full check proved';
/** Jobs that run even in a run that did nothing: the wake-up job, and the claim of a run that stepped aside. */
export const BOOKKEEPING_JOBS = Object.freeze([WAKE_JOB, CLAIM_JOB]);
/** Whether a job of a run did work. */
export const jobStarted = (job) => !BOOKKEEPING_JOBS.includes(job.name) && Boolean(job.started_at) && !['queued', 'waiting'].includes(job.status);
/** Exit code of `npm run release` when it cut no new version because the current one is still being released. */
export const DEFERRED_EXIT_CODE = 3;
/** GitHub's hourly rate limit resets within an hour, so landing the version waits that long for it. */
const GITHUB_PATIENCE_MS = 65 * 60_000;
const SHA = /^[a-f0-9]{40}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function validateReleaseRun(run, workflowId) {
  const match = /^Release FLUJO ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)) at ([a-f0-9]{40})$/.exec(run.display_title ?? '');
  if (run.repository?.full_name !== RELEASE_REPOSITORY || run.path !== `.github/workflows/${RELEASE_WORKFLOW}`
      || run.workflow_id !== workflowId || run.head_branch !== 'main' || run.event !== 'workflow_dispatch'
      || !SHA.test(run.head_sha ?? '') || !match || match[2] !== run.head_sha
      || !Number.isSafeInteger(run.id) || run.id <= 0) {
    throw new Error('Run is not an official, exact-revision main npm release.');
  }
  return { sha: run.head_sha, version: match[1], runId: run.id };
}

export function readReleaseWorkflow(run) {
  const workflow = JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/workflows/${RELEASE_WORKFLOW}`]));
  if (workflow.path !== `.github/workflows/${RELEASE_WORKFLOW}` || workflow.state !== 'active'
      || !Number.isSafeInteger(workflow.id) || workflow.id <= 0) throw new Error('The official npm release workflow is unavailable. Merge publish-npm.yml before releasing.');
  return workflow;
}

/** A release run that GitHub started at main's newer head instead of the commit asked for; the run refuses to release. */
export class MainMovedError extends Error {
  constructor({ sha, main, runId }) {
    super(`Main moved from ${sha.slice(0, 8)} to ${main.slice(0, 8)} before release run ${runId} started, so that run releases nothing: `
      + 'GitHub starts a run at main\'s newest commit, and the release refuses any commit other than the one asked for.');
    Object.assign(this, { name: 'MainMovedError', sha, main, runId });
  }
}

/** `unproven` is a person's decision to release without a full check; the run shows it (release-preflight.mjs). */
export async function dispatchRelease({ run, sha, version, unproven = false, wait = setTimeout }) {
  if (!SHA.test(sha) || !VERSION.test(version)) throw new Error('Invalid release version or revision.');
  const workflow = readReleaseWorkflow(run);
  const list = (filter) => JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/workflows/${workflow.id}/runs?${filter}event=workflow_dispatch&branch=main&per_page=30`])).workflow_runs;
  const title = `Release FLUJO ${version} at ${sha}`;
  const pending = list(`head_sha=${sha}&`).filter((item) => item.display_title === title).sort((a, b) => b.id - a.id)[0];
  if (pending) return validateReleaseRun(pending, workflow.id);
  // Listed by title, not by commit: a merge landing now starts the run at main's newer head (#1616).
  const seen = new Set(list('').map((item) => item.id));
  run('gh', ['workflow', 'run', RELEASE_WORKFLOW, '--repo', RELEASE_REPOSITORY, '--ref', 'main',
    '-f', `expected_sha=${sha}`, '-f', `version=${version}`, ...(unproven ? ['-f', 'unproven=true'] : [])]);
  for (let attempt = 0; attempt < 36; attempt++) {
    const candidate = list('').filter((item) => item.display_title === title && !seen.has(item.id)).sort((a, b) => b.id - a.id)[0];
    if (candidate && candidate.head_sha !== sha && SHA.test(candidate.head_sha ?? '')) {
      validateReleaseRun({ ...candidate, head_sha: sha }, workflow.id);
      throw new MainMovedError({ sha, main: candidate.head_sha, runId: candidate.id });
    }
    if (candidate) return validateReleaseRun(candidate, workflow.id);
    await wait(5000);
  }
  throw new Error('npm release dispatch did not appear. Inspect Actions before retrying; do not create another version.');
}

// Windows starts npm through its .cmd shim, which only a shell runs; every argument here is a plain word.
const npmCommand = (command, args, options) => {
  const settings = { ...options, stdio: ['ignore', 'pipe', 'pipe'] };
  if (process.platform !== 'win32') return runReleaseCommand(command, args, settings);
  try {
    return runReleaseCommand([command, ...args].join(' '), [], { ...settings, shell: true });
  } catch (error) {
    error.message = error.message.replace(/^Release command .*? failed:/, `Release command ${command} ${args[0]} failed:`);
    throw error;
  }
};
/** The public packages npm already holds at `version`. */
export const packagesOnNpm = (version, npm = npmCommand) => PUBLIC_PACKAGES.filter((name) => readPublishedIntegrity(npm, name, version) !== null);

/**
 * Reruns the failed jobs of a release run, from any checkout, as long as main still contains the release commit
 * and the version's tag, if any, names it. It returns once GitHub shows the new attempt, with the run's identity,
 * done when it already succeeded, and rerunOf, the attempt that was rerun, whose result belongs to the past.
 */
export async function resumeRelease({ run, runId, wait = setTimeout, now = () => Date.now() }) {
  const workflow = readReleaseWorkflow(run);
  const details = JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/runs/${runId}`]));
  const identity = validateReleaseRun(details, workflow.id);
  const tagged = releaseTagCommit(run, identity.version);
  if (tagged && tagged !== identity.sha) throw new Error(`The tag v${identity.version} names ${tagged.slice(0, 8)}, not this release's ${identity.sha.slice(0, 8)}; there is nothing to resume.`);
  const main = run('gh', ['api', `repos/${RELEASE_REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha']);
  if (main !== identity.sha) {
    const status = run('gh', ['api', `repos/${RELEASE_REPOSITORY}/compare/${identity.sha}...main`, '--jq', '.status']);
    if (!['ahead', 'identical'].includes(status)) throw new Error(`Main no longer contains ${identity.sha.slice(0, 8)} (compare status ${status}); the release cannot be resumed.`);
  }
  const done = details.status === 'completed' && details.conclusion === 'success';
  const rerunOf = details.status === 'completed' && !done ? details.run_attempt ?? 1 : 0;
  if (rerunOf) await rerunFailedJobs({ run, repository: RELEASE_REPOSITORY, runId: identity.runId, attempt: rerunOf, wait, now });
  return { ...identity, done, rerunOf };
}

const PR_MERGE_TIMEOUT_MS = 3 * 60 * 60_000;
export const releaseBranch = (version) => `release/${version}`;

/** GitHub makes a pull request's check a few seconds after it opens, so a check that is not there yet is looked for this long. */
const PR_CHECK_APPEARS_MS = 60_000;

/**
 * Stops the check of a merged release pull request. The version is on main by then and main's own check decides, so this
 * one only takes about twenty machines away from it. It never stops a release: whatever goes wrong here is only said.
 */
export async function cancelLandedPullRequestCheck({ gh, version, localSha, wait = setTimeout, now = () => Date.now(), log = console.log }) {
  const branch = releaseBranch(version);
  const deadline = now() + PR_CHECK_APPEARS_MS;
  try {
    for (;;) {
      const runs = JSON.parse(gh(['api', `repos/${RELEASE_REPOSITORY}/actions/workflows/verify.yml/runs?event=pull_request&head_sha=${localSha}&per_page=20`])).workflow_runs ?? [];
      const own = runs.filter((entry) => entry.event === 'pull_request' && entry.head_sha === localSha && entry.head_branch === branch);
      const going = own.filter((entry) => entry.status !== 'completed');
      for (const { id } of going) gh(['api', '--method', 'POST', `repos/${RELEASE_REPOSITORY}/actions/runs/${id}/cancel`]);
      if (going.length > 0) log(`Stopped the check of the merged release pull request (${going.map(({ id }) => id).join(', ')}); main's own check decides.`);
      if (own.length > 0 || now() >= deadline) return going.map(({ id }) => id);
      await wait(10_000);
    }
  } catch (error) {
    log(`The check of the merged release pull request keeps running: ${String(error?.message ?? error).split('\n')[0]}`);
    return [];
  }
}

// Raw diff of exact before/after blob IDs, modes and paths. Two commits with the
// same output introduce exactly the same change, whatever their parents contain.
const exactChange = (git, from, to) => git(['diff', '--raw', '--no-abbrev', '--no-renames', '-z', from, to]);

/**
 * main accepts changes only through pull requests. Land the local version commit
 * through one and return the resulting main commit. Every step is idempotent, so
 * rerunning the release after an interruption resumes the same pull request.
 */
export async function landVersionCommit({ git, gh, version, localSha, baseSha, wait = setTimeout, now = () => Date.now(), timeoutMs = PR_MERGE_TIMEOUT_MS }) {
  if (!VERSION.test(version) || !SHA.test(localSha) || !SHA.test(baseSha)) throw new Error('Invalid version commit identity.');
  const branch = releaseBranch(version);
  const repo = ['--repo', RELEASE_REPOSITORY];
  const patience = { wait, now, budgetMs: GITHUB_PATIENCE_MS };
  const find = () => readGitHub(() => JSON.parse(gh(['pr', 'list', ...repo, '--head', branch, '--base', 'main', '--state', 'all', '--limit', '20',
    '--json', 'number,state,headRefOid,mergeCommit,autoMergeRequest'])).filter((pr) => pr.headRefOid === localSha).sort((a, b) => b.number - a.number)[0],
  { what: `finding the release pull request for ${branch}`, ...patience });
  const write = (args, what, done) => writeGitHub(() => gh(args), { what, done, ...patience });
  let pr = await find();
  if (!pr || pr.state === 'CLOSED') {
    // Never force: an unrelated commit on this branch stops the release here.
    await writeGitHub(() => git(['push', 'origin', `${localSha}:refs/heads/${branch}`]), { what: `pushing ${branch}`, ...patience });
    await write(['pr', 'create', ...repo, '--base', 'main', '--head', branch, '--title', `Release ${version}`, '--body',
      `Version bump only: synchronizes every package and embedded version string to ${version}. Created by \`npm run release\`, which publishes the exact resulting main commit.`],
    'opening the release pull request', async () => (await find())?.state === 'OPEN');
    pr = await find();
    if (pr?.state !== 'OPEN') throw new Error(`The release pull request for ${branch} did not appear.`);
  }
  if (pr.state === 'OPEN') {
    const merge = ['pr', 'merge', String(pr.number), ...repo, '--squash', '--subject', `Bump version to ${version} (#${pr.number})`];
    try {
      await write(merge, `merging #${pr.number}`, async () => (await find())?.state === 'MERGED');
    } catch {
      // Requirements are not met yet: let GitHub merge once they are.
      await write([...merge, '--auto'], `asking GitHub to merge #${pr.number}`, async () => { const now = await find(); return now?.state === 'MERGED' || Boolean(now?.autoMergeRequest); });
      console.log(`Release pull request #${pr.number} will merge when its requirements pass.`);
    }
  }
  const deadline = now() + timeoutMs;
  for (pr = await find(); pr?.state !== 'MERGED'; pr = await find()) {
    if (pr?.state !== 'OPEN') throw new Error(`Release pull request for ${branch} was closed without merging.`);
    if (now() >= deadline) throw new Error(`Release pull request #${pr.number} has not merged. Merge it, then rerun npm run release to continue.`);
    await wait(15_000);
  }
  const merged = pr.mergeCommit?.oid;
  if (!SHA.test(merged ?? '')) throw new Error(`Release pull request #${pr.number} has no merge commit.`);
  await writeGitHub(() => git(['fetch', 'origin', 'main']), { what: 'fetching main', ...patience });
  const parent = git(['rev-parse', `${merged}^`]);
  if (exactChange(git, parent, merged) !== exactChange(git, baseSha, localSha)) {
    throw new Error(`Main commit ${merged} from #${pr.number} does not introduce exactly the local version change; nothing was published.`);
  }
  try { gh(['api', '--method', 'DELETE', `repos/${RELEASE_REPOSITORY}/git/refs/heads/${branch}`]); } catch { /* cleanup only */ }
  return merged;
}

const WATCH_TIMEOUT_MS = 6 * 60 * 60_000;
const WATCH_POLL_MS = 30_000;
/** Jobs of publish-npm.yml that write to npm or tags, and the steps in them that do the writing. */
const WRITING_JOBS = new Set(['publish', 'finalize']);
const WRITING_STEP = /npm-release\.mjs (?:publish|finalize)|Confirm all npm bytes/;
/** GitHub refusing who we are does not heal by waiting; a rate limit (also a 403) does. */
const LOGIN_ERROR = /HTTP 40[13]|Bad credentials|gh auth login|authentication/i;
const RATE_LIMIT = /rate limit|abuse detection|retry-after/i;
export const isLoginError = (message) => LOGIN_ERROR.test(message) && !RATE_LIMIT.test(message);

/**
 * Whether a job has started writing to npm or tags. A job GitHub lists without steps counts as
 * writing once it started, so an unknown shape never lets a release move.
 */
export function jobStartedWriting(job) {
  if (!WRITING_JOBS.has(job.name) || job.conclusion === 'skipped' || !job.started_at) return false;
  if (!Array.isArray(job.steps)) return job.status !== 'queued' && job.status !== 'waiting';
  return job.steps.some((step) => WRITING_STEP.test(step.name ?? '') && step.started_at && step.conclusion !== 'skipped');
}
/** Assumed length of one verify.yml run when GitHub lists none that finished. */
const ASSUMED_CHECK_MS = 60 * 60_000;
const api = (run, endpoint) => JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/${endpoint}`]));

function confirmRelease(run, identity, details) {
  const confirmed = validateReleaseRun(details, readReleaseWorkflow(run).id);
  if (confirmed.sha !== identity.sha || confirmed.version !== identity.version
      || details.status !== 'completed' || details.conclusion !== 'success') throw new Error('Release did not confirm exact-revision success.');
}

/**
 * Whether a release may move to the commit main moved on to (#1591): only while main still carries
 * the same version, the released commit is one of its ancestors, the version has no tag yet and the
 * run has not started writing to npm. Returns { action: 'stay' | 'follow' | 'refuse', reason }.
 */
export function followDecision({ identity, main, mainVersion, isAncestor, tagCommit, writing }) {
  if (main === identity.sha) return { action: 'stay' };
  const sha = identity.sha.slice(0, 8);
  // Once this commit is tagged the npm packages are out, and the image and installer build from the tag (#1600).
  if (tagCommit === identity.sha) return { action: 'stay', reason: `v${identity.version} is already tagged at ${sha}` };
  const moved = `main moved from ${sha} to ${main.slice(0, 8)}`;
  if (tagCommit) return { action: 'refuse', reason: `${moved}, but the tag v${identity.version} already names ${tagCommit.slice(0, 8)}, so this version is already released from another commit.` };
  if (!isAncestor) return { action: 'refuse', reason: `${moved}, and the version commit ${sha} is no longer part of main's history (main was rewritten).` };
  // npm versions cannot be replaced, so once the run writes, this version belongs to this commit: the run finishes it (#1619).
  if (writing) return { action: 'stay', reason: `run ${identity.runId} started publishing ${sha} before main moved to ${main.slice(0, 8)}, and main still contains it, so the release stays with that run` };
  if (mainVersion !== identity.version) {
    return { action: 'refuse', reason: `${moved}, and main now carries version ${mainVersion} instead of ${identity.version}. That is another release; nothing more was published for ${identity.version}.` };
  }
  return { action: 'follow', reason: `${moved} with the same version ${identity.version} and no tag yet` };
}

/** What followDecision needs, read from GitHub. */
export function readMainFacts({ run, identity, onNpm = packagesOnNpm }) {
  const main = run('gh', ['api', `repos/${RELEASE_REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha']);
  if (main === identity.sha) return { identity, main };
  const tagCommit = releaseTagCommit(run, identity.version);
  if (tagCommit === identity.sha) return { identity, main, tagCommit };
  const manifest = api(run, `contents/package.json?ref=${main}`);
  const mainVersion = JSON.parse(Buffer.from(manifest.content ?? '', 'base64').toString('utf8')).version;
  // Only the status: the full comparison carries every patch and can outgrow the command's output.
  const comparison = run('gh', ['api', `repos/${RELEASE_REPOSITORY}/compare/${identity.sha}...${main}`, '--jq', '.status']);
  // Every attempt: a resumed run's earlier attempt may already have published some packages.
  const jobs = identity.runId ? jobsOf(run, `repos/${RELEASE_REPOSITORY}/actions/runs/${identity.runId}/jobs?filter=all`) : [];
  // A run that ended with nothing on npm released nothing, so the release may move on from it.
  const writing = jobs.some(jobStartedWriting)
    && (api(run, `actions/runs/${identity.runId}`).status !== 'completed' || onNpm(identity.version).length > 0);
  return { identity, main, mainVersion, isAncestor: ['ahead', 'identical'].includes(comparison), tagCommit, writing };
}

/**
 * How many times one release may follow main: as many check runs as fit in the time the release
 * is watched, so a slower check run allows fewer moves and a faster one more.
 */
export function followBudget({ run, windowMs = WATCH_TIMEOUT_MS }) {
  let durations = [];
  try {
    durations = (api(run, 'actions/workflows/verify.yml/runs?branch=main&event=push&status=success&per_page=10').workflow_runs ?? [])
      .map((item) => Date.parse(item.updated_at) - Date.parse(item.run_started_at)).filter((ms) => Number.isFinite(ms) && ms > 0)
      .sort((a, b) => a - b);
  } catch { /* fall back to the assumed length */ }
  const checkMs = durations.length ? durations[Math.floor(durations.length / 2)] : ASSUMED_CHECK_MS;
  return { moves: Math.max(1, Math.floor(windowMs / checkMs)), checkMinutes: Math.round(checkMs / 60_000) };
}

/** Counts the times one release follows main against followBudget, from its first dispatch to the end of the watch. */
export function followMoves({ version, budget, timeoutMs = WATCH_TIMEOUT_MS }) {
  let limit;
  let moves = 0;
  const check = () => {
    limit ??= budget();
    if (moves >= limit.moves) {
      throw new Error(`Release ${version} stopped: main moved ${moves + 1} times during it, more than the ${limit.moves} moves that fit in `
        + `${Math.round(timeoutMs / 60_000)} minutes of ${limit.checkMinutes}-minute check runs. Nothing was published. Version ${version} is on main, so the release supervisor starts its run once merges pause.`);
    }
  };
  return {
    check,
    spend() { check(); moves += 1; },
    get moves() { return moves; },
    get limit() { return limit?.moves; },
  };
}

/**
 * Starts the release run for `sha`, the commit main is at after `identity` (the release so far). GitHub starts a run
 * at main's newest commit, so before every retry, and whenever a merge landed as the run started, it reads main again
 * and, within followDecision's rules, starts the run for main's new head: never again for a commit main has left
 * (#1616). Each such move calls spendMove. A run that appeared after an attempt seemed to fail is taken over instead
 * of starting a second one. With retryFailures off, only a move is followed and any other failure is thrown as is.
 */
export async function startReleaseRun({ run, identity, sha = identity.sha, unproven = false, spendMove, retryFailures = true, readMainFirst = false, onNpm = packagesOnNpm, wait = setTimeout,
  now = () => Date.now(), deadline = now() + WATCH_TIMEOUT_MS, pollMs = WATCH_POLL_MS, log = console.log }) {
  const gaveUp = (target, error) => new Error(`No run could be started for ${target.slice(0, 8)} (${error.message}).`, { cause: error });
  const stopped = (reason) => new Error(`Release ${identity.version} stopped: ${reason}`);
  // Commits a run proved main had left: GitHub may name one as main's head for a moment longer.
  const left = new Set();
  const followMain = async (target) => {
    let facts;
    for (;;) {
      try {
        facts = readMainFacts({ run, identity, onNpm });
        if (!left.has(facts.main)) break;
        if (now() >= deadline) throw new Error(`GitHub still names ${facts.main.slice(0, 8)} as main's head, though a run showed main had moved on`);
      } catch (error) {
        if (isLoginError(error.message) || now() >= deadline) throw gaveUp(target, error);
      }
      await wait(pollMs);
    }
    const decision = followDecision(facts);
    if (decision.action === 'refuse') throw stopped(decision.reason);
    if (decision.action === 'stay' && facts.main !== identity.sha) {
      throw stopped(`${decision.reason}, so no run is started for ${facts.main.slice(0, 8)}.`);
    }
    if (facts.main === target) return target;
    spendMove(decision.reason);
    log(`Main moved before the run for ${target.slice(0, 8)} started: ${decision.reason}. Starting it for ${facts.main.slice(0, 8)} instead.`);
    return facts.main;
  };
  let target = readMainFirst ? await followMain(sha) : sha;
  let told = false;
  for (;;) {
    try {
      return await dispatchRelease({ run, sha: target, version: identity.version, unproven, wait });
    } catch (error) {
      if (error instanceof MainMovedError) {
        left.add(target);
        if (now() >= deadline) throw gaveUp(target, error);
      } else {
        if (!retryFailures) throw error;
        if (isLoginError(error.message) || now() >= deadline) throw gaveUp(target, error);
        if (!told) log(`Could not start the release run for ${target.slice(0, 8)} yet (${error.message}); trying again.`);
        told = true;
        await wait(pollMs);
      }
    }
    target = await followMain(target);
  }
}

/**
 * Shows the release run's progress until it ends. It never cancels the run or starts another one: GitHub finishes the
 * release, and the release supervisor reruns what fails (docs/release-supervisor.md). Returns the identity released.
 */
export async function watchRelease({ run, identity, afterAttempt = 0, log = console.log, wait = setTimeout, now = () => Date.now(), pollMs = WATCH_POLL_MS, timeoutMs = WATCH_TIMEOUT_MS }) {
  const url = `https://github.com/${RELEASE_REPOSITORY}/actions/runs/${identity.runId}`;
  const goesOn = 'The release goes on on GitHub; the release supervisor reruns failures and opens an issue if it cannot finish it.';
  const deadline = now() + timeoutMs;
  let lastStatus;
  let unanswered = 0;
  for (;;) {
    let details;
    try {
      details = api(run, `actions/runs/${identity.runId}`);
      unanswered = 0;
    } catch (error) {
      if (isLoginError(error.message)) throw new Error(`Stopped showing release ${identity.version}: GitHub refused the login (${error.message}). ${goesOn} ${url}`, { cause: error });
      if (now() >= deadline) throw new Error(`Stopped showing release ${identity.version}: GitHub did not answer (${error.message}). ${goesOn} ${url}`, { cause: error });
      if (++unanswered === 1) log(`GitHub did not answer (${error.message}); trying again.`);
      await wait(pollMs);
      continue;
    }
    // GitHub may show the attempt that was rerun for a moment longer; its result is not this watch's.
    const past = details.status === 'completed' && (details.run_attempt ?? 1) <= afterAttempt;
    if (details.status === 'completed' && !past) {
      if (details.conclusion !== 'success') throw new Error(`Release run ${identity.runId} for ${identity.version} ended ${details.conclusion}. ${goesOn} ${url}`);
      confirmRelease(run, identity, details);
      return identity;
    }
    if (details.status !== lastStatus) log(`Release run ${identity.runId}: ${details.status}.`);
    lastStatus = details.status;
    if (now() >= deadline) throw new Error(`Stopped showing release ${identity.version} after ${Math.round(timeoutMs / 60_000)} minutes. ${goesOn} ${url}`);
    await wait(pollMs);
  }
}

const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/**
 * The run that wrote to npm, else the newest that did something. One cancelled before it started a job did nothing,
 * whether the supervisor or GitHub's queue cancelled it; with only such runs, no run was started for the version.
 */
const inFlightOwner = (newestFirst) => newestFirst.find((item) => item.wrote) ?? newestFirst.find((item) => !(item.conclusion === 'cancelled' && !item.started));

/**
 * What `npm run release` does about main's version before it cuts a new one:
 * - bump: the version is tagged, or its release failed again and again without publishing anything (it is left unfinished);
 * - continue: the version is on main but no run was started for it, so start one at main's head;
 * - deferred: the version is still being released; nothing new is cut, and the message says which commits wait for the next one.
 */
export function inFlightDecision({ version, tag, runs = [], npm = 0, issue = null, newerCommits = 0 }) {
  if (tag) return { action: 'bump' };
  const issueNote = issue ? ` (issue #${issue})` : '';
  const waiting = newerCommits > 0
    ? `${newerCommits} newer commit${newerCommits === 1 ? ' is' : 's are'} on main and not in it. Run npm run release again after ${version} finishes to release them.`
    : 'Main has nothing newer.';
  const sorted = [...runs].sort((a, b) => b.id - a.id);
  const owner = inFlightOwner(sorted);
  if (!owner) {
    if (npm === 0) return { action: 'continue', message: `Version ${version} is on main, but no release run was started for it; starting one now.` };
    return { action: 'deferred', message: `npm holds part of ${version}, but GitHub lists no release run for it${issueNote}. The release supervisor reports it; nothing new was cut.` };
  }
  const at = `${owner.sha.slice(0, 8)} in run ${owner.id} (https://github.com/${RELEASE_REPOSITORY}/actions/runs/${owner.id})`;
  if (owner.status !== 'completed') return { action: 'deferred', message: `Release ${version} is still running: it releases ${at}. ${waiting}` };
  if (owner.conclusion === 'success') return { action: 'deferred', message: `Release ${version} finished ${at} and is being tagged. ${waiting}` };
  if (npm === 0 && !sorted.some((item) => item.wrote) && owner.attempt >= QUIET_ATTEMPTS) {
    return { action: 'bump', message: `Release ${version} failed ${owner.attempt} times without publishing anything${issueNote}, so it is left unfinished and the next version is cut instead.` };
  }
  return { action: 'deferred', message: `Release ${version} failed in ${at}, attempt ${owner.attempt}; the release supervisor reruns it once if it failed on a passing glitch, else reports it and starts it again at main's next commit${issueNote}. ${waiting}` };
}

/** What inFlightDecision needs about main's version, read from GitHub and npm; outages and rate limits are waited out. */
export async function readInFlight({ run, version, mainSha, onNpm = packagesOnNpm, wait = setTimeout, now = () => Date.now() }) {
  const read = (what, fn) => readGitHub(fn, { what, wait, now, budgetMs: GITHUB_PATIENCE_MS });
  const tag = await read(`reading the tag v${version}`, () => releaseTagCommit(run, version));
  if (tag) return { version, tag };
  const workflow = await read('reading the release workflow', () => readReleaseWorkflow(run));
  const listed = await read('listing release runs', () => api(run, `actions/workflows/${workflow.id}/runs?event=workflow_dispatch&branch=main&per_page=50`).workflow_runs ?? []);
  const runs = [];
  const ofVersion = listed.filter((entry) => entry.display_title?.startsWith(`Release FLUJO ${version} at `)).sort((a, b) => b.id - a.id);
  // Many runs the queue cancelled must never hide an older run that is still going or that did something.
  const cancelled = (entry) => entry.status === 'completed' && entry.conclusion === 'cancelled';
  const chosen = new Set([...ofVersion.filter((entry) => entry.status !== 'completed'), ...ofVersion.filter((entry) => entry.status === 'completed' && !cancelled(entry)).slice(0, 5),
    ...ofVersion.filter(cancelled).slice(0, 5)]);
  for (const item of ofVersion.filter((entry) => chosen.has(entry))) {
    const jobs = await read(`reading the jobs of run ${item.id}`, () => jobsOf(run, `repos/${RELEASE_REPOSITORY}/actions/runs/${item.id}/jobs?filter=all`));
    runs.push({ id: item.id, sha: item.head_sha, status: item.status, conclusion: item.conclusion, attempt: item.run_attempt ?? 1, wrote: jobs.some(jobStartedWriting),
      started: jobs.some(jobStarted) });
  }
  const npm = onNpm(version).length;
  const issues = await read('reading the release issues', () => JSON.parse(run('gh', ['issue', 'list', '--repo', RELEASE_REPOSITORY, '--label', ATTENTION_LABEL,
    '--state', 'open', '--limit', '50', '--json', 'number,title'])));
  const issue = issues.find((entry) => entry.title === `Release ${version} needs attention`)?.number ?? null;
  const owner = inFlightOwner(runs);
  const newerCommits = owner && owner.sha !== mainSha
    ? Number(await read('comparing main', () => run('gh', ['api', `repos/${RELEASE_REPOSITORY}/compare/${owner.sha}...${mainSha}`, '--jq', '.ahead_by']))) || 0 : 0;
  return { version, tag, runs, npm, issue, newerCommits };
}

/**
 * Why a pending release record that has not landed yet belongs to a release that went on without it, such as one a
 * second release command finished first; null while it is still this command's to finish.
 */
export async function staleRecordReason({ run, state, wait = setTimeout, now = () => Date.now() }) {
  const read = (what, fn) => readGitHub(fn, { what, wait, now, budgetMs: GITHUB_PATIENCE_MS });
  const tag = await read(`reading the tag v${state.version}`, () => releaseTagCommit(run, state.version));
  if (tag) return `v${state.version} is already tagged at ${tag.slice(0, 8)}`;
  const manifest = await read('reading main\'s version', () => api(run, 'contents/package.json?ref=main'));
  const mainVersion = JSON.parse(Buffer.from(manifest.content ?? '', 'base64').toString('utf8')).version;
  if (VERSION.test(mainVersion ?? '') && compareVersions(mainVersion, state.version) >= 0) return `main already carries version ${mainVersion}`;
  let head = null;
  try {
    head = await read(`reading ${releaseBranch(state.version)}`, () => run('gh', ['api', `repos/${RELEASE_REPOSITORY}/git/ref/heads/${releaseBranch(state.version)}`, '--jq', '.object.sha']));
  } catch (error) {
    if (!/HTTP 404|Not Found/i.test(`${error.message} ${error.stderr ?? ''}`)) throw error;
  }
  if (head && head !== state.sha) return `${releaseBranch(state.version)} holds ${head.slice(0, 8)}, another release command's version commit`;
  return null;
}
