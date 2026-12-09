import { GATED_JOB_IDS, REQUIRED_JOB_IDS, REQUIRED_CHECK_NAMES } from './verification-contract.mjs';
import { assertScannerWorkflowContract } from './scanner-workflow-contract.mjs';
import { evaluateWorkflowValue } from './github-expression.mjs';

/** Critical local and hosted regressions are retained alongside genuine merge checks. */
export const CRITICAL_TEST_FILES = Object.freeze([
  '__tests__/settings/backupRestoreRoutes.test.ts',
  '__tests__/settings/backupStrictStorage.test.ts',
  '__tests__/workspace/workspaceListRoute.test.ts',
  '__tests__/workspace/workspaceCreateMcpRecords.test.ts',
  '__tests__/workspace/workspaceRouteWrapper.test.ts',
  '__tests__/flow/conversationLogReadAdmission.test.ts',
  '__tests__/flow/conversationSnapshotAdmission.test.ts',
  '__tests__/flow/modelTurnArchiveWriteBudget.test.ts',
  '__tests__/mcp/toolDiscoveryPagination.test.ts',
  '__tests__/mcp/storedTransportAdmission.test.ts',
  '__tests__/mcp/tasksGenerationsProtocol.test.ts',
  '__tests__/mcp/clientTasksLifecycle.test.ts',
  '__tests__/mcp/tasksExtensionSession.test.ts',
  '__tests__/mcp/serverTasks.test.ts',
  '__tests__/mcp/flowsTasksServer.test.ts',
  '__tests__/mcp/flowsTasksRouteClassification.test.ts',
  '__tests__/mcp/protectedPackageRunner.test.ts',
  '__tests__/model/openaiCompatibleProvider.test.ts',
  '__tests__/ollama/ollamaClient.test.ts',
  '__tests__/ollama/pullRoute.test.ts',
  '__tests__/packages/workspaceMcpPreparationMarker.test.ts',
  '__tests__/security/ownerAccess.test.ts',
  '__tests__/security/isolatedMcp.test.ts',
  '__tests__/mcp/isolatedMcpTransport.test.ts',
  '__tests__/mcp/securityReviewSource.test.ts',
  '__tests__/mcp/securityReviewReport.test.ts',
  '__tests__/mcp/securityReviewRoute.test.ts',
  '__tests__/mcp/securityReviewLifecycle.test.ts',
  '__tests__/mcp/securityReviewRunner.test.ts',
  '__tests__/mcp/modelRiskEvidence.test.ts',
  '__tests__/mcp/modelRiskAssessment.test.ts',
  '__tests__/mcp/modelRiskAssessmentRoute.test.ts',
  '__tests__/model/readOnlyAssessmentAdapter.test.ts',
  '__tests__/mcp/discoverySearch.test.ts',
  '__tests__/mcp/registryDiscovery.test.ts',
  '__tests__/mcp/assistedPreferences.test.ts',
  '__tests__/mcp/assistedRanking.test.ts',
  '__tests__/mcp/assistedInstall.test.ts',
  '__tests__/mcp/assistantRoute.test.ts',
  '__tests__/mcp/registryInstall.test.ts',
  '__tests__/mcp/registryIconsRoute.test.ts',
  '__tests__/mcp/registryDiscoveryClient.test.ts',
  '__tests__/mcp/registryDiscoveryRoute.test.ts',
  '__tests__/mcp/registryWorkspaceIsolation.test.ts',
  '__tests__/mcp/quality/orchestrator.test.ts',
  '__tests__/mcp/installBestAssistedTool.test.ts',
  '__tests__/mcp/assistedDiscoveryBody.test.ts',
]);
export const CRITICAL_TEST_COMMAND = 'node scripts/run-local-jest.cjs --ci --selectProjects node --runInBand --runTestsByPath ' + CRITICAL_TEST_FILES.join(' ');
export const CRITICAL_FRONTEND_TEST_FILES = Object.freeze([
  '__tests__/frontend/components/DayViewMiniMonth.test.tsx',
  '__tests__/frontend/components/ChatHistory.test.tsx',
  '__tests__/frontend/components/PersonaGoalCard.test.tsx',
  '__tests__/frontend/components/PersonaGoalValidation.test.tsx',
  '__tests__/frontend/components/BackupSettings.test.tsx',
  '__tests__/frontend/components/ModelConnectionWizard.test.tsx',
  '__tests__/frontend/components/McpConnectionWizard.test.tsx',
  '__tests__/frontend/components/McpAiConnectionPanel.test.tsx',
  '__tests__/frontend/components/McpServerManagerWizardOwnership.test.tsx',
  '__tests__/frontend/components/oauthPopup.test.ts',
  '__tests__/frontend/components/CardPickerGrid.test.tsx',
  '__tests__/frontend/components/PersonaCreationWizard.test.tsx',
  '__tests__/frontend/components/RoleVersionCardLocalization.test.tsx',
  '__tests__/frontend/components/McpSecurityReviewPanel.test.tsx',
  '__tests__/frontend/components/McpModelRiskAssessmentPanel.test.tsx',
  '__tests__/frontend/components/ServerModalDiscoverySession.test.tsx',
  '__tests__/frontend/components/MarketplaceTab.test.tsx',
]);
export const CRITICAL_FRONTEND_TEST_COMMAND = 'node scripts/run-local-jest.cjs --ci --selectProjects jsdom --runInBand --runTestsByPath ' + CRITICAL_FRONTEND_TEST_FILES.join(' ');
const push = (runId, message, { attempt = '1', sha = `sha-${runId}` } = {}) => ({
  event_name: 'push', ref: 'refs/heads/main', head_ref: '', base_ref: '', sha, run_id: runId, run_attempt: attempt, workflow: 'verify',
  event: { head_commit: { message } },
});
const pullRequest = (runId, branch, number = 7) => ({
  event_name: 'pull_request', ref: `refs/pull/${number}/merge`, head_ref: branch, base_ref: 'main', sha: `sha-${runId}`, run_id: runId, run_attempt: '1', workflow: 'verify',
  event: { pull_request: { number } },
});
// Version commits come from `npm run release` (a direct commit) and from scripts/release-github.mjs (a squash merge).
const MAIN_CHECK_CASES = {
  version: push('101', 'Bump version to 3.49.5 (#1677)'),
  localVersion: push('102', 'Bump version to 3.49.6'),
  merge: push('103', 'Fix the chat list (#1680)'),
  laterMerge: push('104', 'Fix the flow list (#1681)\n\nBump version to 9.9.9 in the docs'),
  // The release reruns a check whose waiting run a newer merge replaced (#1679): that rerun must never be replaced.
  rerun: push('103', 'Fix the chat list (#1680)', { attempt: '2' }),
  pullRequest: pullRequest('105', 'feature-a'),
  laterPullRequest: pullRequest('106', 'feature-a'),
  // A manual run on the version commit must not take the version check's group either.
  dispatch: { ...push('107', 'Bump version to 3.49.5 (#1677)', { sha: 'sha-101' }), event_name: 'workflow_dispatch', event: { inputs: {} } },
};
const BRANCH = 'branch\u0001';
// What git refuses in any ref name (`git check-ref-format`): such a name can never come from a pull request.
// A leading dash is refused only on git's command line, and a push can still create such a branch.
const couldBeBranch = (name) => name.length > 0 && !/[ ~^:?*[\\\x00-\x1f\x7f]|\.\.|@\{|\/\/|^[/.]|[/.]$|\.lock$/.test(name);
const cancels = (value) => !(value === false || value === null || value === undefined || value === '' || String(value).toLowerCase() === 'false');
const MAIN_SIDE = ['version', 'localVersion', 'merge', 'laterMerge', 'rerun', 'dispatch'];

/**
 * Main's checks queue instead of piling up (#1679), and the checks a release depends on always finish (#1659):
 * a version commit's check and a rerun never share a group, a running main check is never cancelled,
 * and every other main push shares one group, so at most one waits and a newer merge replaces only that one.
 */
export function assertMainCheckConcurrency(workflow) {
  const fix = 'Use `group: verify-${{ github.workflow }}-${{ github.head_ref || ((github.event_name != \'push\' || github.run_attempt != \'1\' || startsWith(github.event.head_commit.message, \'Bump version to \')) && format(\'main run {0}\', github.run_id)) || \'main push\' }}` with `cancel-in-progress: ${{ github.event_name == \'pull_request\' }}`.';
  const fail = (why) => { throw new Error(`Main-check concurrency: ${why}. ${fix}`); };
  for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
    if (job?.concurrency !== undefined) fail(`job ${id} sets its own concurrency; set it once for the whole workflow`);
  }
  const concurrency = workflow?.concurrency;
  if (concurrency === undefined || concurrency === null) fail('without a shared group every main push runs at once and the checks pile up');
  const settings = typeof concurrency === 'string' ? { group: concurrency } : concurrency;
  const groupOf = (github, name) => {
    const group = evaluateWorkflowValue(settings.group, { github });
    if (typeof group !== 'string' || !group.trim()) fail(`the group is empty for a ${name} run`);
    return group.toLowerCase();
  };
  const runs = Object.fromEntries(Object.entries(MAIN_CHECK_CASES).map(([name, github]) => [name, {
    group: groupOf(github, name), cancels: cancels(evaluateWorkflowValue(settings['cancel-in-progress'] ?? false, { github })),
  }]));
  for (const name of ['version', 'localVersion', 'rerun', 'dispatch']) {
    // Two attempts of one run never wait at the same time, so they may share a group.
    const shared = Object.keys(runs).filter((other) => MAIN_CHECK_CASES[other].run_id !== MAIN_CHECK_CASES[name].run_id
      && runs[other].group === runs[name].group);
    if (shared.length) fail(`a ${name} run shares its group with ${shared.join(', ')}, so a newer run can cancel or replace the check a release waits for`);
  }
  if (runs.merge.group !== runs.laterMerge.group) fail('ordinary main pushes need one shared group, or every merge starts a full check and they pile up');
  if (runs.pullRequest.group !== runs.laterPullRequest.group) fail('a pull request\'s newer push must replace its older run');
  // A pull request cancels the running check in its group, so no branch name may lead into any main-side group (#1685):
  // run numbers are public, so a branch named like one could otherwise cancel a release's check.
  const reach = (name, branch) => fail(`a pull request${branch === undefined ? '' : ` from a branch named "${branch}"`} would share the ${name} group and cancel its check; name every main-side group with a character no branch can have, such as a space`);
  const template = groupOf(pullRequest('108', BRANCH), 'pull request');
  if (template.split(BRANCH).length > 2) fail('the group uses the branch name more than once; use it once');
  const at = template.indexOf(BRANCH);
  const [prefix, suffix] = [template.slice(0, Math.max(at, 0)), at < 0 ? '' : template.slice(at + BRANCH.length)];
  // Try the branch name that would turn the pull request's group into each main-side group, and every quoted text
  // in the setting, which catches a group chosen by a test on the branch name (startsWith, ==).
  const candidates = new Set([...String(settings.group).matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1].replaceAll("''", "'")));
  for (const name of MAIN_SIDE) {
    const main = runs[name].group;
    if (at < 0 && template === main) reach(name);
    if (at >= 0 && main.length >= prefix.length + suffix.length && main.startsWith(prefix) && main.endsWith(suffix)) {
      candidates.add(main.slice(prefix.length, main.length - suffix.length));
    }
  }
  for (const branch of [...candidates].filter(couldBeBranch)) {
    const group = groupOf(pullRequest('109', branch), 'pull request');
    const name = MAIN_SIDE.find((side) => runs[side].group === group);
    if (name) reach(name, branch);
  }
  for (const name of ['version', 'localVersion', 'merge', 'laterMerge', 'rerun', 'dispatch']) {
    if (runs[name].cancels) fail(`a ${name} run cancels the running check in its group; a running main check must always finish`);
  }
}

export function assertRequiredCheckWorkflow(workflow) {
  assertMainCheckConcurrency(workflow);
  const events = workflow?.on ?? {};
  if (JSON.stringify(events.pull_request) !== JSON.stringify({ branches: ['main'] })
      || JSON.stringify(events.push) !== JSON.stringify({ branches: ['main'] })
      || !Object.hasOwn(events, 'workflow_dispatch') || Object.hasOwn(events, 'pull_request_target')) {
    throw new Error('Integration verification must run on all main-target PRs and main pushes, plus explicit dispatch.');
  }
  const expectedJobs = [...REQUIRED_JOB_IDS, ...GATED_JOB_IDS, 'verification', 'persona-memory-profile'].sort();
  if (JSON.stringify(Object.keys(workflow.jobs ?? {}).sort()) !== JSON.stringify(expectedJobs)) throw new Error('The genuine required jobs cannot be replaced or supplemented by status-only jobs.');
  for (const id of GATED_JOB_IDS) {
    const job = workflow.jobs[id];
    if (job.if !== undefined || job['continue-on-error'] || job.steps?.some(step => step.run && (step.if !== undefined || step['continue-on-error']))) {
      throw new Error(`${id} is a prerequisite of the verification gate: it must always run, with nothing optional.`);
    }
  }
  if (workflow.permissions?.contents !== 'read' || Object.values(workflow.permissions).some(value => !['read', 'none'].includes(value))) throw new Error('Verification defaults must be read-only.');
  const names = REQUIRED_JOB_IDS.flatMap(id => {
    const job = workflow.jobs[id];
    if (!job || job.if !== undefined || job['continue-on-error']) throw new Error('Real prerequisites must run and fail normally.');
    return job.strategy?.matrix?.os ? job.strategy.matrix.os.map(os => job.name.replace('${{ matrix.os }}', os))
      : job.strategy?.matrix?.language ? job.strategy.matrix.language.map(language => job.name.replace('${{ matrix.language }}', language)) : [job.name];
  });
  if (JSON.stringify([...names, workflow.jobs.verification.name]) !== JSON.stringify(REQUIRED_CHECK_NAMES)) throw new Error('Actual job names must match all twelve active required contexts.');
  const gate = workflow.jobs.verification;
  if (gate.name !== 'verification' || gate.if !== 'always()' || gate['continue-on-error']
      || JSON.stringify(gate.needs) !== JSON.stringify([...REQUIRED_JOB_IDS, ...GATED_JOB_IDS])
      || !gate.steps?.some(step => step.run?.includes('assertFullDependencyResults') && step.if === undefined && !step['continue-on-error'])) throw new Error('Verification must fail closed over every real prerequisite.');
  assertScannerWorkflowContract(workflow);
  for (const command of [CRITICAL_TEST_COMMAND, CRITICAL_FRONTEND_TEST_COMMAND]) {
    const matches = workflow.jobs.test.steps.filter(step => step.run === command);
    if (matches.length !== 1 || matches[0].if !== undefined || matches[0]['continue-on-error']) throw new Error('Critical regression commands must run unfiltered and fail normally.');
  }
}
