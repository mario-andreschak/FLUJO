import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { MainIsRedError, requireSuccessfulVerification, selectVerificationRun, validatePublicationContext, validateVerificationWorkflow, wasReplacedByNewerMerge, watchUntilDoneOrRed, watchVerificationRun } from './require-release-verification.mjs';
import { REQUIRED_CHECK_NAMES } from './verification-contract.mjs';
import { assertMainCheckConcurrency } from './required-check-workflow.mjs';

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

// A flaky check on the release commit is rerun before the release gives up (#1659).
function flakyMain(script) {
  const calls = { reruns: [], reports: [], watches: 0 };
  const steps = [...script];
  let current = steps.shift();
  return {
    calls,
    listRuns: () => [{ ...valid, ...current }],
    watchRun: async (id) => {
      calls.watches++;
      assert.equal(id, valid.databaseId);
      current = steps.shift();
      if (current.conclusion !== 'success') throw new Error(`Exact-commit verification ${id} concluded ${current.conclusion}: https://github.com/mario-andreschak/FLUJO/actions/runs/${id}`);
    },
    rerun: async (id) => { calls.reruns.push(id); current = steps.shift(); },
    report: (line) => calls.reports.push(line),
    readFailedJobs: async () => ['test-isolated'],
    readRunEvidence: evidence,
  };
}
const running = (attempt) => ({ status: 'in_progress', conclusion: null, attempt });
const failed = (attempt, conclusion = 'failure') => ({ status: 'completed', conclusion, attempt });
const passed = (attempt) => ({ status: 'completed', conclusion: 'success', attempt });

test('a failed exact-commit check is rerun (failed jobs only) and the release goes on when attempt 2 passes', async () => {
  const gh = flakyMain([failed(1), running(2), passed(2)]);
  assert.equal(await requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh }), valid.databaseId);
  assert.deepEqual(gh.calls.reruns, [valid.databaseId]);
  assert.match(gh.calls.reports.join('\n'), /concluded failure on attempt 1 \(failed jobs: test-isolated\); rerunning failed jobs of run 100 \(attempt 2 of 3\)/);
});

test('main\'s check asks GitHub for a machine again without using up its reruns, and still stops when it really fails', async () => {
  const lacked = [1, 2, 4];
  const options = { maxAttempts: 2, readFailure: async (id, attempt) => ({ glitch: true, noMachine: lacked.includes(attempt), summary: 'x' }),
    triesWithoutMachine: async (id, attempts) => lacked.filter((attempt) => attempt <= attempts).length };
  const gh = flakyMain([failed(1), failed(2), failed(3), failed(4), passed(5)]);
  assert.equal(await requireSuccessfulVerification({ revision, workflowId, ...gh, ...options }), valid.databaseId);
  assert.equal(gh.calls.reruns.length, 4);
  assert.match(gh.calls.reports[0], /GitHub had no machine free for exact-commit verification 100 on attempt 1, so no FLUJO code failed; asking again/);
  const red = flakyMain([failed(1), failed(2), failed(3), failed(4), failed(5), passed(6)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, ...red, ...options }), /failed on all 2 attempts/);
  assert.equal(red.calls.reruns.length, 4);
});

test('a check that failed for a real reason is never rerun, and the refusal names what is red (#1823)', async () => {
  const gh = flakyMain([failed(1), running(2), passed(2)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 2, ...gh,
    readFailure: async () => ({ glitch: false, summary: 'test › Run Jest: FAIL __tests__/flow.test.ts' }) }),
  (error) => error instanceof MainIsRedError && /^Exact-commit verification 100 failed for a real reason, so it is not rerun: test › Run Jest: FAIL __tests__\/flow\.test\.ts; publication refused\.$/.test(error.message));
  assert.deepEqual(gh.calls.reruns, []);
});

test('a check whose log could not be read is not rerun on a guess, and not called a real failure either', async () => {
  const gh = flakyMain([failed(1), running(2), passed(2)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 2, ...gh, readFailure: async () => ({ glitch: false, undecided: true, summary: 'test (its log could not be read: HTTP 502)', jobs: [] }) }),
    (error) => !(error instanceof MainIsRedError) && /^Exact-commit verification 100 concluded failure, and why it failed could not be read, so it was not rerun on a guess \(test \(its log could not be read: HTTP 502\)\); publication refused\.$/.test(error.message));
  assert.deepEqual(gh.calls.reruns, []);
  const states = [{ status: 'in_progress' }, { status: 'completed' }];
  await watchUntilDoneOrRed({ runId: 100, deadline: Infinity, wait: async () => {}, readRun: async () => states.shift(), readJobs: async () => [{ id: 1, conclusion: 'failure' }],
    readFailure: async () => ({ glitch: false, undecided: true, jobs: [{ name: 'test', glitch: false, telling: [] }] }) });
  assert.equal(states.length, 0, 'the watch goes on to the end of the run, where the gate reads the log again');
});

test('a refusal while watching ends the gate at once, even when it may rerun (#1823)', async () => {
  const gh = flakyMain([running(1), passed(1)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 2, ...gh,
    watchRun: async () => { throw new MainIsRedError(100, 'test › Run Jest: not ok 4'); } }), MainIsRedError);
  assert.deepEqual(gh.calls.reruns, []);
});

test('the watch refuses as soon as one job failed for a real reason, and waits out a job that failed on a glitch (#1823)', async () => {
  const states = [{ status: 'in_progress', run_attempt: 1 }, { status: 'in_progress', run_attempt: 1 }, { status: 'in_progress', run_attempt: 1 }];
  const jobs = [[{ id: 1, conclusion: null }], [{ id: 1, conclusion: 'failure' }], [{ id: 1, conclusion: 'failure' }, { id: 2, conclusion: 'failure' }]];
  const judged = [];
  const watch = watchUntilDoneOrRed({ runId: 100, deadline: Infinity, wait: async () => {}, readRun: async () => states.shift(), readJobs: async () => jobs.shift(),
    readFailure: async (attempt, list) => {
      judged.push(list.map((job) => job.id));
      return list.length === 1 ? { glitch: true, jobs: [] } : { glitch: false, jobs: [{ name: 'test', step: 'Run Jest', glitch: false, telling: ['FAIL a.test.ts'] }] };
    } });
  await assert.rejects(watch, /verification 100 failed for a real reason, so it is not rerun: test › Run Jest: FAIL a\.test\.ts/);
  assert.deepEqual(judged, [[1], [1, 2]], 'each new set of failed jobs is read once');
  await watchUntilDoneOrRed({ runId: 100, deadline: Infinity, readRun: async () => ({ status: 'completed', conclusion: 'failure' }), readJobs: async () => assert.fail('not read'), readFailure: async () => assert.fail('not read') });
  await assert.rejects(watchUntilDoneOrRed({ runId: 100, deadline: 0, now: () => 1, readRun: async () => assert.fail('not read') }), /^Error: Verification wait exceeded two hours\.$/);
});

test('a check that is still running when the gate starts and then fails is rerun, and attempt 2 passing lets the release go on', async () => {
  const gh = flakyMain([running(1), failed(1), running(2), passed(2)]);
  assert.equal(await requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh }), valid.databaseId);
  assert.deepEqual(gh.calls.reruns, [valid.databaseId]);
  assert.equal(gh.calls.watches, 2);
});

test('a check that fails all three attempts refuses and names the attempts', async () => {
  const gh = flakyMain([running(1), failed(1), running(2), failed(2), running(3), failed(3)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh }),
    /^Error: Exact-commit verification 100 failed on all 3 attempts \(jobs: test-isolated\); publication refused\.$/);
  assert.deepEqual(gh.calls.reruns, [valid.databaseId, valid.databaseId]);
});

test('a stale listing of the failed attempt after a rerun does not rerun it twice', async () => {
  const listings = [failed(1), failed(1), failed(1), running(2), passed(2)];
  const reruns = []; let waits = 0;
  const id = await requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, readRunEvidence: evidence,
    listRuns: () => [{ ...valid, ...(listings.length > 1 ? listings.shift() : listings[0]) }],
    watchRun: async () => {}, rerun: async (runId) => { reruns.push(runId); }, report: () => {},
    wait: async () => { waits++; },
  });
  assert.equal(id, valid.databaseId);
  assert.deepEqual(reruns, [valid.databaseId]);
  assert.equal(waits, 2);
});

test('a push run that appears after five minutes is still found', async () => {
  let time = 0;
  const id = await requireSuccessfulVerification({ revision, workflowId, readRunEvidence: evidence,
    now: () => time, wait: async (ms) => { time += ms; }, searchDeadline: 120 * 60_000,
    listRuns: () => (time >= 5 * 60_000 ? [valid] : []), watchRun: () => {},
  });
  assert.equal(id, valid.databaseId);
});

test('without RELEASE_VERIFICATION_RERUNS nothing is rerun', async () => {
  const gh = flakyMain([running(1), failed(1)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, ...gh }), /Exact-commit verification 100 concluded failure/);
  assert.deepEqual(gh.calls.reruns, []);
});

test('a check someone cancelled is never rerun', async () => {
  const gh = flakyMain([failed(1, 'cancelled')]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh }),
    /concluded cancelled and a cancelled check is never rerun automatically/);
  assert.deepEqual(gh.calls.reruns, []);
});

// #1679: ordinary main pushes share one group, so a newer merge replaces the check that waits there.
// The supervisor can start a release at such a commit (main's newer head), so the gate starts it again.
test('a waiting check that a newer merge replaced is started again, in full, without using up a flaky retry', async () => {
  const gh = flakyMain([failed(1, 'cancelled'), running(2), failed(2), running(3), failed(3), running(4), passed(4)]);
  const asked = [];
  const reruns = [];
  const id = await requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh,
    wasReplaced: async (run) => { asked.push(run.attempt); return true; },
    rerun: async (runId, options) => { reruns.push(options?.all === true); await gh.rerun(runId); },
  });
  assert.equal(id, valid.databaseId);
  assert.deepEqual(asked, [1]);
  assert.deepEqual(reruns, [true, false, false]);
  assert.match(gh.calls.reports[0], /^Exact-commit verification 100 was waiting when a newer merge to main replaced it; starting all of its jobs again\.$/);
  assert.match(gh.calls.reports[2], /attempt 3 of 3\)\.$/);
});

test('a restarted check that then fails keeps its retries, even in a resumed release run', async () => {
  const gh = flakyMain([failed(2), running(3), passed(3)]);
  const id = await requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh, firstTryNeverRan: async () => true });
  assert.equal(id, valid.databaseId);
  assert.match(gh.calls.reports[0], /attempt 2 of 3\)\.$/);
});

// Real runs: 48187347169 waited, and 48187367201 (an ordinary merge) replaced it on Dec 8.
const waitingRun = { databaseId: 48187347169 };
const replacedAt = { updated_at: '2026-12-08T23:30:43Z' };
const replacing = { databaseId: 48187367201, displayTitle: 'Smooth newcomer rough edges (#1569) (#1606)', createdAt: '2026-12-08T23:30:42Z' };
const replacedBy = (runs, { noJobs = true, run = replacedAt } = {}) => wasReplacedByNewerMerge(waitingRun, {
  firstTryNeverRan: async () => noJobs, readRun: async () => run, listMainPushRuns: async () => runs,
});

test('a waiting check counts as replaced only by an ordinary merge created by the time it was cancelled', async () => {
  assert.equal(await replacedBy([replacing]), true);
  assert.equal(await replacedBy([replacing], { noJobs: false }), false, 'a check that started jobs was stopped some other way');
  assert.equal(await replacedBy([{ ...replacing, displayTitle: 'Bump version to 3.49.6 (#1700)' }]), false, 'a version commit has its own group');
  assert.equal(await replacedBy([{ ...replacing, createdAt: '2026-12-08T23:45:00Z' }]), false, 'a merge after a cancel did not cause it');
  assert.equal(await replacedBy([{ ...replacing, databaseId: 48187000000 }]), false, 'an older run cannot replace a newer one');
  assert.equal(await replacedBy([replacing], { run: {} }), false);
});

test('a replaced check is not started again while a release hold is open', async () => {
  const gh = flakyMain([failed(1, 'cancelled')]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh, wasReplaced: async () => true,
    releaseHold: async () => ({ held: true, issue: 1700 }) }), /concluded cancelled and was not rerun: release hold #1700 is open/);
  assert.deepEqual(gh.calls.reruns, []);
});

test('a cancelled check that no newer merge replaced is never started again', async () => {
  const gh = flakyMain([failed(1, 'cancelled')]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh, wasReplaced: async () => false }),
    /concluded cancelled and a cancelled check is never rerun automatically/);
  assert.deepEqual(gh.calls.reruns, []);
});

test('a cancelled rerun is never started again, even after a newer merge', async () => {
  const gh = flakyMain([failed(2, 'cancelled')]);
  let asked = 0;
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh, wasReplaced: async () => { asked++; return true; } }),
    /concluded cancelled and a cancelled check is never rerun automatically/);
  assert.equal(asked, 0);
});

test('a gate that may not rerun refuses a replaced check without asking', async () => {
  const gh = flakyMain([failed(1, 'cancelled')]);
  let asked = 0;
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, ...gh, wasReplaced: async () => { asked++; return true; } }),
    /concluded cancelled; publication refused/);
  assert.equal(asked, 0);
});

test('an open release-hold issue stops the rerun', async () => {
  const gh = flakyMain([running(1), failed(1)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh,
    releaseHold: async () => ({ held: true, issue: 1700, reason: 'Releases are on hold by #1700' }) }),
  /concluded failure and was not rerun: Releases are on hold by #1700; publication refused/);
  assert.deepEqual(gh.calls.reruns, []);
});

test('a release hold that cannot be read stops the rerun too', async () => {
  const gh = flakyMain([failed(1)]);
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, ...gh,
    releaseHold: async () => { throw new Error('HTTP 502'); } }), /release hold could not be read \(HTTP 502\), so it was not rerun/);
  assert.deepEqual(gh.calls.reruns, []);
});

test('a paused verify workflow with no run says so plainly', async () => {
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, attempts: 2, wait: async () => {}, workflowPaused: true,
    listRuns: () => [], watchRun: () => {} }), /verify workflow is disabled in GitHub Actions/);
});

test('a run list that still says running after the watch saw the failure is read again, and the check is still rerun', async () => {
  const listings = [running(1), running(1), running(1), failed(1), failed(1), running(2), passed(2)];
  const reruns = []; let waits = 0; let watches = 0;
  const id = await requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, readRunEvidence: evidence,
    listRuns: () => [{ ...valid, ...(listings.length > 1 ? listings.shift() : listings[0]) }],
    watchRun: async () => { watches++; if (watches <= 2) throw new Error('Exact-commit verification 100 concluded failure: https://github.com/x'); },
    rerun: async (runId) => { reruns.push(runId); }, report: () => {}, wait: async () => { waits++; },
  });
  assert.equal(id, valid.databaseId);
  assert.deepEqual(reruns, [valid.databaseId]);
  assert.ok(waits >= 1, 'the gate pauses before it watches the same attempt again');
});

test('a watch that ends while the run list still says running pauses instead of calling GitHub in a tight loop', async () => {
  let time = 0; let lists = 0; let waits = 0;
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, rerun: async () => {}, report: () => {},
    now: () => time, wait: async (ms) => { waits++; time += ms; }, searchDeadline: 10 * 60_000,
    listRuns: () => { lists++; return [{ ...valid, ...running(1) }]; }, watchRun: async () => {},
  }), /Exact-commit verification 100 was still in_progress when the publication gate ran out of time; publication refused/);
  assert.ok(lists <= 25 && waits >= lists - 2, `${lists} list calls with ${waits} pauses`);
});

test('a check that failed just as the gate ran out of time is reported as that failure', async () => {
  let time = 0;
  await assert.rejects(requireSuccessfulVerification({ revision, workflowId, maxAttempts: 3, rerun: async () => {}, report: () => {},
    now: () => time, wait: async (ms) => { time += ms; }, searchDeadline: 60_000,
    listRuns: () => [{ ...valid, ...(time >= 60_000 ? failed(1) : running(1)) }],
    watchRun: async () => { time = 60_000; throw new Error('Exact-commit verification 100 concluded failure: https://github.com/x'); },
  }), /Exact-commit verification 100 concluded failure/);
});

test('reruns depend on verify giving version commits and reruns their own group, so a newer merge cannot cancel them', () => {
  const verify = YAML.parse(readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => assertMainCheckConcurrency(verify));
});

test('only the npm verify-main gate may rerun main checks, and its job limit fits the wait', () => {
  const workflow = YAML.parse(readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8'));
  const verifyMain = workflow.jobs['verify-main'];
  // actions: write reruns the check; issues: read reads the release-hold stop switch.
  // checks: read reads the failed jobs' notes, to tell a passing glitch from a real failure (#1823).
  assert.deepEqual(verifyMain.permissions, { contents: 'read', actions: 'write', issues: 'read', checks: 'read' });
  const gate = verifyMain.steps.find((step) => step.run === 'node scripts/require-release-verification.mjs npm');
  assert.equal(gate.env.RELEASE_VERIFICATION_RERUNS, '1', 'one rerun, only for a passing glitch (#1823)');
  const waitMinutes = Number(gate.env.RELEASE_VERIFICATION_WAIT_MINUTES);
  assert.ok(waitMinutes >= 2 * 60, 'the wait must fit two check runs of about an hour each');
  assert.ok(verifyMain['timeout-minutes'] >= waitMinutes + 10 && verifyMain['timeout-minutes'] <= 360,
    'the job limit must cover the wait plus setup, within GitHub\'s six-hour job limit');
  for (const file of fs.readdirSync(new URL('../.github/workflows/', import.meta.url))) {
    const parsed = YAML.parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'));
    for (const [id, job] of Object.entries(parsed.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (`${file}/${id}` === 'publish-npm.yml/verify-main') continue;
        assert.equal(step.env?.RELEASE_VERIFICATION_RERUNS, undefined, `${file}/${id} must not rerun main checks`);
      }
    }
  }
});
