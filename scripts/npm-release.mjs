import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { readGitHub, watchRunToSuccess } from './github-run-watch.mjs';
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
const ARTIFACT_RUN_TIMEOUT_MS = 5 * 60 * 60_000;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA = /^[a-f0-9]{40}$/;
export const runReleaseCommand = (command, args, options = {}) => {
  try {
    // npm pack inventories and CycloneDX SBOMs exceed Node's default 1 MiB.
    const output = execFileSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...options });
    return typeof output === 'string' ? output.trim() : '';
  } catch (error) {
    // Keep stdout/stderr/status for registry E404 handling; prefix the phase
    // so metadata failures such as ENOBUFS identify the affected operation.
    error.message = `Release command ${path.basename(command)} ${args[0] ?? ''} failed: ${error.message}`;
    throw error;
  }
};
const exec = runReleaseCommand;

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

export function assertCurrentMain(run, sha) {
  if (!SHA.test(sha) || run('gh', ['api', `repos/${REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha']) !== sha) {
    throw new Error('Official main moved away from this release; publication refused.');
  }
}

/** Main may move on, but only by adding commits: GitHub must find the release commit in main's history. */
export function assertMainContains(run, sha) {
  const status = SHA.test(sha) ? run('gh', ['api', `repos/${REPOSITORY}/compare/${sha}...main`, '--jq', '.status']) : 'invalid';
  if (!['ahead', 'identical'].includes(status)) {
    throw new Error(`Official main no longer contains this release (compare status ${status}): main was rewritten, so publication refused.`);
  }
}

/**
 * Until npm holds any package of this version, main must be the release commit, so a release can still move to a
 * newer main. After that the version belongs to this commit on npm for good, and stopping would only leave half a
 * release, so main need only still contain it (#1619).
 */
export const assertReleaseMain = (run, sha, { onNpm }) => (onNpm ? assertMainContains : assertCurrentMain)(run, sha);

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

export async function publishCandidate({ run, directory, sha, version, assertCurrent = (facts) => assertReleaseMain(run, sha, facts), wait = setTimeout, now = () => performance.now() }) {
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
  let onNpm = existing.some((integrity) => integrity !== null);
  // One visibility deadline for the whole step, counted from the first accepted upload.
  let deadline;
  for (const batch of batches) {
    const written = [];
    for (const [index, item] of batch) {
      if (existing[index] !== null) continue;
      assertCurrent({ onNpm });
      run('npm', ['publish', path.join(directory, item.filename), '--access', 'public', '--ignore-scripts', '--registry', REGISTRY], { stdio: 'inherit', timeout: 10 * 60_000 });
      deadline ??= now() + PUBLISHED_VISIBILITY_TIMEOUT_MS;
      onNpm = true;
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

async function dispatchAndFind({ run, workflow, ref, sha, fields = [], wait }) {
  const listArgs = ['run', 'list', '--repo', REPOSITORY, '--workflow', workflow, '--commit', sha,
    '--event', 'workflow_dispatch', '--limit', '20', '--json', 'databaseId,headSha,headBranch,event'];
  const matchingRuns = async () => (await readGitHub(() => JSON.parse(run('gh', listArgs)), { what: `listing ${workflow} runs`, wait }))
    .filter((item) => item.headSha === sha
      && item.headBranch === ref && item.event === 'workflow_dispatch' && Number.isSafeInteger(item.databaseId))
    .sort((a, b) => b.databaseId - a.databaseId);
  // A resumed finalizer must watch the original child runs rather than compile
  // another installer. Rerun a failed child's jobs before resuming this job;
  // the watch below still refuses a failed or cancelled child.
  const [existing] = await matchingRuns();
  if (existing) return existing.databaseId;
  run('gh', ['workflow', 'run', workflow, '--repo', REPOSITORY, '--ref', ref, ...fields]);
  for (let attempt = 0; attempt < 36; attempt++) {
    const [found] = await matchingRuns();
    if (found) {
      return found.databaseId;
    }
    await wait(5000);
  }
  throw new Error(`The ${workflow} dispatch did not appear for ${sha}.`);
}

export async function finalizeCandidate({ run, directory, sha, version, wait = setTimeout, now = Date.now }) {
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
    run('gh', ['api', `repos/${REPOSITORY}/git/refs`, '--method', 'POST', '-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`]);
  }
  // GITHUB_TOKEN-created tags do not trigger push workflows. Explicit manual
  // runs preserve the tag gates without another GitHub secret. Both run on the
  // tag and check it themselves, so main may move on from here (#1600).
  const [installerRun, imageRun] = await Promise.all([
    dispatchAndFind({ run, workflow: 'installer.yml', ref: tag, sha, wait }),
    dispatchAndFind({ run, workflow: 'publish-image.yml', ref: tag, sha, fields: ['-f', `expected_sha=${sha}`, '-f', `expected_version=${version}`], wait }),
  ]);
  for (const [runId, label] of [[installerRun, `Installer run ${installerRun}`], [imageRun, `Image run ${imageRun}`]]) {
    await watchRunToSuccess({ run, repository: REPOSITORY, runId, label, deadline: now() + ARTIFACT_RUN_TIMEOUT_MS, wait, now });
  }
  // The installer run creates the GitHub release. Attach the dependency list
  // (SBOM) and the signed evidence that covers it, so every release offers one
  // downloadable inventory. Replacing same-named files keeps a resumed run safe.
  run('gh', ['release', 'upload', tag, ...RELEASE_INVENTORY_ASSETS.map((file) => path.join(directory, file)),
    '--repo', REPOSITORY, '--clobber']);
}

async function main() {
  const phase = process.argv[2];
  if (!['check', 'prepare', 'verify-evidence', 'publish', 'finalize'].includes(phase)) throw new Error('Expected check, prepare, verify-evidence, publish, or finalize phase.');
  const env = process.env;
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const sha = env.RELEASE_SHA;
  assertReleaseContext({ env, run: exec, version });
  // Publishing checks main before every write itself, and the tag needs only a main that still contains the release.
  if (!['publish', 'finalize'].includes(phase)) assertCurrentMain(exec, sha);
  if (phase === 'check') return;
  const directory = env.RELEASE_ARTIFACT_DIR;
  if (!directory || !path.isAbsolute(directory)) throw new Error('An absolute release artifact directory is required.');
  if (phase === 'prepare') {
    verifyReleaseRevision({
      run: (command) => execFileSync(command, { shell: true, encoding: 'utf8', timeout: 60_000 }).trim(),
      show: (command) => { console.log(`> ${command}`); execFileSync(command, { shell: true, stdio: 'inherit', timeout: 3 * 60 * 60_000 }); },
      consumerSmoke: ({ revision }) => {
        prepareCandidate({ run: exec, directory, sha: revision, version });
        prepareReleaseEvidence({ run: exec, directory, sha: revision, version, env });
        exec('node', ['scripts/smoke-mcp-artifacts.mjs', '--candidate-dir', directory], { stdio: 'inherit', timeout: 3 * 60 * 60_000 });
        validateReleaseEvidence({ directory, sha: revision, version, sourceLock: readFileSync('package-lock.json') });
      },
    });
    assertCurrentMain(exec, sha);
    assertVerifiedRevision((command) => execFileSync(command, { shell: true, encoding: 'utf8' }).trim(), sha);
  } else if (phase === 'verify-evidence') {
    validateCandidate({ directory, sha, version });
    validateReleaseEvidence({ directory, sha, version, sourceLock: readFileSync('package-lock.json') });
  } else if (phase === 'publish') {
    assertOidcOnly(env);
    verifyReleaseAttestations({ run: exec, directory, sha, version, sourceLock: readFileSync('package-lock.json') });
    // A fresh config and empty token environment prevent runner configuration
    // from silently substituting npm credentials if OIDC is misconfigured.
    const config = path.join(env.RUNNER_TEMP, 'flujo-npm-oidc.npmrc');
    const globalConfig = path.join(env.RUNNER_TEMP, 'flujo-npm-global.npmrc');
    writeFileSync(config, `registry=${REGISTRY}\n`);
    writeFileSync(globalConfig, '');
    env.NPM_CONFIG_USERCONFIG = config;
    env.NPM_CONFIG_GLOBALCONFIG = globalConfig;
    await publishCandidate({ run: exec, directory, sha, version });
  } else {
    verifyReleaseAttestations({ run: exec, directory, sha, version, sourceLock: readFileSync('package-lock.json') });
    await finalizeCandidate({ run: exec, directory, sha, version });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(`Release refused: ${error.message}`); process.exitCode = 1; });
}
