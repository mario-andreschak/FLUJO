import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { followRunToSuccess, GitHubLoginError, isTransientGitHubError, readGitHub, readJobLog, triesUsedUp, withoutLinkSignatures, writeGitHub } from './github-run-watch.mjs';
import { readAttemptFailure } from './release-failure.mjs';
import { releaseHold } from './release-hold.mjs';
import { assertVerifiedRevision, verifyReleaseRevision } from './release-verification.mjs';
import { PUBLIC_PACKAGES } from './release-packages.mjs';
import {
  CHECKSUM_FILE, EVIDENCE_FILE, SBOM_FILE, prepareReleaseEvidence, validateReleaseEvidence, verifyReleaseAttestations,
} from './release-evidence.mjs';

export const REPOSITORY = 'mario-andreschak/FLUJO';
export { PUBLIC_PACKAGES };
/** Signed release inventory attached to every GitHub release next to the installer. */
export const RELEASE_INVENTORY_ASSETS = Object.freeze([SBOM_FILE, EVIDENCE_FILE, CHECKSUM_FILE]);
const REGISTRY = 'https://registry.npmjs.org';
// npm can take well over fifteen minutes to show a version it has accepted
// ("Your package is being processed"), so the uploads wait for it in hours (#1624).
export const PUBLISHED_VISIBILITY_TIMEOUT_MS = 120 * 60_000;
// The app is uploaded last; it always gets this long to show, however long the MCP packages took.
export const PUBLISHED_VISIBILITY_MINIMUM_MS = 30 * 60_000;
const PUBLISHED_INTEGRITY_QUICK_MS = 15 * 60_000;
const PUBLISHED_INTEGRITY_DELAY_MS = 10_000;
const PUBLISHED_INTEGRITY_SLOW_DELAY_MS = 60_000;
// Both children share one deadline inside finalize's job limit (publish-npm.yml), leaving time for setup and the upload.
export const ARTIFACT_WATCH_MS = 300 * 60_000;
/**
 * A child run is rerun once at most, and only for a passing glitch: a real failure fails the same way again (#1823).
 * Attempts in which GitHub only had no machine free are not counted: they are rerun as long as the deadline allows.
 */
export const ARTIFACT_RERUNS = 1;
const UNSIGNED_IMAGE_REFUSAL = /signature could not be confirmed \((.*)\)\. A new run cannot reuse an unsigned image/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA = /^[a-f0-9]{40}$/;
/**
 * Runs one command. What it writes to stderr is held back until it ends: shown when it passed, and part of the error when
 * it failed. A try that a retry got past therefore never stands in the job log as if it were why the step failed.
 */
export const runReleaseCommand = (command, args, options = {}) => {
  // npm pack inventories and CycloneDX SBOMs exceed Node's default 1 MiB.
  const { error, status, signal, stdout, stderr } = spawnSync(command, args,
    { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...options });
  if (!error && status === 0) {
    if (stderr && options.stdio === undefined) process.stderr.write(stderr);
    return typeof stdout === 'string' ? stdout.trim() : '';
  }
  // Keep stdout/stderr/status for registry E404 handling; name the command
  // so metadata failures such as ENOBUFS identify the affected operation.
  const said = withoutLinkSignatures(String(stderr ?? ''));
  const failure = error ?? new Error(`Command failed: ${[command, ...args].join(' ')}`);
  failure.message = `Release command ${path.basename(command)} ${args[0] ?? ''} failed: ${failure.message}${said.trim() ? `\n${said.trim()}` : ''}`;
  throw Object.assign(failure, { status, signal, stdout, stderr: said });
};
const exec = runReleaseCommand;

/**
 * The text finalize's error starts with when GitHub refused the release tag, which the release supervisor
 * reads so it opens one issue instead of rerunning a call that cannot pass (#1683).
 */
export const TAG_REFUSED = 'GitHub refused to create the release tag';
/** The one command a person runs with their own gh login, which has the workflow scope, to create the tag. */
export const tagCommand = (version, sha) => `gh api repos/${REPOSITORY}/git/refs --method POST -f ref=refs/tags/v${version} -f sha=${sha}`;
// GitHub refuses the built-in token a tag whose workflow files differ from main's, whatever the tag's age (#1683).
const NOT_ALLOWED = /Resource not accessible by integration/i;
const notAllowed = (error) => !isTransientGitHubError(error) && NOT_ALLOWED.test(`${error?.message ?? ''}\n${error?.stderr?.toString() ?? ''}`);
/** A dispatched run can take this long to show in GitHub's run list. */
const DISPATCH_SHOWS_MS = 3 * 60_000;

/**
 * The image or installer run of a tag that finalize and the release supervisor both follow: the first one
 * started that nobody cancelled, so a late second dispatch never hides it, else the newest (#1683).
 */
export function childRunToFollow(runs) {
  const byAge = [...runs].sort((a, b) => a.id - b.id);
  return byAge.find((item) => item.conclusion !== 'cancelled') ?? byAge.at(-1) ?? null;
}

/** Whether a failed attempt of a release run stopped because GitHub refused its tag. */
export function tagWasRefused({ run, runId, attempt }) {
  const { jobs } = JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`]));
  return jobs.filter((job) => job.name === 'finalize' && job.conclusion === 'failure').some((job) =>
    JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/check-runs/${job.id}/annotations?per_page=100`])).some(({ message }) => message?.includes(TAG_REFUSED)));
}

export function assertReleaseContext({ env, run, version }) {
  if (env.GITHUB_REPOSITORY !== REPOSITORY || env.GITHUB_REF !== 'refs/heads/main'
      || env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
    throw new Error('npm releases require a manual run on the official main branch.');
  }
  if (!SHA.test(env.RELEASE_SHA ?? '') || env.GITHUB_SHA !== env.RELEASE_SHA
      || run('git', ['rev-parse', 'HEAD']) !== env.RELEASE_SHA) {
    throw new Error('Release checkout and workflow must match the requested exact SHA.');
  }
  if (!VERSION.test(env.RELEASE_VERSION ?? '') || version !== env.RELEASE_VERSION) {
    throw new Error('Release package version does not match the requested version.');
  }
}

/**
 * Main may move on, but only by adding commits: GitHub must find the release commit in main's history.
 * Every phase checks only this, so a release finishes the commit it started with while others merge (#1660).
 */
export function assertMainContains(run, sha) {
  const status = SHA.test(sha) ? run('gh', ['api', `repos/${REPOSITORY}/compare/${sha}...main`, '--jq', '.status']) : 'invalid';
  if (!['ahead', 'identical'].includes(status)) {
    throw new Error(`Official main no longer contains this release (compare status ${status}): main was rewritten, so publication refused.`);
  }
}

/** The commit the release tag names on GitHub (an annotated tag is followed), or null when there is no tag. */
export function releaseTagCommit(run, version) {
  let object;
  try {
    object = JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/git/ref/tags/v${version}`])).object;
  } catch (error) {
    // Only GitHub's own answer counts as "no tag"; the command line may carry 404 inside a version.
    if (/HTTP 404/.test(`${error.stderr ?? ''} ${error.message}`)) return null;
    throw error;
  }
  if (object?.type === 'tag') object = JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/git/tags/${object.sha}`])).object;
  if (object?.type !== 'commit' || !SHA.test(object.sha ?? '')) throw new Error(`Release tag v${version} does not name a commit.`);
  return object.sha;
}

export function readPublishedIntegrity(run, name, version) {
  try {
    // Revalidate even a fresh pre-publication packument. Explicitly disable
    // offline preferences, which npm prioritizes above prefer-online.
    const integrity = JSON.parse(run('npm', ['view', `${name}@${version}`, 'dist.integrity', '--json', '--registry', REGISTRY,
      '--prefer-online', '--prefer-offline=false', '--offline=false', '--fetch-retries=0', '--fetch-timeout=10000'], { timeout: 15_000 }));
    if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)) throw new Error(`Invalid registry integrity for ${name}@${version}.`);
    return integrity;
  } catch (error) {
    // Authentication, connectivity and malformed metadata must never look like
    // an unpublished version. npm --json reports E404 through stdout.
    let code;
    try { code = JSON.parse(String(error.stdout)).error?.code; } catch { /* no structured npm error */ }
    if (code === 'E404' || /^npm (?:error|ERR!) code E404\s*$/m.test(String(error.stderr))) return null;
    throw error;
  }
}

/** npm moves "latest" to whatever is published last, so a version older than npm's latest goes out under this tag instead. */
export const OLDER_DIST_TAG = 'previous';
const isOlder = (version, than) => {
  const [a, b] = [version, than].map((item) => item.split('.').map(Number));
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) < 0;
};

/** The version npm's latest tag names for `name`, or null for a package npm does not hold yet. */
export function readLatestVersion(run, name) {
  try {
    const latest = JSON.parse(run('npm', ['view', name, 'dist-tags.latest', '--json', '--registry', REGISTRY,
      '--prefer-online', '--prefer-offline=false', '--offline=false', '--fetch-retries=0', '--fetch-timeout=10000'], { timeout: 15_000 }));
    if (!VERSION.test(latest ?? '')) throw new Error(`Invalid latest version for ${name}.`);
    return latest;
  } catch (error) {
    let code;
    try { code = JSON.parse(String(error.stdout)).error?.code; } catch { /* no structured npm error */ }
    if (code === 'E404' || /^npm (?:error|ERR!) code E404\s*$/m.test(String(error.stderr))) return null;
    throw error;
  }
}

const integrityOf = (file) => `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;

export function validateCandidate({ directory, sha, version }) {
  const manifest = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (!SHA.test(sha) || !VERSION.test(version) || manifest.schemaVersion !== 1
      || manifest.revision !== sha || manifest.version !== version
      || !Array.isArray(manifest.packages) || manifest.packages.length !== PUBLIC_PACKAGES.length) {
    throw new Error('Tested release artifact does not match the requested revision and version.');
  }
  const filenames = new Set();
  for (const [index, item] of manifest.packages.entries()) {
    if (item.name !== PUBLIC_PACKAGES[index] || typeof item.filename !== 'string'
        || !/^[A-Za-z0-9._-]+\.tgz$/.test(item.filename) || filenames.has(item.filename)
        || integrityOf(path.join(directory, item.filename)) !== item.integrity) {
      throw new Error('Tested release tarball names or integrity do not match the artifact manifest.');
    }
    filenames.add(item.filename);
  }
  return manifest;
}

export function prepareCandidate({ run, directory, sha, version }) {
  mkdirSync(directory, { recursive: true });
  const packages = PUBLIC_PACKAGES.map((name) => {
    const args = ['pack', '--json', '--ignore-scripts', '--pack-destination', directory];
    if (name !== 'flujo-ai') args.push('--workspace', name);
    const packed = JSON.parse(run('npm', args));
    if (!Array.isArray(packed) || packed.length !== 1 || packed[0].name !== name || packed[0].version !== version) {
      throw new Error(`Packed package identity does not match ${name}@${version}.`);
    }
    const { filename, integrity } = packed[0];
    return { name, filename, integrity };
  });
  writeFileSync(path.join(directory, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, revision: sha, version, packages }, null, 2)}\n`);
  return validateCandidate({ directory, sha, version });
}

async function confirmPublishedIntegrity({ run, item, version, wait, now, halt, deadline }) {
  const started = now();
  for (;;) {
    // Another package of the same batch already failed; that error is reported.
    if (halt?.stopped) return;
    const integrity = readPublishedIntegrity(run, item.name, version);
    if (integrity === item.integrity) return;
    if (integrity !== null) throw new Error(`Published ${item.name}@${version} did not confirm the tested tarball integrity.`);
    // Only an explicit missing-version response can be propagation delay.
    // Different bytes, authentication, transport and metadata errors stop now.
    const remaining = deadline - now();
    if (!(remaining > 0)) break;
    const delay = now() - started < PUBLISHED_INTEGRITY_QUICK_MS ? PUBLISHED_INTEGRITY_DELAY_MS : PUBLISHED_INTEGRITY_SLOW_DELAY_MS;
    await wait(Math.min(delay, remaining));
  }
  throw new Error(`npm accepted ${item.name}@${version} but still does not show it after ${Math.round((now() - started) / 60_000)} minutes. Resume the original release run's failed jobs.`);
}

// Confirm one batch concurrently, so registry propagation is paid once per batch
// instead of once per package. The first failure in manifest order is reported.
async function confirmPublishedBatch({ run, items, version, wait, now, deadline }) {
  const halt = { stopped: false };
  const outcomes = await Promise.allSettled(items.map((item) => confirmPublishedIntegrity({ run, item, version, wait, now, halt, deadline })
    .catch((error) => { halt.stopped = true; throw error; })));
  const failure = outcomes.find(({ status }) => status === 'rejected');
  if (failure) throw failure.reason;
}

export async function publishCandidate({ run, directory, sha, version, assertCurrent = () => assertMainContains(run, sha), wait = setTimeout, now = () => performance.now() }) {
  const manifest = validateCandidate({ directory, sha, version });
  // Check every existing version before making any new immutable publication.
  const existing = manifest.packages.map((item) => {
    const integrity = readPublishedIntegrity(run, item.name, version);
    if (integrity !== null && integrity !== item.integrity) throw new Error(`Existing ${item.name}@${version} has different bytes; refusing to skip or overwrite it. Resume the original release run's failed jobs.`);
    return integrity;
  });
  // flujo-ai pins the exact MCP package versions, so it is written only after all
  // four MCP packages are confirmed. The MCP packages do not depend on each other:
  // write them back to back and wait for their registry propagation together.
  const entries = [...manifest.packages.entries()];
  const batches = [entries.filter(([, item]) => item.name !== 'flujo-ai'), entries.filter(([, item]) => item.name === 'flujo-ai')];
  // One visibility deadline for the whole step, counted from the first accepted upload.
  let deadline;
  for (const batch of batches) {
    const written = [];
    for (const [index, item] of batch) {
      if (existing[index] !== null) continue;
      assertCurrent();
      const latest = readLatestVersion(run, item.name);
      const tag = latest && isOlder(version, latest) ? ['--tag', OLDER_DIST_TAG] : [];
      run('npm', ['publish', path.join(directory, item.filename), '--access', 'public', '--ignore-scripts', ...tag, '--registry', REGISTRY], { stdio: 'inherit', timeout: 10 * 60_000 });
      deadline ??= now() + PUBLISHED_VISIBILITY_TIMEOUT_MS;
      written.push(item);
    }
    if (written.length === 0) continue;
    await confirmPublishedBatch({ run, items: written, version, wait, now, deadline: Math.max(deadline, now() + PUBLISHED_VISIBILITY_MINIMUM_MS) });
  }
  return manifest.packages.map((item, index) => ({ name: item.name, published: existing[index] === null }));
}

export function assertOidcOnly(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted'
      || env.GITHUB_WORKFLOW_REF !== `${REPOSITORY}/.github/workflows/publish-npm.yml@refs/heads/main`
      || !env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new Error('Publishing requires the configured GitHub-hosted OIDC workflow.');
  }
  if (env.NODE_AUTH_TOKEN || env.NPM_TOKEN) throw new Error('npm write-token fallback is not allowed for this workflow.');
}

async function dispatchAndFind({ run, workflow, ref, sha, fields = [], wait, now }) {
  const listArgs = ['run', 'list', '--repo', REPOSITORY, '--workflow', workflow, '--commit', sha,
    '--event', 'workflow_dispatch', '--limit', '20', '--json', 'databaseId,headSha,headBranch,event,status,conclusion'];
  const matchingRuns = async () => (await readGitHub(() => JSON.parse(run('gh', listArgs)), { what: `listing ${workflow} runs`, wait }))
    .filter((item) => item.headSha === sha
      && item.headBranch === ref && item.event === 'workflow_dispatch' && Number.isSafeInteger(item.databaseId));
  const toFollow = async () => childRunToFollow((await matchingRuns()).map((item) => ({ id: item.databaseId, conclusion: item.conclusion })))?.id ?? null;
  // A resumed finalizer follows and reruns the original child runs rather than compiling another installer.
  const existing = await toFollow();
  if (existing !== null) return existing;
  const hold = await releaseHold({ repo: REPOSITORY, run, wait, now });
  if (hold.held) throw new Error(`The ${workflow} run for ${ref} was not started: ${hold.reason}`);
  // A dispatch GitHub took but whose answer was lost shows up late, so it is waited for as long as a
  // dispatch that answered; starting another would build a second installer over the first (#1683).
  const shows = async () => {
    for (const stopAt = now() + DISPATCH_SHOWS_MS; ;) {
      const found = await toFollow();
      if (found !== null) return found;
      if (now() >= stopAt) return null;
      await wait(5000);
    }
  };
  // Only a dispatch that may have gone through is waited for; one GitHub refused outright is not.
  await writeGitHub(() => run('gh', ['workflow', 'run', workflow, '--repo', REPOSITORY, '--ref', ref, ...fields]),
    { what: `starting ${workflow} on ${ref}`, done: async (error) => (isTransientGitHubError(error) ? (await shows()) !== null : (await toFollow()) !== null), wait, now });
  const found = await shows();
  if (found === null) throw new Error(`The ${workflow} dispatch did not appear for ${sha}.`);
  return found;
}

/**
 * Creates the tag once with the release tag app's token when there is one, else with the built-in token.
 * A refusal is not retried: the same call fails the same way, so it ends with the one step a person runs.
 */
async function createTag({ run, tag, sha, version, tagToken, tagAppSetUp, wait, now, log }) {
  const args = ['api', `repos/${REPOSITORY}/git/refs`, '--method', 'POST', '-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`];
  const done = () => releaseTagCommit(run, version) === sha;
  const attempt = (token) => writeGitHub(() => (token ? run('gh', args, { env: { ...process.env, GH_TOKEN: token } }) : run('gh', args)),
    { what: `creating the tag ${tag}`, done, wait, now });
  try {
    if (tagToken) {
      try {
        await attempt(tagToken);
        return;
      } catch (error) {
        if (!(error instanceof GitHubLoginError) && !notAllowed(error)) throw error;
        log(`::warning::The release tag app's token could not create ${tag} (${error.message.slice(0, 200)}); trying the built-in token.`);
      }
    }
    await attempt(null);
  } catch (error) {
    if (!notAllowed(error)) throw error;
    const message = `${TAG_REFUSED} ${tag} at ${sha}. GitHub lets the built-in token create a tag only while the tag's workflow files match main's, and main's changed during the release${tagToken ? '; the release tag app was refused too' : tagAppSetUp ? "; the release tag app is set up, but its token could not be made (see the step before this one)" : ', and no release tag app is set up (docs/npm-release.md)'}. Run this once with a login that has the workflow scope, and the release supervisor finishes ${version} by itself: ${tagCommand(version, sha)}`;
    log(`::error::${message}`);
    throw new Error(message, { cause: error });
  }
}

async function refusedUnsignedImage({ run, runId, attempt, wait, now }) {
  const { jobs } = await readGitHub(() => JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`])),
    { what: `reading the jobs of image run ${runId}`, wait, now });
  for (const job of jobs.filter(({ conclusion }) => conclusion === 'failure')) {
    let logText;
    try {
      logText = await readJobLog({ run, repository: REPOSITORY, jobId: job.id, what: `reading the log of image job ${job.id}`, wait, now });
    } catch (error) {
      if (error instanceof GitHubLoginError) throw error;
      // A machine GitHub lost leaves no log. readAttemptFailure decides then, and says that the log could not be read.
      continue;
    }
    const cause = UNSIGNED_IMAGE_REFUSAL.exec(logText)?.[1];
    if (cause !== undefined && !isTransientGitHubError({ message: cause })) return true;
  }
  return false;
}

export async function finalizeCandidate({ run, directory, sha, version, tagToken, tagAppSetUp = Boolean(tagToken), wait = setTimeout, now = Date.now, log = console.log }) {
  const manifest = validateCandidate({ directory, sha, version });
  for (const item of manifest.packages) {
    if (readPublishedIntegrity(run, item.name, version) !== item.integrity) throw new Error(`Cannot tag before ${item.name}@${version} matches the tested artifact.`);
  }
  const tag = `v${version}`;
  const tagged = releaseTagCommit(run, version);
  if (tagged && tagged !== sha) throw new Error('Release tag already identifies a different revision.');
  // npm already holds this version from this commit, so main need only still contain it to tag it (#1619);
  // a resumed run with the tag in place finishes from it (#1600).
  if (!tagged) {
    assertMainContains(run, sha);
    await createTag({ run, tag, sha, version, tagToken, tagAppSetUp, wait, now, log });
  }
  // GITHUB_TOKEN-created tags do not trigger push workflows. Explicit manual
  // runs preserve the tag gates without another GitHub secret. Both run on the
  // tag and check it themselves, so main may move on from here (#1600).
  const [installerRun, imageRun] = await Promise.all([
    dispatchAndFind({ run, workflow: 'installer.yml', ref: tag, sha, wait, now }),
    dispatchAndFind({ run, workflow: 'publish-image.yml', ref: tag, sha, fields: ['-f', `expected_sha=${sha}`, '-f', `expected_version=${version}`], wait, now }),
  ]);
  // The desktop apps wait for the release by themselves, so nothing here waits for them or fails because of them.
  const desktopApp = dispatchAndFind({ run, workflow: 'desktop-app.yml', ref: tag, sha, wait, now })
    .catch((error) => log(`::warning::The desktop apps were not started; the release supervisor starts them once ${version} is released. ${error.message}`));
  const deadline = now() + ARTIFACT_WATCH_MS;
  const whyNotRerun = (image, runId) => async (state, { lackedMachine }) => {
    const hold = await releaseHold({ repo: REPOSITORY, run, wait, now });
    if (hold.held) return hold.reason;
    if (lackedMachine) return null;
    if (image && await refusedUnsignedImage({ run, runId, attempt: state.run_attempt, wait, now })) {
      return 'it stopped on an image an earlier attempt pushed but could not sign, and a rerun would stop on it again (#1661).';
    }
    const failure = await readAttemptFailure({ run, repository: REPOSITORY, runId, attempt: state.run_attempt ?? 1, wait, now });
    if (await triesUsedUp({ run, repository: REPOSITORY, runId, attempt: state.run_attempt ?? 1, tries: ARTIFACT_RERUNS + 1, wait })) return `it was already rerun ${ARTIFACT_RERUNS === 1 ? 'once' : `${ARTIFACT_RERUNS} times`}, and it failed again: ${failure.summary}`;
    if (failure.undecided) return `why it failed could not be read, and nothing is rerun on a guess: ${failure.summary}`;
    if (!failure.glitch) return `it failed for a real reason, and a rerun would fail the same way: ${failure.summary}`;
    log(`::warning::${image ? 'Image' : 'Installer'} run ${runId} failed on a passing glitch, so it is rerun once: ${failure.summary}`);
    return null;
  };
  const outcomes = await Promise.allSettled([[installerRun, 'Installer', false], [imageRun, 'Image', true]].map(([runId, kind, image]) => followRunToSuccess({
    run, repository: REPOSITORY, runId, label: `${kind} run ${runId}`, deadline, reruns: ARTIFACT_RERUNS, whyNotRerun: whyNotRerun(image, runId), wait, now, log,
  }).catch((error) => { log(`::error::${error.message}`); throw error; })));
  await desktopApp;
  const failures = outcomes.filter(({ status }) => status === 'rejected').map(({ reason }) => reason);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new Error(failures.map(({ message }) => message).join(' '), { cause: failures[0] });
  // The installer run creates the GitHub release. Attach the dependency list
  // (SBOM) and the signed evidence that covers it, so every release offers one
  // downloadable inventory. Replacing same-named files keeps a resumed run safe.
  await writeGitHub(() => run('gh', ['release', 'upload', tag, ...RELEASE_INVENTORY_ASSETS.map((file) => path.join(directory, file)),
    '--repo', REPOSITORY, '--clobber']), { what: `attaching the signed inventory to ${tag}`, wait, now });
}

const verifyPreparedRevision = ({ run, directory, version, env }) => verifyReleaseRevision({
  run: (command) => execFileSync(command, { shell: true, encoding: 'utf8', timeout: 60_000 }).trim(),
  show: (command) => { console.log(`> ${command}`); execFileSync(command, { shell: true, stdio: 'inherit', timeout: 3 * 60 * 60_000 }); },
  consumerSmoke: ({ revision }) => {
    prepareCandidate({ run, directory, sha: revision, version });
    prepareReleaseEvidence({ run, directory, sha: revision, version, env });
    run('node', ['scripts/smoke-mcp-artifacts.mjs', '--candidate-dir', directory], { stdio: 'inherit', timeout: 3 * 60 * 60_000 });
    validateReleaseEvidence({ directory, sha: revision, version, sourceLock: readFileSync('package-lock.json') });
  },
});
const assertPreparedRevision = (sha) => assertVerifiedRevision((command) => execFileSync(command, { shell: true, encoding: 'utf8' }).trim(), sha);

export async function runReleasePhase({ phase, env, version, run = exec, verifyRevision = verifyPreparedRevision, assertVerified = assertPreparedRevision }) {
  if (!['check', 'prepare', 'verify-evidence', 'publish', 'finalize'].includes(phase)) throw new Error('Expected check, prepare, verify-evidence, publish, or finalize phase.');
  const sha = env.RELEASE_SHA;
  assertReleaseContext({ env, run, version });
  // Publishing checks main before every write itself, and the tag needs only a main that still contains the release.
  if (!['publish', 'finalize'].includes(phase)) assertMainContains(run, sha);
  if (phase === 'check') return;
  const directory = env.RELEASE_ARTIFACT_DIR;
  if (!directory || !path.isAbsolute(directory)) throw new Error('An absolute release artifact directory is required.');
  if (phase === 'prepare') {
    verifyRevision({ run, directory, version, env });
    assertMainContains(run, sha);
    assertVerified(sha);
  } else if (phase === 'verify-evidence') {
    validateCandidate({ directory, sha, version });
    validateReleaseEvidence({ directory, sha, version, sourceLock: readFileSync('package-lock.json') });
  } else if (phase === 'publish') {
    assertOidcOnly(env);
    verifyReleaseAttestations({ run, directory, sha, version, sourceLock: readFileSync('package-lock.json') });
    // A fresh config and empty token environment prevent runner configuration
    // from silently substituting npm credentials if OIDC is misconfigured.
    const config = path.join(env.RUNNER_TEMP, 'flujo-npm-oidc.npmrc');
    const globalConfig = path.join(env.RUNNER_TEMP, 'flujo-npm-global.npmrc');
    writeFileSync(config, `registry=${REGISTRY}\n`);
    writeFileSync(globalConfig, '');
    env.NPM_CONFIG_USERCONFIG = config;
    env.NPM_CONFIG_GLOBALCONFIG = globalConfig;
    await publishCandidate({ run, directory, sha, version });
  } else {
    verifyReleaseAttestations({ run, directory, sha, version, sourceLock: readFileSync('package-lock.json') });
    await finalizeCandidate({ run, directory, sha, version, tagToken: env.RELEASE_TAG_TOKEN || undefined, tagAppSetUp: env.RELEASE_TAG_APP === 'true' });
  }
}

const main = () => runReleasePhase({ phase: process.argv[2], env: process.env, version: JSON.parse(readFileSync('package.json', 'utf8')).version });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(`Release refused: ${error.message}`); process.exitCode = 1; });
}
