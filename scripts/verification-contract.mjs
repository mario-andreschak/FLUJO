/** Shared by CI, release publication, and the administrator acceptance recipe. */
export const FULL_JOB_IDS = Object.freeze([
  'production-build', 'release-safety', 'typecheck', 'lint', 'test',
  'test-isolated', 'workflow-contract', 'dependency-security', 'codeql',
]);

export const FULL_CHECK_NAMES = Object.freeze([
  'Production build (ubuntu-latest)', 'Production build (windows-latest)',
  'Release safety (ubuntu-latest)', 'Release safety (windows-latest)',
  'typecheck', 'lint', 'test', 'test-isolated', 'workflow-contract',
  'dependency-security', 'CodeQL (javascript-typescript)', 'CodeQL (actions)', 'verification',
]);

/**
 * The test stages that run in parts, side by side. The job with the required name joins their results
 * (scripts/test-parts-contract.mjs checks how); `job` runs the parts.
 */
export const TEST_STAGES_IN_PARTS = Object.freeze({
  test: Object.freeze({ job: 'test-part', parts: 4, stage: 'ci', results: 'jest-results.json' }),
  'test-isolated': Object.freeze({ job: 'test-isolated-part', parts: 3, stage: 'isolated', results: 'jest-results-isolated.json' }),
});

/**
 * Real jobs the `verification` gate needs besides the required checks above. No
 * ruleset names them; the gate does, so a green gate still means they passed.
 */
/**
 * The steps that only move the results of a part to the job that joins them. They run nothing of FLUJO, so when one
 * fails GitHub's storage did, and the same step can pass when it runs again (scripts/release-failure.mjs).
 */
export const RESULT_MOVES = Object.freeze({ keep: 'Upload the Jest results and the plan of this part', collect: 'Collect the results of every part' });
export const GATED_JOB_IDS = Object.freeze(['container-smoke', ...Object.values(TEST_STAGES_IN_PARTS).map(({ job }) => job)]);

/** Every fixed prerequisite, and any further job the gate lists, must succeed. */
export function assertFullDependencyResults(needs) {
  if (!needs || typeof needs !== 'object' || Array.isArray(needs)) throw new Error('Missing verification dependencies.');
  for (const id of new Set([...FULL_JOB_IDS, ...GATED_JOB_IDS, ...Object.keys(needs)])) {
    if (needs[id]?.result !== 'success') {
      throw new Error(`Required verification job ${id} concluded ${needs[id]?.result ?? 'missing'}.`);
    }
  }
}

// Twelve expected checks shared by the ruleset template and release verification.
// Effective repository settings require separate administrator verification.
export const REQUIRED_JOB_IDS = FULL_JOB_IDS;
export const REQUIRED_CHECK_NAMES = Object.freeze(FULL_CHECK_NAMES.filter(name => name !== 'Production build (windows-latest)'));
export const assertDependencyResults = assertFullDependencyResults;

/** A green aggregate workflow can still contain skipped or removed jobs. */
export function assertVerificationJobs(jobs) {
  if (!Array.isArray(jobs)) throw new Error('Invalid verification jobs response.');
  for (const name of REQUIRED_CHECK_NAMES) {
    const matches = jobs.filter((job) => job.name === name);
    if (matches.length !== 1 || matches[0].status !== 'completed' || matches[0].conclusion !== 'success') {
      throw new Error(`Required verification check ${name} is missing, duplicated, unfinished, or unsuccessful; publication refused.`);
    }
  }
}

export function assertVerificationAttempt(run, { revision, workflowId, runId }) {
  if (run?.id !== runId || run.workflow_id !== workflowId || run.head_sha !== revision
      || run.head_branch !== 'main' || run.event !== 'push' || run.status !== 'completed'
      || run.conclusion !== 'success' || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1
      || run.path !== '.github/workflows/verify.yml') {
    throw new Error('Verification attempt does not identify successful exact-commit main verification.');
  }
}
