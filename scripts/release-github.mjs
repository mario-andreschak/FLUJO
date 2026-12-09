import { setTimeout } from 'node:timers/promises';
import { readPublishedIntegrity, releaseTagCommit, runReleaseCommand } from './npm-release.mjs';
import { PUBLIC_PACKAGES } from './release-packages.mjs';

export const RELEASE_REPOSITORY = 'mario-andreschak/FLUJO';
export const RELEASE_WORKFLOW = 'publish-npm.yml';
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

export async function dispatchRelease({ run, sha, version, wait = setTimeout }) {
  if (!SHA.test(sha) || !VERSION.test(version)) throw new Error('Invalid release version or revision.');
  const workflow = readReleaseWorkflow(run);
  const list = (filter) => JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/workflows/${workflow.id}/runs?${filter}event=workflow_dispatch&branch=main&per_page=30`])).workflow_runs;
  const title = `Release FLUJO ${version} at ${sha}`;
  const pending = list(`head_sha=${sha}&`).filter((item) => item.display_title === title).sort((a, b) => b.id - a.id)[0];
  if (pending) {
    const identity = validateReleaseRun(pending, workflow.id);
    throw new Error(`This version already has release run ${identity.runId}. Use npm run release -- --resume ${identity.runId}.`);
  }
  // Listed by title, not by commit: a merge landing now starts the run at main's newer head (#1616).
  const seen = new Set(list('').map((item) => item.id));
  run('gh', ['workflow', 'run', RELEASE_WORKFLOW, '--repo', RELEASE_REPOSITORY, '--ref', 'main',
    '-f', `expected_sha=${sha}`, '-f', `version=${version}`]);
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

export function resumeRelease({ run, runId, checkoutSha, checkoutVersion, onNpm = packagesOnNpm }) {
  const workflow = readReleaseWorkflow(run);
  const details = JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/runs/${runId}`]));
  const identity = validateReleaseRun(details, workflow.id);
  const tagged = releaseTagCommit(run, identity.version);
  if (tagged && tagged !== identity.sha) throw new Error(`The tag v${identity.version} names ${tagged.slice(0, 8)}, not this release's ${identity.sha.slice(0, 8)}; there is nothing to resume.`);
  const main = tagged ? null : run('gh', ['api', `repos/${RELEASE_REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha']);
  if (main === identity.sha) {
    if (checkoutSha !== identity.sha || checkoutVersion !== identity.version) throw new Error('The checkout must match the selected release SHA and version to resume.');
  } else {
    // Once npm holds part of the version (#1619) or the tag is set (#1600), the release belongs to this commit and the
    // run finishes it from there, so main may have moved on as long as it still holds the release.
    const published = () => api(run, `actions/runs/${identity.runId}/jobs?filter=all&per_page=100`).jobs?.some(jobStartedWriting) && onNpm(identity.version).length > 0;
    if (!tagged && !published()) {
      throw new Error('Official main moved away from the selected release before any of it reached npm, so it cannot be resumed. Run git pull --ff-only and npm run release: it continues the same version at the newest main commit.');
    }
    const status = run('gh', ['api', `repos/${RELEASE_REPOSITORY}/compare/${identity.sha}...main`, '--jq', '.status']);
    if (!['ahead', 'identical'].includes(status)) throw new Error(`Main no longer contains ${identity.sha.slice(0, 8)} (compare status ${status}); the release cannot be resumed.`);
  }
  if (details.status === 'completed' && details.conclusion !== 'success') {
    run('gh', ['run', 'rerun', String(identity.runId), '--repo', RELEASE_REPOSITORY, '--failed']);
  }
  return identity;
}

const PR_MERGE_TIMEOUT_MS = 3 * 60 * 60_000;
export const releaseBranch = (version) => `release/${version}`;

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
  const find = () => JSON.parse(gh(['pr', 'list', ...repo, '--head', branch, '--base', 'main', '--state', 'all', '--limit', '20',
    '--json', 'number,state,headRefOid,mergeCommit'])).filter((pr) => pr.headRefOid === localSha).sort((a, b) => b.number - a.number)[0];
  let pr = find();
  if (!pr || pr.state === 'CLOSED') {
    // Never force: an unrelated commit on this branch stops the release here.
    git(['push', 'origin', `${localSha}:refs/heads/${branch}`]);
    gh(['pr', 'create', ...repo, '--base', 'main', '--head', branch, '--title', `Release ${version}`, '--body',
      `Version bump only: synchronizes every package and embedded version string to ${version}. Created by \`npm run release\`, which publishes the exact resulting main commit.`]);
    pr = find();
    if (pr?.state !== 'OPEN') throw new Error(`The release pull request for ${branch} did not appear.`);
  }
  if (pr.state === 'OPEN') {
    const merge = ['pr', 'merge', String(pr.number), ...repo, '--squash', '--subject', `Bump version to ${version} (#${pr.number})`];
    try { gh(merge); } catch {
      // Requirements are not met yet: let GitHub merge once they are.
      gh([...merge, '--auto']);
      console.log(`Release pull request #${pr.number} will merge when its requirements pass.`);
    }
  }
  const deadline = now() + timeoutMs;
  for (pr = find(); pr?.state !== 'MERGED'; pr = find()) {
    if (pr?.state !== 'OPEN') throw new Error(`Release pull request for ${branch} was closed without merging.`);
    if (now() >= deadline) throw new Error(`Release pull request #${pr.number} has not merged. Merge it, then rerun npm run release to continue.`);
    await wait(15_000);
  }
  const merged = pr.mergeCommit?.oid;
  if (!SHA.test(merged ?? '')) throw new Error(`Release pull request #${pr.number} has no merge commit.`);
  git(['fetch', 'origin', 'main']);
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
  const jobs = identity.runId ? api(run, `actions/runs/${identity.runId}/jobs?filter=all&per_page=100`).jobs ?? [] : [];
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

/** Cancels a release run; one that already finished counts as cancelled. Throws when it is still running. */
export function cancelRun(run, runId) {
  try {
    run('gh', ['run', 'cancel', String(runId), '--repo', RELEASE_REPOSITORY]);
  } catch (error) {
    if (api(run, `actions/runs/${runId}`).status !== 'completed') {
      throw new Error(`Could not cancel release run ${runId}, so no run was started for the new main commit: ${error.message}`, { cause: error });
    }
  }
}

/** Counts the times one release follows main against followBudget, from its first dispatch to the end of the watch. */
export function followMoves({ version, budget, timeoutMs = WATCH_TIMEOUT_MS }) {
  let limit;
  let moves = 0;
  const check = () => {
    limit ??= budget();
    if (moves >= limit.moves) {
      throw new Error(`Release ${version} stopped: main moved ${moves + 1} times during it, more than the ${limit.moves} moves that fit in `
        + `${Math.round(timeoutMs / 60_000)} minutes of ${limit.checkMinutes}-minute check runs. Nothing was published. When merges into main have paused, `
        + `run git pull --ff-only and npm run release again: it continues version ${version} at the newest main commit.`);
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
export async function startReleaseRun({ run, identity, sha = identity.sha, spendMove, retryFailures = true, readMainFirst = false, onNpm = packagesOnNpm, wait = setTimeout,
  now = () => Date.now(), deadline = now() + WATCH_TIMEOUT_MS, pollMs = WATCH_POLL_MS, log = console.log }) {
  const gaveUp = (target, error) => new Error(`${identity.runId ? 'The old release run was cancelled, but no' : 'No'} run could be started for `
    + `${target.slice(0, 8)} (${error.message}). Run git pull --ff-only and npm run release again: it continues version ${identity.version} at the newest main commit.`, { cause: error });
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
    if (identity.runId && facts.main === identity.sha) {
      throw stopped(`main went back to ${identity.sha.slice(0, 8)}, whose run ${identity.runId} was cancelled. Run git pull --ff-only and npm run release again.`);
    }
    if (decision.action === 'stay' && facts.writing) {
      throw stopped(`run ${identity.runId} had started publishing ${identity.sha.slice(0, 8)} before it was cancelled, so no run is started for ${facts.main.slice(0, 8)}. `
        + `Finish it with npm run release -- --resume ${identity.runId}.`);
    }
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
      return await dispatchRelease({ run, sha: target, version: identity.version, wait });
    } catch (error) {
      if (error instanceof MainMovedError) {
        left.add(target);
        if (now() >= deadline) throw gaveUp(target, error);
      } else {
        const existing = /already has release run (\d+)/.exec(error.message);
        // After a move the run for main's head is this release's own, even when the first dispatch takes no retries.
        if (existing && (retryFailures || target !== sha)) return validateReleaseRun(api(run, `actions/runs/${existing[1]}`), readReleaseWorkflow(run).id);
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
 * Waits for the release run to finish. When main moves on while it runs, it follows main within
 * followDecision's rules: cancels the old run, starts one for the new commit (which waits for that
 * commit's verify.yml run) and calls onFollow with the new identity. Returns the identity released.
 */
export async function watchRelease({ run, identity, onFollow = () => {}, log = console.log, wait = setTimeout, now = () => Date.now(),
  pollMs = WATCH_POLL_MS, timeoutMs = WATCH_TIMEOUT_MS, budget = () => followBudget({ run, windowMs: timeoutMs }),
  moves = followMoves({ version: identity.version, budget, timeoutMs }), onNpm = packagesOnNpm }) {
  const resume = (current) => `Resume the same tested artifacts with npm run release -- --resume ${current.runId}. https://github.com/${RELEASE_REPOSITORY}/actions/runs/${current.runId}`;
  const deadline = now() + timeoutMs;
  let current = identity;
  let lastStatus;
  let lastReason;
  let unanswered = 0;
  for (;;) {
    let details;
    let facts;
    try {
      details = api(run, `actions/runs/${current.runId}`);
      if (!(details.status === 'completed' && details.conclusion === 'success')) facts = readMainFacts({ run, identity: current, onNpm });
      unanswered = 0;
    } catch (error) {
      // GitHub or the network may fail for a moment; keep watching until the deadline.
      if (isLoginError(error.message)) throw new Error(`Release ${current.version} stopped: GitHub refused the login (${error.message}). Run gh auth login, then: ${resume(current)}`, { cause: error });
      if (now() >= deadline) throw new Error(`Release ${current.version} stopped: GitHub did not answer (${error.message}). ${resume(current)}`, { cause: error });
      if (++unanswered === 1) log(`GitHub did not answer (${error.message}); trying again.`);
      await wait(pollMs);
      continue;
    }
    if (!facts) {
      confirmRelease(run, current, details);
      return current;
    }
    const decision = followDecision(facts);
    if (decision.action === 'refuse') throw new Error(`Release ${current.version} stopped: ${decision.reason}`);
    if (decision.action === 'stay' && decision.reason && decision.reason !== lastReason) log(`Main moved on during the release: ${decision.reason}.`);
    lastReason = decision.reason;
    if (decision.action === 'follow') {
      moves.check();
      try {
        cancelRun(run, current.runId);
      } catch (error) {
        // Nothing changed yet: look again, and decide afresh, until the deadline.
        if (isLoginError(error.message) || now() >= deadline) throw new Error(`Release ${current.version} stopped: ${error.message}. ${resume(current)}`, { cause: error });
        log(`${error.message}; trying again.`);
        await wait(pollMs);
        continue;
      }
      moves.spend();
      // Main is read once more after the cancel, so a run that wrote just before it is resumed, never replaced.
      const next = await startReleaseRun({ run, identity: current, sha: facts.main, spendMove: moves.spend, readMainFirst: true, onNpm, wait, now, deadline, pollMs, log });
      log(`\nMain moved on during the release: ${decision.reason}. So the release follows it: run ${current.runId} was cancelled `
        + `and run ${next.runId} releases ${next.sha.slice(0, 8)} once that commit's checks pass (move ${moves.moves} of at most ${moves.limit}).`
        + `\nRelease run: https://github.com/${RELEASE_REPOSITORY}/actions/runs/${next.runId}`);
      current = next;
      await onFollow(current);
      continue;
    }
    if (details.status === 'completed') throw new Error(`Release ${current.version} failed (${details.conclusion}). ${resume(current)}`);
    if (details.status !== lastStatus) log(`Release run ${current.runId}: ${details.status}.`);
    lastStatus = details.status;
    if (now() >= deadline) throw new Error(`Release ${current.version} stopped waiting after ${Math.round(timeoutMs / 60_000)} minutes. ${resume(current)}`);
    await wait(pollMs);
  }
}
