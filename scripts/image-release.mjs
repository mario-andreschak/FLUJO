import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isTransientGitHubError, reasonOf, USUALLY_PASSES } from './github-run-watch.mjs';
import { readPublishedIntegrity, releaseTagCommit, runReleaseCommand } from './npm-release.mjs';
import { REGISTRY_STUMBLES } from './release-failure.mjs';
import { PUBLIC_PACKAGES } from './release-packages.mjs';

export const IMAGE = 'ghcr.io/mario-andreschak/flujo';
export const IMAGE_EVIDENCE = 'image-evidence.json';
export const IMAGE_SBOM = 'image.sbom.cdx.json';
const SNAPSHOT_DEFAULT_LIMITS = JSON.parse(readFileSync(new URL('../src/shared/snapshotTransfer.json', import.meta.url), 'utf8')).snapshotLimits;
const REPOSITORY = 'mario-andreschak/FLUJO';
const WORKFLOW = `${REPOSITORY}/.github/workflows/publish-image.yml`;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const NPM_WORKFLOW = `${REPOSITORY}/.github/workflows/publish-npm.yml`;
const NPM_REGISTRY = 'https://registry.npmjs.org';
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const SLSA = 'https://slsa.dev/provenance/v1';
/** The command's own report is shown as it comes; its error output is kept, so that a retry can tell what went wrong. */
const SHOW_OUTPUT = Object.freeze({ stdio: ['ignore', 'inherit', 'pipe'] });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
/** The image is built and signed on the release tag, so merges into main after the tag cannot move it (#1600). */
export const releaseRef = (version) => `refs/tags/v${version}`;

export function assertImageContext(env, sha, version) {
  if (!SHA.test(sha) || !VERSION.test(version) || env.GITHUB_REPOSITORY !== REPOSITORY
      || env.GITHUB_REF !== releaseRef(version) || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
      || env.GITHUB_WORKFLOW_REF !== `${WORKFLOW}@${releaseRef(version)}` || env.GITHUB_WORKFLOW_SHA !== sha
      || (env.RELEASE_SHA && env.RELEASE_SHA !== sha) || (env.RELEASE_VERSION && env.RELEASE_VERSION !== version)) {
    throw new Error(`Image publication requires the official workflow run on the release tag v${version} and its exact source/version.`);
  }
}

/** Checked before every registry write: the release tag still names this commit, and main still contains it. */
export function assertReleaseTag(run, sha, version) {
  if (releaseTagCommit(run, version) !== sha) throw new Error(`The release tag v${version} does not name ${sha}; publication refused.`);
  const status = run('gh', ['api', `repos/${REPOSITORY}/compare/${sha}...main`, '--jq', '.status']);
  if (!['ahead', 'identical'].includes(status)) throw new Error(`Main no longer contains ${sha} (compare status ${status}); publication refused.`);
}

const integrityOf = (file) => `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;

/**
 * The npm packages of this version are out, and they are the bytes the official npm release run tested
 * and signed at exactly this commit. Only then may the image claim the same release.
 */
export function assertNpmRelease({ run, sha, version, directory }) {
  for (const name of PUBLIC_PACKAGES) {
    const integrity = readPublishedIntegrity(run, name, version);
    if (!integrity) throw new Error(`${name}@${version} is not on npm; the image follows the npm release.`);
    const packed = JSON.parse(run('npm', ['pack', `${name}@${version}`, '--json', '--ignore-scripts', '--pack-destination', directory,
      '--registry', NPM_REGISTRY], { timeout: 10 * 60_000 }));
    const filename = packed?.[0]?.filename;
    if (packed?.length !== 1 || typeof filename !== 'string' || path.basename(filename) !== filename) throw new Error(`npm did not download one ${name}@${version} tarball.`);
    const file = path.join(directory, filename);
    if (integrityOf(file) !== integrity) throw new Error(`Downloaded ${name}@${version} differs from the registry integrity.`);
    run('gh', ['attestation', 'verify', file, '--repo', REPOSITORY, '--predicate-type', SLSA,
      '--cert-identity', `https://github.com/${NPM_WORKFLOW}@refs/heads/main`, '--cert-oidc-issuer', OIDC_ISSUER,
      '--source-digest', sha, '--source-ref', 'refs/heads/main', '--signer-digest', sha, '--deny-self-hosted-runners'], SHOW_OUTPUT);
  }
}

/** `latest` follows npm: an older version published late never takes it from a newer one. */
export const npmLatest = (run) => JSON.parse(run('npm', ['view', 'flujo-ai', 'dist-tags.latest', '--json', '--registry', NPM_REGISTRY,
  '--prefer-online', '--prefer-offline=false', '--offline=false'], { timeout: 30_000 }));

function requiredImageLabels(sha, version) {
  return { 'io.flujo.application.version': version, 'org.opencontainers.image.version': version,
    'org.opencontainers.image.revision': sha, 'org.opencontainers.image.source': `https://github.com/${REPOSITORY}`,
    'io.flujo.snapshot.format': '2', 'io.flujo.workspace.layout': '2', 'io.flujo.worker.protocol': '1',
    'io.flujo.worker.snapshot-source': '1', 'io.flujo.worker.snapshot-envelope-read-versions': '1,2',
    'io.flujo.worker.snapshot-default-limits': JSON.stringify(SNAPSHOT_DEFAULT_LIMITS) };
}

function assertImageLabels(actual, sha, version, subject) {
  for (const [key, value] of Object.entries(requiredImageLabels(sha, version))) {
    if (actual?.[key] !== value) throw new Error(`${subject} has an incorrect ${key} label.`);
  }
}

export function inspectTestedImage(run, imageId, sha, version) {
  if (!DIGEST.test(imageId) || !SHA.test(sha) || !VERSION.test(version)) throw new Error('Invalid tested image/source identity.');
  const images = JSON.parse(run('docker', ['image', 'inspect', imageId]));
  const image = images[0];
  if (images.length !== 1 || image?.Id !== imageId || image.Os !== 'linux' || image.Architecture !== 'amd64' || image.Config?.User !== 'node') {
    throw new Error('Tested image must be a single Linux/amd64 image running as node.');
  }
  if (image.Config.Env?.some(value => /^(?:FLUJO_SNAPSHOT_MAX_FILE_BYTES|FLUJO_SNAPSHOT_MAX_BYTES)(?:=|$)/.test(value))) throw new Error('Image has unqualified snapshot limit overrides.');
  const labels = requiredImageLabels(sha, version);
  assertImageLabels(image.Config.Labels, sha, version, 'Tested image');
  return { imageId, platform: 'linux/amd64', user: 'node', labels };
}

export function remoteImageConfig(run, reference) {
  let manifest;
  try { manifest = JSON.parse(run('docker', ['manifest', 'inspect', reference])); }
  catch (error) {
    // Authentication, transport and malformed metadata cannot mean absent.
    if (/^(?:Error response from daemon: )?(?:manifest unknown(?:: manifest unknown)?|no such manifest: \S+)\s*$/i.test(String(error.stderr))) return null;
    throw error;
  }
  if (manifest.schemaVersion !== 2 || !DIGEST.test(manifest.config?.digest)) {
    throw new Error('Registry image is not the expected single-platform manifest.');
  }
  return manifest.config.digest;
}

const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
// GitHub's and npm's own "missing" or "who are you" answers do not change by asking again.
const SETTLED_ANSWER = /HTTP 40[14]|\bE40[14]\b|Bad credentials/;
// GitHub's settled answer that nobody signed these bytes; anything else may be a moment of trouble.
const NO_ATTESTATION = /HTTP 404: Not Found \(https:\/\/api\.github\.com\/repos\/mario-andreschak\/FLUJO\/attestations\/sha256:|no attestations? (?:were )?found/i;
const errorText = (error) => `${error.stderr ?? ''} ${error.stdout ?? ''} ${error.code ?? ''} ${error.message}`;

/** true when GitHub says nobody signed this digest, false when it is signed; anything else throws. */
function isUnsigned(run, digest, sha, version) {
  try {
    verifySignature(run, `oci://${IMAGE}@${digest}`, sha, version, SLSA);
    return false;
  } catch (error) {
    if (NO_ATTESTATION.test(errorText(error))) return true;
    throw new Error(`The signature of ${IMAGE}@${digest} could not be checked (${error.message}). Run this again once GitHub answers.`, { cause: error });
  }
}

/** An unsigned candidate under a published version alias is not a half-finished attempt; it needs a look. */
function assertNoVersionAlias(run, version) {
  if (remoteImageConfig(run, `${IMAGE}:${version}`)) {
    throw new Error(`The revision image is already published as ${IMAGE}:${version} without a signature; publication refused.`);
  }
}

/**
 * Resume the original revision image rather than rebuilding different bytes. An unsigned one is
 * what an earlier attempt left when it failed after its push: it is built and tested afresh instead,
 * because unsigned bytes never gain provenance by reuse.
 */
export function selectImageCandidate({ run, sha, version }) {
  if (!SHA.test(sha) || !VERSION.test(version)) throw new Error('Invalid image candidate identity.');
  const reference = `${IMAGE}:sha-${sha}`;
  const expectedId = remoteImageConfig(run, reference);
  if (!expectedId) return { existing: false, imageId: '' };
  run('docker', ['pull', reference], { timeout: 15 * 60_000 });
  const imageId = run('docker', ['image', 'inspect', '--format', '{{.Id}}', reference]).trim();
  if (imageId !== expectedId) throw new Error('Revision image changed during candidate selection.');
  const repoDigests = JSON.parse(run('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', reference]));
  const digests = [...new Set(repoDigests.filter((item) => item.startsWith(`${IMAGE}@`)).map((item) => item.slice(IMAGE.length + 1)))];
  if (digests.length !== 1 || !DIGEST.test(digests[0])) throw new Error('Original revision image has no unambiguous registry digest.');
  if (!isUnsigned(run, digests[0], sha, version)) {
    inspectTestedImage(run, imageId, sha, version);
    return { existing: true, imageId };
  }
  assertNoVersionAlias(run, version);
  console.log(`${reference} was left unsigned by an earlier attempt; this run builds, tests and replaces it.`);
  return { existing: false, imageId: '', replaceUnsigned: digests[0] };
}

/**
 * A later run may have replaced an unsigned candidate this run left. Its evidence then names bytes
 * the revision tag no longer holds, and signing or publishing them would leave two images for one commit.
 */
export function assertCandidateCurrent(run, sha, imageId) {
  if (remoteImageConfig(run, `${IMAGE}:sha-${sha}`) !== imageId) {
    throw new Error(`${IMAGE}:sha-${sha} no longer holds the image this run tested: a later run replaced it. Use that run; this one signs and publishes nothing.`);
  }
}

/** The evidence the signing job is about to sign, still the image the revision tag holds. */
export function validateCurrentCandidate(input) {
  const evidence = validateImageEvidence(input);
  assertCandidateCurrent(input.run, input.sha, evidence.imageId);
  return evidence;
}

function pushDigest(run, imageId, reference) {
  run('docker', ['tag', imageId, reference]);
  const output = run('docker', ['push', reference], { timeout: 15 * 60_000 });
  const matches = [...output.matchAll(/\bdigest: (sha256:[a-f0-9]{64})\b/g)];
  if (matches.length !== 1) throw new Error('Registry did not confirm one published manifest digest.');
  return matches[0][1];
}

const READBACK_PAUSE_MS = 5_000;
const READBACK_PAUSE_MAX_MS = 60_000;
const READBACK_WAIT_MS = 10 * 60_000;

/** GHCR can answer "manifest unknown" for a digest it accepted a moment ago; only different bytes fail at once. */
function readPushedConfig(run, digest, wait) {
  for (let waited = 0, delay = READBACK_PAUSE_MS; ; delay = Math.min(delay * 2, READBACK_PAUSE_MAX_MS)) {
    const config = remoteImageConfig(run, `${IMAGE}@${digest}`);
    if (config || waited >= READBACK_WAIT_MS) return config;
    const step = Math.min(delay, READBACK_WAIT_MS - waited);
    console.log(`${IMAGE}@${digest} does not show in the registry yet; reading it again in ${step / 1000} s.`);
    wait(step);
    waited += step;
  }
}

function verifyRegistryBytes(run, digest, imageId, sha, version, wait) {
  const config = readPushedConfig(run, digest, wait);
  if (!config) throw new Error(`The registry still does not show ${IMAGE}@${digest} after ${READBACK_WAIT_MS / 60_000} minutes.`);
  if (config !== imageId) throw new Error('Registry manifest differs from the tested image configuration.');
  run('docker', ['pull', `${IMAGE}@${digest}`], { timeout: 15 * 60_000 });
  const downloadedId = run('docker', ['image', 'inspect', '--format', '{{.Id}}', `${IMAGE}@${digest}`]).trim();
  if (downloadedId !== imageId) throw new Error('Registry readback differs from the tested image.');
  inspectTestedImage(run, downloadedId, sha, version);
}

function assertImageSbom(sbom) {
  if (sbom?.bomFormat !== 'CycloneDX' || !['1.5', '1.6'].includes(sbom.specVersion)
      || !Array.isArray(sbom.components) || !sbom.components.some((component) => component.purl?.startsWith('pkg:deb/'))
      || !sbom.components.some((component) => component.purl?.startsWith('pkg:npm/'))) {
    throw new Error('Image inventory must include both Debian OS and installed npm components.');
  }
}

export function prepareImageEvidence({ run, directory, imageId, sha, version, sourceLock, env = {}, replaceUnsigned = '', wait = pause,
  assertReleased = () => assertReleaseTag(run, sha, version) }) {
  const image = inspectTestedImage(run, imageId, sha, version);
  const sbomPath = path.join(directory, IMAGE_SBOM);
  const sbom = JSON.parse(readFileSync(sbomPath, 'utf8'));
  assertImageSbom(sbom);
  const revision = `${IMAGE}:sha-${sha}`;
  const previousId = remoteImageConfig(run, revision);
  if (previousId && previousId !== imageId) {
    if (!DIGEST.test(replaceUnsigned)) throw new Error('Revision image already exists with different bytes; resume and retest that original image.');
    if (remoteImageConfig(run, `${IMAGE}@${replaceUnsigned}`) !== previousId) throw new Error(`${revision} no longer names the unsigned candidate this run chose; publication refused.`);
    if (!isUnsigned(run, replaceUnsigned, sha, version)) throw new Error(`${revision} was signed after this run chose it; run the image release again to reuse it.`);
    assertNoVersionAlias(run, version);
  }
  assertReleased();
  const digest = pushDigest(run, imageId, revision);
  verifyRegistryBytes(run, digest, imageId, sha, version, wait);
  sbom.metadata ??= {};
  sbom.metadata.properties = [...(sbom.metadata.properties ?? []),
    { name: 'flujo:image:config-digest', value: imageId }, { name: 'flujo:image:manifest-digest', value: digest },
    { name: 'flujo:source:revision', value: sha },
    { name: 'flujo:inventory:scope', value: 'tested container filesystem OS and installed application packages; future runtime-installed MCP packages excluded' }];
  const sbomBytes = json(sbom);
  writeFileSync(sbomPath, sbomBytes);
  const evidence = { schemaVersion: 1, repository: REPOSITORY, source: sha, version, image: IMAGE, digest, ...image,
    sourceLockSha256: hash(sourceLock), sbom: { filename: IMAGE_SBOM, sha256: hash(sbomBytes), scope: 'container OS and installed application packages; future runtime-installed MCP packages excluded' },
    workflow: { ref: env.GITHUB_WORKFLOW_REF ?? null, sha: env.GITHUB_WORKFLOW_SHA ?? null,
      runId: env.GITHUB_RUN_ID ?? null, attempt: env.GITHUB_RUN_ATTEMPT ?? null } };
  writeFileSync(path.join(directory, IMAGE_EVIDENCE), json(evidence));
  return validateImageEvidence({ directory, sha, version, sourceLock });
}

export function validateImageEvidence({ directory, sha, version, sourceLock, expectedDigest }) {
  const evidence = JSON.parse(readFileSync(path.join(directory, IMAGE_EVIDENCE), 'utf8'));
  const sbomBytes = readFileSync(path.join(directory, IMAGE_SBOM));
  assertImageSbom(JSON.parse(sbomBytes));
  if (!SHA.test(sha) || !VERSION.test(version) || evidence.schemaVersion !== 1 || evidence.repository !== REPOSITORY
      || evidence.source !== sha || evidence.version !== version || evidence.image !== IMAGE || !DIGEST.test(evidence.digest)
      || !DIGEST.test(evidence.imageId) || evidence.platform !== 'linux/amd64' || evidence.user !== 'node'
      || (expectedDigest && evidence.digest !== expectedDigest)
      || evidence.sourceLockSha256 !== hash(sourceLock) || evidence.sbom?.filename !== IMAGE_SBOM || evidence.sbom.sha256 !== hash(sbomBytes)
      || (evidence.workflow?.ref && (evidence.workflow.ref !== `${WORKFLOW}@${releaseRef(version)}` || evidence.workflow.sha !== sha))) {
    throw new Error('Image evidence differs from the requested source or tested inventory.');
  }
  assertImageLabels(evidence.labels, sha, version, 'Image evidence');
  return evidence;
}

function verifySignature(run, subject, sha, version, predicate) {
  run('gh', ['attestation', 'verify', subject, '--repo', REPOSITORY, '--predicate-type', predicate,
    // Exact SAN pins the workflow and the release tag; gh forbids combining identity selectors.
    '--cert-identity', `https://github.com/${WORKFLOW}@${releaseRef(version)}`,
    '--cert-oidc-issuer', OIDC_ISSUER, '--source-digest', sha, '--source-ref', releaseRef(version), '--signer-digest', sha,
    '--deny-self-hosted-runners'], SHOW_OUTPUT);
}

export function promoteTestedImage({ run, directory, sha, version, sourceLock, expectedDigest, assertReleased = () => assertReleaseTag(run, sha, version),
  latest = () => npmLatest(run), wait = pause }) {
  const evidence = validateImageEvidence({ directory, sha, version, sourceLock, expectedDigest });
  for (const file of [IMAGE_EVIDENCE, IMAGE_SBOM]) verifySignature(run, path.join(directory, file), sha, version, SLSA);
  const subject = `oci://${IMAGE}@${evidence.digest}`;
  verifySignature(run, subject, sha, version, SLSA);
  verifySignature(run, subject, sha, version, 'https://cyclonedx.org/bom');
  verifyRegistryBytes(run, evidence.digest, evidence.imageId, sha, version, wait);
  assertCandidateCurrent(run, sha, evidence.imageId);
  // Check all immutable aliases before making a mutable channel write.
  const aliases = [`${IMAGE}:${version}`, `${IMAGE}:sha-${sha.slice(0, 7)}`];
  for (const alias of aliases) {
    const existingId = remoteImageConfig(run, alias);
    if (existingId && existingId !== evidence.imageId) throw new Error(`Image alias ${alias} already identifies different bytes.`);
  }
  for (const alias of aliases) {
    assertReleased();
    if (pushDigest(run, evidence.imageId, alias) !== evidence.digest) throw new Error('Promoted alias manifest differs from the signed tested digest.');
  }
  const newest = latest();
  if (newest === version) {
    assertReleased();
    if (pushDigest(run, evidence.imageId, `${IMAGE}:latest`) !== evidence.digest) throw new Error('Promoted alias manifest differs from the signed tested digest.');
  } else {
    console.log(`Left ${IMAGE}:latest alone: npm's latest FLUJO is ${newest}, not ${version}.`);
  }
  return evidence;
}

// Registry trouble that passes: server errors, rate limits, timeouts, dropped connections and an upload the registry lost.
// Words that other commands also say of real failures stay here, where the text is known to be a registry's answer.
const REGISTRY_HICCUP = new RegExp([...REGISTRY_STUMBLES, '\\b5\\d\\d (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\\b', 'HTTP status: 5\\d\\d\\b',
  '\\b429\\b', 'too many requests', 'timeout', 'timed out', 'ETIMEDOUT', 'connection reset', 'ECONNRESET', 'connection refused', 'unexpected EOF', 'broken pipe'].join('|'), 'i');
const DOCKER_REGISTRY_CALLS = new Set(['manifest', 'pull', 'push']);
// A registry can need minutes to show a layer it has just taken, so the last tries wait that long.
const REGISTRY_PAUSES_MS = [15_000, 60_000, 120_000];

/**
 * Calls to GitHub, npm and the image registry are asked again a few times when they fail for a moment,
 * so a short hiccup does not fail a run that took hours. GitHub and npm reads are retried unless their
 * answer is settled; docker registry calls only for passing registry trouble. A push is safe to repeat:
 * it is content-addressed and its bytes are read back afterwards. Other writes pass straight through.
 * Each retry is logged in one line that says so, and a call given up on passing trouble names it as such, because the
 * release reads this log to tell bad luck from a real failure (release-failure.mjs).
 */
export function retryHiccups(run, { attempts = 4, wait = pause, delayMs = 5_000, log = console.log } = {}) {
  return (command, args, options) => {
    const read = (command === 'gh' && (args[0] === 'api' || (args[0] === 'attestation' && args[1] === 'verify')))
      || (command === 'npm' && ['view', 'pack'].includes(args[0]));
    const registry = command === 'docker' && DOCKER_REGISTRY_CALLS.has(args[0]);
    for (let attempt = 1; ; attempt++) {
      try {
        return run(command, args, options);
      } catch (error) {
        const text = errorText(error);
        const passing = registry ? REGISTRY_HICCUP.test(text) : isTransientGitHubError(error);
        if (!(read ? !SETTLED_ANSWER.test(text) : registry && passing)) throw error;
        if (attempt >= attempts) {
          if (passing) error.message += `\nIt failed ${attempts} times on ${USUALLY_PASSES}.`;
          throw error;
        }
        const delay = registry ? REGISTRY_PAUSES_MS[Math.min(attempt, REGISTRY_PAUSES_MS.length) - 1] : delayMs * attempt;
        log(`${command} ${args[0]} failed (${reasonOf(error)}); trying again in ${delay / 1000} s (try ${attempt + 1} of ${attempts}).`);
        wait(delay);
      }
    }
  };
}

/** The release checks every phase runs first; the npm bytes are checked where the image is chosen and where it is promoted. */
export function checkRelease({ mode, run, sha, version, temporary = () => mkdtempSync(path.join(os.tmpdir(), 'flujo-image-npm-')) }) {
  assertReleaseTag(run, sha, version);
  if (!['select', 'promote'].includes(mode)) return;
  const downloads = temporary();
  try { assertNpmRelease({ run, sha, version, directory: downloads }); } finally { rmSync(downloads, { recursive: true, force: true }); }
}

const execute = retryHiccups(runReleaseCommand);

function main() {
  const mode = process.argv[2];
  const env = process.env;
  const sha = env.GITHUB_SHA;
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  assertImageContext(env, sha, version);
  if (execute('git', ['rev-parse', 'HEAD']) !== sha) throw new Error('Image workflow checkout differs from its source.');
  if (execute('git', ['status', '--porcelain']) !== '') throw new Error('Image workflow source checkout is dirty.');
  checkRelease({ mode, run: execute, sha, version });
  if (mode === 'select') {
    const selected = selectImageCandidate({ run: execute, sha, version });
    appendFileSync(env.GITHUB_OUTPUT, `existing=${selected.existing}\nimage_id=${selected.imageId}\nreplace_unsigned=${selected.replaceUnsigned ?? ''}\n`);
    return;
  }
  const directory = env.IMAGE_EVIDENCE_DIR;
  if (!directory || !path.isAbsolute(directory)) throw new Error('An absolute image evidence directory is required.');
  if (['validate', 'promote'].includes(mode) && !DIGEST.test(env.EXPECTED_IMAGE_DIGEST ?? '')) {
    throw new Error('The original candidate job manifest digest is required.');
  }
  const input = { run: execute, directory, sha, version, sourceLock: readFileSync('package-lock.json'), env, expectedDigest: env.EXPECTED_IMAGE_DIGEST };
  const evidence = mode === 'candidate' ? prepareImageEvidence({ ...input, imageId: env.TESTED_IMAGE_ID, replaceUnsigned: env.REPLACE_UNSIGNED ?? '' })
    : mode === 'validate' ? validateCurrentCandidate(input) : mode === 'promote' ? promoteTestedImage(input) : null;
  if (!evidence) throw new Error('Expected select, candidate, validate or promote phase.');
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `digest=${evidence.digest}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) { console.error(`Image publication refused: ${error.message}`); process.exitCode = 1; }
}
