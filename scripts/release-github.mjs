import { setTimeout } from 'node:timers/promises';
import { releaseTagCommit } from './npm-release.mjs';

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

export async function dispatchRelease({ run, sha, version, wait = setTimeout }) {
  if (!SHA.test(sha) || !VERSION.test(version)) throw new Error('Invalid release version or revision.');
  const workflow = readReleaseWorkflow(run);
  const list = () => JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/workflows/${workflow.id}/runs?head_sha=${sha}&event=workflow_dispatch&branch=main&per_page=30`])).workflow_runs;
  const previous = list();
  const title = `Release FLUJO ${version} at ${sha}`;
  const pending = previous.filter((item) => item.display_title === title).sort((a, b) => b.id - a.id)[0];
  if (pending) {
    const identity = validateReleaseRun(pending, workflow.id);
    throw new Error(`This version already has release run ${identity.runId}. Use npm run release -- --resume ${identity.runId}.`);
  }
  const seen = new Set(previous.map((item) => item.id));
  run('gh', ['workflow', 'run', RELEASE_WORKFLOW, '--repo', RELEASE_REPOSITORY, '--ref', 'main',
    '-f', `expected_sha=${sha}`, '-f', `version=${version}`]);
  for (let attempt = 0; attempt < 36; attempt++) {
    const candidate = list().filter((item) => item.display_title === title && !seen.has(item.id)).sort((a, b) => b.id - a.id)[0];
    if (candidate) return validateReleaseRun(candidate, workflow.id);
    await wait(5000);
  }
  throw new Error('npm release dispatch did not appear. Inspect Actions before retrying; do not create another version.');
}

export function resumeRelease({ run, runId, checkoutSha, checkoutVersion }) {
  const workflow = readReleaseWorkflow(run);
  const details = JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/actions/runs/${runId}`]));
  const identity = validateReleaseRun(details, workflow.id);
  const tagged = releaseTagCommit(run, identity.version);
  if (tagged && tagged !== identity.sha) throw new Error(`The tag v${identity.version} names ${tagged.slice(0, 8)}, not this release's ${identity.sha.slice(0, 8)}; there is nothing to resume.`);
  if (tagged) {
    // npm is out and the rest runs from the tag, so main may have moved on as long as it still holds the release (#1600).
    const status = run('gh', ['api', `repos/${RELEASE_REPOSITORY}/compare/${identity.sha}...main`, '--jq', '.status']);
    if (!['ahead', 'identical'].includes(status)) throw new Error(`Main no longer contains ${identity.sha.slice(0, 8)} (compare status ${status}); the release cannot be resumed.`);
  } else {
    if (checkoutSha !== identity.sha || checkoutVersion !== identity.version) throw new Error('The checkout must match the selected release SHA and version to resume.');
    const main = run('gh', ['api', `repos/${RELEASE_REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha']);
    if (main !== identity.sha) throw new Error('Official main moved away from the selected release before it was tagged, so it cannot be resumed. Run git pull --ff-only and npm run release: it continues the same version at the newest main commit.');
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
  // Once this commit is tagged the npm packages are out, and the image and installer build from the tag (#1600).
  if (tagCommit === identity.sha) return { action: 'stay' };
  const moved = `main moved from ${identity.sha.slice(0, 8)} to ${main.slice(0, 8)}`;
  if (mainVersion !== identity.version) {
    return { action: 'refuse', reason: `${moved}, and main now carries version ${mainVersion} instead of ${identity.version}. That is another release; nothing more was published for ${identity.version}.` };
  }
  if (tagCommit) return { action: 'refuse', reason: `${moved}, but the tag v${identity.version} already names ${tagCommit.slice(0, 8)}, so this version is already released from another commit.` };
  if (!isAncestor) return { action: 'refuse', reason: `${moved}, and the version commit ${identity.sha.slice(0, 8)} is no longer part of main's history (main was rewritten).` };
  if (writing) return { action: 'refuse', reason: `${moved} after run ${identity.runId} started publishing, so it cannot move to the new commit. Let the run finish or fail, then decide.` };
  return { action: 'follow', reason: `${moved} with the same version ${identity.version} and no tag yet` };
}

/** What followDecision needs, read from GitHub. */
export function readMainFacts({ run, identity }) {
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
  const writing = jobs.some(jobStartedWriting);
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

/**
 * Starts the run for the commit main moved to, retrying until `deadline`. A run that appeared after
 * an attempt seemed to fail is taken over instead of starting a second one.
 */
async function startFollowRun({ run, sha, version, wait, now, deadline, pollMs, log }) {
  let told = false;
  for (;;) {
    try {
      return await dispatchRelease({ run, sha, version, wait });
    } catch (error) {
      const existing = /already has release run (\d+)/.exec(error.message);
      if (existing) return validateReleaseRun(api(run, `actions/runs/${existing[1]}`), readReleaseWorkflow(run).id);
      if (isLoginError(error.message) || now() >= deadline) {
        throw new Error(`The old release run was cancelled, but no run could be started for ${sha.slice(0, 8)} (${error.message}). `
          + `Run git pull --ff-only and npm run release again: it continues version ${version} at the newest main commit.`, { cause: error });
      }
      if (!told) log(`Could not start the release run for ${sha.slice(0, 8)} yet (${error.message}); trying again.`);
      told = true;
      await wait(pollMs);
    }
  }
}

/**
 * Waits for the release run to finish. When main moves on while it runs, it follows main within
 * followDecision's rules: cancels the old run, starts one for the new commit (which waits for that
 * commit's verify.yml run) and calls onFollow with the new identity. Returns the identity released.
 */
export async function watchRelease({ run, identity, onFollow = () => {}, log = console.log, wait = setTimeout, now = () => Date.now(),
  pollMs = WATCH_POLL_MS, timeoutMs = WATCH_TIMEOUT_MS, budget = () => followBudget({ run, windowMs: timeoutMs }) }) {
  const resume = (current) => `Resume the same tested artifacts with npm run release -- --resume ${current.runId}. https://github.com/${RELEASE_REPOSITORY}/actions/runs/${current.runId}`;
  const deadline = now() + timeoutMs;
  let current = identity;
  let limit;
  let moves = 0;
  let lastStatus;
  let unanswered = 0;
  for (;;) {
    let details;
    let facts;
    try {
      details = api(run, `actions/runs/${current.runId}`);
      if (!(details.status === 'completed' && details.conclusion === 'success')) facts = readMainFacts({ run, identity: current });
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
    if (decision.action === 'follow') {
      limit ??= budget();
      if (moves >= limit.moves) {
        throw new Error(`Release ${current.version} stopped: main moved ${moves + 1} times during it, more than the ${limit.moves} moves that fit in `
          + `${Math.round(timeoutMs / 60_000)} minutes of ${limit.checkMinutes}-minute check runs. Nothing was published. When merges into main have paused, `
          + `run git pull --ff-only and npm run release again: it continues version ${current.version} at the newest main commit.`);
      }
      try {
        cancelRun(run, current.runId);
      } catch (error) {
        // Nothing changed yet: look again, and decide afresh, until the deadline.
        if (isLoginError(error.message) || now() >= deadline) throw new Error(`Release ${current.version} stopped: ${error.message}. ${resume(current)}`, { cause: error });
        log(`${error.message}; trying again.`);
        await wait(pollMs);
        continue;
      }
      const next = await startFollowRun({ run, sha: facts.main, version: current.version, wait, now, deadline, pollMs, log });
      moves += 1;
      log(`\nMain moved on during the release: ${decision.reason}. So the release follows it: run ${current.runId} was cancelled `
        + `and run ${next.runId} releases ${facts.main.slice(0, 8)} once that commit's checks pass (move ${moves} of at most ${limit.moves}).`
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
