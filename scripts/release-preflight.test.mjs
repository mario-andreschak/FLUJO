import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { CLAIM_JOB, PROOF_JOB } from './release-github.mjs';
import { checkToJudge, claim, earlierRunOfVersion, requireFullCheck, requireGreenMain } from './release-preflight.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const S = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const at = (minute) => new Date(Date.parse('2026-12-14T14:00:00Z') + minute * 60_000).toISOString();
const releaseRun = (fields) => ({ id: 1, status: 'completed', conclusion: 'failure', display_title: `Release FLUJO 3.49.12 at ${S}`, created_at: at(0), updated_at: at(60), ...fields });

test('a second run for a version whose run was still going is its duplicate; a run started after it ended is not (#1823)', () => {
  const self = { id: 9, created_at: at(37) };
  assert.equal(earlierRunOfVersion([releaseRun({ id: 8, status: 'in_progress', conclusion: null })], self, '3.49.12')?.id, 8);
  assert.equal(earlierRunOfVersion([releaseRun({ id: 8, created_at: at(36), updated_at: at(90) })], self, '3.49.12')?.id, 8, 'it ended after this one was queued behind it');
  assert.equal(earlierRunOfVersion([releaseRun({ id: 8, updated_at: at(20) })], self, '3.49.12'), null, 'it had ended: this run is the next try');
  assert.equal(earlierRunOfVersion([releaseRun({ id: 8, status: 'in_progress', conclusion: null, display_title: `Release FLUJO 3.49.11 at ${S}` })], self, '3.49.12'), null);
  assert.equal(earlierRunOfVersion([releaseRun({ id: 8, conclusion: 'cancelled', updated_at: at(90) })], self, '3.49.12'), null, 'a run that stepped aside releases nothing');
  assert.equal(earlierRunOfVersion([releaseRun({ id: 10, status: 'in_progress', conclusion: null })], self, '3.49.12'), null, 'only an older run counts');
});

function fakeGitHub(tables) {
  const calls = [];
  const run = (command, args) => {
    calls.push(args);
    if (args[0] === 'run' && args[1] === 'cancel') return '';
    const endpoint = args[1].replace(`repos/${REPOSITORY}/`, '');
    for (const [prefix, answer] of Object.entries(tables)) if (endpoint.startsWith(prefix)) return typeof answer === 'string' ? answer : JSON.stringify(answer);
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  return { run, calls };
}

test('a duplicate run cancels itself before any work, and says which run releases the version (#1823)', async () => {
  const logs = [];
  const github = fakeGitHub({
    'actions/runs/9': { id: 9, created_at: at(37) },
    'actions/workflows/publish-npm.yml/runs': { workflow_runs: [releaseRun({ id: 8, status: 'in_progress', conclusion: null }), { id: 9, display_title: `Release FLUJO 3.49.12 at ${S}`, status: 'in_progress' }] },
  });
  assert.equal(await claim({ run: github.run, runId: 9, attempt: 1, version: '3.49.12', wait: async () => {}, settle: async () => {}, log: (line) => logs.push(line) }), 'stepped-aside');
  assert.deepEqual(github.calls.at(-1), ['run', 'cancel', '9', '--repo', REPOSITORY]);
  assert.match(logs.join('\n'), /Release run 8 of 3\.49\.12 was already going/);

  const alone = fakeGitHub({ 'actions/runs/9': { id: 9, created_at: at(37) }, 'actions/workflows/publish-npm.yml/runs': { workflow_runs: [] } });
  assert.equal(await claim({ run: alone.run, runId: 9, attempt: 1, version: '3.49.12', wait: async () => {}, log: () => {} }), undefined);
  assert.equal(alone.calls.some((args) => args[1] === 'cancel'), false);
  const rerun = fakeGitHub({});
  await claim({ run: rerun.run, runId: 9, attempt: 2, version: '3.49.12', wait: async () => {}, log: () => {} });
  assert.deepEqual(rerun.calls, [], 'a rerun of a run that claimed the version goes on');
});

const verify = (fields) => ({ id: 50, head_sha: S, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', run_attempt: 1, ...fields });

test('judges the release commit\'s own check, else main\'s newest finished check when only version commits followed it (#1823)', () => {
  const runs = [verify({ id: 52, status: 'in_progress', conclusion: null }), verify({ id: 51, head_sha: OLD, conclusion: 'failure' }), verify({ id: 40, head_sha: 'c'.repeat(40) })];
  assert.deepEqual(Object.values(checkToJudge({ runs, sha: S, onlyVersionCommitsSince: () => true })).map((item) => item?.id), [52, 51]);
  assert.deepEqual(Object.values(checkToJudge({ runs, sha: S, onlyVersionCommitsSince: () => false })).map((item) => item?.id), [52, undefined],
    'a newer real change may have fixed it, so its own check decides');
});

const failedJobs = { jobs: [{ id: 7, name: 'test', conclusion: 'failure', steps: [{ name: 'Run Jest', conclusion: 'failure' }] }, { id: 6, name: 'lint', conclusion: 'success' }] };

test('the release stops at once when main is red, and names the red test (#1823)', async () => {
  const github = fakeGitHub({
    'actions/workflows/verify.yml/runs': { workflow_runs: [verify({ id: 52, status: 'in_progress', conclusion: null }), verify({ id: 51, head_sha: OLD, conclusion: 'failure' })] },
    [`compare/${OLD}...${S}`]: { status: 'ahead', commits: [{ commit: { message: 'Bump version to 3.49.12 (#1810)' } }] },
    'actions/runs/52/attempts/1/jobs': { jobs: [{ id: 8, name: 'test', status: 'in_progress', conclusion: null }] },
    'actions/runs/51/attempts/1/jobs': failedJobs,
    'check-runs/7/annotations': [{ message: 'Process completed with exit code 1.' }],
    'actions/jobs/7/logs': 'FAIL __tests__/flow.test.ts\n  ● runs a flow › saves the result\nTests: 1 failed',
  });
  await assert.rejects(requireGreenMain({ run: github.run, sha: S, wait: async () => {}, log: () => {} }),
    /^Error: Main is red, so this release stops before building anything\. Main's newest finished check, with only version commits after it, https:\/\/github\.com\/mario-andreschak\/FLUJO\/actions\/runs\/51 failed for a real reason: test › Run Jest: FAIL __tests__\/flow\.test\.ts \| ● runs a flow › saves the result\./);
});

test('a job of the release commit\'s own check that already failed stops it, before that check ends (#1823)', async () => {
  const github = fakeGitHub({
    'actions/workflows/verify.yml/runs': { workflow_runs: [verify({ id: 52, status: 'in_progress', conclusion: null })] },
    'actions/runs/52/attempts/1/jobs': failedJobs,
    'check-runs/7/annotations': [],
    'actions/jobs/7/logs': 'not ok 4 - keeps the slot',
  });
  await assert.rejects(requireGreenMain({ run: github.run, sha: S, wait: async () => {}, log: () => {} }), /release commit's own check .*runs\/52 failed for a real reason: test › Run Jest: not ok 4 - keeps the slot/);
});

test('a green main, a red check with real changes after it, or a red check from a glitch let the release go on (#1823)', async () => {
  const quiet = { wait: async () => {}, log: () => {} };
  const green = fakeGitHub({ 'actions/workflows/verify.yml/runs': { workflow_runs: [verify({ id: 52 })] }, 'actions/runs/52/attempts/1/jobs': { jobs: [] } });
  await requireGreenMain({ run: green.run, sha: S, ...quiet });
  const fixed = fakeGitHub({
    'actions/workflows/verify.yml/runs': { workflow_runs: [verify({ id: 51, head_sha: OLD, conclusion: 'failure' })] },
    [`compare/${OLD}...${S}`]: { status: 'ahead', commits: [{ commit: { message: 'Fix the flow test (#1811)' } }, { commit: { message: 'Bump version to 3.49.12' } }] },
  });
  await requireGreenMain({ run: fixed.run, sha: S, ...quiet });
  const glitch = fakeGitHub({
    'actions/workflows/verify.yml/runs': { workflow_runs: [verify({ id: 52, conclusion: 'failure' })] },
    'actions/runs/52/attempts/1/jobs': failedJobs,
    'check-runs/7/annotations': [{ message: 'The runner has received a shutdown signal.' }],
    'actions/jobs/7/logs': '',
  });
  await requireGreenMain({ run: glitch.run, sha: S, ...quiet });
  const lines = [];
  const unread = fakeGitHub({
    'actions/workflows/verify.yml/runs': { workflow_runs: [verify({ id: 52, conclusion: 'failure' })] },
    'actions/runs/52/attempts/1/jobs': failedJobs,
    'check-runs/7/annotations': [],
  });
  const run = (command, args) => {
    if (args[1].endsWith('/jobs/7/logs')) throw Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)' });
    return unread.run(command, args);
  };
  await requireGreenMain({ run, sha: S, ...quiet, log: (line) => lines.push(line) });
  assert.match(lines[0], /^::warning::Why The release commit's own check .* failed could not be read \(test › Run Jest \(its log could not be read: gh: Not Found \(HTTP 404\)\)\); the main check gate reads it again\.$/);
});

test('the release run refuses a commit no full check proved: none, a red one, one older than a day before other merges', async () => {
  const now = () => Date.parse(at(0));
  const full = (fields) => ({ id: 70, path: '.github/workflows/verify-full.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: OLD, status: 'completed', conclusion: 'success',
    created_at: at(-60), updated_at: at(0), run_attempt: 1, html_url: 'https://github.com/run/70', ...fields });
  const proof = (runs, jobs = [{ id: 7, name: 'verification', conclusion: 'success', steps: [{}] }]) => fakeGitHub({
    'actions/workflows/verify-full.yml/runs': runs, 'actions/runs/70/attempts/1/jobs': { jobs }, [`compare/${OLD}...${S}`]: { status: 'ahead', total: 1, messages: ['Fix the flow list (#12)'] },
    'check-runs/7/annotations': [], 'actions/jobs/7/logs': 'not ok 4 - installs the packed packages',
  });
  const lines = [];
  const pages = [];
  const ask = (github, options = {}) => requireFullCheck({ run: github.run, sha: S, wait: async () => {}, now, log: (line) => lines.push(line), summary: (text) => pages.push(text), ...options });
  await ask(proof([full()]));
  assert.match(lines.pop(), /^The release commit aaaaaaaa is proven by the full check at bbbbbbbb \(https:\/\/github\.com\/run\/70\)/);
  await assert.rejects(ask(proof([])), /No full check in the last day proved the release commit aaaaaaaa.* Nothing was built or published\. The release supervisor goes on once a full check on main has passed/);
  await assert.rejects(ask(proof([full({ created_at: at(-25 * 60) })])), /No full check in the last day/, 'the commit has merges that check never saw');
  const broken = proof([full({ conclusion: 'failure' })], [{ id: 7, name: 'MCP artifact smoke (windows-latest, Node 24.22.1)', conclusion: 'failure', runner_name: 'r', steps: [{ name: 'Qualify', conclusion: 'failure' }] }]);
  await assert.rejects(ask(broken), /The full check at bbbbbbbb failed for a real reason: MCP artifact smoke \(windows-latest, Node 24\.22\.1\) › Qualify: not ok 4/);
  assert.deepEqual([lines, pages], [[], []]);

  await ask(broken, { unproven: true });
  assert.match(lines[0], /^::warning title=Released without a full check::A person started this release with --unproven\. The full check at bbbbbbbb failed/);
  assert.match(pages[0], /^### Released without a full check\n\nA person started/, 'the run\'s page shows it');
});

test('the release run claims its version and refuses a red main before it builds, and the supervisor ignores a run that stepped aside (#1823)', () => {
  const { jobs } = YAML.parse(readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8'));
  assert.equal(jobs.claim.name, CLAIM_JOB);
  assert.ok(jobs.claim.steps.some((step) => step.run === 'node scripts/release-preflight.mjs claim'));
  assert.equal(jobs.claim.permissions.actions, 'write', 'it cancels its own run');
  assert.equal(jobs.preflight.needs, 'claim');
  assert.ok(jobs.preflight.steps.some((step) => step.run === 'node scripts/release-preflight.mjs main-green'));
  assert.equal(jobs.proof.name, PROOF_JOB, 'the supervisor knows by this name that nothing is wrong with the commit itself');
  assert.equal(jobs.proof.needs, 'claim');
  assert.deepEqual(jobs.proof.permissions, { contents: 'read', actions: 'read', checks: 'read' });
  assert.deepEqual(jobs.prepare.needs, ['preflight', 'proof']);
  assert.deepEqual(jobs['verify-main'].needs, ['preflight', 'proof']);
  const stop = jobs['verify-main'].steps.at(-1);
  assert.equal(stop.if, 'failure()', 'a red main stops prepare too, instead of hours later');
  assert.match(stop.run, /gh run cancel "\$GITHUB_RUN_ID"/);
});
