'use strict';
// Source-only process witness.
// No application build, installed-artifact acceptance, provider or model call.
const path = require('node:path');
const { root } = require('../../helpers/runSources.cjs');
const recovery = require(path.join(root, 'src/backend/services/scheduler/workerLocalRecovery.ts'));
const { setWorkerBootstrapStatus } = require(path.join(root, 'src/backend/services/workspace/workerMode.ts'));
const { getCurrentWorkspace } = require(path.join(root, 'src/utils/workspace.ts'));
const [phase, id] = process.argv.slice(2);
const plan = { id, generationId: 'process-generation-a', createdAt: '2026-10-03T00:00:00.000Z',
  updatedAt: '2026-10-03T00:00:00.000Z', name: 'Process fixture', enabled: true, flowId: 'fixture-flow',
  prompt: 'fixture', overlapStrategy: 'skip', trigger: { type: 'schedule', cron: '* * * * *', catchUp: true } };
setWorkerBootstrapStatus({ state: 'ready', workspace: getCurrentWorkspace() });
(async () => {
  if (phase === 'seed-hold') {
    await recovery.recordWorkerLocalCreation(plan);
    await recovery.enrollWorkerRecovery(plan, true, plan.generationId, recovery.workerRecoveryDefinitionSha256(plan));
    const admitted = await recovery.claimWorkerOccurrence(plan, '2026-10-03T12:00:00.000Z', 'original-run-a');
    process.stdout.write(JSON.stringify({ ready: true, admitted }) + '\n');
    setInterval(() => {}, 1000);
    return;
  }
  process.stdout.write(JSON.stringify(await recovery.inspectWorkerRecovery(plan, false)) + '\n');
})().catch(error => { process.stderr.write(String(error.stack || error)); process.exitCode = 1; });
