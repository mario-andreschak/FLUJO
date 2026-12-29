import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { diagnoseOidc, redactDiagnostic } from './npm-oidc-diagnostic.mjs';
import {
  PUBLIC_PACKAGES,
  PUBLISHED_VISIBILITY_MINIMUM_MS,
  PUBLISHED_VISIBILITY_TIMEOUT_MS,
  ARTIFACT_RERUNS,
  ARTIFACT_WATCH_MS,
  OLDER_DIST_TAG,
  RELEASE_INVENTORY_ASSETS,
  assertMainContains,
  assertOidcOnly,
  assertReleaseContext,
  finalizeCandidate,
  TAG_REFUSED,
  childRunToFollow,
  tagCommand,
  tagWasRefused,
  prepareCandidate,
  publishCandidate,
  readPublishedIntegrity,
  releaseTagCommit,
  runReleaseCommand,
  runReleasePhase,
  validateCandidate,
} from './npm-release.mjs';
import { readAttemptFailure } from './release-failure.mjs';

const SHA = 'a'.repeat(40);
const VERSION = '3.40.1';
const REPOSITORY = 'mario-andreschak/FLUJO';
const REGISTRY = 'https://registry.npmjs.org';
const removeFixture = (directory) => {
  const resolved = path.resolve(directory);
  assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
  assert.ok(path.basename(resolved).startsWith('flujo-npm-'));
  rmSync(resolved, { recursive: true, force: true });
};
const releaseEnvironment = () => ({
  GITHUB_REPOSITORY: REPOSITORY,
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: SHA,
  RELEASE_SHA: SHA,
  RELEASE_VERSION: VERSION,
});

function fixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'flujo-npm-candidate-'));
  t.after(() => removeFixture(directory));
  const packages = PUBLIC_PACKAGES.map((name, index) => {
    const filename = `package-${index}.tgz`;
    const bytes = Buffer.from(`immutable candidate fixture for ${name}@${VERSION}`);
    writeFileSync(path.join(directory, filename), bytes);
    return { name, filename, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` };
  });
  const manifest = { schemaVersion: 1, revision: SHA, version: VERSION, packages };
  const save = () => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
  save();
  return { directory, manifest, save };
}

const missingPackage = () => Object.assign(new Error('package version does not exist'), {
  stdout: JSON.stringify({ error: { code: 'E404', summary: 'No matching version found' } }),
});

test('the real release command boundary retains large JSON inventories and native failure details', () => {
  const output = runReleaseCommand(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({inventory:"x".repeat(2*1024*1024)}))']);
  assert.equal(JSON.parse(output).inventory.length, 2 * 1024 * 1024);
  assert.throws(() => runReleaseCommand(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({error:{code:"E404"}}));process.exit(9)']), error => {
    assert.match(error.message, /Release command .* -e failed/);
    assert.equal(error.status, 9);
    assert.equal(JSON.parse(error.stdout).error.code, 'E404');
    return true;
  });
});

test('a command that fails keeps its error output out of the job log until somebody reports it; a command that passes shows it', () => {
  const says = (text, code) => JSON.stringify(`console.error(${JSON.stringify(text)});process.exit(${code})`);
  const calls = `import { runReleaseCommand } from ${JSON.stringify(new URL('./npm-release.mjs', import.meta.url).href)};
    const run = (script) => runReleaseCommand(process.execPath, ['-e', script]);
    try { run(${says('Get "https://x.example/log?sig=secret": unknown blob', 1)}); } catch (error) { console.log(JSON.stringify({ message: error.message, stderr: error.stderr })); }
    run(${says('npm warn old lockfile', 0)});`;
  const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', calls], { encoding: 'utf8' });
  assert.equal(stderr.trim(), 'npm warn old lockfile');
  const error = JSON.parse(stdout);
  assert.equal(error.stderr.trim(), 'Get "https://x.example/log": unknown blob');
  assert.match(error.message, /^Release command .* failed: Command failed: [\s\S]*\nGet "https:\/\/x\.example\/log": unknown blob$/);
});

test('the release includes all four standalone MCP packages followed by the app', () => {
  assert.deepEqual(PUBLIC_PACKAGES, [
    '@mario.andreschak/mcp-flujo', '@mario.andreschak/mcp-filesystem',
    '@mario.andreschak/mcp-bash', '@mario.andreschak/mcp-browser', 'flujo-ai',
  ]);
});

function registryRunner(manifest, initial = new Map(), { latest = null } = {}) {
  const published = new Map(initial);
  const commands = [];
  const run = (command, args) => {
    commands.push({ command, args });
    assert.equal(command, 'npm', 'the publishing primitive must not execute git or shell commands');
    const registryIndex = args.indexOf('--registry');
    assert.ok(registryIndex >= 0, 'registry reads and writes must specify the registry');
    assert.equal(args[registryIndex + 1], REGISTRY, 'registry reads and writes must target the exact public npm registry');
    if (args[0] === 'view' && args[2] === 'dist-tags.latest') {
      if (!latest) throw missingPackage();
      return JSON.stringify(latest);
    }
    if (args[0] === 'view') {
      const key = args.find((argument) => argument.includes(`@${VERSION}`));
      assert.ok(key, 'registry lookups must use the exact release version');
      if (!published.has(key)) throw missingPackage();
      return JSON.stringify(published.get(key));
    }
    assert.equal(args[0], 'publish');
    assert.ok(args.includes('--ignore-scripts'), 'publishing may not rebuild a verified artifact');
    assert.ok(args.includes('--access') && args.includes('public'));
    const filename = args.find((argument) => argument.endsWith('.tgz'));
    const entry = manifest.packages.find((candidate) => candidate.filename === path.basename(filename));
    assert.ok(entry, 'only manifest artifacts may be published');
    published.set(`${entry.name}@${VERSION}`, entry.integrity);
    return '';
  };
  return { run, commands, published };
}

// flujo-ai pins the MCP versions: a failed MCP batch may have written the other
// MCP packages back to back, but never the app.
function assertOnlyMcpWritten(registry, manifest) {
  const written = registry.commands.filter(({ args }) => args[0] === 'publish').map(({ args }) => path.basename(args.find((argument) => argument.endsWith('.tgz'))));
  assert.deepEqual(written, manifest.packages.filter(({ name }) => name !== 'flujo-ai').map(({ filename }) => filename));
}

test('only an exact main checkout in the official Actions repository can publish', () => {
  const commands = [];
  assertReleaseContext({
    env: releaseEnvironment(), version: VERSION,
    run: (command, args) => { commands.push({ command, args }); return SHA; },
  });
  assert.ok(commands.some(({ command, args }) => command === 'git' && args.includes('HEAD')));
});

for (const [field, value] of [
  ['GITHUB_REPOSITORY', 'fork/FLUJO'],
  ['GITHUB_EVENT_NAME', 'pull_request'],
  ['GITHUB_EVENT_NAME', 'push'],
  ['GITHUB_REF', 'refs/pull/1/merge'],
  ['GITHUB_REF', 'refs/heads/hackathon'],
  ['GITHUB_SHA', 'b'.repeat(40)],
  ['RELEASE_SHA', 'b'.repeat(40)],
  ['RELEASE_SHA', 'not-a-commit'],
  ['RELEASE_VERSION', '3.40.2'],
  ['RELEASE_VERSION', '3.40.1-rc.1'],
]) {
  test(`publication rejects mismatched ${field} (${value})`, () => {
    assert.throws(() => assertReleaseContext({
      env: { ...releaseEnvironment(), [field]: value }, version: VERSION, run: () => SHA,
    }));
  });
}

test('publication rejects a checkout different from the workflow revision', () => {
  assert.throws(() => assertReleaseContext({ env: releaseEnvironment(), version: VERSION, run: () => 'b'.repeat(40) }));
});

const oidcEnvironment = () => ({
  GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted',
  GITHUB_WORKFLOW_REF: `${REPOSITORY}/.github/workflows/publish-npm.yml@refs/heads/main`,
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.example.invalid',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic-job-token',
});

test('publishing requires the dedicated GitHub-hosted OIDC workflow', () => {
  assertOidcOnly(oidcEnvironment());
  for (const [field, value] of [
    ['GITHUB_ACTIONS', 'false'],
    ['RUNNER_ENVIRONMENT', 'self-hosted'],
    ['GITHUB_WORKFLOW_REF', `${REPOSITORY}/.github/workflows/verify.yml@refs/heads/main`],
    ['GITHUB_WORKFLOW_REF', `${REPOSITORY}/.github/workflows/publish-npm.yml@refs/heads/hackathon`],
    ['ACTIONS_ID_TOKEN_REQUEST_URL', ''],
    ['ACTIONS_ID_TOKEN_REQUEST_TOKEN', ''],
    ['NODE_AUTH_TOKEN', 'synthetic-legacy-npm-token'],
    ['NPM_TOKEN', 'synthetic-legacy-npm-token'],
  ]) {
    assert.throws(() => assertOidcOnly({ ...oidcEnvironment(), [field]: value }), `invalid ${field} must stop publication`);
  }
});

test('OIDC diagnostics exchange fresh package-specific identities without publishing or exposing tokens', async () => {
  const identity = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ repository: REPOSITORY, sha: SHA, workflow_ref: `${REPOSITORY}/.github/workflows/publish-npm.yml@refs/heads/main` })).toString('base64url')}.signature`;
  const requests = [];
  const report = await diagnoseOidc({ env: { ...oidcEnvironment(), CI: 'true' }, request: async (url, options) => {
    requests.push({ url: String(url), method: options.method ?? 'GET', headers: options.headers });
    if (!options.method) return { ok: true, status: 200, json: async () => ({ value: identity }) };
    assert.equal(options.method, 'POST');
    assert.ok(String(url).includes('/oidc/token/exchange/package/'));
    return { ok: true, status: 200, json: async () => ({ token: 'npm_sensitiveExchangeToken' }) };
  } });
  assert.equal(requests.length, PUBLIC_PACKAGES.length * 2);
  assert.equal(report.results.every(result => result.authenticated), true);
  assert.deepEqual(report.results.map(result => result.name), PUBLIC_PACKAGES);
  assert.ok(requests.filter(item => item.method === 'GET').every(item => new URL(item.url).searchParams.get('audience') === 'npm:registry.npmjs.org'));
  assert.deepEqual(requests.filter(item => item.method === 'POST').map(item => item.url),
    PUBLIC_PACKAGES.map(name => `${REGISTRY}/-/npm/v1/oidc/token/exchange/package/${encodeURIComponent(name)}`));
  assert.equal(JSON.stringify(report).includes(identity), false);
  assert.equal(JSON.stringify(report).includes('npm_sensitiveExchangeToken'), false);
});

test('OIDC diagnostics expose rejected exchanges safely and do not treat a response without token as authentication', async () => {
  const identity = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from('{}').toString('base64url')}.signature`;
  let exchange = 0;
  const report = await diagnoseOidc({ env: { ...oidcEnvironment(), CI: 'false', NPM_ID_TOKEN: 'unexpected-override' }, request: async (_url, options) => {
    if (!options.method) return { ok: true, status: 200, json: async () => ({ value: identity }) };
    exchange++;
    return { ok: exchange !== 1, status: exchange === 1 ? 403 : 200, json: async () => ({ message: `Rejected Bearer ${identity}; npm_sensitiveExchangeToken` }) };
  } });
  assert.equal(report.results.some(result => result.authenticated), false);
  assert.equal(report.context.ci, 'false');
  assert.equal(report.context.inheritedNpmIdToken, true);
  assert.equal(report.results[0].status, 403);
  assert.equal(JSON.stringify(report).includes(identity), false);
  assert.equal(JSON.stringify(report).includes('npm_sensitiveExchangeToken'), false);
  assert.equal(redactDiagnostic('x'.repeat(2000)).length, 1024);
});

test('OIDC identity rejection never reaches the npm exchange', async () => {
  const report = await diagnoseOidc({ env: oidcEnvironment(), request: async (_url, options) => {
    assert.equal(options.method, undefined);
    return { ok: false, status: 403, json: async () => ({ message: 'Permission denied' }) };
  } });
  assert.equal(report.results.length, PUBLIC_PACKAGES.length);
  assert.equal(report.results.every(result => result.stage === 'github-identity' && !result.authenticated), true);
});

test('OIDC diagnostics redact opaque credentials reflected by the issuer and exchange', async () => {
  const identity = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from('{}').toString('base64url')}.signature`;
  const env = { ...oidcEnvironment(), NPM_ID_TOKEN: 'opaque-inherited-token' };
  const token = 'opaque-exchange-secret_XYZ';
  const report = await diagnoseOidc({ env, request: async (_url, options) => {
    if (!options.method) return { ok: true, status: 200, json: async () => ({ value: identity }) };
    return { ok: false, status: 403, json: async () => ({ token,
      message: [env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, env.NPM_ID_TOKEN, identity, token].join(' ') }) };
  } });
  for (const secret of [env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, env.NPM_ID_TOKEN, identity, token]) {
    assert.equal(JSON.stringify(report).includes(secret), false);
  }
  assert.equal(report.results.every(result => !result.authenticated && result.message.includes('[redacted credential]')), true);
  assert.equal(redactDiagnostic('opaque-token-long opaque-token', ['opaque-token', 'opaque-token-long']), '[redacted credential] [redacted credential]');
});

test('OIDC diagnostics retain successful results and continue after transport, JSON and identity failures', async () => {
  const identity = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from('{}').toString('base64url')}.signature`;
  let packageIndex = -1;
  const report = await diagnoseOidc({ env: oidcEnvironment(), request: async (_url, options) => {
    if (!options.method) {
      packageIndex++;
      if (packageIndex === 2) return { ok: true, status: 200, json: async () => { throw new SyntaxError('Non-JSON issuer response synthetic-job-token'); } };
      return { ok: true, status: 200, json: async () => ({ value: packageIndex === 3 ? 'malformed-opaque-identity' : identity }) };
    }
    if (packageIndex === 1) throw new Error(`Exchange request timed out: ${identity}`);
    return { ok: true, status: 200, json: async () => ({ token: 'opaque-exchange-token' }) };
  } });
  assert.deepEqual(report.results.map(result => result.name), PUBLIC_PACKAGES);
  assert.deepEqual(report.results.map(result => result.authenticated), [true, false, false, false, true]);
  assert.equal(report.results[1].stage, 'npm-exchange');
  assert.equal(report.results[1].status, null);
  assert.equal(report.results[2].stage, 'github-identity');
  assert.equal(report.results[2].status, 200);
  for (const secret of ['synthetic-job-token', identity, 'malformed-opaque-identity', 'opaque-exchange-token']) {
    assert.equal(JSON.stringify(report).includes(secret), false);
  }
});

test('main may move on by adding commits, but a rewritten main or a bad commit id refuses (#1660)', () => {
  const asked = [];
  const answering = (status) => (command, args) => { asked.push([command, ...args]); return status; };
  for (const status of ['identical', 'ahead']) assertMainContains(answering(status), SHA);
  assert.deepEqual(asked[0], ['gh', 'api', `repos/${REPOSITORY}/compare/${SHA}...main`, '--jq', '.status']);
  for (const status of ['diverged', 'behind', '']) {
    assert.throws(() => assertMainContains(answering(status), SHA), /no longer contains this release/);
  }
  assert.throws(() => assertMainContains(() => assert.fail('a bad id is never sent to GitHub'), 'main'), /compare status invalid/);
});

// The phases before publishing run while others keep merging; only a rewritten main stops them (#1660).
function phaseRunner(compare) {
  const asked = [];
  const run = (command, args) => {
    asked.push([command, ...args]);
    if (command === 'git') return SHA;
    assert.equal(args[1], `repos/${REPOSITORY}/compare/${SHA}...main`);
    return typeof compare === 'function' ? compare() : compare;
  };
  return { run, compares: () => asked.filter(([command]) => command === 'gh').length };
}

test('the check and prepare phases go on when main moved ahead and refuse when main was rewritten (#1660)', async (t) => {
  const env = { ...releaseEnvironment(), RELEASE_ARTIFACT_DIR: mkdtempSync(path.join(tmpdir(), 'flujo-npm-phase-')) };
  t.after(() => rmSync(env.RELEASE_ARTIFACT_DIR, { recursive: true, force: true }));
  for (const compare of ['identical', 'ahead']) {
    await runReleasePhase({ phase: 'check', env, version: VERSION, run: phaseRunner(compare).run });
    const steps = [];
    const github = phaseRunner(compare);
    await runReleasePhase({ phase: 'prepare', env, version: VERSION, run: github.run,
      verifyRevision: ({ directory, version }) => steps.push(['verify', directory, version]), assertVerified: (sha) => steps.push(['verified', sha]) });
    assert.deepEqual(steps, [['verify', env.RELEASE_ARTIFACT_DIR, VERSION], ['verified', SHA]]);
    assert.equal(github.compares(), 2, 'main is checked before and after the long preparation');
  }
  for (const compare of ['diverged', 'behind']) {
    await assert.rejects(runReleasePhase({ phase: 'check', env, version: VERSION, run: phaseRunner(compare).run }), /no longer contains this release/);
    const answers = ['ahead', compare];
    const steps = [];
    await assert.rejects(runReleasePhase({ phase: 'prepare', env, version: VERSION, run: phaseRunner(() => answers.shift()).run,
      verifyRevision: () => steps.push('verify'), assertVerified: () => steps.push('verified') }), new RegExp(`compare status ${compare}`));
    assert.deepEqual(steps, ['verify'], 'main rewritten during preparation still refuses before the revision counts as verified');
  }
  await assert.rejects(runReleasePhase({ phase: 'bogus', env, version: VERSION, run: phaseRunner('ahead').run }), /Expected check, prepare/);
});

test('only an explicit npm E404 means an unpublished immutable version', () => {
  assert.equal(readPublishedIntegrity(() => { throw missingPackage(); }, PUBLIC_PACKAGES[0], VERSION), null);
  assert.equal(readPublishedIntegrity(() => {
    throw Object.assign(new Error('missing'), { stderr: 'npm error code E404\nnpm error missing version' });
  }, PUBLIC_PACKAGES[0], VERSION), null);
  for (const failure of [
    Object.assign(new Error('credentials expired'), { stdout: JSON.stringify({ error: { code: 'E401' } }) }),
    Object.assign(new Error('registry unavailable'), { stderr: 'npm error code E503' }),
    new Error('opaque failure mentioning E404 in an unrelated message'),
    Object.assign(new Error('malformed metadata'), { stdout: '{broken JSON' }),
  ]) {
    assert.throws(() => readPublishedIntegrity(() => { throw failure; }, PUBLIC_PACKAGES[0], VERSION), (error) => error === failure);
  }
});

test('a successful npm response without an integrity value is not evidence of an unpublished version', () => {
  for (const response of ['', 'null', '{}', '[]']) {
    assert.throws(() => readPublishedIntegrity(() => response, PUBLIC_PACKAGES[0], VERSION));
  }
});

test('registry integrity reads force online revalidation and bound a failed request', () => {
  const integrity = `sha512-${createHash('sha512').update('registry fixture').digest('base64')}`;
  const result = readPublishedIntegrity((command, args, options) => {
    assert.equal(command, 'npm');
    assert.equal(args[0], 'view');
    assert.ok(args.includes(`${PUBLIC_PACKAGES[0]}@${VERSION}`));
    for (const flag of ['--prefer-online', '--prefer-offline=false', '--offline=false', '--fetch-retries=0', '--fetch-timeout=10000']) {
      assert.ok(args.includes(flag), `${flag} must override inherited npm preferences`);
    }
    assert.equal(options.timeout, 15_000);
    return JSON.stringify(integrity);
  }, PUBLIC_PACKAGES[0], VERSION);
  assert.equal(result, integrity);
});

test('candidate identity and every artifact checksum are verified before publication', (t) => {
  const candidate = fixture(t);
  validateCandidate({ directory: candidate.directory, sha: SHA, version: VERSION });
  writeFileSync(path.join(candidate.directory, candidate.manifest.packages[2].filename), 'changed bytes after verification');
  assert.throws(() => validateCandidate({ directory: candidate.directory, sha: SHA, version: VERSION }));
});

test('packing checks every npm package name and version before producing a resumable candidate', (t) => {
  const candidate = fixture(t);
  const commands = [];
  let packageIndex = 0;
  const run = (command, args) => {
    commands.push({ command, args });
    assert.equal(command, 'npm');
    assert.equal(args[0], 'pack');
    assert.ok(args.includes('--ignore-scripts'));
    const entry = candidate.manifest.packages[packageIndex++];
    if (entry.name === 'flujo-ai') assert.ok(!args.includes('--workspace'));
    else assert.ok(args.includes('--workspace') && args.includes(entry.name));
    return JSON.stringify([{ ...entry, version: VERSION }]);
  };
  const result = prepareCandidate({ run, directory: candidate.directory, sha: SHA, version: VERSION });
  assert.deepEqual(result, candidate.manifest);
  assert.equal(commands.length, PUBLIC_PACKAGES.length);
});

for (const [field, value] of [['name', '@attacker/package'], ['version', '3.40.2']]) {
  test(`packing refuses an artifact with an unexpected ${field}`, (t) => {
    const directory = mkdtempSync(path.join(tmpdir(), 'flujo-npm-pack-'));
    t.after(() => removeFixture(directory));
    let commands = 0;
    assert.throws(() => prepareCandidate({
      directory, sha: SHA, version: VERSION,
      run: () => {
        commands += 1;
        return JSON.stringify([{ name: PUBLIC_PACKAGES[0], version: VERSION, filename: 'candidate.tgz', integrity: 'sha512-fake', [field]: value }]);
      },
    }));
    assert.equal(commands, 1);
    assert.equal(existsSync(path.join(directory, 'manifest.json')), false);
  });
}

for (const [label, mutate] of [
  ['revision', (manifest) => { manifest.revision = 'b'.repeat(40); }],
  ['version', (manifest) => { manifest.version = '3.40.2'; }],
  ['schema', (manifest) => { manifest.schemaVersion = 2; }],
  ['missing package', (manifest) => { manifest.packages.pop(); }],
  ['duplicate package', (manifest) => { manifest.packages[1].name = manifest.packages[0].name; }],
  ['unexpected package', (manifest) => { manifest.packages[0].name = '@attacker/package'; }],
  ['package order', (manifest) => { manifest.packages.reverse(); }],
  ['path traversal', (manifest) => { manifest.packages[0].filename = '../outside.tgz'; }],
  ['Windows path traversal', (manifest) => { manifest.packages[0].filename = '..\\outside.tgz'; }],
  ['absolute path', (manifest) => { manifest.packages[0].filename = path.resolve('outside.tgz'); }],
]) {
  test(`candidate rejects ${label} tampering`, (t) => {
    const candidate = fixture(t);
    mutate(candidate.manifest);
    candidate.save();
    assert.throws(() => validateCandidate({ directory: candidate.directory, sha: SHA, version: VERSION }));
  });
}

test('fresh publication uses each original artifact and publishes the app after all MCP packages', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  let mainChecks = 0;
  const result = await publishCandidate({
    run: registry.run, directory: candidate.directory, sha: SHA, version: VERSION,
    assertCurrent: () => { mainChecks += 1; },
  });
  assert.deepEqual(result, PUBLIC_PACKAGES.map((name) => ({ name, published: true })));
  assert.ok(mainChecks >= PUBLIC_PACKAGES.length, 'main must be checked before every publish');
  const artifacts = registry.commands.filter(({ args }) => args[0] === 'publish').map(({ args }) => path.basename(args.find((argument) => argument.endsWith('.tgz'))));
  assert.deepEqual(artifacts, candidate.manifest.packages.map(({ filename }) => filename));
  assert.equal(PUBLIC_PACKAGES.at(-1), 'flujo-ai');
});

test('a partial release resumes only missing packages and skips identical published bytes', async (t) => {
  const candidate = fixture(t);
  const initial = new Map(candidate.manifest.packages.slice(0, 2).map(({ name, integrity }) => [`${name}@${VERSION}`, integrity]));
  const registry = registryRunner(candidate.manifest, initial);
  const result = await publishCandidate({
    run: registry.run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
  });
  assert.deepEqual(result, PUBLIC_PACKAGES.map((name, index) => ({ name, published: index >= 2 })));
  assert.equal(registry.commands.filter(({ args }) => args[0] === 'publish').length, PUBLIC_PACKAGES.length - 2);
});

test('retry after a mid-release failure reuses the artifact set and does not republish earlier packages', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  let failed = false;
  const run = (command, args, options) => {
    if (args[0] === 'publish' && args.some((argument) => path.basename(argument) === candidate.manifest.packages[2].filename) && !failed) {
      failed = true;
      throw new Error('temporary npm publishing failure');
    }
    return registry.run(command, args, options);
  };
  const options = { run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {} };
  await assert.rejects(() => publishCandidate(options), /temporary npm publishing failure/);
  assert.deepEqual(await publishCandidate(options), PUBLIC_PACKAGES.map((name, index) => ({ name, published: index >= 2 })));
  const publishedArtifacts = registry.commands.filter(({ args }) => args[0] === 'publish').map(({ args }) => path.basename(args.find((argument) => argument.endsWith('.tgz'))));
  assert.deepEqual(publishedArtifacts, candidate.manifest.packages.map(({ filename }) => filename));
});

test('a published version with different bytes aborts before any further publication', async (t) => {
  const candidate = fixture(t);
  const first = candidate.manifest.packages[0];
  const registry = registryRunner(candidate.manifest, new Map([[`${first.name}@${VERSION}`, 'sha512-conflicting-immutable-content']]));
  await assert.rejects(() => publishCandidate({
    run: registry.run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
  }));
  assert.equal(registry.commands.filter(({ args }) => args[0] === 'publish').length, 0);
});

test('a successful publish command cannot advance the release without matching registry readback', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const first = candidate.manifest.packages[0];
  const run = (command, args, options) => {
    const result = registry.run(command, args, options);
    if (args[0] === 'publish') registry.published.set(`${first.name}@${VERSION}`, `sha512-${createHash('sha512').update('different registry bytes').digest('base64')}`);
    return result;
  };
  await assert.rejects(() => publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
    wait: async () => assert.fail('a conflicting registry integrity must never be retried'),
  }));
  assertOnlyMcpWritten(registry, candidate.manifest);
});

test('a missing post-publish MCP version becomes visible before the app is published', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const firstKey = `${PUBLIC_PACKAGES[0]}@${VERSION}`;
  const waits = [];
  let missingReadbacks = 0;
  let elapsed = 0;
  const run = (command, args, options) => {
    if (args[0] === 'view' && args.includes(firstKey) && registry.published.has(firstKey) && missingReadbacks++ < 73) {
      // A fresh server response can still omit a successfully written version.
      assert.ok(args.includes('--prefer-online'));
      assert.ok(args.includes('--offline=false') && args.includes('--prefer-offline=false'));
      throw missingPackage();
    }
    return registry.run(command, args, options);
  };
  const result = await publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
    now: () => elapsed,
    wait: async (delay) => {
      assert.equal(registry.published.has(`flujo-ai@${VERSION}`), false, 'the app must wait for every MCP integrity confirmation');
      assert.equal(registry.published.size, PUBLIC_PACKAGES.length - 1, 'MCP packages are written back to back before any propagation wait');
      elapsed += delay;
      waits.push(delay);
    },
  });
  assert.deepEqual(waits, Array(73).fill(10_000));
  assert.equal(elapsed, 730_000);
  assert.deepEqual(result, PUBLIC_PACKAGES.map((name) => ({ name, published: true })));
  assert.equal(registry.commands.filter(({ args }) => args[0] === 'publish').length, PUBLIC_PACKAGES.length);
});

test('a version npm shows only twenty minutes after accepting it is still confirmed (#1624)', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  let elapsed = 0;
  const run = (command, args, options) => {
    if (args[0] === 'view' && args.includes(`flujo-ai@${VERSION}`) && registry.published.has(`flujo-ai@${VERSION}`) && elapsed < 20 * 60_000) {
      throw missingPackage();
    }
    return registry.run(command, args, options);
  };
  const result = await publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
    now: () => elapsed, wait: async (delay) => { elapsed += delay; },
  });
  assert.deepEqual(result, PUBLIC_PACKAGES.map((name) => ({ name, published: true })));
  assert.ok(elapsed >= 20 * 60_000 && elapsed < 22 * 60_000, 'after the first quarter hour it checks once a minute');
});

test('the MCP packages and the app share one visibility deadline, and the app still gets its minimum (#1624)', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const firstKey = `${PUBLIC_PACKAGES[0]}@${VERSION}`;
  let elapsed = 0;
  let appUploadedAt;
  const run = (command, args, options) => {
    if (args[0] === 'publish' && path.basename(args[1]) === candidate.manifest.packages.find(({ name }) => name === 'flujo-ai').filename) appUploadedAt = elapsed;
    if (args[0] === 'view' && registry.published.has(args[1]) && (args[1] === `flujo-ai@${VERSION}` || (args[1] === firstKey && elapsed < 100 * 60_000))) {
      throw missingPackage();
    }
    return registry.run(command, args, options);
  };
  await assert.rejects(() => publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
    now: () => elapsed, wait: async (delay) => { elapsed += delay; },
  }), new RegExp(`npm accepted flujo-ai@${VERSION} but still does not show it after 30 minutes`));
  assert.ok(appUploadedAt >= 100 * 60_000, 'the app is uploaded only after every MCP package shows');
  assert.equal(elapsed, appUploadedAt + PUBLISHED_VISIBILITY_MINIMUM_MS, 'past the shared two hours, the app still gets its own half hour');
});

test('a resume that only uploads the app waits for it from its own upload (#1624)', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest, new Map(candidate.manifest.packages
    .filter(({ name }) => name !== 'flujo-ai').map(({ name, integrity }) => [`${name}@${VERSION}`, integrity])));
  let elapsed = 0;
  const run = (command, args, options) => {
    if (args[0] === 'view' && args[1] === `flujo-ai@${VERSION}` && registry.published.has(args[1]) && elapsed < 20 * 60_000) throw missingPackage();
    return registry.run(command, args, options);
  };
  const result = await publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
    now: () => elapsed, wait: async (delay) => { elapsed += delay; },
  });
  assert.deepEqual(result, PUBLIC_PACKAGES.map((name) => ({ name, published: name === 'flujo-ai' })));
  assert.deepEqual(registry.commands.filter(({ args }) => args[0] === 'publish').length, 1);
});

test('persistent missing readback stops after two hours and resumes the original artifacts without republishing', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const firstKey = `${PUBLIC_PACKAGES[0]}@${VERSION}`;
  let elapsed = 0;
  let readbacks = 0;
  let waits = 0;
  const run = (command, args, options) => {
    if (args[0] === 'view' && args.includes(firstKey) && registry.published.has(firstKey)) {
      readbacks += 1;
      throw missingPackage();
    }
    return registry.run(command, args, options);
  };
  await assert.rejects(() => publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
    now: () => elapsed, wait: async (delay) => { elapsed += delay; waits += 1; },
  }), new RegExp(`npm accepted ${PUBLIC_PACKAGES[0]}@${VERSION} but still does not show it after 120 minutes\\. Resume the original release run's failed jobs`));
  assert.equal(PUBLISHED_VISIBILITY_TIMEOUT_MS, 120 * 60_000);
  // Every ten seconds for the first quarter hour, then once a minute.
  assert.equal(waits, 90 + 105);
  assert.equal(readbacks, waits + 1);
  assert.equal(elapsed, PUBLISHED_VISIBILITY_TIMEOUT_MS);
  assertOnlyMcpWritten(registry, candidate.manifest);
  assert.deepEqual(await publishCandidate({
    run: registry.run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
  }), PUBLIC_PACKAGES.map((name) => ({ name, published: name === 'flujo-ai' })));
  assert.deepEqual(registry.commands.filter(({ args }) => args[0] === 'publish').map(({ args }) => path.basename(args[1])),
    candidate.manifest.packages.map(({ filename }) => filename));
});

test('slow missing responses consume the readback deadline instead of extending every delay', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const firstKey = `${PUBLIC_PACKAGES[0]}@${VERSION}`;
  let elapsed = 0;
  const waits = [];
  let readbacks = 0;
  const run = (command, args, options) => {
    if (args[0] === 'view' && args.includes(firstKey) && registry.published.has(firstKey)) {
      elapsed += 4_000_000;
      readbacks += 1;
      throw missingPackage();
    }
    return registry.run(command, args, options);
  };
  await assert.rejects(() => publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
    now: () => elapsed, wait: async (delay) => { elapsed += delay; waits.push(delay); },
  }), /still does not show it/);
  assert.equal(readbacks, 2);
  assert.deepEqual(waits, [60_000]);
  assert.equal(elapsed, 8_060_000);
});

for (const [label, failure, response] of [
  ['authentication', Object.assign(new Error('credentials rejected'), { stdout: JSON.stringify({ error: { code: 'E401' } }) })],
  ['registry service', Object.assign(new Error('registry unavailable'), { stderr: 'npm error code E503' })],
  ['transport', new Error('connection reset')],
  ['malformed JSON', null, '{broken JSON'],
  ['missing integrity metadata', null, 'null'],
]) {
  test(`post-publish ${label} errors fail immediately without retries or writing the app`, async (t) => {
    const candidate = fixture(t);
    const registry = registryRunner(candidate.manifest);
    const firstKey = `${PUBLIC_PACKAGES[0]}@${VERSION}`;
    let readbacks = 0;
    const run = (command, args, options) => {
      if (args[0] === 'view' && args.includes(firstKey) && registry.published.has(firstKey)) {
        readbacks += 1;
        if (failure) throw failure;
        return response;
      }
      return registry.run(command, args, options);
    };
    await assert.rejects(() => publishCandidate({
      run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
      wait: async () => assert.fail('only an explicit missing version can be retried'),
    }), (error) => failure ? error === failure : error instanceof Error);
    assert.equal(readbacks, 1);
    assertOnlyMcpWritten(registry, candidate.manifest);
  });
}

test('MCP packages are written back to back and propagate together before the app is published', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const misses = new Map(PUBLIC_PACKAGES.filter((name) => name !== 'flujo-ai').map((name) => [`${name}@${VERSION}`, 3]));
  const missingReadbacks = [];
  const app = candidate.manifest.packages.at(-1).filename;
  const run = (command, args, options) => {
    const key = args.find((argument) => misses.has(argument));
    if (args[0] === 'view' && key && registry.published.has(key) && misses.get(key) > 0) {
      misses.set(key, misses.get(key) - 1);
      missingReadbacks.push(key);
      throw missingPackage();
    }
    if (args[0] === 'publish' && args.some((argument) => path.basename(argument) === app)) {
      assert.deepEqual([...misses.values()], [0, 0, 0, 0], 'the app must wait until every MCP package is visible');
    }
    return registry.run(command, args, options);
  };
  const result = await publishCandidate({
    run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {}, now: () => 0,
    wait: async () => assert.equal(registry.published.size, PUBLIC_PACKAGES.length - 1, 'all MCP packages are written before any propagation wait'),
  });
  // Concurrent confirmation interleaves the packages instead of serializing them.
  assert.equal(new Set(missingReadbacks.slice(0, 4)).size, 4);
  assert.deepEqual(result, PUBLIC_PACKAGES.map((name) => ({ name, published: true })));
});

// GitHub's answers about main next to the registry: main.head is main's newest commit and
// main.compare how it relates to the release commit.
const withMain = (registryRun, main) => (command, args, options) => {
  if (command !== 'gh') return registryRun(command, args, options);
  if (args[1].endsWith('/git/ref/heads/main')) return main.head;
  assert.equal(args[1], `repos/${REPOSITORY}/compare/${SHA}...main`);
  return main.compare;
};

// The first MCP readback misses once, so the release waits while the merge lands.
function mergeDuringReadback(t, compare) {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const main = { head: SHA, compare: 'identical' };
  const firstKey = `${PUBLIC_PACKAGES[0]}@${VERSION}`;
  let firstReadback = true;
  const npm = (command, args, options) => {
    if (args[0] === 'view' && args.includes(firstKey) && registry.published.has(firstKey) && firstReadback) {
      firstReadback = false;
      throw missingPackage();
    }
    return registry.run(command, args, options);
  };
  const publishing = publishCandidate({
    run: withMain(npm, main), directory: candidate.directory, sha: SHA, version: VERSION,
    wait: async () => Object.assign(main, { head: 'b'.repeat(40), compare }),
  });
  return { candidate, registry, publishing };
}

test('main moving on before any package is on npm still publishes all five packages while main contains the release (#1660)', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const published = await publishCandidate({
    run: withMain(registry.run, { head: 'b'.repeat(40), compare: 'ahead' }), directory: candidate.directory, sha: SHA, version: VERSION,
  });
  assert.deepEqual(published, PUBLIC_PACKAGES.map((name) => ({ name, published: true })));
  const written = registry.commands.filter(({ args }) => args[0] === 'publish').map(({ args }) => path.basename(args.find((argument) => argument.endsWith('.tgz'))));
  assert.deepEqual(written, candidate.manifest.packages.map(({ filename }) => filename));
});

test('a main rewritten before any package is on npm stops publishing before the first write', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  await assert.rejects(() => publishCandidate({
    run: withMain(registry.run, { head: 'b'.repeat(40), compare: 'diverged' }), directory: candidate.directory, sha: SHA, version: VERSION,
  }), /no longer contains this release/);
  assert.equal(registry.commands.some(({ args }) => args[0] === 'publish'), false);
});

test('once npm holds part of the version, a merge into main no longer strands the rest of it (#1619)', async (t) => {
  const { candidate, registry, publishing } = mergeDuringReadback(t, 'ahead');
  assert.deepEqual(await publishing, PUBLIC_PACKAGES.map((name) => ({ name, published: true })));
  const written = registry.commands.filter(({ args }) => args[0] === 'publish').map(({ args }) => path.basename(args.find((argument) => argument.endsWith('.tgz'))));
  assert.deepEqual(written, candidate.manifest.packages.map(({ filename }) => filename));
});

for (const compare of ['diverged', 'behind']) {
  test(`a rewritten main (${compare}) stops the rest of a release that is partly on npm (#1619)`, async (t) => {
    const { candidate, registry, publishing } = mergeDuringReadback(t, compare);
    await assert.rejects(publishing, new RegExp(`no longer contains this release \\(compare status ${compare}\\)`));
    assertOnlyMcpWritten(registry, candidate.manifest);
  });
}

test('candidate checksum failure never reaches a registry write', async (t) => {
  const candidate = fixture(t);
  const registry = registryRunner(candidate.manifest);
  const original = readFileSync(path.join(candidate.directory, candidate.manifest.packages.at(-1).filename));
  writeFileSync(path.join(candidate.directory, candidate.manifest.packages.at(-1).filename), Buffer.concat([original, Buffer.from(' changed')]));
  await assert.rejects(() => publishCandidate({
    run: registry.run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {},
  }));
  assert.equal(registry.commands.length, 0);
});

// Each child run answers its queued states in turn, then success; a rerun moves it to its next attempt.
function finalizationRunner(manifest, { missing = false, tag = null, existingRuns = {}, main = SHA, compare = 'identical', runStates = {}, holds = [], jobs = {}, logs = {}, notes = {} } = {}) {
  const commands = [];
  const dispatched = new Map();
  const attempts = {};
  let nextRunId = 123;
  const run = (command, args) => {
    commands.push({ command, args });
    if (command === 'npm') {
      const item = manifest.packages.find(({ name }) => args.includes(`${name}@${VERSION}`));
      assert.ok(item);
      if (missing === true || missing === item.name) throw missingPackage();
      assert.equal(args[0], 'view');
      return JSON.stringify(item.integrity);
    }
    assert.equal(command, 'gh');
    if (args[0] === 'api') {
      if (args[1].endsWith('/git/ref/heads/main')) return main;
      if (args[1] === `repos/${REPOSITORY}/compare/${SHA}...main`) return compare;
      const runRead = args[1].match(/\/actions\/runs\/(\d+)$/);
      if (runRead) {
        const id = runRead[1];
        const state = runStates[id]?.length ? runStates[id].shift() : { status: 'completed', conclusion: 'success' };
        if (typeof state === 'function') throw state();
        attempts[id] = state.run_attempt ?? attempts[id] ?? 1;
        return JSON.stringify({ id: Number(id), run_attempt: attempts[id], ...state });
      }
      const jobsRead = args[1].match(/\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/);
      if (jobsRead) return JSON.stringify({ jobs: jobs[`${jobsRead[1]}/${jobsRead[2]}`] ?? jobs[jobsRead[1]] ?? [] });
      const notesRead = args[1].match(/\/check-runs\/(\d+)\/annotations/);
      if (notesRead && notes[notesRead[1]]) return JSON.stringify(notes[notesRead[1]]);
      const logRead = args[1].match(/\/actions\/jobs\/(\d+)\/logs$/);
      if (logRead) return logs[logRead[1]] ?? '';
      if (args[1].endsWith('/labels/release-hold')) return JSON.stringify({ name: 'release-hold' });
      if (args[1].includes('/git/ref/tags/')) {
        if (tag) return JSON.stringify({ object: tag });
        throw Object.assign(new Error('tag not found'), { stderr: 'HTTP 404' });
      }
      assert.ok(args.includes('POST'));
      return '';
    }
    if (args[0] === 'workflow' && args[1] === 'run') {
      dispatched.set(args[2], nextRunId++);
      return '';
    }
    if (args[0] === 'run' && args[1] === 'list') {
      const workflow = args[args.indexOf('--workflow') + 1];
      const id = dispatched.get(workflow);
      const headBranch = `v${VERSION}`;
      return JSON.stringify(id ? [{ databaseId: id, headSha: SHA, headBranch, event: 'workflow_dispatch' }] : (existingRuns[workflow] ?? []));
    }
    if (args[0] === 'release' && args[1] === 'upload') return '';
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(holds);
    assert.deepEqual([args[0], args[1], ...args.slice(3)], ['run', 'rerun', '--repo', REPOSITORY, '--failed']);
    attempts[args[2]] = (attempts[args[2]] ?? 1) + 1;
    return '';
  };
  return { run, commands };
}

const finalize = (github, candidate, options = {}) => finalizeCandidate({ run: github.run, directory: candidate.directory, sha: SHA, version: VERSION,
  log: () => {}, ...instantClock(), ...options });
const followedRuns = (github) => [...new Set(github.commands.map(({ args }) => args[1]?.match?.(/\/actions\/runs\/(\d+)$/)?.[1]).filter(Boolean))];
const rerunRuns = (github) => github.commands.filter(({ args }) => args[0] === 'run' && args[1] === 'rerun').map(({ args }) => args[2]);
const failedAttempt = { status: 'completed', conclusion: 'failure' };
/** Failed jobs of child runs whose logs show a passing glitch (the network), or a real failure (a red test). */
const glitchJobs = (...ids) => ({
  jobs: Object.fromEntries(ids.map((id) => [id, [{ id: id * 10, name: 'build', conclusion: 'failure', steps: [{ name: 'Download Inno Setup', conclusion: 'failure' }] }]])),
  logs: Object.fromEntries(ids.map((id) => [id * 10, '2026-12-14T10:00:00.0000000Z curl: (35) Recv failure: Connection reset by peer\n##[error]read ECONNRESET'])),
});
const realJobs = (...ids) => ({
  jobs: Object.fromEntries(ids.map((id) => [id, [{ id: id * 10, name: 'installer-acceptance', conclusion: 'failure', steps: [{ name: 'Run the installer', conclusion: 'failure' }] }]])),
  logs: Object.fromEntries(ids.map((id) => [id * 10, 'FAIL tests/installer.Tests.ps1\n  ● installs into app\\\n##[error]Process completed with exit code 1.'])),
});

test('GitHub tags, installer and image runs begin only after all registry artifacts match', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  await finalize(github, candidate);
  const tagCreation = github.commands.findIndex(({ command, args }) => command === 'gh' && args.includes('POST'));
  assert.ok(tagCreation >= 0);
  assert.equal(github.commands.slice(0, tagCreation).filter(({ command }) => command === 'npm').length, PUBLIC_PACKAGES.length);
  const dispatches = github.commands.filter(({ command, args }) => command === 'gh' && args[0] === 'workflow');
  assert.deepEqual(dispatches.map(({ args }) => args[2]), ['installer.yml', 'publish-image.yml', 'desktop-app.yml']);
  const installer = dispatches.find(({ args }) => args[2] === 'installer.yml').args;
  assert.equal(installer[installer.indexOf('--ref') + 1], `v${VERSION}`);
  const image = dispatches.find(({ args }) => args[2] === 'publish-image.yml').args;
  assert.equal(image[image.indexOf('--ref') + 1], `v${VERSION}`, 'the image builds on the tag, so merges into main after it cannot stop it (#1600)');
  assert.ok(image.includes(`expected_sha=${SHA}`) && image.includes(`expected_version=${VERSION}`));
  assert.deepEqual(followedRuns(github).sort(), ['123', '124']);
  const firstRead = github.commands.findIndex(({ args }) => /\/actions\/runs\/\d+$/.test(args[1] ?? ''));
  const before = github.commands.slice(0, firstRead).filter(({ args }) => args[0] === 'workflow' && args[1] === 'run').map(({ args }) => args[2]);
  assert.deepEqual(before.slice(0, 2), ['installer.yml', 'publish-image.yml'], 'both builds are dispatched before either is followed');
});

test('a merge into main between npm publishing and the tag still tags the release commit (#1619)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest, { main: 'b'.repeat(40), compare: 'ahead' });
  await finalizeCandidate({ run: github.run, directory: candidate.directory, sha: SHA, version: VERSION });
  const tag = github.commands.find(({ args }) => args.includes('POST'))?.args;
  assert.ok(tag?.includes(`ref=refs/tags/v${VERSION}`) && tag.includes(`sha=${SHA}`), 'the tag names the published commit, not main\'s newer head');
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow' && args[1] === 'run').length, 3);
});

for (const compare of ['diverged', 'behind']) {
  test(`a rewritten main (${compare}) still stops the tag after npm publishing (#1619)`, async (t) => {
    const candidate = fixture(t);
    const github = finalizationRunner(candidate.manifest, { main: 'b'.repeat(40), compare });
    await assert.rejects(finalizeCandidate({ run: github.run, directory: candidate.directory, sha: SHA, version: VERSION }),
      new RegExp(`no longer contains this release \\(compare status ${compare}\\)`));
    assert.equal(github.commands.some(({ args }) => args.includes('POST') || args[0] === 'workflow'), false);
  });
}

test('every release gets the signed dependency inventory after the installer and image succeed', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  await finalizeCandidate({ run: github.run, directory: candidate.directory, sha: SHA, version: VERSION });
  const uploads = github.commands.filter(({ args }) => args[0] === 'release' && args[1] === 'upload');
  assert.equal(uploads.length, 1);
  const lastWatch = github.commands.findLastIndex(({ args }) => args[0] === 'run' && args[1] === 'watch');
  assert.ok(github.commands.indexOf(uploads[0]) > lastWatch, 'the installer run creates the release before files are attached');
  const { args } = uploads[0];
  assert.equal(args[2], `v${VERSION}`);
  assert.deepEqual(args.slice(3, 3 + RELEASE_INVENTORY_ASSETS.length),
    RELEASE_INVENTORY_ASSETS.map((file) => path.join(candidate.directory, file)));
  assert.deepEqual(RELEASE_INVENTORY_ASSETS, ['source-lock.sbom.cdx.json', 'release-evidence.json', 'SHA256SUMS']);
  assert.ok(args.includes('--clobber') && args[args.indexOf('--repo') + 1] === REPOSITORY);

  const failed = finalizationRunner(candidate.manifest, { runStates: { 123: Array(3).fill(failedAttempt) }, ...glitchJobs(123) });
  await assert.rejects(finalize(failed, candidate),
    new RegExp(`^Error: Installer run 123 concluded failure after 2 attempts: https://github.com/${REPOSITORY}/actions/runs/123 It is not rerun: it was already rerun once, and it failed again: build › Download Inno Setup \\(passing glitch: Connection reset by peer\\): read ECONNRESET$`));
  assert.deepEqual(rerunRuns(failed), ['123'], 'a passing glitch is rerun once, never more (#1823)');
  assert.equal(failed.commands.some(({ args: commandArgs }) => commandArgs[0] === 'release'), false);

  const red = finalizationRunner(candidate.manifest, { runStates: { 123: [failedAttempt] }, ...realJobs(123) });
  await assert.rejects(finalize(red, candidate),
    /Installer run 123 concluded failure after 1 attempt: .* It is not rerun: it failed for a real reason, and a rerun would fail the same way: installer-acceptance › Run the installer: FAIL tests\/installer\.Tests\.ps1/);
  assert.deepEqual(rerunRuns(red), [], 'a real failure is never rerun (#1823)');
});

const badGateway = () => Object.assign(new Error('Command failed: gh api'),
  { stderr: 'failed to get jobs: HTTP 502: Server Error (https://api.github.com/repos/x/actions/runs/123/jobs?per_page=100)' });
function instantClock() {
  let time = 0;
  return { now: () => time, wait: async (ms) => { time += ms; } };
}

test('a brief GitHub 502 while following the installer keeps following, and the release finishes (#1624)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest, { runStates: { 123: [badGateway, { status: 'in_progress', conclusion: null }, badGateway] } });
  await finalize(github, candidate);
  assert.deepEqual(followedRuns(github).sort(), ['123', '124']);
  assert.equal(github.commands.filter(({ args }) => /\/actions\/runs\/123$/.test(args[1] ?? '')).length, 4);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'release' && args[1] === 'upload').length, 1);
});

test('a login error while checking a child run stops at once with the login message (#1624)', async (t) => {
  const candidate = fixture(t);
  const badLogin = () => Object.assign(new Error('Command failed: gh api'), { stderr: 'HTTP 401: Bad credentials' });
  const github = finalizationRunner(candidate.manifest, { runStates: { 123: [badLogin] } });
  await assert.rejects(finalize(github, candidate),
    /GitHub refused the login while reading Installer run 123 \(HTTP 401: Bad credentials\)\. Sign in again with gh auth login/);
  assert.deepEqual(rerunRuns(github), []);
  assert.equal(github.commands.some(({ args }) => args[0] === 'release'), false);
});

test('a brief GitHub 502 while finding the dispatched runs is retried', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  let failures = 1;
  await finalize({ run: (command, args, options) => {
    if (args[0] === 'run' && args[1] === 'list' && failures-- > 0) throw badGateway();
    return github.run(command, args, options);
  } }, candidate);
  assert.deepEqual(followedRuns(github).sort(), ['123', '124']);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow' && args[1] === 'run').length, 3);
});

test('the desktop apps start on the tag, and a release never waits for them or fails because of them', async (t) => {
  const candidate = fixture(t);
  const finalizeWith = async (answer) => {
    const github = finalizationRunner(candidate.manifest);
    const said = [];
    await finalize({ run: (command, args, options) => (args.includes('desktop-app.yml') && args[1] === 'run' ? answer(github, command, args, options) : github.run(command, args, options)) }, candidate, { log: (line) => said.push(line) });
    assert.equal(github.commands.filter(({ args }) => args[0] === 'release' && args[1] === 'upload').length, 1);
    return { github, said };
  };
  const { github } = await finalizeWith((hub, ...call) => hub.run(...call));
  const start = github.commands.find(({ args }) => args[1] === 'run' && args[2] === 'desktop-app.yml').args;
  assert.equal(start[start.indexOf('--ref') + 1], `v${VERSION}`);
  assert.deepEqual(followedRuns(github).sort(), ['123', '124'], 'only the installer and the image are followed');
  const { said } = await finalizeWith(() => { throw Object.assign(new Error('refused'), { stderr: 'HTTP 403: no' }); });
  assert.match(said.join('\n'), /::warning::The desktop apps were not started; the release supervisor starts them once/);
});

test('a missing npm package stops finalization before any GitHub mutation', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest, { missing: true });
  await assert.rejects(finalizeCandidate({ run: github.run, directory: candidate.directory, sha: SHA, version: VERSION }));
  assert.equal(github.commands.some(({ command }) => command === 'gh'), false);
});

test('the app package must also be confirmed before tagging an otherwise published MCP release', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest, { missing: 'flujo-ai' });
  await assert.rejects(finalizeCandidate({ run: github.run, directory: candidate.directory, sha: SHA, version: VERSION }));
  assert.equal(github.commands.filter(({ command }) => command === 'npm').length, PUBLIC_PACKAGES.length);
  assert.equal(github.commands.some(({ command }) => command === 'gh'), false);
});

test('an existing tag for another commit cannot be overwritten or trigger release artifacts', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest, { tag: { type: 'commit', sha: 'b'.repeat(40) } });
  await assert.rejects(finalizeCandidate({ run: github.run, directory: candidate.directory, sha: SHA, version: VERSION }));
  assert.equal(github.commands.some(({ args }) => args.includes('POST') || args[0] === 'workflow'), false);
});

test('finalization retry reuses the existing exact tag and still waits for both artifacts', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest, { tag: { type: 'commit', sha: SHA } });
  await finalize(github, candidate);
  assert.equal(github.commands.some(({ args }) => args.includes('POST')), false);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow' && args[1] === 'run').length, 3);
  assert.deepEqual(followedRuns(github).sort(), ['123', '124']);
});

test('resumed finalization watches the original exact-source child runs without rebuilding artifacts', async (t) => {
  const candidate = fixture(t);
  const existingRuns = {
    'installer.yml': [{ databaseId: 101, headSha: SHA, headBranch: `v${VERSION}`, event: 'workflow_dispatch' }],
    'publish-image.yml': [{ databaseId: 102, headSha: SHA, headBranch: `v${VERSION}`, event: 'workflow_dispatch' }],
    'desktop-app.yml': [{ databaseId: 103, headSha: SHA, headBranch: `v${VERSION}`, event: 'workflow_dispatch' }],
  };
  const github = finalizationRunner(candidate.manifest, { tag: { type: 'commit', sha: SHA }, existingRuns });
  await finalize(github, candidate);
  assert.equal(github.commands.some(({ args }) => args.includes('POST') || args[0] === 'workflow'), false);
  assert.deepEqual(followedRuns(github), ['101', '102']);
});

test('child reuse rejects another source, ref or event', async (t) => {
  const candidate = fixture(t);
  const existingRuns = Object.fromEntries(['installer.yml', 'publish-image.yml', 'desktop-app.yml'].map((workflow) => {
    const ref = `v${VERSION}`;
    return [workflow, [
      { databaseId: 201, headSha: 'b'.repeat(40), headBranch: ref, event: 'workflow_dispatch' },
      { databaseId: 202, headSha: SHA, headBranch: 'main', event: 'workflow_dispatch' },
      { databaseId: 203, headSha: SHA, headBranch: ref, event: 'push' },
    ]];
  }));
  const github = finalizationRunner(candidate.manifest, { existingRuns });
  await finalize(github, candidate);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow' && args[1] === 'run').length, 3);
  assert.deepEqual(followedRuns(github), ['123', '124']);
});

const resumedChildren = {
  'installer.yml': [{ databaseId: 101, headSha: SHA, headBranch: `v${VERSION}`, event: 'workflow_dispatch' }],
  'publish-image.yml': [{ databaseId: 102, headSha: SHA, headBranch: `v${VERSION}`, event: 'workflow_dispatch' }],
  'desktop-app.yml': [{ databaseId: 103, headSha: SHA, headBranch: `v${VERSION}`, event: 'workflow_dispatch' }],
};
const resumed = (manifest, options) => finalizationRunner(manifest, { tag: { type: 'commit', sha: SHA }, existingRuns: resumedChildren, ...options });

test('a failed installer child is rerun and finalize finishes when the rerun passes, without dispatching another build (#1660)', async (t) => {
  const candidate = fixture(t);
  const github = resumed(candidate.manifest, { runStates: { 101: [failedAttempt] }, ...glitchJobs(101) });
  await finalize(github, candidate);
  assert.deepEqual(rerunRuns(github), ['101']);
  assert.equal(github.commands.some(({ args }) => args[0] === 'workflow'), false);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'release' && args[1] === 'upload').length, 1);
});

test('a child already rerun once is not rerun again when finalize is resumed (#1823)', async (t) => {
  const candidate = fixture(t);
  const github = resumed(candidate.manifest, { runStates: { 101: [{ ...failedAttempt, run_attempt: 2 }] }, ...glitchJobs(101) });
  await assert.rejects(finalize(github, candidate), /Installer run 101 concluded failure after 2 attempts: .* It is not rerun: it was already rerun once, and it failed again: build › Download Inno Setup/);
  assert.deepEqual(rerunRuns(github), []);
});

test('a failed image run is rerun while the installer is still running: both are followed together (#1660)', async (t) => {
  const candidate = fixture(t);
  const running = { status: 'in_progress', conclusion: null };
  const github = resumed(candidate.manifest, { runStates: { 101: Array(20).fill(running), 102: [failedAttempt] }, ...glitchJobs(102) });
  await finalize(github, candidate);
  const rerun = github.commands.findIndex(({ args }) => args[0] === 'run' && args[1] === 'rerun');
  const installerDone = github.commands.findLastIndex(({ args }) => /\/actions\/runs\/101$/.test(args[1] ?? ''));
  assert.equal(github.commands[rerun].args[2], '102');
  assert.ok(rerun < installerDone, 'the image is rerun before the installer finishes');
});

test('a release hold stops finalize from rerunning a failed child, and says so (#1660)', async (t) => {
  const candidate = fixture(t);
  const holds = [{ number: 1690, title: 'Bad installer runner', url: `https://github.com/${REPOSITORY}/issues/1690` }];
  const github = resumed(candidate.manifest, { runStates: { 101: [failedAttempt] }, holds });
  await assert.rejects(finalize(github, candidate), /Installer run 101 concluded failure after 1 attempt: .* It is not rerun: Releases are on hold by #1690 "Bad installer runner"/);
  assert.deepEqual(rerunRuns(github), []);
  assert.equal(github.commands.some(({ args }) => args[0] === 'release'), false);
});

test('a person cancelling a child run is never undone by a rerun (#1660)', async (t) => {
  const candidate = fixture(t);
  const github = resumed(candidate.manifest, { runStates: { 102: [{ status: 'completed', conclusion: 'cancelled' }] },
    jobs: { 102: [{ id: 9, conclusion: 'cancelled', started_at: '2026-12-09T01:00:00Z', completed_at: '2026-12-09T01:10:00Z' }] } });
  await assert.rejects(finalize(github, candidate, { run: (command, args, options) => (args[1]?.endsWith?.('/check-runs/9/annotations?per_page=100')
    ? JSON.stringify([{ message: 'The run was canceled by @flujo-app.' }]) : github.run(command, args, options)) }),
  /Image run 102 concluded cancelled after 1 attempt: .* It is not rerun: it was cancelled, not stopped by a time limit/);
  assert.deepEqual(rerunRuns(github), []);
});

test('an image run that stopped on an unsigned earlier image is not rerun, since a rerun would stop on it again (#1660)', async (t) => {
  const candidate = fixture(t);
  const github = resumed(candidate.manifest, { runStates: { 102: [failedAttempt] }, jobs: { 102: [{ id: 9, conclusion: 'failure' }, { id: 8, conclusion: 'success' }] },
    logs: { 9: `Release refused: ghcr.io/x:sha-${SHA} was pushed by an earlier image run, and its signature could not be confirmed (no matching signatures). A new run cannot reuse an unsigned image: rerun` } });
  await assert.rejects(finalize(github, candidate), /Image run 102 concluded failure after 1 attempt: .* It is not rerun: it stopped on an image an earlier attempt pushed but could not sign/);
  assert.deepEqual(rerunRuns(github), []);
  assert.ok(github.commands.some(({ args }) => args[1] === `repos/${REPOSITORY}/actions/jobs/9/logs`));
  assert.equal(github.commands.some(({ args }) => args[1] === `repos/${REPOSITORY}/actions/jobs/8/logs`), false, 'only failed jobs are read');
});

const COLOURED = '\u001b[36;1mnode scripts/image-release.mjs candidate\u001b[0m\nImage publication refused: Command failed: docker push x\nunknown blob\n##[error]Process completed with exit code 1.\n';
const imageJob = { id: 1020, name: 'candidate', conclusion: 'failure', steps: [{ name: 'Push', conclusion: 'failure' }] };
/** A newer gh, which refuses to print a log with colour codes unless it is told to. */
const newerGh = (github) => (command, args, options) => {
  const { [args.length - 1]: last } = args;
  const answer = github.run(command, last === '--allow-escape-sequences' ? args.slice(0, -1) : args, options);
  if (/\/logs$/.test(args[1] ?? '') && last !== '--allow-escape-sequences') {
    throw Object.assign(new Error('Command failed: gh api'), { stderr: 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' });
  }
  return answer;
};

test('finalize reruns an image whose upload the registry lost, with a gh that refuses to print a log with colour codes (3.51.3)', async (t) => {
  const candidate = fixture(t);
  const github = resumed(candidate.manifest, { runStates: { 102: [failedAttempt] }, jobs: { 102: [imageJob] }, logs: { 1020: COLOURED } });
  await finalize({ run: newerGh(github) }, candidate);
  assert.deepEqual(rerunRuns(github), ['102']);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'release' && args[1] === 'upload').length, 1, 'the release is finished');
});

test('an image run whose machine GitHub lost is rerun although it left no log', async (t) => {
  const candidate = fixture(t);
  const github = resumed(candidate.manifest, { runStates: { 102: [failedAttempt] }, jobs: { 102: [{ id: 9, name: 'candidate', conclusion: 'failure', steps: [{ name: 'Build', conclusion: null }] }] } });
  await finalize(github, candidate, { run: (command, args, options) => {
    if (args[1]?.endsWith?.('/jobs/9/logs')) throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)' });
    if (args[1]?.endsWith?.('/check-runs/9/annotations?per_page=100')) return JSON.stringify([{ annotation_level: 'failure', message: 'The hosted runner lost communication with the server.' }]);
    return github.run(command, args, options);
  } });
  assert.deepEqual(rerunRuns(github), ['102']);
});

const LACKED = { jobs: [{ id: 77, name: 'candidate', conclusion: 'cancelled', runner_name: '', steps: [] }],
  notes: { 77: [{ annotation_level: 'failure', message: 'The job was not acquired by Runner of type hosted even after multiple attempts' }] } };

test('an image run GitHub had no machine for keeps its one rerun for a failure, and finalize waits for a machine until its deadline', async (t) => {
  const candidate = fixture(t);
  const glitch = glitchJobs(102);
  const lackedTwice = resumed(candidate.manifest, { runStates: { 102: [{ ...failedAttempt, conclusion: 'cancelled' }, { ...failedAttempt, run_attempt: 2 }, { ...failedAttempt, run_attempt: 3 }] },
    jobs: { '102/1': LACKED.jobs, '102/2': LACKED.jobs, '102/3': glitch.jobs[102] }, logs: glitch.logs, notes: LACKED.notes });
  await finalize(lackedTwice, candidate);
  assert.deepEqual(rerunRuns(lackedTwice), ['102', '102', '102']);
  const failedTwice = resumed(candidate.manifest, { runStates: { 102: [failedAttempt, { ...failedAttempt, run_attempt: 2 }, { ...failedAttempt, run_attempt: 3 }] },
    jobs: { '102/1': glitch.jobs[102], '102/2': LACKED.jobs, '102/3': glitch.jobs[102] }, logs: glitch.logs, notes: LACKED.notes });
  await assert.rejects(finalize(failedTwice, candidate), /Image run 102 concluded failure after 3 attempts: .* it was already rerun once, and it failed again/);
});

test('the supervisor reads from the log of finalize what is really red, never the glitch words finalize quotes', async (t) => {
  const candidate = fixture(t);
  const finalizeLog = async (options, wrap = (github) => github.run) => {
    const github = resumed(candidate.manifest, options);
    const lines = [];
    const error = await finalize({ run: wrap(github) }, candidate, { log: (line) => lines.push(line) }).then(() => null, (reason) => reason);
    const log = [...lines, `Release refused: ${error?.message}`, '::error::Process completed with exit code 1.'].join('\n').replace(/^::(warning|error)::/gm, '##[$1]');
    return readAttemptFailure({ repository: REPOSITORY, runId: 1, attempt: 1, wait: async () => {}, jobs: [{ id: 5, name: 'finalize', conclusion: 'failure', steps: [{ name: 'Tag', conclusion: 'failure' }] }],
      run: (command, args) => (args[1].endsWith('/logs') ? log : '[]') });
  };
  const lostUpload = { 1020: COLOURED.replaceAll(/\u001b\[[\d;]*m/g, '') };
  const again = await finalizeLog({ runStates: { 102: [failedAttempt, { status: 'in_progress', conclusion: null }, failedAttempt] }, jobs: { 102: [imageJob] }, logs: lostUpload });
  assert.equal(again.glitch, false, 'the image was already rerun once');
  assert.match(again.summary, /finalize › Tag: Image run 102 concluded failure after 2 attempts: .*it failed again: candidate › Push/);
  const compile = { id: 1010, name: 'installer', conclusion: 'failure', steps: [{ name: 'Compile', conclusion: 'failure' }] };
  const installer = await finalizeLog({ runStates: { 101: [failedAttempt], 102: [failedAttempt] }, jobs: { 101: [compile], 102: [imageJob] },
    logs: { ...lostUpload, 1010: 'Error: Compile failed: setup.iss(12): unknown identifier\n##[error]Process completed with exit code 1.' } });
  assert.equal(installer.glitch, false, 'the image healed, the installer is really red');
  assert.match(installer.summary, /Installer run 101 .* real reason.*Compile failed: setup\.iss/);
  const unreadable = (stderr) => finalizeLog({ runStates: { 101: [failedAttempt] }, jobs: { 101: [compile] } }, (github) => (command, args, options) => {
    if (args[1]?.endsWith?.('/jobs/1010/logs')) throw Object.assign(new Error('Command failed: gh api'), { stderr });
    return github.run(command, args, options);
  });
  assert.equal((await unreadable('gh: Not Found (HTTP 404)')).glitch, false, 'a log that is gone stays gone');
  const waited = await finalizeLog({ runStates: { 102: Array.from({ length: 400 }, () => ({ ...failedAttempt, run_attempt: 1, created_at: '1970-01-01T00:00:00Z', updated_at: '1970-01-01T23:00:00Z' })) },
    jobs: { 102: LACKED.jobs }, notes: LACKED.notes });
  assert.equal(waited.noMachine, true, 'the release only waits for a machine, so the supervisor starts finalize again later');
  assert.equal(again.noMachine, false);
  const unread = await unreadable('dial tcp 20.60.1.1:443: connect: connection refused');
  assert.equal(unread.glitch, true, 'finalize met an outage while it read the log, so it runs again and reads it again');
  assert.match(unread.summary, /why it failed could not be read, and nothing is rerun on a guess: installer › Compile \(its log could not be read/);
});

test('the image and installer reruns fit one deadline inside the finalize job limit (#1660)', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8'));
  const limitMinutes = workflow.jobs.finalize['timeout-minutes'];
  assert.equal(ARTIFACT_RERUNS, 1, 'one rerun per child, only for a passing glitch (#1823)');
  assert.ok(ARTIFACT_WATCH_MS / 60_000 + 20 <= limitMinutes,
    `setup, the npm and attestation checks and the upload need 20 of finalize's ${limitMinutes} minutes`);
});

test('the Actions graph isolates npm identity and publishes only the tested artifacts from the original run', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.equal(workflow.permissions.contents, 'read');
  const { prepare, publish, finalize, attest, 'verify-main': verifyMain } = workflow.jobs;
  const diagnostic = workflow.jobs['diagnose-oidc'];
  assert.equal(workflow.on.workflow_dispatch.inputs.diagnose_oidc.default, false);
  assert.equal(diagnostic.if, 'inputs.diagnose_oidc');
  assert.equal(diagnostic.permissions['id-token'], 'write');
  assert.ok(diagnostic.steps.some(({ run }) => run === 'node scripts/npm-oidc-diagnostic.mjs'));
  assert.equal(diagnostic.steps.some(({ run }) => /npm-release\.mjs (publish|finalize)/.test(run ?? '')), false);
  for (const job of [prepare, verifyMain, publish, finalize, attest]) assert.equal(job.if, '${{ !inputs.diagnose_oidc }}');
  assert.deepEqual(publish.needs, ['prepare', 'verify-main', 'attest']);
  assert.deepEqual(attest.needs, ['prepare', 'verify-main']);
  assert.equal(attest.permissions['id-token'], 'write');
  assert.equal(attest.permissions.attestations, 'write');
  assert.equal(attest.permissions['artifact-metadata'], 'write');
  assert.ok(attest.steps.some(({ run }) => run === 'node scripts/npm-release.mjs verify-evidence'));
  assert.equal(attest.steps.some(({ run }) => /npm (?:ci|run build)|npm-release\.mjs prepare/.test(run ?? '')), false,
    'candidate lifecycle scripts must not run with attestation authority');
  assert.equal(attest.steps.filter(({ uses }) => uses?.startsWith('actions/attest@')).length, 2);
  // A resumed job may wait up to two hours for main's checks, then each package has a
  // ten-minute publish call, and all of them share one wait for npm to show them (#1624).
  const publishJobMinutes = 120 + PUBLIC_PACKAGES.length * 10
    + (PUBLISHED_VISIBILITY_TIMEOUT_MS + PUBLISHED_VISIBILITY_MINIMUM_MS) / 60_000 + 10;
  assert.ok(publish['timeout-minutes'] >= publishJobMinutes && publish['timeout-minutes'] <= 360,
    'the publish job must fit the checks, every upload and the visibility wait, within GitHub\'s six-hour job limit');
  assert.ok(finalize.needs.includes('prepare') && finalize.needs.includes('publish'));
  assert.equal(publish.permissions['id-token'], 'write');
  assert.equal(publish.permissions.contents, 'read');
  assert.equal(finalize.permissions.contents, 'write');
  assert.equal(finalize.permissions.actions, 'write');
  assert.equal(finalize.permissions.issues, 'read', 'finalize reads the release-hold stop switch before any rerun or new run (#1660)');
  assert.equal(finalize.permissions.checks, 'read', 'finalize reads job annotations to tell a time limit from a person cancelling (#1660)');
  for (const job of [prepare, verifyMain, finalize]) assert.notEqual(job.permissions?.['id-token'], 'write');
  for (const job of Object.values(workflow.jobs).filter(({ name }) => name !== 'Wake the release supervisor')) {
    assert.equal(job['runs-on'], 'ubuntu-latest');
    const setup = job.steps.find(({ uses }) => uses?.startsWith('actions/setup-node@'));
    assert.equal(setup.with['package-manager-cache'], false);
    assert.equal(job.steps.some(({ uses }) => uses?.startsWith('actions/cache@')), false);
  }
  const upload = prepare.steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
  assert.equal(prepare.outputs.artifact_id, `\${{ steps.${upload.id}.outputs.artifact-id }}`);
  assert.ok(prepare.steps.some(({ run }) => run === 'node scripts/npm-release.mjs prepare'),
    'prepare must build, pack and consumer-smoke the exact release artifacts');
  // prepare does not repeat Jest: every later stage requires the exact-commit
  // verify.yml run, whose required checks include test and test-isolated.
  for (const job of [verifyMain, attest, publish, finalize]) {
    assert.ok(job.steps.some(({ run }) => run === 'node scripts/require-release-verification.mjs npm'),
      'every release stage must require successful exact-commit main CI');
  }
  for (const job of [attest, publish, finalize]) {
    const download = job.steps.find(({ uses }) => uses?.startsWith('actions/download-artifact@'));
    assert.equal(download.with['artifact-ids'], '${{ needs.prepare.outputs.artifact_id }}');
    assert.equal(download.with['run-id'], undefined, 'a retry must use its original successful prepare job');
  }
  assert.ok(verifyMain.steps.some(({ run }) => run === 'node scripts/require-release-verification.mjs npm'));
});

test('both release-safety runners install pinned dependencies before the workflow structure checks', () => {
  const verification = YAML.parse(readFileSync(new URL('../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  const job = verification.jobs['release-safety'];
  assert.deepEqual(job.strategy.matrix.os, ['ubuntu-latest', 'windows-latest']);
  const install = job.steps.findIndex(({ run }) => run === 'npm ci --include=dev');
  const tests = job.steps.findIndex(({ run }) => run?.startsWith('node --test ') && run.includes('scripts/npm-release.test.mjs'));
  assert.ok(install >= 0 && tests > install, 'YAML-dependent checks need a clean lockfile installation first');
});

test('a resumed finalization with the tag in place finishes after main moved on; without the tag a rewritten main still refuses (#1600)', async (t) => {
  const candidate = fixture(t);
  const moved = 'b'.repeat(40);
  const tagged = finalizationRunner(candidate.manifest, { tag: { type: 'commit', sha: SHA }, main: moved });
  await finalizeCandidate({ run: tagged.run, directory: candidate.directory, sha: SHA, version: VERSION });
  assert.equal(tagged.commands.some(({ args }) => args[1]?.endsWith?.('/git/ref/heads/main')), false);
  assert.equal(tagged.commands.filter(({ args }) => args[0] === 'workflow' && args[1] === 'run').length, 3);
  assert.equal(tagged.commands.filter(({ args }) => args[0] === 'release' && args[1] === 'upload').length, 1);

  const untagged = finalizationRunner(candidate.manifest, { main: moved, compare: 'diverged' });
  await assert.rejects(finalizeCandidate({ run: untagged.run, directory: candidate.directory, sha: SHA, version: VERSION }), /no longer contains this release/);
  assert.equal(untagged.commands.some(({ args }) => args.includes('POST') || args[0] === 'workflow'), false);

  const elsewhere = finalizationRunner(candidate.manifest, { tag: { type: 'commit', sha: moved } });
  await assert.rejects(finalizeCandidate({ run: elsewhere.run, directory: candidate.directory, sha: SHA, version: VERSION }), /different revision/);
  assert.equal(elsewhere.commands.some(({ args }) => args.includes('POST') || args[0] === 'workflow'), false);
});

test('only GitHub answering "not found" means no tag, even when the version itself contains 404', () => {
  const failing = (fields) => () => { throw Object.assign(new Error('Release command gh api failed: Command failed: gh api repos/mario-andreschak/FLUJO/git/ref/tags/v3.404.0'), fields); };
  assert.equal(releaseTagCommit(failing({ stderr: 'gh: Not Found (HTTP 404)' }), '3.404.0'), null);
  assert.throws(() => releaseTagCommit(failing({ stderr: 'gh: connection reset' }), '3.404.0'), /connection reset|Command failed/);
  assert.throws(() => releaseTagCommit(() => JSON.stringify({ object: { type: 'tree', sha: SHA } }), VERSION), /does not name a commit/);
});

test('an image run whose signature check only lost the network is rerun (#1660)', async (t) => {
  const candidate = fixture(t);
  const github = resumed(candidate.manifest, { runStates: { 102: [failedAttempt] }, jobs: { 102: [{ id: 9, conclusion: 'failure' }] },
    logs: { 9: `Release refused: ghcr.io/x:sha-${SHA} was pushed by an earlier image run, and its signature could not be confirmed (Get "https://ghcr.io/v2/": dial tcp: i/o timeout). A new run cannot reuse an unsigned image: rerun` } });
  await finalize(github, candidate);
  assert.deepEqual(rerunRuns(github), ['102']);
});

test('a release hold also stops finalize from starting new image and installer runs (#1660)', async (t) => {
  const candidate = fixture(t);
  const holds = [{ number: 1690, title: 'Hold', url: 'u' }];
  const github = finalizationRunner(candidate.manifest, { tag: { type: 'commit', sha: SHA }, holds });
  await assert.rejects(finalize(github, candidate), /The installer\.yml run for v3\.40\.1 was not started: Releases are on hold by #1690/);
  assert.equal(github.commands.some(({ args }) => args[0] === 'workflow'), false);
});

test('when both children fail, the error names both, and each is logged as soon as it fails (#1660)', async (t) => {
  const candidate = fixture(t);
  const logged = [];
  const github = resumed(candidate.manifest, { runStates: { 101: Array(3).fill(failedAttempt), 102: Array(3).fill(failedAttempt) }, ...realJobs(101, 102) });
  await assert.rejects(finalize(github, candidate, { log: (line) => logged.push(line) }), /Installer run 101 concluded failure after 1 attempt.*real reason.*Image run 102 concluded failure after 1 attempt/);
  assert.equal(logged.filter((line) => line.startsWith('::error::')).length, 2);
});

test('a rate-limited tag, dispatch or upload waits and tries again instead of failing finalize (#1660)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  const limited = () => Object.assign(new Error('Command failed: gh'), { stderr: 'HTTP 403: API rate limit exceeded for installation' });
  const refusals = { tag: 1, dispatch: 1, upload: 1 };
  const kind = (args) => (args.includes('POST') ? 'tag' : args[0] === 'workflow' ? 'dispatch' : args[0] === 'release' ? 'upload' : null);
  await finalize({ run: (command, args, options) => {
    const which = command === 'gh' ? kind(args) : null;
    if (which && refusals[which]-- > 0) throw limited();
    return github.run(command, args, options);
  } }, candidate);
  assert.equal(github.commands.filter(({ args }) => args.includes('POST')).length, 1);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow').length, 3);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'release').length, 1);
});

test('a version older than npm\'s latest is published under its own tag, so finishing it late never moves latest back (#1662)', async (t) => {
  const candidate = fixture(t);
  const tags = async (latest) => {
    const registry = registryRunner(candidate.manifest, new Map(), { latest });
    await publishCandidate({ run: registry.run, directory: candidate.directory, sha: SHA, version: VERSION, assertCurrent: () => {}, wait: async () => {} });
    return registry.commands.filter(({ args }) => args[0] === 'publish').map(({ args }) => (args.includes('--tag') ? args[args.indexOf('--tag') + 1] : 'latest'));
  };
  const [major, minor, patch] = VERSION.split('.').map(Number);
  assert.deepEqual(await tags(`${major}.${minor}.${patch + 1}`), Array(PUBLIC_PACKAGES.length).fill(OLDER_DIST_TAG));
  assert.deepEqual(await tags(`${major}.${minor}.${patch - 1}`), Array(PUBLIC_PACKAGES.length).fill('latest'));
  assert.deepEqual(await tags(null), Array(PUBLIC_PACKAGES.length).fill('latest'), 'a package npm does not hold yet');
});

const tagRefusal = () => Object.assign(new Error('Release command gh api failed: Command failed: gh api repos/mario-andreschak/FLUJO/git/refs'),
  { stderr: '{"message":"Resource not accessible by integration","status":"403"}gh: Resource not accessible by integration (HTTP 403)' });
const tagPosts = (commands) => commands.filter(({ args }) => args.includes('POST') && args.some((arg) => String(arg).startsWith('ref=refs/tags/')));

test('GitHub refusing the tag stops finalize after one call, with the one step a person runs, and starts no image or installer (#1683)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  const logs = [];
  const run = (command, args, options) => {
    if (args.includes('POST') && args.includes(`ref=refs/tags/v${VERSION}`)) { github.commands.push({ command, args }); throw tagRefusal(); }
    return github.run(command, args, options);
  };
  await assert.rejects(finalize({ run }, candidate, { log: (line) => logs.push(line) }), (error) => {
    assert.ok(error.message.startsWith(`${TAG_REFUSED} v${VERSION} at ${SHA}.`));
    assert.ok(error.message.endsWith(tagCommand(VERSION, SHA)));
    assert.equal(tagCommand(VERSION, SHA), `gh api repos/${REPOSITORY}/git/refs --method POST -f ref=refs/tags/v${VERSION} -f sha=${SHA}`);
    return true;
  });
  assert.equal(tagPosts(github.commands).length, 1, 'the refused call is never repeated');
  assert.equal(github.commands.some(({ args }) => args[0] === 'workflow'), false);
  assert.ok(logs.some((line) => line.startsWith(`::error::${TAG_REFUSED}`)), 'the job carries the marker the supervisor reads');
});

test('the release tag app token creates the tag and nothing else, and a refused app token falls back to the built-in one (#1683)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  const tokens = [];
  const run = (command, args, options) => { tokens.push([args, options?.env?.GH_TOKEN]); return github.run(command, args, options); };
  await finalize({ run }, candidate, { tagToken: 'app-token' });
  assert.deepEqual(tokens.filter(([, token]) => token === 'app-token').map(([args]) => args.find((arg) => String(arg).startsWith('ref='))), [`ref=refs/tags/v${VERSION}`]);

  const second = finalizationRunner(candidate.manifest);
  const used = [];
  await finalize({ run: (command, args, options) => {
    if (args.includes('POST')) {
      used.push(options?.env?.GH_TOKEN ?? 'built-in');
      if (options?.env?.GH_TOKEN) throw tagRefusal();
    }
    return second.run(command, args, options);
  } }, candidate, { tagToken: 'app-token' });
  assert.deepEqual(used, ['app-token', 'built-in']);
});

test('a dispatch GitHub took whose answer was lost starts one run, even when the run shows late (#1683)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  const hidden = { 'installer.yml': 0 };
  const run = (command, args, options) => {
    if (args[0] === 'workflow' && args[1] === 'run' && args[2] === 'installer.yml') {
      github.run(command, args, options);
      hidden['installer.yml'] = 6;
      throw badGateway();
    }
    if (args[0] === 'run' && args[1] === 'list') {
      const workflow = args[args.indexOf('--workflow') + 1];
      if (hidden[workflow] > 0) { hidden[workflow] -= 1; github.commands.push({ command, args }); return '[]'; }
    }
    return github.run(command, args, options);
  };
  await finalize({ run }, candidate);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow' && args[2] === 'installer.yml').length, 1, 'one installer build per tag');
});

test('a release run whose finalize carries the tag marker reads as refused; other failures do not (#1683)', () => {
  const answers = {
    [`repos/${REPOSITORY}/actions/runs/7/attempts/2/jobs?per_page=30&page=1`]: { jobs: [{ id: 70, name: 'publish', conclusion: 'success' }, { id: 71, name: 'finalize', conclusion: 'failure' }] },
    [`repos/${REPOSITORY}/check-runs/71/annotations?per_page=100`]: [{ message: `${TAG_REFUSED} v3.49.5 at ${SHA}. …` }],
    [`repos/${REPOSITORY}/actions/runs/8/attempts/1/jobs?per_page=30&page=1`]: { jobs: [{ id: 81, name: 'finalize', conclusion: 'failure' }] },
    [`repos/${REPOSITORY}/check-runs/81/annotations?per_page=100`]: [{ message: 'Process completed with exit code 1.' }],
  };
  const run = (command, args) => JSON.stringify(answers[args[1]]);
  assert.equal(tagWasRefused({ run, runId: 7, attempt: 2 }), true);
  assert.equal(tagWasRefused({ run, runId: 8, attempt: 1 }), false);
});

test('only the finalize step gets the release tag app token, which is optional, short-lived and may write workflows (#1683)', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8'));
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
  const make = workflow.jobs.finalize.steps.find((step) => step.id === 'tag-token');
  assert.match(make.uses, /^actions\/create-github-app-token@[0-9a-f]{40}$/);
  assert.equal(make['continue-on-error'], true, 'a broken app set-up falls back to the built-in token');
  assert.match(make.if, /vars\.RELEASE_TAG_APP_CLIENT_ID != ''/);
  assert.equal(make.with['permission-workflows'], 'write');
  assert.equal(make.with['permission-contents'], 'write');
  const users = steps.filter((step) => JSON.stringify(step).includes('steps.tag-token.outputs.token'));
  assert.deepEqual(users.map((step) => step.run), ['node scripts/npm-release.mjs finalize']);
});

test('finalize and the supervisor follow the first image or installer run nobody cancelled, else the newest (#1683)', () => {
  const ids = (...runs) => childRunToFollow(runs)?.id;
  assert.equal(ids({ id: 5, conclusion: 'success' }, { id: 9, conclusion: 'failure' }), 5, 'a late second build that stopped before attaching does not hide the first');
  assert.equal(ids({ id: 5, conclusion: 'cancelled' }, { id: 9, conclusion: null }), 9, 'a run a person cancelled and replaced is not followed');
  assert.equal(ids({ id: 5, conclusion: 'cancelled' }, { id: 9, conclusion: 'cancelled' }), 9);
  assert.equal(childRunToFollow([]), null);
});

test('a 403 rate limit while tagging is never read as GitHub refusing the tag (#1683)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  const logs = [];
  await assert.rejects(finalize({ run: (command, args, options) => {
    if (args.includes('POST')) throw Object.assign(new Error('Release command gh api failed'), { stderr: 'You have exceeded a secondary rate limit. HTTP 403' });
    return github.run(command, args, options);
  } }, candidate, { log: (line) => logs.push(line) }), (error) => !error.message.includes(TAG_REFUSED));
  assert.equal(logs.some((line) => line.includes(TAG_REFUSED)), false, 'a rate limit that outlasts the retries ends in a normal failure the supervisor reruns');
});

test('a refused tag says whether the tag app is set up but gave no token (#1683)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  const run = (command, args, options) => { if (args.includes('POST')) throw tagRefusal(); return github.run(command, args, options); };
  await assert.rejects(finalize({ run }, candidate, { tagAppSetUp: true }), /the release tag app is set up, but its token could not be made/);
  await assert.rejects(finalize({ run }, candidate), /no release tag app is set up/);
});

test('a child workflow GitHub refuses outright is not waited for as if it might show up (#1683)', async (t) => {
  const candidate = fixture(t);
  const github = finalizationRunner(candidate.manifest);
  const clock = instantClock();
  await assert.rejects(finalize({ run: (command, args, options) => {
    if (args[0] === 'workflow' && args[2] === 'installer.yml') throw Object.assign(new Error('gh workflow run failed'), { stderr: 'HTTP 422: Workflow does not have workflow_dispatch trigger' });
    return github.run(command, args, options);
  } }, candidate, clock), /gh workflow run failed/);
  assert.ok(clock.now() < 60_000, `it gave up after ${clock.now()} ms`);
});
