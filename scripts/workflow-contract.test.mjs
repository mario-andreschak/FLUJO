import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { BROWSER_PARTS, filesOfPart } from '../e2e/browserParts.mjs';
import {
  assertBuildOnNode22Job, assertTestsOnNode22Job, assertChatBurstLoadJob, assertContainerSmoke, assertContributorGuideJob, assertFullWorkflowContract, CHAT_BURST_RUNS, assertReleaseSweepReportsOnly, assertReleaseSweepRunsByDefault, assertWorkflowContract, CONTAINER_SMOKE_COMMAND, PACKAGED_ACCEPTANCE_TESTS, RELEASE_CONTAINER_SMOKE_COMMAND,
  assertProductionQualificationJobs, PRODUCTION_BUILD_ARTIFACT, PRODUCTION_QUALIFICATION_JOB_IDS, BROWSER_SCREENS, OTHER_BROWSERS,
} from './workflow-contract.mjs';

const directory = new URL('../.github/workflows/', import.meta.url);
const smokeStep = files => files['verify.yml'].jobs['mcp-artifact-smoke'].steps.find(step => step.run?.includes('npm run smoke:mcp-artifacts'));
const mainFiles = () => Object.fromEntries(readdirSync(directory).filter(file => /\.ya?ml$/.test(file))
  .map(file => [file, YAML.parse(readFileSync(new URL(file, directory), 'utf8'))]));
const readWorkflows = () => {
  const { 'verify-full.yml': full, ...files } = mainFiles();
  return { ...files, 'verify.yml': full };
};

test('repository workflows retain mandatory verification and immutable direct action dependencies', () => {
  assertFullWorkflowContract(readWorkflows());
});

test('the main bridge runs genuine required jobs and the broad workflow remains manual', () => {
  const files = mainFiles();
  assertWorkflowContract(files);
  assert.equal(files['verify.yml'].jobs['production-build'].strategy.matrix.os.length, 1);
  assert.equal(files['verify-full.yml'].jobs['production-build'].strategy.matrix.os.length, 2);
  assert.equal(files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run,
    files['verify-full.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run);
});

test('main checks every supported Node at the same time, right after each was verified', () => {
  const build = files => files['verify.yml'].jobs['production-build'];
  const smoke = files => build(files).steps.find(step => step.run?.includes('smoke:mcp-artifacts:each-node'));
  for (const [change, why] of [
    [files => { smoke(files).run = smoke(files).run.replace(' 22.23.4', ''); }, /Node 22\.23\.4 and 24\.22\.1 and 24\.24\.0 must enforce actual packed-process acceptance/],
    [files => { smoke(files)['continue-on-error'] = true; }, /packed-process acceptance/],
    [files => { delete smoke(files).shell; }, /packed-process acceptance/],
    [files => { smoke(files).env = { FLUJO_SMOKE_TIMEOUT_MS: '1' }; }, /packed-process acceptance/],
    [files => { build(files).steps = build(files).steps.filter(step => step !== smoke(files)); }, /packed-process acceptance/],
  ]) {
    const files = mainFiles();
    change(files);
    assert.throws(() => assertWorkflowContract(files), why);
  }
});

test('the TLA+ models may be skipped only on main and pull requests, and only while unchanged since the last release', () => {
  const mainFiles = () => Object.fromEntries(readdirSync(directory).filter(file => /\.ya?ml$/.test(file))
    .map(file => [file, YAML.parse(readFileSync(new URL(file, directory), 'utf8'))]));
  const formal = (files, file) => files[file].jobs.lint.steps.find(step => step.run?.includes('check:formal'));
  for (const change of [
    files => { formal(files, 'verify-full.yml').run += ' -- --unless-released'; },
    files => { formal(files, 'verify-full.yml')['continue-on-error'] = true; },
    files => { formal(files, 'verify.yml').run += ' legacy'; },
    files => { files['verify.yml'].jobs.lint.steps = files['verify.yml'].jobs.lint.steps.filter(step => !step.run?.includes('check:formal')); },
  ]) {
    const files = mainFiles();
    change(files);
    assert.throws(() => assertWorkflowContract(files), /TLA\+ models|Unapproved optional command in lint/);
  }
});

for (const [label, change] of [
  ['shallow installer decision checkout', files => { files['installer.yml'].jobs['powershell-tests'].steps[0].with['fetch-depth'] = 1; }],
  ['shallow clean Windows decision checkout', files => { files['installer.yml'].jobs['clean-windows'].steps[0].with['fetch-depth'] = 1; }],
  ['shallow pre-publication installer checkout', files => { files['verify.yml'].jobs['release-safety'].steps[0].with['fetch-depth'] = 1; }],
  ['missing pre-publication installer decisions', files => { files['verify.yml'].jobs['release-safety'].steps = files['verify.yml'].jobs['release-safety'].steps.filter(step => step.name !== 'Verify Windows installer decisions before publication'); }],
  ['skipped pre-publication installer decisions', files => { files['verify.yml'].jobs['release-safety'].steps.find(step => step.name === 'Verify Windows installer decisions before publication').if = 'false'; }],
  ['tolerated pre-publication installer decisions', files => { files['verify.yml'].jobs['release-safety'].steps.find(step => step.name === 'Verify Windows installer decisions before publication')['continue-on-error'] = true; }],
  ['unpinned pre-publication Pester', files => { const step = files['verify.yml'].jobs['release-safety'].steps.find(step => step.name === 'Verify Windows installer decisions before publication'); step.run = step.run.replaceAll('5.7.1', 'latest'); }],
  ['mutable action', (files) => { files['verify.yml'].jobs.typecheck.steps[0].uses = 'actions/checkout@main'; }],
  ['persisted checkout credentials', (files) => { files['verify.yml'].jobs.typecheck.steps[0].with['persist-credentials'] = true; }],
  ['broad default token', (files) => { files['verify.yml'].permissions.contents = 'write'; }],
  ['missing permission default', (files) => { delete files['verify.yml'].permissions; }],
  ['path-filtered PR', (files) => { files['verify.yml'].on.pull_request = {}; }],
  ['missing Windows', (files) => { files['verify.yml'].jobs['production-build'].strategy.matrix.os.pop(); }],
  ['floating Linux matrix runner', files => { files['verify.yml'].jobs['production-build']['runs-on'] = '${{ matrix.os }}'; }],
  ['floating direct Linux runner', files => { files['verify.yml'].jobs.test['runs-on'] = 'ubuntu-latest'; }],
  ['unqualified direct Linux runner', files => { files['verify.yml'].jobs.codeql['runs-on'] = 'ubuntu-26.04'; }],
  ['changed Windows matrix runner', files => { files['verify.yml'].jobs['release-safety']['runs-on'] = "${{ matrix.os == 'ubuntu-latest' && 'ubuntu-24.04' || 'ubuntu-24.04' }}"; }],
  ['one system of release safety cancelled by a failure on the other', files => { delete files['verify.yml'].jobs['release-safety'].strategy['fail-fast']; }],
  ['one system of the production build cancelled by a failure on the other', files => { files['verify.yml'].jobs['production-build'].strategy['fail-fast'] = true; }],
  ['additional matrix combinations', files => { files['verify.yml'].jobs['release-safety'].strategy.matrix.include = [{ os: 'ubuntu-latest' }]; }],
  ['excluded Windows matrix coverage', files => { files['verify.yml'].jobs['release-safety'].strategy.matrix.exclude = [{ os: 'windows-latest' }]; }],
  ['renamed required platform check', files => { files['verify.yml'].jobs['production-build'].name = 'Production build (${{ matrix.runner }})'; }],
  ['optional matrix', (files) => { files['verify.yml'].jobs['production-build']['continue-on-error'] = true; }],
  ['conditional tests', (files) => { files['verify.yml'].jobs.test.if = 'false'; }],
  ['YAML boolean-false required job', (files) => { files['verify.yml'].jobs.test.if = YAML.parse('if: false').if; }],
  ['omitted packed smoke', (files) => { smokeStep(files).run = 'npm run build'; }],
  ['repeated production build', files => { files['verify.yml'].jobs['production-build'].steps.find(step => step.name === 'Validate built MCP package types and release inventory').run += 'npm run build\n'; }],
  ['production build repeated by the packed smoke', files => { smokeStep(files).run += 'npm run build\n'; }],
  ['repeated production install', files => { smokeStep(files).run += 'npm ci --include=dev\n'; }],
  ['skipped packed smoke', (files) => { smokeStep(files).if = 'false'; }],
  ['unverified packed smoke runtime', files => { const job = files['verify.yml'].jobs['mcp-artifact-smoke']; job.steps = job.steps.filter(step => step.run !== 'node scripts/verify-ci-node.mjs ${{ matrix.node }} --record'); }],
  ['packed smoke on one Node line only', files => { files['verify.yml'].jobs['mcp-artifact-smoke'].strategy.matrix.node = ['24.22.1']; }],
  ['packed smoke on an unpinned Node', files => { files['verify.yml'].jobs['mcp-artifact-smoke'].strategy.matrix.node = ['22', '24.22.1']; }],
  ['Windows file permissions nobody checks', files => { const job = files['verify.yml'].jobs['mcp-artifact-smoke']; job.steps = job.steps.filter(step => !step.run?.includes('windows-private-authority-source-control')); }, /No other check runs it on Windows/],
  ['packed smoke runtime evidence lost on failure', files => { delete files['verify.yml'].jobs['mcp-artifact-smoke'].steps.find(step => step.with?.path === 'ci-node-runtime/').if; }],
  ['shallow production comparison checkout', files => { files['verify.yml'].jobs['production-build'].steps.find(step => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'] = 2; }],
  ['shallow historical fixture checkout', files => { files['verify.yml'].jobs['workflow-contract'].steps.find(step => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'] = 1; }],
  ['untrusted production comparison revision', files => { files['verify.yml'].jobs['production-build'].steps.find(step => step.id === 'application-change').env.HEAD_REVISION = '${{ github.event.pull_request.title }}'; }],
  ['omitted publisher syntax validation', files => { files['verify.yml'].jobs['production-build'].steps = files['verify.yml'].jobs['production-build'].steps.filter(step => step.name !== 'Validate Worker publisher shell syntax'); }],
  ['disabled real container probes', files => { delete files['verify.yml'].jobs['test-part'].steps.find(step => step.run?.startsWith('npm run test:ci ')).env.FLUJO_RUN_ISOLATION_SOURCE_PROBE; }],
  ['missing Linux Docker preparation', files => { files['verify.yml'].jobs['test-part'].steps = files['verify.yml'].jobs['test-part'].steps.filter(step => step.name !== 'Prepare real Linux MCP isolation image'); }],
  ['optional Linux Docker preparation', files => { files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image')['continue-on-error'] = true; }],
  ['unpinned isolation image', files => { files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run = files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run.replace("digest='sha256:", "digest='moving:"); }],
  ['unbounded registry retries', files => { files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run = files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run.replace('for attempt in 1 2; do', 'while true; do'); }],
  ['optional isolation image identity', files => { files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run = files['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run.replace('test -n "$image_ref"', 'true'); }],
  ['optional assertion baseline', (files) => { files['verify.yml'].jobs['test-part'].steps.find((step) => step.run?.startsWith('npm run verify:test-baseline'))['continue-on-error'] = true; }],
  ['omitted final dependency', (files) => { files['verify.yml'].jobs.verification.needs.pop(); }],
  ['conditionally skipped final gate', (files) => { delete files['verify.yml'].jobs.verification.if; }],
  ['conditional CodeQL action', (files) => { files['verify.yml'].jobs.codeql.steps.find((step) => step.uses?.startsWith('github/codeql-action/analyze@')).if = 'false'; }],
  ['disabled CodeQL upload', (files) => { files['verify.yml'].jobs.codeql.steps.find((step) => step.uses?.startsWith('github/codeql-action/analyze@')).with.upload = 'never'; }],
  ['skipped CodeQL queries', (files) => { files['verify.yml'].jobs.codeql.steps.find((step) => step.uses?.startsWith('github/codeql-action/analyze@')).with['skip-queries'] = 'true'; }],
  ['reduced CodeQL query suite', (files) => { files['verify.yml'].jobs.codeql.steps.find((step) => step.uses?.startsWith('github/codeql-action/init@')).with.queries = 'security-default'; }],
  ['moving runtime selector', (files) => { files['verify.yml'].jobs.typecheck.steps.find((step) => step.uses?.startsWith('actions/setup-node@')).with['node-version'] = '22'; }],
  ['wrong npm publication runtime', (files) => { files['publish-npm.yml'].jobs.prepare.steps.find((step) => step.uses?.startsWith('actions/setup-node@')).with['node-version'] = '24.17.0'; }],
  ['missing official binary guard', (files) => { files['verify.yml'].jobs.typecheck.steps = files['verify.yml'].jobs.typecheck.steps.filter((step) => step.name !== 'Verify exact official Node runtime'); }],
  ['YAML boolean-false runtime setup', (files) => { files['verify.yml'].jobs.typecheck.steps.find(step => step.uses?.startsWith('actions/setup-node@')).if = YAML.parse('if: false').if; }],
  ['YAML boolean-false runtime guard', (files) => { files['verify.yml'].jobs.typecheck.steps.find(step => step.name === 'Verify exact official Node runtime').if = YAML.parse('if: false').if; }],
  ['optional binary guard', (files) => { files['publish-image.yml'].jobs.candidate.steps.find((step) => step.name === 'Verify exact official Node runtime')['continue-on-error'] = true; }],
  ['new unpinned release job', (files) => { files['installer.yml'].jobs['new-release-job'] = { steps: [{ run: 'node scripts/installer-release.mjs validate' }] }; }],
  ['Node command before verified selection', (files) => { files['verify.yml'].jobs.typecheck.steps.unshift({ run: 'npm ci --include=dev' }); }],
  ['shipped Node 24 profile omitted', (files) => { files['verify.yml'].jobs['production-build'].steps = files['verify.yml'].jobs['production-build'].steps.filter((step) => step.with?.['node-version'] !== '24.24.0'); }],
  ['lost shell failure propagation', (files) => { delete smokeStep(files).shell; }],
  ['increased production heap', (files) => { files['verify.yml'].jobs['production-build'].env = { NODE_OPTIONS: '--max-old-space-size=8192' }; }],
  ['missing runtime evidence retention', (files) => { files['verify.yml'].jobs['production-build'].steps = files['verify.yml'].jobs['production-build'].steps.filter((step) => step.name !== 'Retain exact runtime measurements'); }],
  ['omitted canonical runtime fixtures', (files) => { files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run = files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run.replace(' scripts/node-runtime.test.mjs', ''); }],
  ['omitted scanner fixtures', (files) => { files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run = files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run.replace(' scripts/scanner-workflow-contract.test.mjs', ''); }],
  ['omitted selector security fixtures', (files) => { files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run = files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run.replace(' scripts/selector-parser-security.test.mjs', ''); }],
  ['omitted native probe fixtures', (files) => { files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run = files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run.replace(' scripts/probe-filesystem-identity.test.mjs', ''); }],
  ['YAML boolean-false canonical fixture step', (files) => { files['verify.yml'].jobs['workflow-contract'].steps.find(step => step.run?.startsWith('node --test')).if = YAML.parse('if: false').if; }],
  ['filtered canonical runtime fixtures', (files) => { files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run += ' --test-name-pattern=embedding'; }],
  ['tolerated canonical runtime failure', (files) => { files['verify.yml'].jobs['workflow-contract'].steps.find((step) => step.run?.startsWith('node --test')).run += ' || true'; }],
  ['omitted installed npm package acceptance', files => { const job = files['verify.yml'].jobs['npm-package-acceptance']; job.steps = job.steps.filter(step => !step.run?.includes('packaged-acceptance.mjs')); }],
  ['installed npm package acceptance without upgrade', files => { const step = files['verify.yml'].jobs['npm-package-acceptance'].steps.find(step => step.run?.includes('packaged-acceptance.mjs')); step.run = step.run.replace(/ --from npm:.*?(?= --report)/, ''); }],
  ...[['verify.yml', 'npm-package-acceptance'], ['verify.yml', 'installed-windows-acceptance'], ['installer.yml', 'installer-acceptance'], ['publish-npm.yml', 'prepare']].map(([file, id]) =>
    [`a release upgraded to itself in ${file}/${id}`, files => { const step = files[file].jobs[id].steps.find(step => step.run?.includes('packaged-acceptance.mjs')); step.run = step.run.replace(/--from npm:(?:previous|\$\{\{.*?\}\})/, '--from npm:latest'); }]),
  ['installed npm package acceptance before the build is unpacked', files => { const steps = files['verify.yml'].jobs['npm-package-acceptance'].steps; const index = steps.findIndex(step => step.run?.includes('packaged-acceptance.mjs')); steps.splice(steps.findIndex(step => step.uses?.startsWith('actions/download-artifact@')), 0, ...steps.splice(index, 1)); }],
  ['skipped release package acceptance', files => { files['publish-npm.yml'].jobs.prepare.steps.find(step => step.run?.includes('packaged-acceptance.mjs')).if = 'false'; }],
  ['release package acceptance after upload', files => { const steps = files['publish-npm.yml'].jobs.prepare.steps; const index = steps.findIndex(step => step.run?.includes('packaged-acceptance.mjs')); steps.push(...steps.splice(index, 1)); }],
  ['tolerated image acceptance', files => { files['publish-image.yml'].jobs.candidate.steps.find(step => step.run?.includes('packaged-acceptance.mjs'))['continue-on-error'] = true; }],
  ['image acceptance after push', files => { const steps = files['publish-image.yml'].jobs.candidate.steps; const index = steps.findIndex(step => step.run?.includes('packaged-acceptance.mjs')); steps.push(...steps.splice(index, 1)); }],
  ['installer acceptance on the wrong form', files => { const step = files['installer.yml'].jobs['installer-acceptance'].steps.find(step => step.run?.includes('packaged-acceptance.mjs')); step.run = step.run.replace('--form npm --app-root', '--form checkout --app-root'); }],
  ['omitted harness tests', files => { files['verify.yml'].jobs['release-safety'].steps = files['verify.yml'].jobs['release-safety'].steps.filter(step => step.run !== PACKAGED_ACCEPTANCE_TESTS); }],
  ['harness tests without the operator runbook tests', files => { const step = files['verify.yml'].jobs['release-safety'].steps.find(step => step.run === PACKAGED_ACCEPTANCE_TESTS); step.run = step.run.replace(' scripts/operator-runbook.test.mjs', ''); }],
  ['omitted operator runbook in the broad run', files => { const job = files['verify.yml'].jobs['operator-runbook']; job.steps = job.steps.filter(step => !step.run?.includes('operator-runbook.mjs')); }],
  ['skipped operator runbook', files => { files['verify.yml'].jobs['operator-runbook'].steps.find(step => step.run?.includes('operator-runbook.mjs')).if = 'false'; }],
  ['operator runbook after its report is kept', files => { const steps = files['verify.yml'].jobs['operator-runbook'].steps; const index = steps.findIndex(step => step.run?.includes('operator-runbook.mjs')); steps.push(...steps.splice(index, 1)); }],
  ['release packages published without the operator runbook', files => { files['publish-npm.yml'].jobs.prepare.steps = files['publish-npm.yml'].jobs.prepare.steps.filter(step => !step.run?.includes('operator-runbook.mjs')); }],
  ['tolerated release operator runbook', files => { files['publish-npm.yml'].jobs.prepare.steps.find(step => step.run?.includes('operator-runbook.mjs'))['continue-on-error'] = true; }],
  ['omitted installed Windows build check', files => { delete files['verify.yml'].jobs['installed-windows-acceptance']; }],
  ['installed Windows build check on Linux', files => { files['verify.yml'].jobs['installed-windows-acceptance']['runs-on'] = 'ubuntu-24.04'; }],
  ['conditional installed Windows build check', files => { files['verify.yml'].jobs['installed-windows-acceptance'].if = 'false'; }],
  ['installed Windows build without compiling the installer', files => { files['verify.yml'].jobs['installed-windows-acceptance'].steps = files['verify.yml'].jobs['installed-windows-acceptance'].steps.filter(step => !step.run?.includes('flujo-setup.iss')); }],
  ['installed Windows build checked as a source checkout', files => { const step = files['verify.yml'].jobs['installed-windows-acceptance'].steps.find(step => step.run?.includes('packaged-acceptance.mjs')); step.run = step.run.replace('--form npm --app-root', '--form checkout --app-root'); }],
  ['installed Windows build report not kept on failure', files => { delete files['verify.yml'].jobs['installed-windows-acceptance'].steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).if; }],
  ['omitted Docker image check', files => { delete files['verify.yml'].jobs['image-acceptance']; }],
  ['tolerated Docker image check', files => { files['verify.yml'].jobs['image-acceptance'].steps.find(step => step.run?.includes('packaged-acceptance.mjs'))['continue-on-error'] = true; }],
  ['Docker image check without an upgrade', files => { const step = files['verify.yml'].jobs['image-acceptance'].steps.find(step => step.run?.includes('packaged-acceptance.mjs')); step.run = step.run.replace(/ --from \S+/, ''); }],
  ['Docker image check before the image is built', files => { const steps = files['verify.yml'].jobs['image-acceptance'].steps; const index = steps.findIndex(step => step.run?.includes('packaged-acceptance.mjs')); steps.unshift(...steps.splice(index, 1)); }],
  ['Docker image pushed instead of checked locally', files => { files['verify.yml'].jobs['image-acceptance'].steps.find(step => step.uses?.startsWith('docker/build-push-action@')).with.push = true; }],
  ['omitted Docs workflow', files => { delete files['scorecard-source.yml']; }],
  ['YAML boolean-false Docs job', files => { files['scorecard-source.yml'].jobs['scorecard-source'].if = YAML.parse('if: false').if; }],
  ['omitted Docs capture', files => { files['scorecard-source.yml'].jobs['scorecard-source'].steps = files['scorecard-source.yml'].jobs['scorecard-source'].steps.filter(step => !step.run?.includes('check-scorecard-ci.mjs')); }],
  ['optional Docs capture', files => { files['scorecard-source.yml'].jobs['scorecard-source'].steps.find(step => step.run?.includes('check-scorecard-ci.mjs'))['continue-on-error'] = true; }],
  ['skipped Docs capture', files => { files['scorecard-source.yml'].jobs['scorecard-source'].steps.find(step => step.run?.includes('check-scorecard-ci.mjs')).if = 'false'; }],
  ['YAML boolean-false Docs capture', files => { files['scorecard-source.yml'].jobs['scorecard-source'].steps.find(step => step.run?.includes('check-scorecard-ci.mjs')).if = YAML.parse('if: false').if; }],
  ['missing Docs binary guard', files => { files['scorecard-source.yml'].jobs['scorecard-source'].steps = files['scorecard-source.yml'].jobs['scorecard-source'].steps.filter(step => !step.run?.includes('verify-ci-node.mjs')); }],
  ['filtered Docs PR', files => { files['scorecard-source.yml'].on.pull_request = {paths:['docs/**']}; }],
  ['missing Docs Windows coverage', files => { files['scorecard-source.yml'].jobs['scorecard-source'].strategy.matrix.os.pop(); }],
  ['missing Docs source retention', files => { files['scorecard-source.yml'].jobs['scorecard-source'].steps = files['scorecard-source.yml'].jobs['scorecard-source'].steps.filter(step => step.with?.path !== '${{ runner.temp }}/scorecard-source-checks/'); }],
  ['missing Docs binary retention', files => { files['scorecard-source.yml'].jobs['scorecard-source'].steps = files['scorecard-source.yml'].jobs['scorecard-source'].steps.filter(step => step.with?.path !== 'ci-node-runtime/'); }],
  ['unverified selected checkout', (files) => { files['persona-browser-journey.yml'].jobs.journey.steps.find((step) => step.uses?.startsWith('actions/checkout@')).with.ref = '${{ inputs.commit_sha }}'; }],
  ['selected-release cache', (files) => { files['persona-browser-journey.yml'].jobs.journey.steps.find((step) => step.uses?.startsWith('actions/setup-node@')).with.cache = 'npm'; }],
  ['late selected-source guard', (files) => {
    const steps = files['persona-browser-journey.yml'].jobs.journey.steps;
    const index = steps.findIndex((step) => step.name === 'Verify the selected trusted checkout');
    const [guard] = steps.splice(index, 1);
    steps.push(guard);
  }],
  ['detaching before ancestry verification', (files) => {
    const guard = files['persona-browser-journey.yml'].jobs.journey.steps.find((step) => step.name === 'Verify the selected trusted checkout');
    guard.run = guard.run.replace('git merge-base --is-ancestor "$PERSONA_JOURNEY_COMMIT" "$WORKFLOW_SHA"', 'git checkout --detach "$PERSONA_JOURNEY_COMMIT"');
  }],
]) {
  test(`workflow validation refuses ${label}`, () => {
    const files = readWorkflows();
    change(files);
    assert.throws(() => assertFullWorkflowContract(files));
  });
}

for (const [label, change] of [
  ['can push code', (sweep) => { sweep.jobs.sweep.permissions.contents = 'write'; }],
  ['can open pull requests', (sweep) => { sweep.jobs.report.permissions['pull-requests'] = 'write'; }],
  ['has a job without its own permissions', (sweep) => { delete sweep.jobs.sweep.permissions; }],
  ['runs FLUJO where it can file issues', (sweep) => { sweep.jobs.report.steps.push({ run: 'npm ci --include=dev' }); }],
]) {
  test(`the release sweep stays report-only: refuses a sweep that ${label}`, () => {
    const files = readWorkflows();
    assertReleaseSweepReportsOnly(files['release-sweep.yml']);
    change(files['release-sweep.yml']);
    assert.throws(() => assertFullWorkflowContract(files), /release-sweep\.yml\/(?:sweep|report) /);
  });
}

test('the release sweep workflow is strict YAML and needs only the built-in token with issues: write', () => {
  const text = readFileSync(new URL('release-sweep.yml', directory), 'utf8');
  const document = YAML.parseDocument(text, { strict: true, uniqueKeys: true, prettyErrors: true });
  assert.deepEqual([...document.errors, ...document.warnings].map(String), []);
  const sweep = document.toJS();
  assertReleaseSweepRunsByDefault(sweep);
  assert.deepEqual(sweep.permissions, { contents: 'read' });
  assert.deepEqual(Object.fromEntries(Object.entries(sweep.jobs).map(([id, job]) => [id, job.permissions])),
    { sweep: { contents: 'read' }, report: { contents: 'read', issues: 'write' } });
  const tokens = [...text.matchAll(/\$\{\{\s*([^}]*?(?:token|secrets)[^}]*?)\s*\}\}/g)].map((match) => match[1]);
  assert.deepEqual(tokens, ['github.token']);
  assert.ok(!/RELEASE_SWEEP/.test(text), 'the RELEASE_SWEEP switch is gone for good');
});

for (const [label, change] of [
  ['waits for a repository variable', (sweep) => { sweep.jobs.sweep.if = `vars.RELEASE_SWEEP == 'report' && ${sweep.jobs.sweep.if}`; }],
  ['files only when a variable says so', (sweep) => { sweep.jobs.report.steps.find((step) => step.name === 'File one issue per real problem').env.FILE_ISSUES = '${{ vars.RELEASE_SWEEP }}'; }],
  ['needs a secret', (sweep) => { sweep.jobs.report.steps.find((step) => step.name === 'File one issue per real problem').env.GH_TOKEN = '${{ secrets.SWEEP_PAT }}'; }],
  ['files only on request', (sweep) => { sweep.jobs.report.steps.find((step) => step.name === 'File one issue per real problem').if = "github.event_name == 'workflow_dispatch'"; }],
  ['only plans issues', (sweep) => {
    const step = sweep.jobs.report.steps.find((item) => item.name === 'File one issue per real problem');
    step.run = step.run.replace(' --file', '');
  }],
  ['has a job without a time limit', (sweep) => { delete sweep.jobs.sweep['timeout-minutes']; }],
  ['has a job that may run for hours', (sweep) => { sweep.jobs.report['timeout-minutes'] = 360; }],
  ['does not bound the sweep itself', (sweep) => {
    const step = sweep.jobs.sweep.steps.find((item) => item.id === 'sweep');
    step.run = step.run.replace(/ --total-timeout \d+/, '');
  }],
  ['is not started by releases', (sweep) => { delete sweep.on.workflow_run; }],
]) {
  test(`the release sweep runs after every release by default: refuses a sweep that ${label}`, () => {
    const files = readWorkflows();
    assertReleaseSweepRunsByDefault(files['release-sweep.yml']);
    change(files['release-sweep.yml']);
    assert.throws(() => assertFullWorkflowContract(files), /release-sweep\.yml/);
  });
}

const releaseGateCases = [
  ['image promotion without exact-commit verification', files => {
    const step = files['publish-image.yml'].jobs.publish.steps.find(item => item.run?.includes('image-release.mjs promote'));
    step.run = 'node scripts/image-release.mjs promote\n';
  }],
  ['npm signing before exact-commit verification', files => {
    const steps = files['publish-npm.yml'].jobs.attest.steps;
    const [gate] = steps.splice(steps.findIndex(step => step.run === 'node scripts/require-release-verification.mjs npm'), 1);
    steps.push(gate);
  }],
  ['conditional npm publication verification', files => {
    files['publish-npm.yml'].jobs.publish.steps.find(step => step.run === 'node scripts/require-release-verification.mjs npm').if = 'false';
  }],
  ['tolerated npm finalization verification', files => {
    files['publish-npm.yml'].jobs.finalize.steps.find(step => step.run === 'node scripts/require-release-verification.mjs npm')['continue-on-error'] = true;
  }],
  ['new release workflow without verification', files => {
    files['publish-extra.yml'] = { on: { workflow_dispatch: {} }, permissions: { contents: 'read' }, jobs: { release: {
      'runs-on': 'ubuntu-24.04', permissions: { contents: 'write' },
      steps: [{ uses: `softprops/action-gh-release@${'a'.repeat(40)}`, with: { files: 'x' } }],
    } } };
  }],
  ['stale release gate exception', files => { delete files['pages.yml']; }],
];

for (const [label, change] of releaseGateCases) {
  test(`release gate refuses ${label}`, () => {
    const files = readWorkflows();
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), /exact-commit main verification|no longer matches a job/);
  });
}

function journeyGitFixture(t) {
  const tempRoot = realpathSync.native(os.tmpdir());
  const root = realpathSync.native(mkdtempSync(path.join(tempRoot, 'flujo-journey-trust-')));
  t.after(() => {
    const relative = path.relative(tempRoot, realpathSync.native(root));
    assert.equal(realpathSync.native(root), root);
    assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    rmSync(root, { recursive: true, force: true });
  });
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (content) => {
    writeFileSync(path.join(root, 'fixture.txt'), content);
    git('add', 'fixture.txt');
    git('-c', 'user.name=FLUJO trust fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', content);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--initial-branch=trusted');
  const ancestor = commit('trusted ancestor');
  const workflowSha = commit('trusted workflow');
  git('checkout', '-b', 'unmerged', ancestor);
  const unmerged = commit('unmerged source');
  git('checkout', '--detach', workflowSha);
  const guard = readWorkflows()['persona-browser-journey.yml'].jobs.journey.steps.find((step) => step.name === 'Verify the selected trusted checkout').run;
  const bash = process.platform === 'win32'
    ? path.resolve(git('--exec-path'), '..', '..', '..', 'bin', 'bash.exe')
    : 'bash';
  const execute = (selected, expectedWorkflow = workflowSha) => {
    git('checkout', '--detach', workflowSha);
    const result = spawnSync(bash, ['-e', '-c', guard], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10_000,
      env: { ...process.env, WORKFLOW_SHA: expectedWorkflow, PERSONA_JOURNEY_COMMIT: selected },
    });
    assert.ifError(result.error);
    return result;
  };
  return { ancestor, workflowSha, unmerged, git, execute };
}

for (const [label, change] of [
  ['omitted installed Codex checks', files => { const job = files['installer.yml'].jobs['installer-acceptance']; job.steps = job.steps.filter(step => !step.run?.includes('packaged-codex-acceptance.mjs')); }],
  ['tolerated installed Codex checks', files => { files['installer.yml'].jobs['installer-acceptance'].steps.find(step => step.run?.includes('packaged-codex-acceptance.mjs'))['continue-on-error'] = true; }],
  ['installed Codex checks after the evidence upload', files => { const steps = files['installer.yml'].jobs['installer-acceptance'].steps; const index = steps.findIndex(step => step.run?.includes('packaged-codex-acceptance.mjs')); steps.push(...steps.splice(index, 1)); }],
  ['omitted shipped Codex tests', files => { const job = files['verify.yml'].jobs['release-safety']; job.steps = job.steps.filter(step => step.run !== 'node --test scripts/packaged-codex-acceptance.test.mjs'); }],
]) {
  test(`workflow validation refuses ${label}`, () => {
    const files = readWorkflows();
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), /Codex checks/);
  });
}

for (const [file, job] of [['installer.yml', 'installer-acceptance'], ['installer.yml', 'clean-windows'], ['verify.yml', 'installed-windows-acceptance']]) {
  test(`workflow validation refuses an anonymous WinGet setup in ${file}/${job}`, () => {
    const files = readWorkflows();
    delete files[file].jobs[job].steps.find(step => step.run?.includes('prepare-windows-installer-runner.ps1')).env;
    assert.throws(() => assertFullWorkflowContract(files), /WinGet setup/);
  });
}

test('real selected-source guard accepts trusted workflow and ancestor checkouts', (t) => {
  const f = journeyGitFixture(t);
  for (const selected of [f.workflowSha, f.ancestor]) {
    const result = f.execute(selected);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.git('rev-parse', 'HEAD'), selected);
  }
});

test('real selected-source guard refuses unmerged or mismatched source before detaching', (t) => {
  const f = journeyGitFixture(t);
  for (const [selected, workflow] of [[f.unmerged, f.workflowSha], [f.ancestor, f.unmerged]]) {
    const result = f.execute(selected, workflow);
    assert.notEqual(result.status, 0);
    assert.equal(f.git('rev-parse', 'HEAD'), f.workflowSha, 'rejected input cannot change the trusted checkout');
  }
});

test('production qualification reuses only CI-only changes and fails closed on application or invalid revisions', t => {
  const f = journeyGitFixture(t);
  const root = f.git('rev-parse', '--show-toplevel');
  const scope = readWorkflows()['verify.yml'].jobs['production-build'].steps.find(step => step.id === 'application-change').run;
  const bash = process.platform === 'win32' ? path.resolve(f.git('--exec-path'), '..', '..', '..', 'bin', 'bash.exe') : 'bash';
  const commitFile = (file, content) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
    f.git('add', '--', file);
    f.git('-c', 'user.name=FLUJO CI fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', content);
    return f.git('rev-parse', 'HEAD');
  };
  const base = f.git('rev-parse', 'HEAD');
  const workflowHead = commitFile('.github/workflows/publish-cloud-worker.yml', 'workflow repair');
  const contractHead = commitFile('scripts/workflow-contract.mjs', 'CI contract repair');
  const applicationHead = commitFile('src/runtime.ts', 'application change');
  const output = path.join(root, 'scope-output.txt');
  const execute = (head, event = 'pull_request') => {
    writeFileSync(output, '');
    const result = spawnSync(bash, ['-e', '-c', scope], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10_000,
      env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: event, BASE_REVISION: base, HEAD_REVISION: head },
    });
    assert.ifError(result.error);
    return { result, output: readFileSync(output, 'utf8') };
  };
  for (const [head, event, expected] of [[workflowHead, 'pull_request', false], [contractHead, 'pull_request', false], [applicationHead, 'pull_request', true], [workflowHead, 'push', true]]) {
    const actual = execute(head, event);
    assert.equal(actual.result.status, 0, actual.result.stderr);
    assert.equal(actual.output.trim(), 'changed=' + expected);
  }
  const rejected = execute('invalid revision');
  assert.notEqual(rejected.result.status, 0);
  assert.equal(rejected.output, '');
});

test('Worker publisher scripts parse in Bash and reject the nested heredoc indentation regression', t => {
  const git = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true });
  assert.equal(git.status, 0, git.stderr);
  const bash = process.platform === 'win32' ? path.resolve(git.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe') : 'bash';
  const steps = readWorkflows()['publish-cloud-worker.yml'].jobs.publish.steps.filter(step => step.shell === 'bash' && typeof step.run === 'string');
  for (const step of steps) {
    const result = spawnSync(bash, ['-n'], { input: step.run, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, step.name + ': ' + result.stderr);
  }
  const publish = steps.find(step => step.name === 'Publish the tested image without rebuilding').run;
  assert.ok(publish.includes('\nNODE\n'));
  const broken = spawnSync(bash, ['-n'], { input: publish.replace('\nNODE\n', '\n  NODE\n'), encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  assert.ifError(broken.error);
  assert.notEqual(broken.status, 0);
  const tempRoot = realpathSync.native(os.tmpdir());
  const checkerTemp = realpathSync.native(mkdtempSync(path.join(tempRoot, 'flujo-publisher-syntax-')));
  t.after(() => {
    const relative = path.relative(tempRoot, realpathSync.native(checkerTemp));
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    rmSync(checkerTemp, { recursive: true, force: true });
  });
  const checker = readWorkflows()['verify.yml'].jobs['production-build'].steps.find(step => step.name === 'Validate Worker publisher shell syntax').run;
  const checked = spawnSync(bash, ['-e', '-c', checker], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', windowsHide: true, timeout: 10_000,
    env: { ...process.env, RUNNER_TEMP: checkerTemp },
  });
  assert.ifError(checked.error);
  assert.equal(checked.status, 0, checked.stderr);
});

test('the desktop apps of every system are collected for the release, with one Mac version file', {
  skip: process.platform === 'darwin' && 'macOS has no mv -t; the release collects on Linux',
}, t => {
  const root = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'flujo-desktop-collect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true });
  assert.equal(git.status, 0, git.stderr);
  const bash = process.platform === 'win32' ? path.resolve(git.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe') : 'bash';
  const built = {
    windows: ['flujo-desktop-setup.exe', 'flujo-desktop-setup.exe.blockmap', 'latest.yml'],
    'mac-arm64': ['flujo-desktop-mac-arm64.dmg', 'flujo-desktop-mac-arm64.dmg.blockmap', 'latest-mac.yml'],
    'mac-x64': ['flujo-desktop-mac-x64.dmg', 'flujo-desktop-mac-x64.dmg.blockmap', 'latest-mac.yml'],
    linux: ['flujo-desktop-linux-amd64.deb', 'flujo-desktop-linux-x86_64.AppImage', 'latest-linux.yml'],
  };
  for (const [system, names] of Object.entries(built)) {
    const folder = path.join(root, 'apps', `desktop-app-${system}`);
    mkdirSync(folder, { recursive: true });
    for (const name of names) writeFileSync(path.join(folder, name), `${system} ${name}`);
  }
  const collect = readWorkflows()['desktop-app.yml'].jobs.publish.steps.find(step => step.name === 'Collect the files').run;
  const result = spawnSync(bash, ['-e', '-c', collect], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const apps = Object.values(built).flat().filter(name => name.startsWith('flujo-desktop-')).sort();
  assert.deepEqual(readdirSync(path.join(root, 'release', 'apps')).sort(), apps);
  assert.deepEqual(readdirSync(path.join(root, 'release', 'versions')).sort(),
    ['desktop-SHA256SUMS', 'latest-linux.yml', 'latest-mac.yml', 'latest.yml']);
  const sums = readFileSync(path.join(root, 'release', 'versions', 'desktop-SHA256SUMS'), 'utf8').trim().split('\n');
  assert.deepEqual(sums.map(line => line.replace(/^[a-f0-9]{64} [ *]/, '')).sort(), apps);
});

test('a Mac app is packed again when the system still held its disk image, and a real failure stays one', t => {
  const root = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'flujo-desktop-pack-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true });
  const bash = process.platform === 'win32' ? path.resolve(git.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe') : 'bash';
  const step = readWorkflows()['desktop-app.yml'].jobs.app.steps.find(({ name }) => name === 'Package');
  assert.equal(step.env.TRIES, "${{ runner.os == 'macOS' && 3 || 1 }}");
  const packed = (tries, worksAt) => {
    rmSync(path.join(root, 'tried'), { force: true });
    const played = 'npm() { echo "$*" >> tried; [ "$(grep -c . tried)" -ge "$WORKS_AT" ]; }; sleep() { :; }';
    const { status } = spawnSync(bash, ['-e', '-c', `${played}\n${step.run}`], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { ...process.env, TRIES: String(tries), WORKS_AT: String(worksAt) },
    });
    return [status, readFileSync(path.join(root, 'tried'), 'utf8').trim().split('\n')];
  };
  assert.deepEqual(packed(3, 1), [0, ['run package']]);
  assert.deepEqual(packed(3, 3), [0, ['run package', 'run package', 'run package']]);
  assert.deepEqual(packed(3, 4), [1, ['run package', 'run package', 'run package']]);
  assert.deepEqual(packed(1, 2), [1, ['run package']]);
});

test('a release reports a missing desktop app only when one of its own jobs did not succeed, and else closes that report', () => {
  const conditionOf = job => readWorkflows()['desktop-app.yml'].jobs[job].if.replace(/^\$\{\{|\}\}$/g, '')
    .replaceAll('needs.*.result', 'Object.values(needs).map(need => need.result)').replace(/needs\.([\w-]+)\.result/g, "needs['$1'].result");
  const holds = job => (results, ref = 'refs/tags/v3.50.3') => new Function('needs', 'github', 'always', 'startsWith', 'join', `return ${conditionOf(job)}`)(
    Object.fromEntries(Object.entries({ app: 'success', 'keep-links': 'success', publish: 'success', candidate: 'skipped', ...results }).map(([job, result]) => [job, { result }])),
    { repository: 'mario-andreschak/FLUJO', ref }, () => true, (text, start) => text.startsWith(start), (list, separator) => list.join(separator));
  const [reports, closes] = [holds('report'), holds('resolved')];
  assert.equal(closes({}), true);
  assert.equal(closes({}, 'refs/heads/try-something'), false);
  assert.equal(reports({}), false, 'GitHub also lists the branch build, which a release skips on purpose');
  for (const job of ['app', 'keep-links', 'publish']) {
    for (const result of ['failure', 'cancelled', 'skipped']) {
      assert.equal(reports({ [job]: result }), true, `${job} ${result}`);
      assert.equal(closes({ [job]: result }), false, `${job} ${result}`);
    }
  }
  assert.equal(reports({ app: 'failure' }, 'refs/heads/try-something'), false, 'a trial run on a branch reports nothing');
});

test('actual isolation setup retries identical manifest mirrors and fails closed without an image', t => {
  const tempRoot = realpathSync.native(os.tmpdir());
  const root = realpathSync.native(mkdtempSync(path.join(tempRoot, 'flujo-isolation-mirrors-')));
  t.after(() => {
    const relative = path.relative(tempRoot, realpathSync.native(root));
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    rmSync(root, { recursive: true, force: true });
  });
  const git = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true });
  assert.equal(git.status, 0, git.stderr);
  const bash = process.platform === 'win32' ? path.resolve(git.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe') : 'bash';
  const preparation = readWorkflows()['verify.yml'].jobs['test-part'].steps.find(step => step.name === 'Prepare real Linux MCP isolation image').run;
  const image = `sha256:${'a'.repeat(64)}`;
  // Run the actual YAML with fixture commands; no real daemon or registry is used.
  const fixture = `
docker() {
  test "$1" = --host && test "$2" = unix:///var/run/docker.sock || return 2
  shift 2
  case "$1" in
    info) printf '%s\\n' linux/2 ;;
    pull)
      printf '%s\\n' "$2" >> "$PULL_LOG"
      test "\${2##*@}" = 'sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392' || return 2
      test "$MODE" = primary && return 0
      if test "$MODE" = mirror && [[ "$2" = public.ecr.aws/* ]]; then return 0; fi
      test "$MODE" = malformed && return 0
      return 1 ;;
    image)
      test "$2" = inspect || return 2
      if test "$MODE" = malformed; then printf '%s\\n' bogus; else printf '%s\\n' '${image}'; fi ;;
    *) return 2 ;;
  esac
}
sleep() { :; }
`;
  for (const [mode, expectedAttempts, expectedStatus] of [['primary', 1, 0], ['mirror', 3, 0], ['failed', 4, 1], ['malformed', 1, 1]]) {
    const envFile = path.join(root, `${mode}.env`);
    const pullLog = path.join(root, `${mode}.pulls`);
    writeFileSync(envFile, '');
    writeFileSync(pullLog, '');
    const result = spawnSync(bash, ['-e', '-c', fixture + preparation], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10_000,
      env: { ...process.env, MODE: mode, GITHUB_ENV: envFile, PULL_LOG: pullLog },
    });
    assert.ifError(result.error);
    assert.equal(result.status, expectedStatus, `${mode}: ${result.stderr}`);
    const pulls = readFileSync(pullLog, 'utf8').trim().split('\n');
    assert.equal(pulls.length, expectedAttempts);
    for (const ref of pulls) assert.match(ref, /@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392$/);
    if (mode === 'mirror') assert.match(pulls.at(-1), /^public\.ecr\.aws\/docker\/library\/node:/);
    const output = readFileSync(envFile, 'utf8');
    if (expectedStatus === 0) assert.ok(output.includes(`FLUJO_TEST_ISOLATION_IMAGE=${image}\n`));
    else assert.equal(output, '', 'A failed pull or malformed image must not supply probe environment.');
  }
});

test('the full check runs its Mac rows on main and on a release tag, and leaves them out on a branch', () => {
  const { jobs } = readWorkflows()['verify.yml'];
  for (const id of ['desktop-systems', 'contributor-guide']) {
    const expression = jobs[id].strategy.matrix.os.replace(/^\$\{\{|\}\}$/g, '');
    const systems = ref => new Function('github', 'startsWith', 'fromJSON', `return ${expression}`)({ ref }, (text, start) => text.startsWith(start), JSON.parse);
    const isMac = os => os.startsWith('macos');
    assert.ok(systems('refs/heads/main').some(isMac), `${id} on main`);
    assert.deepEqual(systems('refs/tags/v3.52.0'), systems('refs/heads/main'), id);
    assert.deepEqual(systems('refs/heads/try-something'), systems('refs/heads/main').filter(os => !isMac(os)), id);
  }
});

const journeyJob = files => files['verify.yml'].jobs['first-use-journey'];
const stepOf = (job, prefix) => job.steps.find(step => step.run?.startsWith(prefix));
const journeyStep = (files, prefix) => stepOf(journeyJob(files), prefix);
const featureJob = files => files['verify.yml'].jobs['feature-steps'];
const browserJob = files => files['verify.yml'].jobs['browser-checks'];
const browserStep = files => stepOf(browserJob(files), 'npx playwright test');
const isUnpack = step => step.uses?.startsWith('actions/download-artifact@');
/** Moves a step in front of the one that unpacks the production build. */
const beforeTheBuild = (job, run) => {
  const [moved] = job.steps.splice(job.steps.findIndex(step => step.run === run), 1);
  job.steps.splice(job.steps.findIndex(isUnpack), 0, moved);
};
for (const [label, change, expected] of [
  ['a verification gate that ignores the installed Windows build check', files => { const gate = files['verify.yml'].jobs.verification; gate.needs = gate.needs.filter(id => id !== 'installed-windows-acceptance'); }, /evaluate every prerequisite/],
  ['a verification gate that ignores the Docker image check', files => { const gate = files['verify.yml'].jobs.verification; gate.needs = gate.needs.filter(id => id !== 'image-acceptance'); }, /evaluate every prerequisite/],
  ['a verification gate that ignores the first-use journey', files => { const gate = files['verify.yml'].jobs.verification; gate.needs = gate.needs.filter(id => id !== 'first-use-journey'); }, /evaluate every prerequisite/],
  ['a missing first-use journey', files => { delete files['verify.yml'].jobs['first-use-journey']; }, /first-use journey/],
  ['a skipped first-use journey', files => { journeyJob(files).if = 'false'; }, /first-use journey/],
  ['a first-use journey without the phone screen', files => {
    journeyJob(files).steps = journeyJob(files).steps.filter(step => !step.run?.includes('--viewport 390x844'));
  }, /first-use journey/],
  ['an optional first-use journey', files => { journeyStep(files, 'npm run journey:first-use')['continue-on-error'] = true; }, /first-use journey/],
  ['a first-use journey before the production build', files => { beforeTheBuild(journeyJob(files), 'npm run journey:first-use'); }, /first-use journey/],
  ['a first-use journey without the 128-tool app', files => {
    journeyJob(files).steps = journeyJob(files).steps.filter(step => !step.run?.includes('playwright.features-first-use.config.mjs'));
  }, /128-tool app/],
  ['no browser checks', files => { delete files['verify.yml'].jobs['browser-checks']; }, /every browser check/],
  ['browser checks without one of their parts', files => { browserJob(files).strategy.matrix.part.pop(); }, /every browser check/],
  ['browser checks that run the same part three times', files => { browserStep(files).env.FEATURE_BROWSER_PART = 'texts'; }, /every browser check/],
  ['browser checks without the check itself', files => {
    browserJob(files).steps = browserJob(files).steps.filter(step => !step.run?.includes('playwright.features.config.mjs'));
  }, /every browser check/],
  ['optional browser checks', files => { browserStep(files)['continue-on-error'] = true; }, /every browser check/],
  ['browser checks narrowed to some pages', files => { browserStep(files).run += ' apps'; }, /every browser check/],
  ['browser checks on one screen only', files => { browserJob(files).strategy.matrix.screen = ['desktop']; }, /every browser check/],
  ['browser checks without the other browsers', files => { delete browserJob(files).strategy.matrix.include; }, /firefox and webkit/],
  ['browser checks against another build', files => { browserStep(files).env.FEATURE_BROWSER_APP_DIR = '/opt/old-flujo'; }, /every browser check/],
  ['browser checks that drop their evidence after a failure', files => {
    browserJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).if = 'success()';
  }, /every browser check/],
  ['a verification gate that ignores the browser checks', files => { const gate = files['verify.yml'].jobs.verification; gate.needs = gate.needs.filter(id => id !== 'browser-checks'); }, /evaluate every prerequisite/],
  ['a 128-tool check against another build', files => {
    journeyStep(files, 'npx playwright test').env.FEATURE_BROWSER_APP_DIR = '/opt/old-flujo';
  }, /128-tool app/],
  ['a first-use journey that drops its evidence after a failure', files => {
    journeyJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).if = 'success()';
  }, /first-use journey/],
  ['a first-use job without the front door check', files => {
    journeyJob(files).steps = journeyJob(files).steps.filter(step => step.run !== 'npm run journey:front-door');
  }, /signed-in front door/],
  ['an optional front door check', files => { journeyStep(files, 'npm run journey:front-door')['continue-on-error'] = true; }, /first-use journey/],
  ['a front door check before the production build', files => { beforeTheBuild(journeyJob(files), 'npm run journey:front-door'); }, /first-use journey/],
  ['a front door check that drops its evidence', files => {
    const upload = journeyJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    upload.with.path = upload.with.path.split('\n').filter(line => !line.includes('/evidence/front-door/')).join('\n');
  }, /signed-in front door/],
  ['a first-use job without the tool approval check', files => {
    journeyJob(files).steps = journeyJob(files).steps.filter(step => step.run !== 'npm run journey:tool-approval');
  }, /tool approvals in the browser/],
  ['an optional tool approval check', files => { journeyStep(files, 'npm run journey:tool-approval')['continue-on-error'] = true; }, /first-use journey/],
  ['a tool approval check before the production build', files => { beforeTheBuild(journeyJob(files), 'npm run journey:tool-approval'); }, /first-use journey/],
  ['a tool approval check that drops its evidence', files => {
    const upload = journeyJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    upload.with.path = upload.with.path.split('\n').filter(line => !line.includes('/evidence/tool-approval-journey/')).join('\n');
  }, /tool approvals in the browser/],
  ['a first-use job without the files journey', files => {
    journeyJob(files).steps = journeyJob(files).steps.filter(step => step.run !== 'npm run journey:files');
  }, /did to a folder/],
  ['a files journey that drops its evidence', files => {
    const upload = journeyJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    upload.with.path = upload.with.path.split('\n').filter(line => !line.includes('/evidence/files-journey/')).join('\n');
  }, /did to a folder/],
  ['a first-use job without the tool result size limit check', files => {
    journeyJob(files).steps = journeyJob(files).steps.filter(step => step.run !== 'npm run check:tool-result-limit');
  }, /tool result size limit/],
  ['an optional tool result size limit check', files => { journeyStep(files, 'npm run check:tool-result-limit')['continue-on-error'] = true; }, /first-use journey/],
  ['a tool result size limit check before the production build', files => { beforeTheBuild(journeyJob(files), 'npm run check:tool-result-limit'); }, /first-use journey/],
  ['a tool result size limit check that drops its evidence', files => {
    const upload = journeyJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    upload.with.path = upload.with.path.split('\n').filter(line => !line.includes('/evidence/tool-result-limit/')).join('\n');
  }, /tool result size limit/],
  ...['npm run journey:feature-steps', 'npm run journey:multi-user'].flatMap(command => [
    [`no ${command}`, files => {
      featureJob(files).steps = featureJob(files).steps.filter(step => step.run !== command);
    }, /every feature map step file/],
    [`an optional ${command}`, files => { stepOf(featureJob(files), command)['continue-on-error'] = true; }, /every feature map step file/],
    [`a skipped ${command}`, files => { stepOf(featureJob(files), command).if = 'false'; }, /every feature map step file/],
    [`${command} narrowed to some checks`, files => { stepOf(featureJob(files), command).run += ' -- --only agents'; }, /every feature map step file/],
    [`${command} before the production build`, files => { beforeTheBuild(featureJob(files), command); }, /every feature map step file/],
    [`${command} without its evidence folder`, files => { delete stepOf(featureJob(files), command).env; }, /every feature map step file/],
  ]),
  ['no tests of the Persona programs on the build', files => {
    featureJob(files).steps = featureJob(files).steps.filter(step => !step.run?.includes('persona-goal-acceptance/terminal-fixture.test.mjs'));
  }, /tests of the Persona programs/],
  ['no job for the feature map step files', files => { delete files['verify.yml'].jobs['feature-steps']; }, /every feature map step file/],
  ['a verification gate that ignores the feature map step files', files => { const gate = files['verify.yml'].jobs.verification; gate.needs = gate.needs.filter(id => id !== 'feature-steps'); }, /evaluate every prerequisite/],
  // The journeys, the pilot and the load test take the build this run made instead of making their own.
  ...[['first-use-journey', /first-use journey/], ['feature-steps', /every feature map step file/], ['browser-checks', /every browser check/], ['scripted-pilot', /scripted pilot/], ['chat-burst-load', /chat burst load test/]].flatMap(([id, expected]) => {
    const job = files => files['verify.yml'].jobs[id];
    return [
      [`${id} without the build`, files => { job(files).steps = job(files).steps.filter(step => !isUnpack(step)); }, expected],
      [`${id} building again`, files => { job(files).steps.push({ run: 'npm run build' }); }, expected],
      [`${id} on the build of another run`, files => { job(files).steps.find(isUnpack).with['run-id'] = '1'; }, expected],
      [`${id} on the other system's build`, files => { job(files).steps.find(isUnpack).with.name = 'production-build-macos-latest-${{ github.sha }}-${{ github.run_id }}'; }, expected],
      [`${id} on a build that may be missing`, files => { job(files).steps.find(isUnpack)['continue-on-error'] = true; }, expected],
      [`${id} not waiting for the build`, files => { delete job(files).needs; }, expected],
      [`${id} skipped when only the other system's build failed`, files => { delete job(files).if; }, expected],
    ];
  }),
  ['a journey that runs only when another one failed', files => { journeyStep(files, 'npm run journey:tool-approval').if = 'failure()'; }, /first-use journey/],
  ['journeys that cannot tell whether they have the build', files => { delete journeyJob(files).steps.find(isUnpack).id; }, /first-use journey/],
  ...['feature-steps', 'multi-user'].map(folder => [`a feature step job that drops the ${folder} evidence`, files => {
    const upload = featureJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    upload.with.path = upload.with.path.split('\n').filter(line => !line.includes(`/evidence/${folder}/`)).join('\n');
  }, /every feature map step file/]),
]) {
  test(`broad qualification refuses ${label}`, () => {
    const files = readWorkflows();
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), expected);
  });
}

const guideJob = files => files['verify.yml'].jobs['contributor-guide'];
const guideStep = (files, prefix) => guideJob(files).steps.find(step => step.run?.startsWith(prefix) || step.uses?.startsWith(prefix));
for (const [label, change, expected] of [
  ['a missing contributor guide job', files => { delete files['verify.yml'].jobs['contributor-guide']; }, /follow the contributor guide on Linux and macOS/],
  ['a contributor guide job without macOS', files => { guideJob(files).strategy.matrix.os = ['ubuntu-latest']; }, /follow the contributor guide/],
  ['a contributor guide job with extra matrix rows', files => { guideJob(files).strategy.matrix.include = [{ os: 'windows-latest' }]; }, /follow the contributor guide/],
  ['a contributor guide job that stops the other system on a failure', files => { guideJob(files).strategy['fail-fast'] = true; }, /follow the contributor guide/],
  ['a skipped contributor guide job', files => { guideJob(files).if = 'false'; }, /follow the contributor guide/],
  ['an optional walkthrough', files => { guideStep(files, 'node scripts/contributor-guide.mjs')['continue-on-error'] = true; }, /follow the contributor guide/],
  ['a conditional walkthrough', files => { guideStep(files, 'node scripts/contributor-guide.mjs').if = "runner.os == 'Linux'"; }, /follow the contributor guide/],
  ['a walkthrough with extra settings', files => { guideStep(files, 'node scripts/contributor-guide.mjs').env = { NODE_OPTIONS: '--max-old-space-size=8192' }; }, /follow the contributor guide/],
  ['a contributor guide job with job-wide settings', files => { guideJob(files).env = { FLUJO_DATA_DIR: '/tmp/flujo' }; }, /follow the contributor guide/],
  ['a shallow contributor guide checkout', files => { guideStep(files, 'actions/checkout@').with['fetch-depth'] = 1; }, /follow the contributor guide/],
  ['a walkthrough that does not keep its report', files => { guideStep(files, 'actions/upload-artifact@').if = 'success()'; }, /follow the contributor guide/],
  ['a walkthrough report kept from the wrong folder', files => { guideStep(files, 'actions/upload-artifact@').with.path = 'ci-node-runtime/'; }, /follow the contributor guide/],
  ['a walkthrough run before the runtime is verified', files => {
    const steps = guideJob(files).steps;
    const [walkthrough] = steps.splice(steps.findIndex(step => step.run?.startsWith('node scripts/contributor-guide.mjs')), 1);
    steps.splice(1, 0, walkthrough);
  }, /executes Node commands (?:before runtime verification|without)|follow the contributor guide/],
  ['a contributor guide job without the verified Node runtime', files => {
    guideJob(files).steps = guideJob(files).steps.filter(step => !step.run?.startsWith('node scripts/verify-ci-node.mjs'));
  }, /verify official binary identity/],
  ['a verification gate that ignores the contributor guide job', files => {
    files['verify.yml'].jobs.verification.needs = files['verify.yml'].jobs.verification.needs.filter(id => id !== 'contributor-guide');
  }, /evaluate every prerequisite/],
]) {
  test(`broad qualification refuses ${label}`, () => {
    const files = readWorkflows();
    assertContributorGuideJob(files['verify.yml']);
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), expected);
  });
}

test('the browser checks run on every screen their configuration knows', () => {
  const config = readFileSync(new URL('../playwright.features.config.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...config.matchAll(/\{ name: '([^']+)'/g)].map(([, name]) => name), BROWSER_SCREENS);
  assert.deepEqual(/\.{3}\[([^\]]+)\]\.map\(browserName/.exec(config)[1].match(/\w+/g), OTHER_BROWSERS);
});

test('the main pull-request bridge does not need the broad-only jobs, and the broad gate waits for them', () => {
  const files = Object.fromEntries(readdirSync(directory).filter(file => /\.ya?ml$/.test(file))
    .map(file => [file, YAML.parse(readFileSync(new URL(file, directory), 'utf8'))]));
  const broadOnly = ['mcp-artifact-smoke', 'npm-package-acceptance', 'operator-runbook', 'antigravity-consumer', 'desktop-systems', 'installed-windows-acceptance', 'image-acceptance', 'system-key-store-linux', 'contributor-guide', 'first-use-journey', 'feature-steps', 'browser-checks', 'scripted-pilot', 'chat-burst-load', 'build-on-node-22', 'tests-on-node-22'];
  for (const id of broadOnly) assert.equal(files['verify.yml'].jobs[id], undefined, id);
  assert.deepEqual(files['verify-full.yml'].jobs.verification.needs.slice(-broadOnly.length), broadOnly);
});

const desktopJob = files => files['verify.yml'].jobs['desktop-systems'];
const keyringJob = files => files['verify.yml'].jobs['system-key-store-linux'];
const isSystemKeyCheck = step => step.run === 'node scripts/check-system-key-store.mjs';
const DESKTOP_SUITES = [
  ['Antigravity suite', step => step.run?.includes('antigravityCliIntegration.test.ts'), /official Antigravity CLI suite on macOS and Windows/],
  ['Claude Code suite', step => step.run?.includes('claudeCodeStandIn.test.ts'), /bundled Claude Code suites on macOS and Windows/],
  ['system key check', isSystemKeyCheck, /real key store on macOS and Windows/],
];
const isInstall = step => step.run === 'npm ci --include=dev';
const isKeyringInstall = step => step.run?.includes('apt-get install');
for (const [label, change, expected] of [
  ['no job for the desktop systems', files => { delete files['verify.yml'].jobs['desktop-systems']; }, /one "Desktop systems" job/],
  ['desktop systems without macOS', files => { desktopJob(files).strategy.matrix.os = ['windows-latest']; }, /one "Desktop systems" job/],
  ['desktop systems that leave macOS out on main', files => {
    desktopJob(files).strategy.matrix.os = desktopJob(files).strategy.matrix.os.replace("github.ref == 'refs/heads/main' || ", '');
  }, /one "Desktop systems" job/],
  ['desktop systems with extra matrix rows', files => { desktopJob(files).strategy.matrix.exclude = [{ os: 'macos-latest' }]; }, /one "Desktop systems" job/],
  ['desktop systems that stop the other one on the first failure', files => { desktopJob(files).strategy['fail-fast'] = true; }, /one "Desktop systems" job/],
  ['skipped desktop systems', files => { desktopJob(files).if = 'false'; }, /one "Desktop systems" job/],
  ['desktop systems that turn the real key store off', files => { desktopJob(files).env = { FLUJO_SYSTEM_KEY_STORE: 'off' }; }, /one "Desktop systems" job/],
  ['desktop systems without the verified Node runtime', files => {
    desktopJob(files).steps = desktopJob(files).steps.filter(step => !step.run?.startsWith('node scripts/verify-ci-node.mjs'));
  }, /verify official binary identity/],
  ['a verification gate that ignores the desktop systems', files => {
    const gate = files['verify.yml'].jobs.verification;
    gate.needs = gate.needs.filter(id => id !== 'desktop-systems');
  }, /evaluate every prerequisite/],
  ['an Antigravity suite that runs another release', files => { files['verify.yml'].env = { FLUJO_TEST_AGY: '/newest/agy' }; }, /with the checked release/],
  ['a Claude Code suite without the product check', files => {
    const step = desktopJob(files).steps.find(DESKTOP_SUITES[1][1]);
    step.run = step.run.replace(' __tests__/chat/claudeFlowStandIn.test.ts', '');
  }, /bundled Claude Code suites/],
  ...DESKTOP_SUITES.flatMap(([name, matches, expected]) => [
    [`an optional ${name} on the desktop systems`, files => { desktopJob(files).steps.find(matches)['continue-on-error'] = true; }, /one "Desktop systems" job/],
    [`a conditional ${name} on the desktop systems`, files => { desktopJob(files).steps.find(matches).if = "runner.os == 'Windows'"; }, /one "Desktop systems" job/],
    [`a changed ${name} on the desktop systems`, files => { desktopJob(files).steps.find(matches).run += ' || true'; }, expected],
    [`a ${name} with settings of its own on the desktop systems`, files => { desktopJob(files).steps.find(matches).env = { FLUJO_SYSTEM_KEY_STORE: 'off' }; }, expected],
    [`a ${name} before npm ci on the desktop systems`, files => {
      const { steps } = desktopJob(files);
      const [moved] = steps.splice(steps.findIndex(matches), 1);
      delete moved.if;
      steps.splice(steps.findIndex(isInstall), 0, moved);
    }, expected],
  ]),
  ['a missing Linux keyring job', files => { delete files['verify.yml'].jobs['system-key-store-linux']; }, /real key store/],
  ['a skipped Linux keyring job', files => { keyringJob(files).if = 'false'; }, /real key store/],
  ['a tolerated failing system key check', files => { keyringJob(files).steps.find(isSystemKeyCheck)['continue-on-error'] = true; }, /real key store/],
  ['a conditional system key check', files => { keyringJob(files).steps.find(isSystemKeyCheck).if = "runner.os == 'Linux'"; }, /real key store/],
  ['a system key check that turns the real store off', files => { keyringJob(files).steps.find(isSystemKeyCheck).env = { FLUJO_SYSTEM_KEY_STORE: 'off' }; }, /real key store/],
  ['a system key check narrowed to one situation', files => { keyringJob(files).env = { FLUJO_TEST_REAL_SYSTEM_KEY: 'absent' }; }, /real key store/],
  ['a replaced system key check', files => { keyringJob(files).steps.find(isSystemKeyCheck).run = 'node scripts/check-system-key-store.mjs || true'; }, /real key store/],
  ['a Linux keyring job without the keyring', files => {
    const job = keyringJob(files);
    job.steps = job.steps.filter(step => !isKeyringInstall(step));
  }, /real key store/],
  ['a Linux keyring installed after the check', files => {
    const steps = keyringJob(files).steps;
    const [install] = steps.splice(steps.findIndex(isKeyringInstall), 1);
    steps.push(install);
  }, /real key store/],
  ['a verification gate that ignores the Linux keyring job', files => {
    const gate = files['verify.yml'].jobs.verification;
    gate.needs = gate.needs.filter(id => id !== 'system-key-store-linux');
  }, /evaluate every prerequisite/],
]) {
  test(`broad qualification refuses ${label}`, () => {
    const files = readWorkflows();
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), expected);
  });
}

const containerSteps = (files) => files['verify.yml'].jobs['container-smoke'].steps;
const containerStep = (files, test) => containerSteps(files).find(test);
const releaseSteps = (files) => files['publish-image.yml'].jobs.candidate.steps;
const isImageBuild = step => step.uses?.startsWith('docker/build-push-action@');

test('what a CI job writes about its own machine stays out of the image, so the stored app fits every later build', () => {
  const ignored = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8').split(/\r?\n/);
  const written = /mkdirSync\('([\w-]+)', \{ recursive: true \}\)/.exec(readFileSync(new URL('./verify-ci-node.mjs', import.meta.url), 'utf8'))[1];
  assert.ok(ignored.includes(written), `.dockerignore must list ${written}`);
});

for (const [label, change, where] of [
  ['no container smoke on a main-target change', files => { files['verify.yml'].jobs['container-smoke'].steps = containerSteps(files).filter(step => step.run !== CONTAINER_SMOKE_COMMAND); }, /verify\.yml\/container-smoke/],
  ['no container smoke job', files => { delete files['verify.yml'].jobs['container-smoke']; }, /verify\.yml\/container-smoke/],
  ['a skipped container smoke job', files => { files['verify.yml'].jobs['container-smoke'].if = 'false'; }, /verify\.yml\/container-smoke/],
  ['a verification gate that does not wait for the container smoke', files => { const gate = files['verify.yml'].jobs.verification; gate.needs = gate.needs.filter(id => id !== 'container-smoke'); }, /verify\.yml\/container-smoke/],
  ['a skipped container smoke', files => { containerStep(files, step => step.run === CONTAINER_SMOKE_COMMAND).if = 'false'; }, /verify\.yml\/container-smoke/],
  ['a tolerated container smoke failure', files => { containerStep(files, step => step.run === CONTAINER_SMOKE_COMMAND)['continue-on-error'] = true; }, /verify\.yml\/container-smoke/],
  ['a container smoke on a pulled image', files => { containerStep(files, step => step.uses?.startsWith('docker/build-push-action@')).with.tags = 'ghcr.io/mario-andreschak/flujo:latest'; }, /verify\.yml\/container-smoke/],
  ['a container smoke that does not store the finished app for the release', files => { delete containerStep(files, isImageBuild).with['cache-to']; }, /verify\.yml\/container-smoke must .* store it for the release/],
  ['a release image that builds its app again', files => { releaseSteps(files).find(isImageBuild).with['cache-from'] = 'type=gha'; }, /publish-image\.yml\/candidate must take the image's app/],
  ['a release image that writes over what main stored', files => { releaseSteps(files).find(isImageBuild).with['cache-to'] = 'type=gha,scope=container-smoke,mode=max'; }, /publish-image\.yml\/candidate must take the image's app/],
  ['a second app build beside the release image', files => { releaseSteps(files).splice(3, 0, { run: 'npm run build' }); }, /publish-image\.yml\/candidate must take the image's app/],
  ['a full check that builds the image\'s app again', files => { files['verify.yml'].jobs['image-acceptance'].steps.find(isImageBuild).with['cache-from'] = 'type=gha'; }, /image-acceptance must take the image's app/],
  ['a container smoke before the image is built', files => {
    const steps = containerSteps(files);
    const [build] = steps.splice(steps.findIndex(step => step.uses?.startsWith('docker/build-push-action@')), 1);
    steps.push(build);
  }, /verify\.yml\/container-smoke/],
  ['a container smoke report kept only on success', files => { delete containerStep(files, step => step.with?.path === '${{ runner.temp }}/container-smoke/').if; }, /verify\.yml\/container-smoke/],
  ['a release image pushed without the container smoke', files => {
    files['publish-image.yml'].jobs.candidate.steps = releaseSteps(files).filter(step => step.run !== RELEASE_CONTAINER_SMOKE_COMMAND);
  }, /publish-image\.yml\/candidate/],
  ['a release container smoke after the push', files => {
    const steps = releaseSteps(files);
    const [smoke] = steps.splice(steps.findIndex(step => step.run === RELEASE_CONTAINER_SMOKE_COMMAND), 1);
    steps.push(smoke);
  }, /publish-image\.yml\/candidate/],
  ['a release container smoke on another image', files => { releaseSteps(files).find(step => step.run === RELEASE_CONTAINER_SMOKE_COMMAND).env.TESTED_IMAGE_ID = 'flujo:latest'; }, /publish-image\.yml\/candidate/],
]) {
  test(`the container smoke contract refuses ${label} (#1408)`, () => {
    const files = readWorkflows();
    assertContainerSmoke(files);
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), where);
  });
}

const pilotJob = files => files['verify.yml'].jobs['scripted-pilot'];
const pilotStep = (files, prefix) => pilotJob(files).steps.find(step => step.run?.startsWith(prefix) || step.uses?.startsWith(prefix));
for (const [label, change, expected] of [
  ['a missing scripted pilot job', files => { delete files['verify.yml'].jobs['scripted-pilot']; }, /scripted pilot/],
  ['a pilot without Windows', files => { pilotJob(files).strategy.matrix.os = ['ubuntu-latest']; }, /scripted pilot/],
  ['a pilot with extra matrix rows', files => { pilotJob(files).strategy.matrix.include = [{ os: 'macos-latest' }]; }, /scripted pilot/],
  ['a skipped pilot job', files => { pilotJob(files).if = 'false'; }, /scripted pilot/],
  ['an optional pilot', files => { pilotStep(files, 'npm run pilot:scripted')['continue-on-error'] = true; }, /scripted pilot/],
  ['a pilot that only runs sometimes', files => { pilotStep(files, 'npm run pilot:scripted').if = "github.event_name == 'push'"; }, /scripted pilot/],
  ['a pilot on the development server', files => { pilotStep(files, 'npm run pilot:scripted').run = pilotStep(files, 'npm run pilot:scripted').run.replace('--mode start', '--mode dev'); }, /scripted pilot/],
  ['a pilot limited to one tester', files => { pilotStep(files, 'npm run pilot:scripted').run += ' --only p01-desk'; }, /scripted pilot/],
  ['a pilot run before the production build', files => { beforeTheBuild(pilotJob(files), pilotStep(files, 'npm run pilot:scripted').run); }, /scripted pilot/],
  ['a pilot on a floating runner', files => { pilotJob(files)['runs-on'] = '${{ matrix.os }}'; }, /scripted pilot/],
  ['a pilot whose result is lost when it fails', files => { delete pilotStep(files, 'actions/upload-artifact@').if; }, /scripted pilot/],
  ['a pilot whose result may be missing', files => { pilotStep(files, 'actions/upload-artifact@').with['if-no-files-found'] = 'warn'; }, /scripted pilot/],
  ['a pilot job without the verified Node runtime', files => {
    pilotJob(files).steps = pilotJob(files).steps.filter(step => !step.run?.startsWith('node scripts/verify-ci-node.mjs'));
  }, /verify official binary identity/],
  ['a verification gate that ignores the pilot', files => {
    const gate = files['verify.yml'].jobs.verification;
    gate.needs = gate.needs.filter(id => id !== 'scripted-pilot');
  }, /evaluate every prerequisite/],
]) {
  test(`broad qualification refuses ${label}`, () => {
    const files = readWorkflows();
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), expected);
  });
}

const burstJob = files => files['verify.yml'].jobs['chat-burst-load'];
const burstStep = (files, run) => burstJob(files).steps.find(step => step.run === run);
const [stream300, json300, json50, cold300] = CHAT_BURST_RUNS;
for (const [label, change, expected] of [
  ['a missing chat burst load job', files => { delete files['verify.yml'].jobs['chat-burst-load']; }, /chat burst load test/],
  ['a skipped chat burst load job', files => { burstJob(files).if = 'false'; }, /chat burst load test/],
  ['a tolerated chat burst failure', files => { burstStep(files, stream300)['continue-on-error'] = true; }, /chat burst load test/],
  ['a chat burst that only runs sometimes', files => { burstStep(files, json300).if = "github.event_name == 'push'"; }, /chat burst load test/],
  ['a smaller burst than the issue measured', files => { burstStep(files, stream300).run = stream300.replace('--parallel 300', '--parallel 30'); }, /chat burst load test/],
  ['a burst without the plain 50', files => { burstJob(files).steps = burstJob(files).steps.filter(step => step.run !== json50); }, /chat burst load test/],
  ['a burst that leaves out the start of FLUJO', files => { burstJob(files).steps = burstJob(files).steps.filter(step => step.run !== cold300); }, /chat burst load test/],
  ['a burst with extra settings', files => { burstStep(files, cold300).env = { FLUJO_CHAT_ADMISSION_WAIT_MS: '900000' }; }, /chat burst load test/],
  ['a burst against another server', files => { burstStep(files, stream300).run = `${stream300} --url http://127.0.0.1:4200 --flow plain`; }, /chat burst load test/],
  ['a burst run before the production build', files => { beforeTheBuild(burstJob(files), stream300); }, /chat burst load test/],
  ['burst results lost when a run fails', files => { delete burstJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).if; }, /chat burst load test/],
  ['burst results that may be missing', files => { burstJob(files).steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).with['if-no-files-found'] = 'warn'; }, /chat burst load test/],
  ['a chat burst job without the verified Node runtime', files => {
    burstJob(files).steps = burstJob(files).steps.filter(step => !step.run?.startsWith('node scripts/verify-ci-node.mjs'));
  }, /verify official binary identity/],
  ['a verification gate that ignores the chat burst', files => {
    const gate = files['verify.yml'].jobs.verification;
    gate.needs = gate.needs.filter(id => id !== 'chat-burst-load');
  }, /evaluate every prerequisite/],
]) {
  test(`broad qualification refuses ${label} (#757)`, () => {
    const files = readWorkflows();
    assertChatBurstLoadJob(files['verify.yml']);
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), expected);
  });
}

const node22Job = files => files['verify.yml'].jobs['build-on-node-22'];
const node22Step = (files, prefix) => node22Job(files).steps.find(step => step.run?.startsWith(prefix) || step.uses?.startsWith(prefix));
for (const [label, change, expected = /build FLUJO on Node 22\.23\.4 on Linux and Windows/] of [
  ['no build on Node 22', files => { delete files['verify.yml'].jobs['build-on-node-22']; }],
  ['a build on Node 22 only on Linux', files => { node22Job(files).strategy.matrix.os = ['ubuntu-latest']; }],
  ['a build on Node 22 that leaves out Windows', files => { node22Job(files).strategy.matrix.exclude = [{ os: 'windows-latest' }]; }],
  ['a build on Node 22 that stops the other system on a failure', files => { node22Job(files).strategy['fail-fast'] = true; }],
  ['a build on Node 22 that is made on Node 24', files => {
    node22Step(files, 'actions/setup-node@').with['node-version'] = '24.22.1';
    node22Step(files, 'node scripts/verify-ci-node.mjs').run = 'node scripts/verify-ci-node.mjs 24.22.1 --record';
  }, /missing or unpinned CI runtime profile/],
  ['a build on Node 22 that switches to Node 24 first', files => {
    const { steps } = node22Job(files);
    steps.splice(3, 0, { ...steps[1], with: { 'node-version': '24.22.1' } }, { run: 'node scripts/verify-ci-node.mjs 24.22.1 --record' });
  }, /missing or unpinned CI runtime profile/],
  ['a build on Node 22 that is skipped', files => { node22Job(files).if = 'false'; }],
  ['a build on Node 22 that may fail', files => { node22Job(files)['continue-on-error'] = true; }],
  ['a build step on Node 22 that may fail', files => { node22Step(files, 'npm run build')['continue-on-error'] = true; }],
  ['a build on Node 22 only for some runs', files => { node22Step(files, 'npm run build').if = "github.ref == 'refs/heads/main'"; }],
  ['a build on Node 22 that unpacks the one made on Node 24', files => { node22Step(files, 'npm run build').run = 'npm run build:mcp'; }],
  ['a build on Node 22 with more memory than people get', files => { node22Job(files).env = { NODE_OPTIONS: '--max-old-space-size=8192' }; }],
  ['a build on Node 22 that nobody starts', files => { node22Job(files).steps.pop(); }],
  ['a build on Node 22 that waits for another job', files => { node22Job(files).needs = 'production-build'; }],
  ['a verification gate that ignores the build on Node 22', files => {
    const gate = files['verify.yml'].jobs.verification;
    gate.needs = gate.needs.filter(id => id !== 'build-on-node-22');
  }, /evaluate every prerequisite/],
]) {
  test(`broad qualification refuses ${label}`, () => {
    const files = readWorkflows();
    assertBuildOnNode22Job(files['verify.yml']);
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), expected);
  });
}

const suitesOnNode22 = files => files['verify.yml'].jobs['tests-on-node-22'];
const onNode = (files, id, version) => {
  const job = files['verify.yml'].jobs[id];
  job.steps = JSON.parse(JSON.stringify(job.steps).replaceAll(/22\.23\.4|24\.24\.0/g, version));
};
for (const [label, change, expected = /run the whole suite on Node 22\.23\.4 too/] of [
  ['no suites on Node 22', files => { delete files['verify.yml'].jobs['tests-on-node-22']; }],
  ['only some parts on Node 22', files => { suitesOnNode22(files).strategy.matrix.part.pop(); }],
  ['suites on Node 22 that nobody judges', files => { suitesOnNode22(files).steps.pop(); }],
  ['suites on Node 22 without the isolation image', files => {
    suitesOnNode22(files).steps = suitesOnNode22(files).steps.filter(step => step.name !== 'Prepare real Linux MCP isolation image');
  }],
  ['skipped suites on Node 22', files => { suitesOnNode22(files).if = "github.event_name == 'push'"; }],
  ['suites on Node 22 that may fail', files => { suitesOnNode22(files)['continue-on-error'] = true; }],
  ['no process-boundary suites on Node 22', files => {
    suitesOnNode22(files).steps = suitesOnNode22(files).steps.filter(step => !step.run?.includes('isolated'));
  }],
  ['suites on Node 22 that run on Node 24', files => { onNode(files, 'tests-on-node-22', '24.24.0'); }, /missing or unpinned CI runtime profile/],
  ['suites that run on Node 22 only', files => { onNode(files, 'test-part', '22.23.4'); }, /missing or unpinned CI runtime profile/],
  ['process-boundary suites that run on Node 22 only', files => { onNode(files, 'test-isolated-part', '22.23.4'); }, /missing or unpinned CI runtime profile/],
  ['suites on Windows that run on a Node nobody gets with FLUJO', files => { onNode(files, 'windows-programs-and-files', '22.23.4'); }, /missing or unpinned CI runtime profile/],
  ['a verification gate that ignores the suites on Node 22', files => {
    const gate = files['verify.yml'].jobs.verification;
    gate.needs = gate.needs.filter(id => id !== 'tests-on-node-22');
  }, /evaluate every prerequisite/],
]) {
  test(`broad qualification refuses ${label}`, () => {
    const files = readWorkflows();
    assertTestsOnNode22Job(files['verify.yml']);
    change(files);
    assert.throws(() => assertFullWorkflowContract(files), expected);
  });
}

for (const [label, change] of [
  ['a check without a time limit', job => { delete job['timeout-minutes']; }],
  ['a check that may stand still for three hours', job => { job['timeout-minutes'] = 180; }],
]) {
  test(`both checks refuse ${label}`, () => {
    for (const file of ['verify.yml', 'verify-full.yml']) {
      const files = mainFiles();
      assertWorkflowContract(files);
      change(files[file].jobs['release-safety']);
      assert.throws(() => assertWorkflowContract(files), /The check release-safety needs timeout-minutes of at most 45/);
    }
  });
}

test('each browser check belongs to exactly one part, also a new one, and a part that does not exist is refused', () => {
  const files = ['every-text-fits.spec.ts', 'every-control.spec.ts', 'agents.spec.mjs', 'a-new-page.spec.ts'];
  const isNamed = (file, names) => [names].flat().some(name => path.matchesGlob(`e2e/features/${file}`, name));
  const taken = Object.fromEntries(Object.keys(BROWSER_PARTS).map(part => {
    const { testMatch, testIgnore } = filesOfPart(part);
    return [part, files.filter(file => testMatch ? isNamed(file, testMatch) : !isNamed(file, testIgnore))];
  }));
  assert.deepEqual(taken, { texts: ['every-text-fits.spec.ts'], controls: ['every-control.spec.ts'], pages: ['agents.spec.mjs', 'a-new-page.spec.ts'] });
  for (const name of [BROWSER_PARTS.texts, BROWSER_PARTS.controls]) {
    assert.equal(readdirSync(new URL('../e2e/features/', import.meta.url)).filter(file => isNamed(file, name)).length, 1, name);
  }
  assert.deepEqual(filesOfPart(undefined), {});
  assert.throws(() => filesOfPart('text'), /no part "text", only texts, controls, pages/);
});

test('the Node 22 that the full check builds on is one that package.json promises', () => {
  const { engines } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(engines.node.includes(`^${node22Step(readWorkflows(), 'actions/setup-node@').with['node-version']}`), engines.node);
});

const buildKeep = files => files['verify.yml'].jobs['production-build'].steps.find(step => step.with?.name === PRODUCTION_BUILD_ARTIFACT);
const qualificationJob = (files, id) => files['verify.yml'].jobs[id];
for (const [label, change] of [
  ['a build that is not kept for the qualification jobs', files => {
    const job = files['verify.yml'].jobs['production-build'];
    job.steps = job.steps.filter(step => step !== buildKeep(files));
  }],
  ['a build kept before it is built', files => {
    const steps = files['verify.yml'].jobs['production-build'].steps;
    steps.unshift(...steps.splice(steps.indexOf(buildKeep(files)), 1));
  }],
  ['a build kept without its MCP packages', files => { buildKeep(files).with.path = '.next/\n!.next/cache/\n'; }],
  ['a build kept without hidden files, which leaves out .next', files => { buildKeep(files).with['include-hidden-files'] = false; }],
  ['a build that may be kept empty', files => { buildKeep(files).with['if-no-files-found'] = 'warn'; }],
  ['a build that is gone when a failed job runs again the next day', files => { buildKeep(files).with['retention-days'] = 1; }],
  ['a kept build that a re-run cannot replace', files => { delete buildKeep(files).with.overwrite; }],
  ['an artifact smoke with extra matrix rows', files => { qualificationJob(files, 'mcp-artifact-smoke').strategy.matrix.include = [{ os: 'macos-latest', node: '24.22.1' }]; }],
  ['an Antigravity consumer that is not run', files => {
    const job = qualificationJob(files, 'antigravity-consumer');
    job.steps = job.steps.filter(step => !step.run?.includes('antigravity-cli-consumer.test.mjs'));
  }],
  ...PRODUCTION_QUALIFICATION_JOB_IDS.flatMap(id => [
    [`${id} without the build`, files => { qualificationJob(files, id).steps = qualificationJob(files, id).steps.filter(step => !isUnpack(step)); }],
    [`${id} checking the other system's build`, files => { qualificationJob(files, id).steps.find(isUnpack).with.name = 'production-build-ubuntu-latest-${{ github.sha }}-${{ github.run_id }}'; }],
    [`${id} unpacking the build somewhere else`, files => { qualificationJob(files, id).steps.find(isUnpack).with.path = 'elsewhere'; }],
    [`${id} unpacking before installing`, files => {
      const steps = qualificationJob(files, id).steps;
      steps.splice(steps.findIndex(step => step.run === 'npm ci --include=dev'), 0, ...steps.splice(steps.findIndex(isUnpack), 1));
    }],
    [`${id} building again`, files => { qualificationJob(files, id).steps.push({ run: 'npm run build:mcp' }); }],
    [`${id} installing twice`, files => { qualificationJob(files, id).steps.push({ run: 'npm ci --include=dev' }); }],
    [`${id} on Linux only`, files => { qualificationJob(files, id).strategy.matrix.os = ['ubuntu-latest']; }],
    [`${id} skipped`, files => { qualificationJob(files, id).if = 'false'; }],
    [`${id} run even when the run is cancelled`, files => { qualificationJob(files, id).if = 'always()'; }],
    [`${id} not waiting for the build`, files => { delete qualificationJob(files, id).needs; }],
    [`${id} with a tolerated failure`, files => { qualificationJob(files, id)['continue-on-error'] = true; }],
    [`${id} with a tolerated step`, files => { qualificationJob(files, id).steps.find(step => step.run && !step.run.startsWith('node scripts/verify-ci-node.mjs') && step.run !== 'npm ci --include=dev')['continue-on-error'] = true; }],
    [`${id} stopping the other systems on the first failure`, files => { qualificationJob(files, id).strategy['fail-fast'] = true; }],
    [`${id} from a shallow checkout`, files => { qualificationJob(files, id).steps.find(step => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'] = 1; }],
    [`${id} on a floating runner`, files => { qualificationJob(files, id)['runs-on'] = '${{ matrix.os }}'; }],
  ]),
]) {
  test(`production qualification refuses ${label}`, () => {
    const files = readWorkflows();
    assertProductionQualificationJobs(files['verify.yml']);
    change(files);
    assert.throws(() => assertProductionQualificationJobs(files['verify.yml']), /Production qualification/);
    assert.throws(() => assertFullWorkflowContract(files));
  });
}

for (const id of PRODUCTION_QUALIFICATION_JOB_IDS) {
  test(`the broad verification gate refuses to ignore ${id}`, () => {
    const files = readWorkflows();
    const gate = files['verify.yml'].jobs.verification;
    gate.needs = gate.needs.filter(need => need !== id);
    assert.throws(() => assertFullWorkflowContract(files), /evaluate every prerequisite/);
  });
}

test('every check the Windows production build ran one after another still runs, each on the build of its own system', () => {
  const full = readWorkflows()['verify.yml'];
  const commands = PRODUCTION_QUALIFICATION_JOB_IDS.flatMap(id => full.jobs[id].steps.map(step => step.run?.trim()).filter(Boolean));
  for (const command of [
    'set -euo pipefail\nnpm run smoke:mcp-artifacts',
    `node scripts/packaged-acceptance.mjs --form npm --pack --from npm:\${{ startsWith(github.ref, 'refs/tags/v') && 'previous' || 'latest' }} --report "$env:RUNNER_TEMP/packaged-acceptance/npm.json"`,
    'set -euo pipefail\nnode scripts/operator-runbook.mjs --pack --report "$RUNNER_TEMP/packaged-acceptance/operator-runbook.json"',
    'node --test scripts/antigravity-cli-consumer.test.mjs',
  ]) assert.ok(commands.includes(command), command);
  assert.deepEqual(full.jobs['mcp-artifact-smoke'].strategy.matrix, { os: ['ubuntu-latest', 'windows-latest'], node: ['22.23.4', '24.22.1', '24.24.0'] });
  assert.equal(full.jobs['npm-package-acceptance'].steps.find(step => step.run?.includes('packaged-acceptance.mjs')).shell, 'pwsh');
});
