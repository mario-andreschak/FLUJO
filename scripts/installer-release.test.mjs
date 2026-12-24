import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { INSTALLER_FILE, INSTALLER_EVIDENCE_FILE, INSTALLER_CHECKSUM_FILE, installerSourceContext,
  writeInstallerEvidence, validateInstallerEvidence, verifyInstallerAttestations, writeInstallerDigest, isNewestRelease, assertInstallerReplaceable } from './installer-release.mjs';
import { ARTIFACT_WATCH_MS } from './npm-release.mjs';
import { assertWorkflowContract } from './workflow-contract.mjs';

const revision = 'a'.repeat(40);
const version = '3.46.3';
const context = { repository: 'mario-andreschak/FLUJO', revision, checkout: revision,
  ref: `refs/tags/v${version}`, version, workflowRef: `mario-andreschak/FLUJO/.github/workflows/installer.yml@refs/tags/v${version}`,
  workflowSha: revision };

function fixture(t) {
  const temporary = realpathSync.native(os.tmpdir());
  const directory = realpathSync.native(mkdtempSync(path.join(temporary, 'flujo-installer-provenance-')));
  t.after(() => {
    const relative = path.relative(temporary, realpathSync.native(directory));
    assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    rmSync(directory, { recursive: true, force: true });
  });
  // Synthetic bytes are never executed or represented as a compiled installer.
  writeFileSync(path.join(directory, INSTALLER_FILE), 'MZ synthetic bootstrapper fixture');
  const evidence = writeInstallerEvidence({ directory, context: { ...context, unrelatedSecret: 'private-fixture-value' } });
  return { directory, revision, version, expectedDigest: evidence.artifact.sha256, evidence };
}

test('installer inventory binds executable bytes to the exact tag/source without exporting other context', (t) => {
  const f = fixture(t);
  assert.deepEqual(validateInstallerEvidence(f), f.evidence);
  assert.equal(f.evidence.artifact.filename, INSTALLER_FILE);
  assert.equal(f.evidence.workflow.revision, revision);
  assert.match(f.evidence.scope, /installed-consumer acceptance.*separate/);
  assert.doesNotMatch(readFileSync(path.join(f.directory, INSTALLER_EVIDENCE_FILE), 'utf8'), /private-fixture/);
  assert.equal(readFileSync(path.join(f.directory, INSTALLER_CHECKSUM_FILE), 'utf8').trim().split('\n').length, 2);
  assert.throws(() => writeInstallerEvidence({ directory: f.directory, context }), /EEXIST/);
});

test('actual digest CLI emits a complete UTF-8 GitHub file command for ordinary build bytes', (t) => {
  const f = fixture(t);
  const outputFile = path.join(f.directory, 'github-output.txt');
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./installer-release.mjs', import.meta.url)), 'digest'], {
    cwd: f.directory, env: { ...process.env, INSTALLER_RELEASE_DIR: f.directory, GITHUB_OUTPUT: outputFile },
    encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const bytes = readFileSync(outputFile);
  assert.equal(bytes.toString('utf8'), `sha256=${f.expectedDigest}\n`);
  assert.equal(bytes.includes(0), false);
  assert.throws(() => writeInstallerDigest({ directory: f.directory }), /output file/);
  writeFileSync(path.join(f.directory, INSTALLER_FILE), '');
  assert.throws(() => writeInstallerDigest({ directory: f.directory, outputFile }), /nonempty/);
});

test('download verification CLI checks explicit release inputs without a checkout or CI environment', (t) => {
  const f = fixture(t);
  const execute = (inputs) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./installer-release.mjs', import.meta.url)), 'verify-download', ...inputs], {
      cwd: f.directory, env: { ...process.env, GITHUB_SHA: '', GITHUB_REF: '', GITHUB_REPOSITORY: '',
        GITHUB_WORKFLOW_REF: '', GITHUB_WORKFLOW_SHA: '', INSTALLER_RELEASE_DIR: 'unused-directory',
        EXPECTED_INSTALLER_SHA256: 'unused-digest' },
      encoding: 'utf8', windowsHide: true, timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout, /Downloaded installer verified/);
    return result.stderr;
  };
  const inputs = [f.directory, revision, version, f.expectedDigest];
  for (const invalid of [inputs.slice(0, 3), [...inputs, 'extra']]) {
    assert.match(execute(invalid), /verify-download requires/);
  }
  for (const mismatched of [[f.directory, 'b'.repeat(40), version, f.expectedDigest],
    [f.directory, revision, '3.46.4', f.expectedDigest],
    [f.directory, revision, version, 'b'.repeat(64)]]) {
    assert.match(execute(mismatched), /does not match the original executable/);
  }
  writeFileSync(path.join(f.directory, INSTALLER_FILE), 'tampered synthetic installer');
  assert.match(execute(inputs), /does not match the original executable/);
});

for (const [name, change] of [
  ['another repository', { repository: 'other/project' }],
  ['another checkout', { checkout: 'b'.repeat(40) }],
  ['main instead of a release tag', { ref: 'refs/heads/main' }],
  ['another release version', { version: '3.46.2' }],
  ['another signer source', { workflowSha: 'b'.repeat(40) }],
  ['another workflow', { workflowRef: 'other/project/.github/workflows/installer.yml@refs/tags/v3.46.3' }],
]) {
  test(`installer context refuses ${name}`, () => {
    assert.throws(() => installerSourceContext({ ...context, ...change }));
  });
}

for (const file of [INSTALLER_FILE, INSTALLER_EVIDENCE_FILE, INSTALLER_CHECKSUM_FILE]) {
  test(`installer verification refuses altered and missing ${file}`, (t) => {
    const f = fixture(t);
    writeFileSync(path.join(f.directory, file), 'altered fixture');
    assert.throws(() => validateInstallerEvidence(f));
    rmSync(path.join(f.directory, file));
    assert.throws(() => validateInstallerEvidence(f));
  });
}

test('installer evidence cannot move to another original digest, source or version', (t) => {
  const f = fixture(t);
  for (const change of [{ expectedDigest: undefined }, { expectedDigest: 'b'.repeat(64) },
    { revision: 'b'.repeat(40) }, { version: '3.46.4' }]) {
    assert.throws(() => validateInstallerEvidence({ ...f, ...change }));
  }
  const copied = structuredClone(f.evidence);
  copied.workflow.revision = 'b'.repeat(40);
  writeFileSync(path.join(f.directory, INSTALLER_EVIDENCE_FILE), JSON.stringify(copied));
  assert.throws(() => validateInstallerEvidence(f));
});

test('both signature checks require official hosted workflow, source digest and exact tag', (t) => {
  const f = fixture(t);
  const calls = [];
  verifyInstallerAttestations({ ...f, run: (command, args) => {
    calls.push(args);
    assert.equal(command, 'gh');
    assert.deepEqual(args.slice(0, 2), ['attestation', 'verify']);
    assert.equal(args[args.indexOf('--repo') + 1], 'mario-andreschak/FLUJO');
    assert.equal(args[args.indexOf('--source-digest') + 1], revision);
    assert.equal(args[args.indexOf('--signer-digest') + 1], revision);
    assert.equal(args[args.indexOf('--source-ref') + 1], `refs/tags/v${version}`);
    assert.deepEqual(args.filter(arg => ['--cert-identity', '--cert-identity-regex', '--signer-repo', '--signer-workflow'].includes(arg)), ['--cert-identity']);
    assert.equal(args[args.indexOf('--cert-identity') + 1], `https://github.com/mario-andreschak/FLUJO/.github/workflows/installer.yml@refs/tags/v${version}`);
    assert.equal(args[args.indexOf('--cert-oidc-issuer') + 1], 'https://token.actions.githubusercontent.com');
    assert.ok(args.includes('--deny-self-hosted-runners'));
  } });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((args) => path.basename(args[2])), [INSTALLER_FILE, INSTALLER_EVIDENCE_FILE]);
  let attempts = 0;
  assert.throws(() => verifyInstallerAttestations({ ...f, run: () => {
    if (++attempts === 2) throw new Error('metadata signature rejected');
  } }), /metadata signature rejected/);
  assert.equal(attempts, 2);
});

const workflowsDirectory = new URL('../.github/workflows/', import.meta.url);
function workflows() {
  return Object.fromEntries(readdirSync(workflowsDirectory).filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, YAML.parse(readFileSync(new URL(name, workflowsDirectory), 'utf8'))]));
}

test('installer workflow reuses immutable build bytes with tag-only signing/publication', () => {
  assertWorkflowContract(workflows());
});

test('every installer job has a time limit, the longest job chain fits inside the finalize child wait, and only an explicit dispatch starts the workflow', () => {
  const { on, jobs } = workflows()['installer.yml'];
  assert.deepEqual(Object.keys(on), ['workflow_dispatch'], 'finalize dispatches the installer on the tag; a pushed tag must not start a second run (#1619)');
  for (const [id, job] of Object.entries(jobs)) {
    assert.ok(Number.isInteger(job['timeout-minutes']) && job['timeout-minutes'] > 0, `${id} needs timeout-minutes, or a hung job runs for GitHub's 6 hours`);
  }
  const chain = new Map();
  const longest = (id) => {
    if (!chain.has(id)) {
      const needs = [jobs[id].needs ?? []].flat();
      chain.set(id, jobs[id]['timeout-minutes'] + Math.max(0, ...needs.map(longest)));
    }
    return chain.get(id);
  };
  const release = Math.max(...Object.keys(jobs).filter((id) => id !== 'clean-windows').map(longest));
  const npm = YAML.parse(readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8'));
  assert.ok(release + 30 <= ARTIFACT_WATCH_MS / 60_000, `the installer jobs can run ${release} minutes, too close to finalize's ${ARTIFACT_WATCH_MS / 60_000}-minute wait`);
  assert.ok(release + 30 <= npm.jobs.finalize['timeout-minutes'], 'the installer run must end well inside the finalize job');
  // Downloads from PowerShell Gallery and Chocolatey are tried three times before the job gives up.
  const prepare = readFileSync(new URL('./prepare-windows-installer-runner.ps1', import.meta.url), 'utf8');
  const downloads = [...Object.values(jobs).flatMap(({ steps }) => steps.map(({ run }) => run ?? '')), prepare]
    .filter((run) => /Install-Module|choco install|Repair-WinGetPackageManager/.test(run));
  assert.equal(downloads.length, 4);
  for (const run of downloads) assert.match(run, /for \(\$attempt = 1; ; \$attempt\+\+\)[\s\S]*\$attempt -ge 3[\s\S]*Start-Sleep -Seconds \(30 \* \$attempt\)/);
});

test('an older version finished after a newer tag never becomes the latest GitHub release', () => {
  const tags = (...versions) => versions.map((v, i) => `${String(i).repeat(40)}\trefs/tags/v${v}`).join('\n');
  assert.equal(isNewestRelease('3.49.5', tags('3.49.4', '3.49.5', '3.48.10')), true);
  assert.equal(isNewestRelease('3.49.5', tags('3.49.5', '3.49.6')), false);
  assert.equal(isNewestRelease('3.49.10', tags('3.49.9', '3.49.10')), true, 'numbers compare as numbers, not text');
  assert.equal(isNewestRelease('3.49.9', tags('3.49.10')), false);
  assert.equal(isNewestRelease('3.49.5', tags('3.50.0')), false);
  assert.equal(isNewestRelease('3.49.5', `${tags('3.49.5')}\n${'f'.repeat(40)}\trefs/tags/v9.0.0-beta.1\n${'e'.repeat(40)}\trefs/tags/v3.49.5^{}`), true,
    'only release tags count');
  const publish = workflows()['installer.yml'].jobs['installer-publish'].steps;
  const decide = publish.findIndex((step) => step.run === 'node scripts/installer-release.mjs latest');
  const attach = publish.findIndex((step) => step.uses?.startsWith('softprops/action-gh-release@'));
  assert.ok(decide >= 0 && decide < attach);
  assert.equal(publish[decide].id, 'latest');
  assert.equal(publish[attach].with.make_latest, '${{ steps.latest.outputs.make_latest }}');
});

test('installer validation retains explicit manual availability', () => {
  const files = workflows();
  delete files['installer.yml'].on.workflow_dispatch;
  assert.throws(() => assertWorkflowContract(files), /manual\/release-only/);
});
test('installer helper changes cannot introduce another automatic PR workflow', () => {
  const files = workflows();
  files['installer.yml'].on.pull_request = { paths: ['scripts/installer-release.mjs'] };
  assert.throws(() => assertWorkflowContract(files), /Only main integration verification/);
});

for (const job of ['installer-attest', 'installer-publish']) {
  test(`${job} refuses an unavailable runner context in its job environment`, () => {
    const files = workflows();
    files['installer.yml'].jobs[job].env.INSTALLER_RELEASE_DIR = '${{ runner.temp }}/flujo-installer-release';
    assert.throws(() => assertWorkflowContract(files), /declared workspace artifact directory/);
  });

  test(`${job} refuses downloading outside the directory used for byte validation`, () => {
    const files = workflows();
    files['installer.yml'].jobs[job].steps.find((step) => step.uses?.startsWith('actions/download-artifact@'))
      .with.path = 'other-directory';
    assert.throws(() => assertWorkflowContract(files), /declared workspace artifact directory/);
  });
}

for (const [name, change] of [
  ['build publication authority', (jobs) => { jobs['installer-build'].permissions = { contents: 'write' }; }],
  ['signing without installed acceptance', (jobs) => { jobs['installer-attest'].needs.pop(); }],
  ['optional installed acceptance', (jobs) => { jobs['installer-acceptance']['continue-on-error'] = true; }],
  ['reduced fresh Windows coverage', (jobs) => { jobs['installer-acceptance'].strategy.matrix.os = ['windows-2025']; }],
  ['skipped installed acceptance', (jobs) => { jobs['installer-acceptance'].if = 'false'; }],
  ['unbound installed acceptance bytes', (jobs) => { delete jobs['installer-acceptance'].env.EXPECTED_INSTALLER_SHA256; }],
  ['omitted real installation', (jobs) => { jobs['installer-acceptance'].steps = jobs['installer-acceptance'].steps.filter(step => !step.run?.startsWith('./scripts/verify-windows-install.ps1')); }],
  ['omitted missing-Node acceptance', (jobs) => { jobs['installer-acceptance'].steps.find(step => step.run?.startsWith('./scripts/verify-windows-install.ps1')).run = './scripts/verify-windows-install.ps1'; }],
  ['omitted older-Node acceptance', (jobs) => { jobs['installer-acceptance'].steps.find(step => step.run?.startsWith('./scripts/verify-windows-install.ps1')).run = "./scripts/verify-windows-install.ps1 -BootstrapNode:('${{ matrix.os }}' -eq 'windows-2025')"; }],
  ['signing on a pull request', (jobs) => { delete jobs['installer-attest'].if; }],
  ['mutable artifact selection', (jobs) => { delete jobs['installer-attest'].steps.find((s) => s.uses?.startsWith('actions/download-artifact@')).with['artifact-ids']; }],
  ['missing original digest', (jobs) => { delete jobs['installer-publish'].env.EXPECTED_INSTALLER_SHA256; }],
  ['publication without attestations', (jobs) => { jobs['installer-publish'].needs.pop(); }],
  ['optional byte validation', (jobs) => { jobs['installer-attest'].steps.find((s) => s.run === 'node scripts/installer-release.mjs validate')['continue-on-error'] = true; }],
  ['missing signature verification', (jobs) => { jobs['installer-publish'].steps = jobs['installer-publish'].steps.filter((s) => s.run !== 'node scripts/installer-release.mjs verify-signatures'); }],
  ['omitted final source check', (jobs) => { jobs['installer-publish'].steps = jobs['installer-publish'].steps.filter((s) => s.run !== 'node scripts/require-release-verification.mjs installer'); }],
  ['rebuilding before publication', (jobs) => { jobs['installer-publish'].steps.unshift({ run: 'npm run build' }); }],
]) {
  test(`installer workflow refuses ${name}`, () => {
    const files = workflows();
    change(files['installer.yml'].jobs);
    assert.throws(() => assertWorkflowContract(files));
  });
}

test('the installer relies on the full check for the packed MCP packages on Windows, so that check has them and nothing is published or tagged before it', () => {
  const files = workflows();
  const smoke = files['verify-full.yml'].jobs['mcp-artifact-smoke'];
  assert.ok(smoke.strategy.matrix.os.includes('windows-latest'));
  assert.ok(files['verify-full.yml'].jobs.verification.needs.includes('mcp-artifact-smoke'), 'a full check passes only with them');
  const refuses = (change, why) => { const broken = workflows(); change(broken['verify-full.yml'].jobs); assert.throws(() => assertWorkflowContract(broken), why); };
  refuses((jobs) => { jobs['mcp-artifact-smoke'].strategy.matrix.os = ['ubuntu-latest']; }, /mcp-artifact-smoke must run after production-build on the same systems/);
  for (const command of ['npm run smoke:mcp-artifacts', 'install-browser.test.mjs', 'npm run test:mcp-process-boundary']) {
    refuses((jobs) => { jobs['mcp-artifact-smoke'].steps = jobs['mcp-artifact-smoke'].steps.filter((step) => !step.run?.includes(command)); }, /mcp-artifact-smoke must/);
  }
  // The installer is built only on the tag the npm run makes, and that run asks for the full check of the commit it releases.
  const unproven = (change) => { const broken = workflows(); change(broken['publish-npm.yml'].jobs, broken['publish-npm.yml']); assert.throws(() => assertWorkflowContract(broken), /publish-npm\.yml\/\w[\w-]* must (?:run|wait for)/); };
  unproven((jobs) => { delete jobs.proof; });
  unproven((jobs) => { jobs.proof['continue-on-error'] = true; });
  unproven((jobs) => { jobs.proof.steps.at(-1).if = 'false'; });
  unproven((jobs) => { jobs.proof.steps.at(-1).env.RELEASE_UNPROVEN = 'true'; });
  unproven((jobs, workflow) => { workflow.on.workflow_dispatch.inputs.unproven.default = true; });
  unproven((jobs) => { jobs.prepare.needs = 'preflight'; jobs['verify-main'].needs = 'preflight'; });
  unproven((jobs) => { jobs.finalize.if = '${{ always() && !inputs.diagnose_oidc }}'; });
});

test('a second build of a tag never replaces the installer its release already carries (#1683)', () => {
  const digest = 'c'.repeat(64);
  const release = (assets) => ({ tag_name: 'v3.49.5', assets });
  assert.equal(assertInstallerReplaceable(null, digest), 'none');
  assert.equal(assertInstallerReplaceable(release([{ name: 'SHA256SUMS', digest: 'sha256:x' }]), digest), 'none');
  assert.equal(assertInstallerReplaceable(release([{ name: INSTALLER_FILE, digest: `sha256:${digest}` }]), digest), 'same', 'a rerun reuses the same build');
  assert.throws(() => assertInstallerReplaceable(release([{ name: INSTALLER_FILE, digest: `sha256:${'d'.repeat(64)}` }]), digest), /already carries another flujo-setup\.exe/);
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/installer.yml', import.meta.url), 'utf8'));
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.match(workflow.concurrency.group, /github\.ref/);
  const steps = workflow.jobs['installer-publish'].steps;
  const keep = steps.findIndex((step) => step.run === 'node scripts/installer-release.mjs replaceable');
  const attach = steps.findIndex((step) => /action-gh-release/.test(step.uses ?? ''));
  assert.ok(keep >= 0 && keep < attach, 'the check runs before the files are attached');
});

test('a half-uploaded installer left by an earlier try never blocks a rerun (#1683)', () => {
  const digest = 'c'.repeat(64);
  assert.equal(assertInstallerReplaceable({ tag_name: 'v3.49.5', assets: [{ name: INSTALLER_FILE, state: 'open', digest: null }] }, digest), 'none');
  assert.equal(assertInstallerReplaceable({ tag_name: 'v3.49.5', assets: [{ name: INSTALLER_FILE, state: 'uploaded', digest: null }] }, digest), 'none');
  assert.throws(() => assertInstallerReplaceable({ tag_name: 'v3.49.5', assets: [{ name: INSTALLER_FILE, state: 'uploaded', digest: `sha256:${'d'.repeat(64)}` }] }, digest));
});
