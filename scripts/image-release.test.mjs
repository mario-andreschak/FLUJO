import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { IMAGE, IMAGE_EVIDENCE, IMAGE_SBOM, assertImageContext, assertNpmRelease, assertReleaseTag, checkRelease, inspectTestedImage, remoteImageConfig, retryReads,
  selectImageCandidate, prepareImageEvidence, validateImageEvidence, promoteTestedImage } from './image-release.mjs';
import { PUBLIC_PACKAGES } from './release-packages.mjs';

const sha = 'a'.repeat(40);
const imageId = `sha256:${'b'.repeat(64)}`;
const digest = `sha256:${'c'.repeat(64)}`;
const otherId = `sha256:${'d'.repeat(64)}`;
const version = '3.46.2';
const sourceLock = Buffer.from('{"synthetic":"source lock"}');
const env = { GITHUB_REPOSITORY: 'mario-andreschak/FLUJO', GITHUB_REF: `refs/tags/v${version}`, GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_WORKFLOW_REF: `mario-andreschak/FLUJO/.github/workflows/publish-image.yml@refs/tags/v${version}`, GITHUB_WORKFLOW_SHA: sha };
const labels = { 'io.flujo.application.version': version, 'org.opencontainers.image.version': version,
  'org.opencontainers.image.revision': sha, 'org.opencontainers.image.source': 'https://github.com/mario-andreschak/FLUJO',
  'io.flujo.snapshot.format': '2', 'io.flujo.workspace.layout': '2', 'io.flujo.worker.protocol': '1',
  'io.flujo.worker.snapshot-source': '1', 'io.flujo.worker.snapshot-envelope-read-versions': '1,2',
  'io.flujo.worker.snapshot-default-limits': '{"maxFileBytes":268435456,"maxUncompressedBytes":1073741824,"maxManifestBytes":8388608,"maxArchiveBytes":1082130432,"maxEncryptedBytes":1442844672,"maxMembers":65534}' };

function runner(options = {}) {
  const calls = [];
  const remote = new Map(options.remote || []);
  const run = (command, args) => {
    calls.push({ command, args });
    if (command === 'gh') {
      if (args[0] === 'api' && args[1].endsWith(`/git/ref/tags/v${version}`)) {
        if (options.tagMissing) throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
        return JSON.stringify({ object: { type: 'commit', sha: options.tagSha ?? sha } });
      }
      if (args[0] === 'api' && args[1].includes('/compare/')) return options.compare ?? 'ahead';
      assert.notEqual(args[0], 'api', `unexpected GitHub API call ${args[1]}`);
      if (options.signatureFailure) throw new Error('signature refused');
      return '';
    }
    if (command === 'npm') {
      assert.deepEqual(args.slice(0, 3), ['view', 'flujo-ai', 'dist-tags.latest']);
      return JSON.stringify(options.latest ?? version);
    }
    assert.equal(command, 'docker');
    if (args[0] === 'manifest') {
      const reference = args[2];
      if (options.manifestFailure) throw options.manifestFailure;
      const config = reference === `${IMAGE}@${digest}` ? (options.readbackId || imageId) : remote.get(reference);
      if (!config) throw Object.assign(new Error('absent'), { stderr: 'manifest unknown: manifest unknown' });
      return JSON.stringify({ schemaVersion: 2, config: { digest: config } });
    }
    if (args[0] === 'image' && args[2] === '--format') return args[3] === '{{json .RepoDigests}}'
      ? JSON.stringify(options.repoDigests || [`${IMAGE}@${digest}`]) : options.selectedId || imageId;
    if (args[0] === 'image') return JSON.stringify([{ Id: imageId, Os: 'linux', Architecture: 'amd64',
      Config: { User: 'node', Labels: labels, Env: ['SYNTHETIC_SECRET=private-image-value'] }, ...options.image }]);
    if (args[0] === 'pull' || args[0] === 'tag') return '';
    assert.equal(args[0], 'push');
    remote.set(args[1], imageId);
    return options.pushOutput || `${args[1]}: digest: ${digest} size: 1234`;
  };
  return { run, calls, remote };
}

function fixture(t, options) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'flujo-image-evidence-'));
  t.after(() => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); rmSync(directory, { recursive: true, force: true }); });
  const sbom = { bomFormat: 'CycloneDX', specVersion: '1.6', components: [
    { type: 'library', name: 'synthetic-libc', purl: 'pkg:deb/debian/synthetic-libc@1' },
    { type: 'library', name: 'synthetic-npm', purl: 'pkg:npm/synthetic-npm@1' },
  ] };
  writeFileSync(path.join(directory, IMAGE_SBOM), JSON.stringify(sbom));
  return { directory, imageId, sha, version, sourceLock, env, ...runner(options) };
}

test('image source context refuses forks, other refs, workflows, revisions and requested versions', () => {
  assertImageContext(env, sha, version);
  for (const changes of [{ GITHUB_REPOSITORY: 'other/FLUJO' }, { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_WORKFLOW_SHA: 'd'.repeat(40) }, { RELEASE_SHA: 'd'.repeat(40) }, { RELEASE_VERSION: '3.46.3' },
    { GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'mario-andreschak/FLUJO/.github/workflows/publish-image.yml@refs/heads/main' },
    { GITHUB_REF: 'refs/tags/v3.46.1', GITHUB_WORKFLOW_REF: 'mario-andreschak/FLUJO/.github/workflows/publish-image.yml@refs/tags/v3.46.1' }]) {
    assert.throws(() => assertImageContext({ ...env, ...changes }, sha, version));
  }
});

test('tested configuration requires non-root Linux/amd64 source and compatibility labels', () => {
  assert.equal(inspectTestedImage(runner().run, imageId, sha, version).imageId, imageId);
  for (const image of [{ Id: otherId }, { Os: 'windows' }, { Architecture: 'arm64' },
    { Config: { User: 'root', Labels: labels } }, { Config: { User: 'node', Labels: { ...labels, 'io.flujo.worker.protocol': '2' } } }]) {
    assert.throws(() => inspectTestedImage(runner({ image }).run, imageId, sha, version));
  }
});

test('snapshot image qualification rejects missing reader versions, changed bounds and runtime overrides', () => {
  for (const change of [
    { 'io.flujo.worker.snapshot-envelope-read-versions': undefined },
    { 'io.flujo.worker.snapshot-envelope-read-versions': '1' },
    { 'io.flujo.worker.snapshot-default-limits': '{}' },
  ]) {
    const candidate = { ...labels, ...change };
    for (const key of Object.keys(candidate)) if (candidate[key] === undefined) delete candidate[key];
    assert.throws(() => inspectTestedImage(runner({ image: { Config: { User: 'node', Labels: candidate } } }).run, imageId, sha, version));
  }
  for (const override of ['FLUJO_SNAPSHOT_MAX_FILE_BYTES=268435456', 'FLUJO_SNAPSHOT_MAX_BYTES=1073741824']) {
    assert.throws(() => inspectTestedImage(runner({ image: { Config: { User: 'node', Labels: labels, Env: [override] } } }).run, imageId, sha, version));
  }
});

test('a missing revision selects one new build; a retry pulls and validates the original image', () => {
  const missing = runner();
  assert.deepEqual(selectImageCandidate({ ...missing, sha, version }), { existing: false, imageId: '' });
  assert.equal(missing.calls.some(({ args }) => args[0] === 'pull'), false);
  const existing = runner({ remote: [[`${IMAGE}:sha-${sha}`, imageId]] });
  assert.deepEqual(selectImageCandidate({ ...existing, sha, version }), { existing: true, imageId });
  assert.equal(existing.calls.filter(({ args }) => args[0] === 'pull').length, 1);
  assert.equal(existing.calls.filter(({ command, args }) => command === 'gh' && args[0] === 'attestation').length, 1);
  assert.throws(() => selectImageCandidate({ ...runner({ remote: [[`${IMAGE}:sha-${sha}`, imageId]], selectedId: otherId }), sha, version }), /changed/);
});

test('same-version images without the snapshot-source capability cannot acquire the new profile by configuration', () => {
  for (const marker of [undefined, '0', 'unknown']) {
    const oldLabels = { ...labels };
    if (marker === undefined) delete oldLabels['io.flujo.worker.snapshot-source'];
    else oldLabels['io.flujo.worker.snapshot-source'] = marker;
    const old = runner({ image: { Config: { User: 'node', Labels: oldLabels } } });
    assert.throws(() => inspectTestedImage(old.run, imageId, sha, version), /snapshot-source/);
    assert.equal(old.calls.some(({ args }) => args[0] === 'push'), false);
  }
});

test('an unsigned or ambiguous existing revision cannot acquire provenance through reuse', () => {
  const remote = [[`${IMAGE}:sha-${sha}`, imageId]];
  assert.throws(() => selectImageCandidate({ ...runner({ remote, signatureFailure: true }), sha, version }),
    /earlier image run, and its signature could not be confirmed \(signature refused\)\. A new run cannot reuse an unsigned image: .*rerun the failed jobs of that earlier run/);
  assert.throws(() => selectImageCandidate({ ...runner({ remote, repoDigests: [] }), sha, version }), /unambiguous registry digest/);
});

test('registry auth, transport and malformed manifests cannot masquerade as missing images', () => {
  for (const failure of [new Error('malformed JSON'), Object.assign(new Error('auth'), { stderr: 'unauthorized: authentication required' }),
    Object.assign(new Error('transport'), { stderr: 'manifest unknown: connection reset' })]) {
    assert.throws(() => remoteImageConfig(runner({ manifestFailure: failure }).run, `${IMAGE}:sha-${sha}`));
  }
});

test('candidate writes only the tested revision and retains actual registry digest and scoped OS inventory', (t) => {
  const f = fixture(t);
  const evidence = prepareImageEvidence(f);
  assert.equal(evidence.digest, digest);
  assert.equal(evidence.imageId, imageId);
  assert.equal(f.calls.filter(({ args }) => args[0] === 'push').length, 1);
  assert.equal(f.calls.find(({ args }) => args[0] === 'push').args[1], `${IMAGE}:sha-${sha}`);
  assert.equal(f.calls.some(({ args }) => args[0] === 'build'), false);
  assert.match(evidence.sbom.scope, /future runtime-installed MCP.*excluded/);
  assert.doesNotMatch(readFileSync(path.join(f.directory, IMAGE_EVIDENCE), 'utf8'), /private-image-value|SYNTHETIC_SECRET/);
  assert.deepEqual(validateImageEvidence(f), evidence);
});

test('candidate refuses an existing different revision before registry mutation', (t) => {
  const f = fixture(t, { remote: [[`${IMAGE}:sha-${sha}`, otherId]] });
  assert.throws(() => prepareImageEvidence(f), /different bytes/);
  assert.equal(f.calls.some(({ args }) => args[0] === 'tag' || args[0] === 'push'), false);
});

test('wrong registry readback or ambiguous push digests cannot produce release evidence', (t) => {
  for (const options of [{ readbackId: otherId }, { pushOutput: 'no digest' }, { pushOutput: `digest: ${digest}\ndigest: ${digest}` }]) {
    const f = fixture(t, options);
    assert.throws(() => prepareImageEvidence(f));
  }
});

for (const field of ['source', 'version', 'digest', 'imageId', 'sourceLockSha256']) {
  test(`image evidence rejects changed ${field}`, (t) => {
    const f = fixture(t);
    const evidence = prepareImageEvidence(f);
    evidence[field] = 'wrong';
    writeFileSync(path.join(f.directory, IMAGE_EVIDENCE), JSON.stringify(evidence));
    assert.throws(() => validateImageEvidence(f));
  });
}

test('source-lock and inventory tampering are refused', (t) => {
  const f = fixture(t);
  prepareImageEvidence(f);
  assert.throws(() => validateImageEvidence({ ...f, sourceLock: Buffer.from('changed') }));
  writeFileSync(path.join(f.directory, IMAGE_SBOM), '{}');
  assert.throws(() => validateImageEvidence(f));
});

test('promotion verifies every signature before mutation and every alias retains the signed digest', (t) => {
  const f = fixture(t);
  prepareImageEvidence(f);
  f.calls.length = 0;
  promoteTestedImage(f);
  const signatures = f.calls.filter(({ command, args }) => command === 'gh' && args[0] === 'attestation');
  assert.equal(signatures.length, 4);
  for (const { args } of signatures) {
    assert.equal(args[args.indexOf('--source-digest') + 1], sha);
    assert.equal(args[args.indexOf('--signer-digest') + 1], sha);
    assert.equal(args[args.indexOf('--source-ref') + 1], `refs/tags/v${version}`);
    assert.deepEqual(args.filter(arg => ['--cert-identity', '--cert-identity-regex', '--signer-repo', '--signer-workflow'].includes(arg)), ['--cert-identity']);
    assert.equal(args[args.indexOf('--cert-identity') + 1], `https://github.com/mario-andreschak/FLUJO/.github/workflows/publish-image.yml@refs/tags/v${version}`);
    assert.equal(args[args.indexOf('--cert-oidc-issuer') + 1], 'https://token.actions.githubusercontent.com');
    assert.ok(args.includes('--deny-self-hosted-runners'));
  }
  const firstTag = f.calls.findIndex(({ args }) => args[0] === 'tag');
  assert.equal(f.calls.slice(0, firstTag).filter(({ command, args }) => command === 'gh' && args[0] === 'attestation').length, 4);
  assert.deepEqual(f.calls.filter(({ args }) => args[0] === 'push').map(({ args }) => args[1]),
    [`${IMAGE}:${version}`, `${IMAGE}:sha-${sha.slice(0, 7)}`, `${IMAGE}:latest`]);
  assert.equal(f.calls.some(({ args }) => args[0] === 'build'), false);
});

test('a failed signature stops before any promotion or download', (t) => {
  const f = fixture(t);
  prepareImageEvidence(f);
  const bad = runner({ signatureFailure: true });
  assert.throws(() => promoteTestedImage({ ...f, run: bad.run }), /signature refused/);
  assert.equal(bad.calls.some(({ command }) => command === 'docker'), false);
});

test('the original candidate job digest is checked before signatures or registry mutations', (t) => {
  const f = fixture(t);
  prepareImageEvidence(f);
  f.calls.length = 0;
  assert.throws(() => promoteTestedImage({ ...f, expectedDigest: otherId }), /tested inventory/);
  assert.deepEqual(f.calls, []);
});

for (const marker of [undefined, '0', 'unknown', 1]) {
  test(`evidence with snapshot-source ${String(marker)} refuses before signing or promotion`, (t) => {
    const f = fixture(t);
    const evidence = prepareImageEvidence(f);
    if (marker === undefined) delete evidence.labels['io.flujo.worker.snapshot-source'];
    else evidence.labels['io.flujo.worker.snapshot-source'] = marker;
    writeFileSync(path.join(f.directory, IMAGE_EVIDENCE), JSON.stringify(evidence));
    f.calls.length = 0;
    assert.throws(() => validateImageEvidence(f), /Image evidence.*snapshot-source/);
    assert.throws(() => promoteTestedImage({ ...f, expectedDigest: digest }), /Image evidence.*snapshot-source/);
    assert.deepEqual(f.calls, []);
  });

  test(`immutable registry readback with snapshot-source ${String(marker)} refuses all aliases`, (t) => {
    const f = fixture(t);
    prepareImageEvidence(f);
    const legacyLabels = { ...labels };
    if (marker === undefined) delete legacyLabels['io.flujo.worker.snapshot-source'];
    else legacyLabels['io.flujo.worker.snapshot-source'] = marker;
    const readback = runner({ image: { Config: { User: 'node', Labels: legacyLabels } } });
    assert.throws(() => promoteTestedImage({ ...f, ...readback, expectedDigest: digest }), /Tested image.*snapshot-source/);
    assert.equal(readback.calls.filter(({ command, args }) => command === 'gh' && args[0] === 'attestation').length, 4);
    assert.equal(readback.calls.some(({ command, args }) => command === 'docker' && args[0] === 'pull'), true);
    assert.equal(readback.calls.some(({ command, args }) => command === 'docker' && ['tag', 'push', 'build'].includes(args[0])), false);
  });
}

test('all immutable aliases are checked before latest can advance', (t) => {
  const f = fixture(t);
  prepareImageEvidence(f);
  f.calls.length = 0;
  f.remote.set(`${IMAGE}:sha-${sha.slice(0, 7)}`, otherId);
  assert.throws(() => promoteTestedImage(f), /different bytes/);
  assert.equal(f.calls.some(({ args }) => args[0] === 'tag' || args[0] === 'push'), false);
});

test('main moving on after the npm release does not stop the image; a moved tag or rewritten main does (#1600)', (t) => {
  // The fake GitHub never names main's head: only the tag and "main contains the commit" decide.
  const f = fixture(t);
  prepareImageEvidence(f);
  promoteTestedImage({ ...f, expectedDigest: digest });
  assert.deepEqual(f.calls.filter(({ args }) => args[0] === 'push').map(({ args }) => args[1]),
    [`${IMAGE}:sha-${sha}`, `${IMAGE}:${version}`, `${IMAGE}:sha-${sha.slice(0, 7)}`, `${IMAGE}:latest`]);
  for (const options of [{ tagSha: 'e'.repeat(40) }, { tagMissing: true }, { compare: 'diverged' }]) {
    const moved = fixture(t, options);
    assert.throws(() => prepareImageEvidence(moved), /publication refused/);
    assert.equal(moved.calls.some(({ args }) => args[0] === 'push'), false);
    const tested = fixture(t);
    prepareImageEvidence(tested);
    const later = runner({ ...options, remote: [...tested.remote] });
    assert.throws(() => promoteTestedImage({ ...tested, run: later.run }), /publication refused/);
    assert.equal(later.calls.some(({ args }) => args[0] === 'push'), false);
  }
});

test('an older version published late leaves latest with the newer one npm calls latest', (t) => {
  const f = fixture(t, { latest: '3.47.0' });
  prepareImageEvidence(f);
  f.calls.length = 0;
  promoteTestedImage(f);
  assert.deepEqual(f.calls.filter(({ args }) => args[0] === 'push').map(({ args }) => args[1]), [`${IMAGE}:${version}`, `${IMAGE}:sha-${sha.slice(0, 7)}`]);
});

test('a tag that only points at an annotated tag object is followed to its commit', () => {
  const run = (command, args) => {
    if (args[1].endsWith(`/git/ref/tags/v${version}`)) return JSON.stringify({ object: { type: 'tag', sha: 'f'.repeat(40) } });
    if (args[1].endsWith(`/git/tags/${'f'.repeat(40)}`)) return JSON.stringify({ object: { type: 'commit', sha } });
    return 'identical';
  };
  assertReleaseTag(run, sha, version);
});

function npmRegistry(directory, { changedBytes = [], unsigned = [], missing = [], signedAt = sha, tagSha = sha } = {}) {
  const calls = [];
  const bytes = (name) => Buffer.from(`tested tarball of ${name}@${version}`);
  const integrity = (buffer) => `sha512-${createHash('sha512').update(buffer).digest('base64')}`;
  const run = (command, args) => {
    calls.push({ command, args });
    const name = args[1]?.replace(/@[^@]*$/, '');
    if (command === 'npm' && args[0] === 'view') {
      if (missing.includes(name)) throw Object.assign(new Error('E404'), { stdout: JSON.stringify({ error: { code: 'E404' } }) });
      return JSON.stringify(integrity(bytes(name)));
    }
    if (command === 'npm' && args[0] === 'pack') {
      const filename = `${name.replace('@', '').replace('/', '-')}-${version}.tgz`;
      writeFileSync(path.join(directory, filename), changedBytes.includes(name) ? Buffer.from('other bytes') : bytes(name));
      return JSON.stringify([{ filename }]);
    }
    if (command === 'gh' && args[0] === 'api') return args[1].includes('/compare/') ? 'ahead' : JSON.stringify({ object: { type: 'commit', sha: tagSha } });
    assert.deepEqual([command, args[0], args[1]], ['gh', 'attestation', 'verify']);
    if (unsigned.some((item) => args[2].includes(item.replace('@', '').replace('/', '-')))) throw new Error('no signed record from the npm release');
    if (args[args.indexOf('--source-digest') + 1] !== signedAt) throw new Error(`the npm release signed ${signedAt}, not this commit`);
    return '';
  };
  return { run, calls };
}

test('the image only follows npm bytes the official npm release signed at exactly this commit (#1600)', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'flujo-image-npm-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const registry = npmRegistry(directory);
  assertNpmRelease({ run: registry.run, sha, version, directory });
  const verified = registry.calls.filter(({ command }) => command === 'gh');
  assert.equal(verified.length, PUBLIC_PACKAGES.length);
  for (const { args } of verified) {
    assert.equal(args[args.indexOf('--cert-identity') + 1], 'https://github.com/mario-andreschak/FLUJO/.github/workflows/publish-npm.yml@refs/heads/main');
    assert.equal(args[args.indexOf('--source-digest') + 1], sha);
    assert.equal(args[args.indexOf('--signer-digest') + 1], sha);
    assert.equal(args[args.indexOf('--source-ref') + 1], 'refs/heads/main');
    assert.ok(args.includes('--deny-self-hosted-runners'));
  }
  for (const [options, message] of [[{ missing: ['flujo-ai'] }, /not on npm/], [{ changedBytes: ['@mario.andreschak/mcp-bash'] }, /differs from the registry/],
    [{ unsigned: ['flujo-ai'] }, /no signed record/]]) {
    assert.throws(() => assertNpmRelease({ run: npmRegistry(directory, options).run, sha, version, directory }), message);
  }
  // The tag moved to a later main commit that kept the version: npm signed the release commit, not that one.
  const later = 'e'.repeat(40);
  assert.throws(() => assertNpmRelease({ run: npmRegistry(directory, { tagSha: later }).run, sha: later, version, directory }), /signed a{40}, not this commit/);
});

test('the npm bytes are checked where the image is chosen and where it is promoted, the tag in every phase', (t) => {
  for (const mode of ['select', 'candidate', 'validate', 'promote']) {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'flujo-image-npm-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const registry = npmRegistry(directory);
    checkRelease({ mode, run: registry.run, sha, version, temporary: () => directory });
    assert.ok(registry.calls.some(({ args }) => args[1]?.endsWith(`/git/ref/tags/v${version}`)), `${mode} checks the tag`);
    assert.equal(registry.calls.some(({ args }) => args[0] === 'pack'), ['select', 'promote'].includes(mode), `${mode} npm check`);
  }
});

test('reads from GitHub and npm are asked again after a hiccup; settled answers and writes are not', () => {
  const flaky = (failures, error) => {
    let calls = 0;
    return { run: () => { calls += 1; if (calls <= failures) throw error; return 'answer'; }, calls: () => calls };
  };
  const hiccup = flaky(2, Object.assign(new Error('Command failed'), { stderr: 'gh: connection reset by peer' }));
  assert.equal(retryReads(hiccup.run, { wait: () => {} })('gh', ['api', 'repos/x']), 'answer');
  assert.equal(hiccup.calls(), 3);
  const signature = flaky(1, Object.assign(new Error('Command failed'), { stderr: 'gh: rate limit exceeded' }));
  assert.equal(retryReads(signature.run, { wait: () => {} })('gh', ['attestation', 'verify', 'oci://x']), 'answer');
  assert.equal(signature.calls(), 2);
  for (const stderr of ['gh: Not Found (HTTP 404)', 'gh: Bad credentials (HTTP 401)']) {
    const settled = flaky(1, Object.assign(new Error('Command failed'), { stderr }));
    assert.throws(() => retryReads(settled.run, { wait: () => {} })('gh', ['api', 'repos/x']));
    assert.equal(settled.calls(), 1);
  }
  const missing = flaky(1, Object.assign(new Error('Command failed'), { stdout: '{"error":{"code":"E404"}}' }));
  assert.throws(() => retryReads(missing.run, { wait: () => {} })('npm', ['view', 'flujo-ai@9.9.9']));
  assert.equal(missing.calls(), 1);
  const push = flaky(1, new Error('push failed'));
  assert.throws(() => retryReads(push.run, { wait: () => {} })('docker', ['push', 'x']));
  assert.equal(push.calls(), 1);
  const down = flaky(10, new Error('registry down'));
  assert.throws(() => retryReads(down.run, { wait: () => {}, attempts: 4 })('npm', ['pack', 'flujo-ai@1.0.0']), /registry down/);
  assert.equal(down.calls(), 4);
});

test('an altered promoted manifest fails closed', (t) => {
  const f = fixture(t);
  prepareImageEvidence(f);
  const changed = runner({ pushOutput: `digest: ${otherId}` });
  assert.throws(() => promoteTestedImage({ ...f, run: changed.run }), /signed tested digest/);
  assert.equal(changed.calls.filter(({ args }) => args[0] === 'push').length, 1);
});

test('image workflow builds once, signs separately and promotes its original artifact without executing candidate code', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/publish-image.yml', import.meta.url), 'utf8'));
  const { candidate, attest, publish } = workflow.jobs;
  const builds = Object.values(workflow.jobs).flatMap(({ steps }) => steps.filter(({ uses }) => uses?.startsWith('docker/build-push-action@')));
  assert.equal(builds.length, 1);
  assert.equal(builds[0].with.push, false);
  assert.equal(builds[0].with.load, true);
  assert.equal(builds[0].with.platforms, 'linux/amd64');
  for (const job of [candidate, attest, publish]) {
    assert.equal(job['runs-on'], 'ubuntu-24.04', 'Docker 29 reports a manifest digest as the image ID, which breaks the tested-bytes comparison');
  }
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.deepEqual(publish.needs, ['candidate', 'attest']);
  assert.equal(attest.needs, 'candidate');
  for (const job of [candidate, publish]) assert.notEqual(job.permissions['id-token'], 'write');
  assert.equal(attest.permissions.attestations, 'write');
  assert.equal(attest.steps.some(({ run }) => /npm (?:ci|run build)|docker run/.test(run ?? '')), false);
  for (const job of [attest, publish]) {
    const download = job.steps.find(({ uses }) => uses?.startsWith('actions/download-artifact@'));
    assert.equal(download.with['artifact-ids'], '${{ needs.candidate.outputs.artifact_id }}');
  }
  const sbom = candidate.steps.find(({ uses }) => uses?.startsWith('anchore/sbom-action@'));
  assert.equal(sbom.with.image, 'docker:${{ steps.smoke.outputs.image_id }}');
  assert.equal(sbom.with['upload-release-assets'], false);
  assert.equal(sbom.with['syft-version'], 'v1.54.0');
  assert.equal(sbom.with.format, 'cyclonedx-json@1.6', 'Syft defaults to a newer schema than the publisher accepts');
  assert.equal(sbom.id, 'sbom');
  const failedInventory = candidate.steps.find(({ name }) => name === 'Retain inventory when publication fails');
  assert.equal(failedInventory.if, "failure() && steps.sbom.outcome == 'success'");
  assert.equal(failedInventory.with.path, '${{ env.IMAGE_EVIDENCE_DIR }}/image.sbom.cdx.json');
  assert.equal(failedInventory.with['if-no-files-found'], 'error');
  const npm = YAML.parse(readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8'));
  const imageBudget = candidate['timeout-minutes'] + attest['timeout-minutes'] + publish['timeout-minutes'];
  assert.ok(npm.jobs.finalize['timeout-minutes'] > imageBudget + 10,
    'npm finalization must accommodate the awaited image workflow and its own setup/registry checks');
});
