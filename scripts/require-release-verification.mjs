import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { readGitHub, watchRunToSuccess } from './github-run-watch.mjs';
import { assertVerificationAttempt, assertVerificationJobs } from './verification-contract.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const WORKFLOW_PATH = '.github/workflows/verify.yml';

export function validateVerificationWorkflow(workflow) {
  // Administrative pause stops future triggers; it does not invalidate the
  // exact release run, whose current attempt and required jobs are checked below.
  if (workflow?.path !== WORKFLOW_PATH || !Number.isSafeInteger(workflow.id) || workflow.id <= 0
      || !['active', 'disabled_manually'].includes(workflow.state)) {
    throw new Error('The authoritative verification workflow could not be identified.');
  }
  return workflow.id;
}

export function validatePublicationContext({ repository, revision, checkout, ref, publication, version, expectedRevision, expectedVersion }) {
  if (repository?.toLowerCase() !== REPOSITORY.toLowerCase()) throw new Error('Publication is restricted to the official FLUJO repository.');
  if (!/^[a-f0-9]{40}$/.test(revision || '') || checkout !== revision) throw new Error('Publication checkout must match the exact GitHub commit.');
  if ((expectedRevision || expectedVersion) && (expectedRevision !== revision || expectedVersion !== version)) {
    throw new Error('Publication moved away from the requested npm release revision or version.');
  }
  if (publication === 'npm' && ref === 'refs/heads/main') return;
  // The image and installer follow the npm release on its tag, so merges into main after it cannot move them (#1600).
  if (['image', 'installer'].includes(publication) && /^\d+\.\d+\.\d+$/.test(version || '') && ref === `refs/tags/v${version}`) return;
  throw new Error('Publication ref is not the expected main branch or matching release tag.');
}

export function selectVerificationRun(runs, revision, workflowId) {
  if (!Array.isArray(runs)) throw new Error('Invalid verification run response.');
  return runs.filter((run) => run.headSha === revision && run.headBranch === 'main'
    && run.event === 'push' && run.workflowDatabaseId === workflowId
    && Number.isSafeInteger(run.databaseId) && run.databaseId > 0)
    .sort((left, right) => right.databaseId - left.databaseId)[0];
}

export async function requireSuccessfulVerification({ revision, workflowId, listRuns, watchRun, readRunEvidence, wait = setTimeout, attempts = 12 }) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const run = selectVerificationRun(await listRuns(), revision, workflowId);
    if (run?.status === 'completed') {
      if (run.conclusion !== 'success') throw new Error(`Exact-commit verification ${run.databaseId} concluded ${run.conclusion}; publication refused.`);
      if (typeof readRunEvidence !== 'function') throw new Error('Current-attempt verification job evidence is required; publication refused.');
      const evidence = await readRunEvidence(run.databaseId);
      assertVerificationAttempt(evidence?.run, { revision, workflowId, runId: run.databaseId });
      assertVerificationJobs(evidence.jobs);
      const latest = selectVerificationRun(await listRuns(), revision, workflowId);
      if (latest?.databaseId !== run.databaseId || latest.status !== 'completed' || latest.conclusion !== 'success') {
        throw new Error('Verification changed while reading job evidence; publication refused.');
      }
      return run.databaseId;
    }
    if (run && ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status)) {
      await watchRun(run.databaseId);
      // Re-read the API after watch: never trust an old success, a mocked title,
      // an unrelated check name, or a newer failed run for this same revision.
    } else if (run) {
      throw new Error(`Unsupported verification status ${run.status}.`);
    } else if (attempt + 1 < attempts) {
      await wait(5000);
    }
  }
  throw new Error('No successful exact-commit verification appeared within the publication gate budget.');
}

export const watchVerificationRun = ({ run, runId, deadline, wait, now }) => watchRunToSuccess({
  run, repository: REPOSITORY, runId, label: `Exact-commit verification ${runId}`, deadline,
  late: 'Verification wait exceeded two hours.', wait, now,
});

async function main() {
  const publication = process.argv[2];
  const revision = process.env.GITHUB_SHA;
  const exec = (command, args, options = {}) => {
    const output = execFileSync(command, args, {
      encoding: 'utf8', windowsHide: true, timeout: 30_000, ...options,
    });
    return typeof output === 'string' ? output.trim() : '';
  };
  validatePublicationContext({
    repository: process.env.GITHUB_REPOSITORY, revision,
    checkout: exec('git', ['rev-parse', 'HEAD']), ref: process.env.GITHUB_REF,
    publication, version: JSON.parse(readFileSync('package.json', 'utf8')).version,
    expectedRevision: process.env.RELEASE_SHA, expectedVersion: process.env.RELEASE_VERSION,
  });
  const read = (args, what) => readGitHub(() => JSON.parse(exec('gh', args)), { what });
  const workflow = await read(['api', `repos/${REPOSITORY}/actions/workflows/verify.yml`], 'reading the verification workflow');
  validateVerificationWorkflow(workflow);
  const deadline = Date.now() + 120 * 60 * 1000;
  const runId = await requireSuccessfulVerification({
    revision, workflowId: workflow.id,
    listRuns: () => read(['run', 'list', '--repo', REPOSITORY,
      '--workflow', String(workflow.id), '--commit', revision, '--branch', 'main', '--event', 'push', '--limit', '10',
      '--json', 'databaseId,workflowDatabaseId,headSha,headBranch,event,status,conclusion'], 'listing verification runs'),
    readRunEvidence: async (id) => {
      const endpoint = `repos/${REPOSITORY}/actions/runs/${id}`;
      const run = await read(['api', endpoint], `reading verification run ${id}`);
      assertVerificationAttempt(run, { revision, workflowId: workflow.id, runId: id });
      // Read this attempt explicitly. A previous successful attempt cannot
      // supply jobs omitted or skipped by the current attempt.
      const pages = await read(['api', `${endpoint}/attempts/${run.run_attempt}/jobs?per_page=100`, '--paginate', '--slurp'], `reading verification run ${id} jobs`);
      if (!Array.isArray(pages) || pages.some((page) => !Array.isArray(page.jobs))) throw new Error('Invalid paginated job evidence.');
      const current = await read(['api', endpoint], `reading verification run ${id}`);
      assertVerificationAttempt(current, { revision, workflowId: workflow.id, runId: id });
      if (current.run_attempt !== run.run_attempt) throw new Error('Verification was rerun while reading job evidence.');
      return { run, jobs: pages.flatMap((page) => page.jobs) };
    },
    watchRun: (id) => watchVerificationRun({ run: exec, runId: id, deadline }),
  });
  console.log(`Verified ${revision}: https://github.com/${REPOSITORY}/actions/runs/${runId}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(`Publication refused: ${error.message}`); process.exitCode = 1; });
}
