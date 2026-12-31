import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { archivedFixtureRevision, readArchivedFixture } from './read-archived-fixture.mjs';

function readHistoricalInput(url, encoding) {
  const root = new URL('../', import.meta.url);
  const path = decodeURIComponent(url.href.slice(root.href.length));
  if (!url.href.startsWith(root.href)) throw new Error('Historical input escapes repository');
  const bytes = readArchivedFixture(path);
  return encoding ? bytes.toString(encoding) : bytes;
}

/** The checksums of a Node release as its team signed them, without the signature. Git may have changed the line ends. */
function signedList(file) {
  const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const [, list] = text.match(/^-----BEGIN PGP SIGNED MESSAGE-----\nHash: \w+\n\n([\s\S]+?)\n+-----BEGIN PGP SIGNATURE-----\n/) ?? [];
  assert.ok(list, `${file} is the signed list of a Node release`);
  return Buffer.from(`${list}\n`);
}
import { gzipSync } from 'node:zlib';
import {
  CI_NODE_PROFILES, archiveMember, assertCiContainerContract, assertContainerBaseIndex, assertShippedInstallerSources,
  containerBaseRecord, shippedNodeRuntimes, verifyCiNode,
} from './verify-ci-node.mjs';

function fixture(t) {
  const temp = realpathSync.native(os.tmpdir());
  const directory = realpathSync.native(mkdtempSync(path.join(temp, 'flujo-ci-node-')));
  t.after(() => {
    assert.equal(realpathSync.native(directory), directory);
    const relative = path.relative(temp, directory);
    assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    rmSync(directory, { recursive: true, force: true });
  });
  const executable = path.join(directory, 'owned-runtime-bytes');
  writeFileSync(executable, 'owned harmless executable-byte fixture; never executed');
  const sha256 = createHash('sha256').update(readFileSync(executable)).digest('hex');
  const binaries = { schemaVersion: 1, runtimes: Object.fromEntries(Object.values(CI_NODE_PROFILES).map((version) => [version,
    { uv: version === '22.13.1' ? '1.49.2' : version.startsWith('24.') ? '1.52.1' : '1.51.0', executables: { linux: sha256, win32: sha256 } }])) };
  return { expectedVersion: CI_NODE_PROFILES.minimum22, version: CI_NODE_PROFILES.minimum22, uv: '1.51.0', platform: 'win32', arch: 'x64', executable, binaries, nodeOptions: '', execArgv: [] };
}

test('binary measurement accepts matching harmless bytes on every supported selected profile and OS', async (t) => {
  const f = fixture(t);
  for (const version of Object.values(CI_NODE_PROFILES).slice(1)) {
    for (const platform of ['win32', 'linux']) {
      const result = await verifyCiNode({ ...f, expectedVersion: version, version, uv: f.binaries.runtimes[version].uv, platform });
      assert.equal(result.node, version);
      assert.match(result.qualificationScope, /separate checks/);
    }
  }
});

test('a one-byte change is refused against the original pinned digest', async (t) => {
  const f = fixture(t);
  writeFileSync(f.executable, `${readFileSync(f.executable, 'utf8')}!`);
  await assert.rejects(verifyCiNode(f), /executable differs/);
});

function tarEntry(name, body, type = '0') {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  for (const [offset, value] of [[100, '0000644\0'], [108, '0000000\0'], [116, '0000000\0'], [136, '00000000000\0'], [148, '        '], [257, 'ustar\x0000']]) header.write(value, offset, 'latin1');
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 'latin1');
  header.write(type, 156, 'latin1');
  header.write(`${[...header].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512)]);
}

/** An official-looking release: signed checksums naming a macOS archive that holds the executable. */
function darwinRelease(f, arch, { executable = readFileSync(f.executable), listArchive = true, alterArchive = false } = {}) {
  const name = `node-v${f.expectedVersion}-darwin-${arch}`;
  const archive = gzipSync(Buffer.concat([tarEntry(`${name}/`, Buffer.alloc(0), '5'), tarEntry(`${name}/README.md`, Buffer.from('readme')),
    tarEntry(`${name}/bin/node`, executable), Buffer.alloc(1024)]));
  const listed = createHash('sha256').update(alterArchive ? Buffer.concat([archive, Buffer.from('!')]) : archive).digest('hex');
  const sums = Buffer.from(`${'0'.repeat(64)}  node-v${f.expectedVersion}-linux-x64.tar.gz
${listArchive ? `${listed}  ${name}.tar.gz
` : ''}`);
  f.binaries.runtimes[f.expectedVersion].signedChecksumsSha256 = createHash('sha256').update(sums).digest('hex');
  const requested = [];
  const download = async (url) => {
    requested.push(url);
    if (url === `https://nodejs.org/dist/v${f.expectedVersion}/SHASUMS256.txt`) return sums;
    if (url === `https://nodejs.org/dist/v${f.expectedVersion}/${name}.tar.gz`) return archive;
    throw new Error(`unexpected download ${url}`);
  };
  return { download, requested, sums };
}

test('macOS runtimes are checked against the official archive named by the pinned signed checksums', async (t) => {
  for (const arch of ['arm64', 'x64']) {
    const f = fixture(t);
    const release = darwinRelease(f, arch);
    const result = await verifyCiNode({ ...f, platform: 'darwin', arch, download: release.download });
    assert.equal(result.officialArchive, `node-v${f.expectedVersion}-darwin-${arch}.tar.gz`);
    assert.deepEqual(release.requested, [`https://nodejs.org/dist/v${f.expectedVersion}/SHASUMS256.txt`, `https://nodejs.org/dist/v${f.expectedVersion}/node-v${f.expectedVersion}-darwin-${arch}.tar.gz`]);
  }
});

for (const [label, prepare, expected] of [
  ['checksums that differ from the signed record', (f) => { const release = darwinRelease(f, 'arm64'); f.binaries.runtimes[f.expectedVersion].signedChecksumsSha256 = 'f'.repeat(64); return release; }, /differ from the signed release record/],
  ['checksums that do not list the macOS archive', (f) => darwinRelease(f, 'arm64', { listArchive: false }), /do not list the macOS archive/],
  ['an archive that differs from the checksums', (f) => darwinRelease(f, 'arm64', { alterArchive: true }), /differs from the signed checksums/],
  ['a running executable other than the official one', (f) => darwinRelease(f, 'arm64', { executable: Buffer.from('another executable') }), /executable differs/],
  ['a missing signed checksum record', (f) => { const release = darwinRelease(f, 'arm64'); delete f.binaries.runtimes[f.expectedVersion].signedChecksumsSha256; return release; }, /binary\/libuv evidence/],
]) {
  test(`macOS measurement refuses ${label}`, async (t) => {
    const f = fixture(t);
    const release = prepare(f);
    await assert.rejects(verifyCiNode({ ...f, platform: 'darwin', arch: 'arm64', download: release.download }), expected);
  });
}

test('archive reading takes only the exact regular member', () => {
  const archive = gzipSync(Buffer.concat([tarEntry('pkg/bin/node', Buffer.alloc(0), '5'), tarEntry('pkg/bin/node2', Buffer.from('wrong')),
    tarEntry('pkg/bin/node', Buffer.from('right')), Buffer.alloc(1024)]));
  assert.equal(archiveMember(archive, 'pkg/bin/node').toString(), 'right');
  assert.throws(() => archiveMember(archive, 'pkg/bin/missing'), /lacks its executable/);
  assert.throws(() => archiveMember(gzipSync(Buffer.concat([tarEntry('pkg/bin/node', Buffer.from('cut')).subarray(0, 512)])), 'pkg/bin/node'), /malformed/);
});

test('historical build scope cannot admit the old runtime to installed acceptance or other versions to history', async (t) => {
  const f = fixture(t);
  const old = { ...f, expectedVersion: '22.13.1', version: '22.13.1', uv: '1.49.2' };
  await assert.rejects(verifyCiNode(old), { code: 'UNSUPPORTED_NODE_RUNTIME' });
  const measurement = await verifyCiNode({ ...old, historicalBuild: true });
  assert.match(measurement.qualificationScope, /unsupported for installed application acceptance/);
  await assert.rejects(verifyCiNode({ ...f, historicalBuild: true }), /restricted to Node 22.13.1/);
});

for (const [label, change, expected] of [
  ['version mismatch', (f) => { f.version = '22.23.3'; }, /exact selected runtime/],
  ['moving expected version', (f) => { f.expectedVersion = '22'; }, /exact selected runtime/],
  ['outside selected LTS lines', (f) => { f.expectedVersion = f.version = '26.10.0'; }, /exact selected runtime/],
  ['retired Node 22 minimum', (f) => { f.expectedVersion = f.version = '22.17.0'; }, /exact selected runtime/],
  ['wrong libuv', (f) => { f.uv = '1.49.2'; }, /binary\/libuv evidence/],
  ['unsupported OS', (f) => { f.platform = 'freebsd'; }, /unsupported platform/],
  ['unsupported architecture', (f) => { f.arch = 'arm64'; }, /unsupported platform/],
  ['missing binary hash', (f) => { delete f.binaries.runtimes[f.version].executables.win32; }, /binary\/libuv evidence/],
  ['missing evidence schema', (f) => { delete f.binaries.schemaVersion; }, /binary\/libuv evidence/],
  ['heap override environment', (f) => { f.nodeOptions = '--max-old-space-size=8192'; }, /default heap/],
  ['Node argument override', (f) => { f.execArgv = ['--max-old-space-size=8192']; }, /default heap/],
]) {
  test(`binary measurement refuses ${label}`, async (t) => {
    const f = fixture(t);
    change(f);
    await assert.rejects(verifyCiNode(f), expected);
  });
}

test('pinned binary manifest retains actual signed checksums, signatures, key source and binary derivation', () => {
  const root = new URL('../', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('scripts/ci-node-binaries.json', root), 'utf8'));
  assert.equal(manifest.archivedSourceRevision, archivedFixtureRevision);
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const packets = new Map();
  function loadEvidence(evidence, evidenceSha256) {
    assert.equal(typeof evidence, 'string');
    assert.match(evidenceSha256, /^[a-f0-9]{64}$/);
    const receiptBytes = readHistoricalInput(new URL(evidence, root));
    assert.equal(sha(receiptBytes), evidenceSha256, evidence);
    if (packets.has(evidence)) return packets.get(evidence);
    const receipt = JSON.parse(receiptBytes);
    const packet = new URL('./', new URL(evidence, root));
    assert.equal(manifest.officialKeysCommit, receipt.keySource.commit);
    assert.equal(receipt.keySource.repository, 'https://github.com/nodejs/release-keys');
    assert.equal(receipt.executableExecution, false);
    for (const item of receipt.inventory.filter((item) => !item.file.endsWith('.tar.gz') && item.retained !== false)) {
      const bytes = readHistoricalInput(new URL(item.file, packet));
      assert.equal(bytes.length, item.bytes, item.file);
      assert.equal(sha(bytes), item.sha256, item.file);
    }
    for (const record of receipt.versions) {
      const checksums = readHistoricalInput(new URL(`v${record.version}/SHASUMS256.txt`, packet));
      assert.equal(record.signatureExitCode, 0);
      assert.equal(sha(checksums), record.signedChecksumsSha256);
      assert.match(record.validSignatureStatus, new RegExp(`^\\[GNUPG:\\] VALIDSIG ${record.signingFingerprint} `));
      const status = readHistoricalInput(new URL(`v${record.version}/signature-status.txt`, packet), 'utf8');
      assert.ok(status.split(/\r?\n/).includes(record.validSignatureStatus));
      assert.match(status, /\[GNUPG:\] GOODSIG /);
      assert.ok(readHistoricalInput(new URL(`v${record.version}/SHASUMS256.txt.sig`, packet)).length > 0);
      assert.ok(checksums.toString().split(/\r?\n/).includes(`${record.windows.sha256}  win-x64/node.exe`));
      assert.ok(checksums.toString().split(/\r?\n/).includes(`${record.linux.archiveSha256}  ${record.linux.archive}`));
      assert.equal(record.linux.member, `node-v${record.version}-linux-x64/bin/node`);
      if (record.libuv) {
        const header = readHistoricalInput(new URL(`v${record.version}/uv-version.h`, packet));
        assert.equal(header.length, record.libuv.bytes);
        assert.equal(sha(header), record.libuv.sha256);
        assert.equal(record.libuv.member, `node-v${record.version}-linux-x64/include/node/uv/version.h`);
        assert.equal(record.libuv.version, ['MAJOR', 'MINOR', 'PATCH'].map((part) => {
          const match = header.toString().match(new RegExp(`#define UV_VERSION_${part}\\s+(\\d+)`));
          assert.ok(match, `libuv ${part} version`);
          return match[1];
        }).join('.'));
      }
    }
    const result = { receipt, packet };
    packets.set(evidence, result);
    return result;
  }
  const original = loadEvidence(manifest.evidence, manifest.evidenceSha256);
  const base = containerBaseRecord(manifest);
  assert.equal(manifest.containerBase.reference, `mirror.gcr.io/library/node:${base.name}@${base.digest}`);
  assert.deepEqual(Object.keys(manifest.runtimes), [...new Set(Object.values(CI_NODE_PROFILES))]);
  for (const version of Object.values(CI_NODE_PROFILES)) {
    const entry = manifest.runtimes[version];
    if (entry.signedList) {
      const list = signedList(entry.signedList);
      assert.equal(sha(list), entry.signedChecksumsSha256);
      assert.match(entry.signingFingerprint, /^[A-F0-9]{40}$/);
      const lines = list.toString().split('\n');
      assert.ok(lines.includes(`${entry.executables.win32}  win-x64/node.exe`));
      assert.ok(lines.includes(`${entry.linuxArchiveSha256}  ${entry.linuxArchive}`));
      continue;
    }
    const { receipt, packet } = loadEvidence(entry.evidence, entry.evidenceSha256);
    if (entry.evidence !== manifest.evidence) {
      assert.equal(receipt.keySource.evidence, manifest.evidence);
      assert.equal(receipt.keySource.evidenceSha256, manifest.evidenceSha256);
    }
    const records = receipt.versions.filter((record) => record.version === version);
    assert.equal(records.length, 1, `${version} must have exactly one signed binary derivation`);
    const [record] = records;
    const checksums = readHistoricalInput(new URL(`v${record.version}/SHASUMS256.txt`, packet));
    assert.equal(sha(checksums), entry.signedChecksumsSha256);
    assert.equal(entry.signingFingerprint, record.signingFingerprint);
    assert.ok(checksums.toString().includes(`${entry.executables.win32}  win-x64/node.exe`));
    assert.ok(checksums.toString().includes(`${entry.linuxArchiveSha256}  ${entry.linuxArchive}`));
    assert.equal(entry.executables.win32, record.windows.sha256);
    assert.equal(entry.executables.linux, record.linux.sha256);
    assert.equal(entry.linuxArchiveSha256, record.linux.archiveSha256);
    assert.equal(entry.linuxArchive, record.linux.archive);
    if (record.libuv) assert.equal(entry.uv, record.libuv.version);
  }
  const { packet } = original;
  const control = JSON.parse(readHistoricalInput(new URL('controls/receipt.json', packet)));
  assert.equal(control.exitCode, 1);
  assert.equal(control.actualBadSignature, true);
  for (const item of control.inventory) {
    const bytes = readHistoricalInput(new URL(`controls/${item.file}`, packet));
    assert.equal(bytes.length, item.bytes);
    assert.equal(sha(bytes), item.sha256);
  }
  assert.match(readHistoricalInput(new URL('controls/signature-status.txt', packet), 'utf8'), /\[GNUPG:\] BADSIG /);
});

test('container packaging retains pinned bases, official binary checks and canonical guard files', () => {
  const source = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  const { container } = shippedNodeRuntimes();
  assertCiContainerContract(source);
  const pinned = new RegExp(`node:${container.replaceAll('.', '\\.')}-bookworm-slim@sha256:[a-f0-9]{64}`, 'g');
  assert.throws(() => assertCiContainerContract(source.replace(pinned, `node:${container.split('.')[0]}-bookworm-slim`)), /exact observed/);
  assert.throws(() => assertCiContainerContract(source.replace('COPY --from=builder /app/bin ./bin', '# omitted canonical guard')), /ship the canonical guard/);
  assert.throws(() => assertCiContainerContract(source.replace(`RUN node scripts/verify-ci-node.mjs ${container} --binary-only`, '# omitted binary verification')), /verify its official Node binary/);
});

test('the container base is the observed official index of the shipped container Node (#1408)', () => {
  const manifest = JSON.parse(readFileSync(new URL('./ci-node-binaries.json', import.meta.url), 'utf8'));
  const record = containerBaseRecord(manifest);
  assert.equal(record.name, `${manifest.shipped.container}-bookworm-slim`);
  const change = (patch, observed = {}) => ({ ...manifest, containerBase: { ...manifest.containerBase, ...patch,
    observed: { ...manifest.containerBase.observed, ...observed } } });
  assert.throws(() => containerBaseRecord(change({}, { name: '22.23.4-bookworm-slim' })), /observed official node:24\.24\.0-bookworm-slim/);
  assert.throws(() => containerBaseRecord(change({}, { digest: `sha256:${'0'.repeat(64)}` })), /observed official/);
  assert.throws(() => containerBaseRecord(change({ reference: record.reference.replace('mirror.gcr.io/', 'example.com/') })), /observed official/);
  assert.throws(() => containerBaseRecord(change({}, { linuxAmd64: 'latest' })), /observed official/);
  assert.throws(() => containerBaseRecord(change({ observedAt: '2026-01-01T00:00:00Z' })), /observed official/);
  assert.throws(() => shippedNodeRuntimes({ ...manifest, shipped: { installer: '24.22.1', container: '22.23.4', containerBehind: 'reason' } }), /node:22\.23\.4-bookworm-slim/);

  // Registry bytes are checked by their digest and the platform they name.
  const index = (amd64) => Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: record.mediaType, manifests: [
    { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: amd64, size: 1, platform: { os: 'linux', architecture: 'amd64' } },
    { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: `sha256:${'1'.repeat(64)}`, size: 1, platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } },
  ] }));
  const bytes = index(record.linuxAmd64);
  const digestOf = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
  assert.equal(assertContainerBaseIndex(bytes, { ...record, digest: digestOf(bytes) }), record.linuxAmd64);
  assert.throws(() => assertContainerBaseIndex(bytes, record), /differs from the pinned container base digest/);
  const other = index(`sha256:${'2'.repeat(64)}`);
  assert.throws(() => assertContainerBaseIndex(other, { ...record, digest: digestOf(other) }), /recorded linux\/amd64 image/);
});

test('installers and the container ship the declared Node runtimes from signed archives (#1408)', () => {
  const root = new URL('../', import.meta.url);
  const read = (file) => readFileSync(new URL(file, root), 'utf8');
  const manifest = JSON.parse(read('scripts/ci-node-binaries.json'));
  const sources = {
    installPs1: read('scripts/install.ps1'),
    installSh: read('scripts/install.sh'),
    installerWorkflow: read('.github/workflows/installer.yml'),
    windowsInstallCheck: read('scripts/verify-windows-install.ps1'),
  };
  const hashes = assertShippedInstallerSources(sources);
  const { installer } = shippedNodeRuntimes();
  const entry = manifest.runtimes[installer];
  const checksums = entry.signedList ? signedList(entry.signedList) : readHistoricalInput(new URL(`v${installer}/SHASUMS256.txt`, new URL('./', new URL(entry.evidence, root))));
  assert.equal(createHash('sha256').update(checksums).digest('hex'), entry.signedChecksumsSha256);
  const lines = checksums.toString('utf8').split(/\r?\n/);
  for (const arch of ['x64', 'arm64']) assert.ok(lines.includes(`${hashes[arch]}  node-v${installer}-win-${arch}.zip`), arch);

  const drift = (file, from, to) => ({ ...sources, [file]: sources[file].replace(from, to) });
  assert.throws(() => assertShippedInstallerSources(drift('installSh', 'setup_24.x', 'setup_22.x')), /Unix installer/);
  assert.throws(() => assertShippedInstallerSources(drift('installSh', 'node@24', 'node@22')), /Unix installer/);
  assert.throws(() => assertShippedInstallerSources(drift('installPs1', `dist/v${installer}/`, 'dist/v22.23.4/')), /Windows installer/);
  assert.throws(() => assertShippedInstallerSources(drift('installerWorkflow', `node-v${installer}-win-x64`, 'node-v22.23.4-win-x64')), /installer workflow/);
  const { containerBehind, ...inStep } = manifest.shipped;
  assert.ok(containerBehind === undefined || containerBehind.length > 0);
  if (inStep.installer.split('.')[0] !== inStep.container.split('.')[0]) {
    assert.throws(() => shippedNodeRuntimes({ ...manifest, shipped: inStep }), /containerBehind/);
  }
  assert.throws(() => shippedNodeRuntimes({ ...manifest, shipped: { installer: '24.22.1', container: '24.22.1', containerBehind: 'stale note' } }), /Remove "containerBehind"/);
  assert.throws(() => shippedNodeRuntimes({ ...manifest, shipped: { ...manifest.shipped, installer: '24' } }), /exact supported CI profile/);
});

test('binary-only measurement cannot turn the historical runtime into container acceptance', () => {
  const entry = new URL('./verify-ci-node.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(entry), '22.13.1', '--historical-build', '--binary-only'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot use the historical build scope/);
});
