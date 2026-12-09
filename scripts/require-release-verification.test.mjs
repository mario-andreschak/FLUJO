import assert from 'node:assert/strict';
import test from 'node:test';
import { requireSuccessfulVerification, selectVerificationRun, validatePublicationContext, validateVerificationWorkflow, watchVerificationRun } from './require-release-verification.mjs';
import { REQUIRED_CHECK_NAMES } from './verification-contract.mjs';

const revision = 'a'.repeat(40);
const workflowId = 42;
const valid = { databaseId: 100, workflowDatabaseId: workflowId, headSha: revision, headBranch: 'main', event: 'push', status: 'completed', conclusion: 'success' };
const evidence = () => ({
  run: { id: valid.databaseId, workflow_id: workflowId, head_sha: revision, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', run_attempt: 2, path: '.github/workflows/verify.yml' },
  jobs: REQUIRED_CHECK_NAMES.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
});
const context = { repository: 'mario-andreschak/FLUJO', revision, checkout: revision, ref: 'refs/tags/v3.45.2', publication: 'image', version: '3.45.2' };

test('manual CI pause preserves workflow identity without accepting unknown workflows', () => {
  const workflow = { id: workflowId, path: '.github/workflows/verify.yml', state: 'active' };
  assert.equal(validateVerificationWorkflow(workflow), workflowId);
  assert.equal(validateVerificationWorkflow({ ...workflow, state: 'disabled_manually' }), workflowId);
  for (const change of [{ path: '.github/workflows/other.yml' }, { id: 0 }, { id: '42' }, { state: 'deleted' }]) {
    assert.throws(() => validateVerificationWorkflow({ ...workflow, ...change }), /authoritative verification/);
  }
});

test('paused CI still refuses a green release run with a missing required job', async () => {
  validateVerificationWorkflow({ id: workflowId, path: '.github/workflows/verify.yml', state: 'disabled_manually' });
  const incomplete = evidence();
  incomplete.jobs.pop();
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId,
    listRuns: () => [valid], readRunEvidence: () => incomplete,
  }), /publication refused/);
});

test('npm publishes from exact-SHA main; the image and installer only from the matching release tag (#1600)', () => {
  validatePublicationContext(context);
  validatePublicationContext({ ...context, publication: 'npm', ref: 'refs/heads/main' });
  validatePublicationContext({ ...context, publication: 'installer' });
  for (const change of [{ repository: 'attacker/FLUJO' }, { checkout: 'b'.repeat(40) }, { ref: 'refs/heads/feature' }, { publication: 'installer', ref: 'refs/tags/v3.45.1' },
    { ref: 'refs/tags/v3.45.1' }, { ref: 'refs/heads/main' }, { publication: 'npm' }, { revision: 'main' }]) {
    assert.throws(() => validatePublicationContext({ ...context, ...change }));
  }
});

test('a release-dispatched image must match both the npm revision and package version', () => {
  validatePublicationContext({ ...context, expectedRevision: revision, expectedVersion: context.version });
  for (const change of [
    { expectedRevision: 'b'.repeat(40), expectedVersion: context.version },
    { expectedRevision: revision, expectedVersion: '3.45.3' },
    { expectedRevision: revision },
    { expectedVersion: context.version },
  ]) assert.throws(() => validatePublicationContext({ ...context, ...change }), /requested npm release/);
});

test('npm verification refuses tags and non-main branches', () => {
  for (const ref of ['refs/tags/v3.45.2', 'refs/heads/hackathon']) {
    assert.throws(() => validatePublicationContext({ ...context, publication: 'npm', ref }));
  }
});

test('ignores workflow name collisions, other SHAs, PRs and branches', () => {
  const impostors = [{ workflowDatabaseId: 99 }, { headSha: 'b'.repeat(40) }, { event: 'pull_request' }, { headBranch: 'feature' }]
    .map((change, index) => ({ ...valid, databaseId: 200 + index, ...change }));
  assert.equal(selectVerificationRun([...impostors, valid], revision, workflowId), valid);
});

test('a newer failed verification cannot fall back to an older green run', async () => {
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId,
    listRuns: () => [valid, { ...valid, databaseId: 101, conclusion: 'failure' }],
    watchRun: () => { throw new Error('should not watch completed failure'); },
  }), /publication refused/);
});

test('waits for the exact workflow then independently rechecks its result', async () => {
  let watched = false;
  const id = await requireSuccessfulVerification({ revision, workflowId,
    readRunEvidence: evidence,
    listRuns: () => [{ ...valid, status: watched ? 'completed' : 'in_progress', conclusion: watched ? 'success' : null }],
    watchRun: (run) => { assert.equal(run, valid.databaseId); watched = true; },
  });
  assert.equal(id, valid.databaseId);
});

test('missing verification fails after bounded discovery without dispatching anything', async () => {
  let reads = 0; let waits = 0;
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, attempts: 3,
    listRuns: () => { reads++; return []; }, wait: () => { waits++; },
    watchRun: () => { throw new Error('cannot watch nonexistent run'); },
  }), /budget/);
  assert.equal(reads, 3); assert.equal(waits, 2);
});

test('a successful watch cannot authorize stale or failed API evidence', async () => {
  let watched = false;
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId,
    listRuns: () => [{ ...valid, status: watched ? 'completed' : 'in_progress', conclusion: watched ? 'failure' : null }],
    watchRun: () => { watched = true; },
  }), /publication refused/);
});

test('green aggregate status cannot authorize missing job evidence', async () => {
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId,
    listRuns: () => [valid], watchRun: () => {},
  }), /job evidence is required/);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId,
    listRuns: () => [valid], watchRun: () => {},
    readRunEvidence: () => ({ ...evidence(), jobs: [] }),
  }), /publication refused/);
});

test('a newer failed run appearing during evidence retrieval invalidates a green run', async () => {
  let read = false;
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId,
    listRuns: () => read ? [{ ...valid, databaseId: 101, conclusion: 'failure' }, valid] : [valid],
    watchRun: () => {}, readRunEvidence: () => { read = true; return evidence(); },
  }), /changed while reading/);
});

test('a successful run needs current-attempt evidence from the exact revision', async () => {
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId,
    listRuns: () => [valid], watchRun: () => {},
    readRunEvidence: () => ({ ...evidence(), run: { ...evidence().run, head_sha: 'b'.repeat(40) } }),
  }), /exact-commit/);
});

function mainChecks({ watches, states }) {
  const calls = [];
  const run = (command, args) => {
    calls.push(args);
    if (args[0] === 'run' && args[1] === 'watch') {
      const failure = watches.shift();
      if (failure) throw failure();
      return '';
    }
    assert.equal(args[1], `repos/mario-andreschak/FLUJO/actions/runs/${valid.databaseId}`);
    return JSON.stringify(states.shift());
  };
  return { run, watched: () => calls.filter((args) => args[1] === 'watch').length };
}
const brokenWatch = (stderr) => () => Object.assign(new Error(`Command failed: gh run watch ${valid.databaseId}`), { stderr });
const instant = () => {
  let time = 0;
  return { now: () => time, wait: async (ms) => { time += ms; } };
};

test('a GitHub 502 while watching healthy main checks keeps watching, and the release continues (#1624)', async () => {
  const gh = mainChecks({ watches: [brokenWatch('failed to get jobs: HTTP 502: Server Error')], states: [{ status: 'in_progress', conclusion: null }] });
  let finished = false;
  const id = await requireSuccessfulVerification({ revision, workflowId, readRunEvidence: evidence,
    listRuns: () => [{ ...valid, status: finished ? 'completed' : 'in_progress', conclusion: finished ? 'success' : null }],
    watchRun: async (runId) => { await watchVerificationRun({ run: gh.run, runId, deadline: 60 * 60_000, ...instant() }); finished = true; },
  });
  assert.equal(id, valid.databaseId);
  assert.equal(gh.watched(), 2);
});

test('main checks that really failed still refuse the release', async () => {
  const gh = mainChecks({ watches: [brokenWatch('X main failed')], states: [{ status: 'completed', conclusion: 'failure' }] });
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, readRunEvidence: evidence,
    listRuns: () => [{ ...valid, status: 'in_progress', conclusion: null }],
    watchRun: (runId) => watchVerificationRun({ run: gh.run, runId, deadline: 60 * 60_000, ...instant() }),
  }), /Exact-commit verification 100 concluded failure/);
});

test('main checks still running at the two-hour deadline refuse with the old message', async () => {
  const gh = mainChecks({ watches: [], states: [] });
  await assert.rejects(watchVerificationRun({ run: gh.run, runId: valid.databaseId, deadline: 0, ...instant() }), /^Error: Verification wait exceeded two hours\.$/);
  assert.equal(gh.watched(), 0);
});
