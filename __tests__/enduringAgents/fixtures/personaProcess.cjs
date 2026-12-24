'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const ts = require('typescript');
const Module = require('module');

// ---------------------------------------------------------------------------
// On-disk transpile cache (issue #457).
//
// This fixture re-transpiled the entire enduringAgents dependency graph from
// scratch on every spawn, and the suite spawns eight children. That startup
// cost — not any product behaviour — is what made the readiness wait time out
// under CPU contention. Caching the emitted JavaScript by content hash makes
// every spawn after the first one nearly free, and is shared across the whole
// run, in a private directory allocated by the parent harness.
// ---------------------------------------------------------------------------
const { createTranspileCache } = require('./personaTranspileCache.cjs');
const transpileCached = createTranspileCache(ts, process.env.FLUJO_PERSONA_TRANSPILE_CACHE_DIR);

const repositoryRoot = process.cwd();
const stdioOAuthDist = path.join(repositoryRoot, 'node_modules', 'mcp-stdio-oauth', 'dist');
const stdioOAuthSubpaths = new Map([
  ['mcp-stdio-oauth/client', path.join(stdioOAuthDist, 'client', 'index.js')],
  ['mcp-stdio-oauth/client/transport', path.join(stdioOAuthDist, 'client', 'transport.js')],
  ['mcp-stdio-oauth/protocol', path.join(stdioOAuthDist, 'protocol', 'index.js')],
]);
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveAlias(request, parent, isMain, options) {
  if (stdioOAuthSubpaths.has(request)) {
    // The application is transpiled to CommonJS in this deliberately bare
    // subprocess, while mcp-stdio-oauth exposes import-only ESM conditions.
    // Resolve its documented subpaths to their artifacts; the .js hook below
    // performs the same ESM-to-CJS adaptation Jest applies in the parent.
    request = stdioOAuthSubpaths.get(request);
  } else if (request.startsWith('@/')) {
    request = path.join(repositoryRoot, 'src', request.slice(2));
  }
  return originalResolve.call(this, request, parent, isMain, options);
};
const originalJavaScriptLoader = require.extensions['.js'];
require.extensions['.js'] = function transpileSelectedEsm(module, filename) {
  if (!filename.startsWith(stdioOAuthDist + path.sep)) {
    return originalJavaScriptLoader(module, filename);
  }
  const outputText = transpileCached('js', filename, fs.readFileSync(filename, 'utf8'), {
    allowJs: true,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  });
  module._compile(outputText, filename);
};
require.extensions['.ts'] = function transpileTypeScript(module, filename) {
  const outputText = transpileCached('ts', filename, fs.readFileSync(filename, 'utf8'), {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  });
  module._compile(outputText, filename);
};

const workspaceId = process.argv[2];
if (!workspaceId) throw new Error('A workspace id is required.');

async function startPersonaFixture() {
// Source transpilation emits require, but the Tasks extension exposes only
// native import conditions. Load the actual public namespaces before importing
// the source graph, as the worker-transfer child does for stdio OAuth. Do not
// bypass export maps or replace protocol/schema behavior with fixture stubs.
const nativeTasks = new Map(await Promise.all([
  '@modelcontextprotocol/ext-tasks/core',
  '@modelcontextprotocol/ext-tasks/core/v2',
  '@modelcontextprotocol/ext-tasks/client',
].map(async name => [name, await import(name)])));
const originalLoad = Module._load;
Module._load = function loadNativeTasks(request, parent, isMain) {
  return nativeTasks.has(request) ? nativeTasks.get(request) : originalLoad.call(this, request, parent, isMain);
};

const enduringAgents = require(path.join(
  repositoryRoot,
  'src/backend/services/enduringAgents/index.ts',
));
const { flowService } = require(path.join(repositoryRoot, 'src/backend/services/flow/index.ts'));
const {
  initializePersonaRuntimeLockProcessIdentity,
} = require(path.join(
  repositoryRoot,
  'src/backend/services/enduringAgents/runtimeLock.ts',
));
// Every lock wait of this process sleeps on the filesystem clock between its
// attempts. Counting those sleeps lets the parent see that a request is
// waiting for a lock another process holds, instead of guessing a time.
const filesystemClock = require(path.join(
  repositoryRoot, 'src/backend/services/enduringAgents/runtimeClock.ts',
)).getPersonaFilesystemClock();
let filesystemClockSleeps = 0;
const filesystemSleep = filesystemClock.sleep;
filesystemClock.sleep = (ms) => {
  filesystemClockSleeps += 1;
  return filesystemSleep(ms);
};
const { StorageKey } = require(path.join(repositoryRoot, 'src/shared/types/storage/index.ts'));
const { AsyncLocalStorage } = require('node:async_hooks');
const { loadItem, saveItem } = require(path.join(repositoryRoot, 'src/utils/storage/backend.ts'));
const {
  admitCatalogModel, assertCatalogAdmissionCurrent, isIndependentAddition, withModelCatalogAdditionLease,
  withModelCatalogLease,
  withModelCatalogWriteLease,
} = require(path.join(repositoryRoot, 'src/backend/services/model/catalogAdmission.ts'));
const { runWithWorkspace, getWorkspaceDataDir } = require(path.join(repositoryRoot, 'src/utils/workspace.ts'));
const { withWorkspaceMutation, withWorkspaceRecoveryCapture } = require(path.join(
  repositoryRoot, 'src/backend/services/workspace/workspaceMutationGate.ts',
));
const {
  ensureTestRole,
  TEST_ROLE_VERSION_ID,
} = require(path.join(repositoryRoot, '__tests__/enduringAgents/fixtures/personaFactory.ts'));

function leaseFence(claim) {
  return {
    workspaceId: claim.lease.workspaceId,
    personaId: claim.activity.personaId,
    activityId: claim.activity.id,
    leaseId: claim.lease.id,
    holderId: claim.lease.holderId,
    fencingToken: claim.lease.fencingToken,
  };
}

const captureGates = new Map();
const catalogGates = new Map();
let recoveryCheckpoint;

// History cleanup writes seen by this process. With a hold set, the cleanup
// stops forever right after that many writes, so the parent can kill the
// process in the middle of a cleanup run, as a crash would.
let retentionWrites = 0;
let retentionHoldAfterWrites;
let retentionSavesCounted = false;
function countRetentionWrites(holdAfterWrites) {
  retentionWrites = 0;
  retentionHoldAfterWrites = holdAfterWrites;
  if (retentionSavesCounted) return;
  retentionSavesCounted = true;
  const store = require(path.join(repositoryRoot, 'src/backend/services/enduringAgents/store.ts'));
  for (const name of ['savePersonaMailboxItem', 'savePersonaActivity']) {
    const save = store[name];
    store[name] = async (value) => {
      const saved = await save(value);
      if (value.compactedAt !== undefined) {
        retentionWrites += 1;
        if (retentionHoldAfterWrites !== undefined && retentionWrites >= retentionHoldAfterWrites) {
          await new Promise(() => {});
        }
      }
      return saved;
    };
  }
}

async function execute(command) {
  return runWithWorkspace(workspaceId, async () => {
    switch (command.type) {
      // Ordinary local detached launches share this real-storage process harness;
      // killing the fixture loses their launcher, never replays their effects.
      case 'launchDetachedTask': {
        const { createTask } = require(path.join(repositoryRoot, 'src/backend/services/subflowTasks/index.ts'));
        const { initializeRecovery } = require(path.join(repositoryRoot, 'src/backend/execution/flow/recoveryCheckpoint.ts'));
        const task = await createTask({
          originConversationId: 'restart-parent', originLogicalRunId: 'restart-parent-run',
          flowId: 'restart-child-flow', childConversationId: command.childConversationId,
          input: { prompt: 'harmless pending child' },
        });
        if (!task) throw new Error('Could not create detached fixture task');
        const child = {
          conversationId: task.childConversationId, flowId: task.flowId,
          parentRunId: task.originConversationId, parentLogicalRunId: task.originLogicalRunId,
          status: 'running', messages: [],
          trackingInfo: { executionId: 'restart-child', startTime: Date.now(), nodeExecutionTracker: [] },
        };
        initializeRecovery(child, 'restart-child-run');
        await saveItem(`conversations/${task.childConversationId}`, child);
        return task;
      }
      case 'getDetachedTask':
        return require(path.join(repositoryRoot, 'src/backend/services/subflowTasks/index.ts')).getTask(command.taskId);
      case 'reconcileDetachedTasks':
        return require(path.join(repositoryRoot, 'src/backend/services/subflowTasks/index.ts')).reconcileOrphanedTasks();
      case 'readFlow': return flowService.getFlow(command.flowId);
      case 'saveFlow': return flowService.saveFlow(command.flow);
      case 'previewDeletion': return enduringAgents.previewPersonaDeletion(command.personaId);
      case 'deletePersona': return enduringAgents.deletePersona(command.personaId, {
        previewToken: command.previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE',
      });
      case 'captureRecovery': {
        const { capturePersonaRecovery } = require(path.join(repositoryRoot, 'src/backend/services/enduringAgents/personaRecoveryCapture.ts'));
        const result = await capturePersonaRecovery();
        return { archive: result.bytes.toString('base64'), manifest: result.manifest };
      }
      case 'previewRecovery': {
        const { planPersonaRecoveryRestore } = require(path.join(repositoryRoot, 'src/backend/services/enduringAgents/personaRecoveryPlan.ts'));
        return planPersonaRecoveryRestore(Buffer.from(command.archive, 'base64'), command.destination).preview;
      }
      case 'restoreRecovery': {
        const { restorePersonaRecovery } = require(path.join(repositoryRoot, 'src/backend/services/enduringAgents/personaRecoveryRestore.ts'));
        recoveryCheckpoint = undefined;
        return restorePersonaRecovery(Buffer.from(command.archive, 'base64'), command.destination, command.previewToken, {
          onCheckpoint: async (point) => {
            recoveryCheckpoint = point;
            if (point === command.holdAt) await new Promise(() => {});
          },
        });
      }
      case 'removeAbandonedRecoveries': {
        const { removeAbandonedPersonaRecoveries } = require(path.join(repositoryRoot, 'src/backend/services/enduringAgents/personaRecoveryRestore.ts'));
        return removeAbandonedPersonaRecoveries();
      }
      case 'recoveryCheckpoint':
        return { checkpoint: recoveryCheckpoint };
      case 'captureGateEnter': {
        if (captureGates.has(command.token)) throw new Error('Duplicate gate token');
        let release;
        let entered;
        let rejected;
        const finish = new Promise((resolve) => { release = resolve; });
        const started = new Promise((resolve, reject) => { entered = resolve; rejected = reject; });
        const state = { held: false, release, done: undefined };
        captureGates.set(command.token, state);
        const task = async () => {
          if (command.mode === 'writer') await saveItem(StorageKey.THEME, 'light');
          state.held = true;
          entered({ pid: process.pid, held: true });
          await finish;
          return { released: true };
        };
        state.done = (command.mode === 'flow'
          ? require(path.join(repositoryRoot, 'src/backend/services/flow/personaOwnedFlows.ts')).withFlowMutationLock(task)
          : command.mode === 'snapshot-store'
          ? require(path.join(repositoryRoot, 'src/backend/services/snapshot/snapshotLock.ts')).withSnapshotStoreLease(
            path.join(getWorkspaceDataDir(), 'snapshots'), 'capture', task,
          )
          : command.mode === 'writer'
          ? withWorkspaceMutation(task)
          : withWorkspaceRecoveryCapture(task, { timeoutMs: command.timeoutMs }))
          .catch((error) => { rejected(error); throw error; });
        // A failed entry is returned through started; retain its completion for
        // Leave without creating an unhandled rejected background promise.
        state.done.catch(() => {});
        return started;
      }
      case 'captureGateLeave': {
        const state = captureGates.get(command.token);
        if (!state) throw new Error('Unknown gate token');
        state.release();
        try { return await state.done; }
        finally { captureGates.delete(command.token); }
      }
      case 'lockWaitSleeps':
        return { count: filesystemClockSleeps };
      case 'captureGateStatus':
        return { requested: captureGates.has(command.token), held: captureGates.get(command.token)?.held ?? false };
      case 'catalogReplace':
        return withModelCatalogWriteLease(async () => {
          await saveItem(StorageKey.MODELS, command.models);
          return { saved: true };
        }, command.targetScope ? { targetScope: command.targetScope } : undefined);
      case 'catalogAdd':
        return withModelCatalogAdditionLease(async () => {
          const models = await loadItem(StorageKey.MODELS, []);
          if (!isIndependentAddition(command.model, models)) return { saved: false };
          await saveItem(StorageKey.MODELS, [...models, command.model]);
          return { saved: true };
        });
      case 'catalogGateCheck': {
        const state = catalogGates.get(command.token);
        if (!state?.admission) throw new Error('Unknown catalog gate admission');
        return withModelCatalogLease(async () => {
          await assertCatalogAdmissionCurrent(state.admission);
          return { current: true };
        });
      }
      case 'catalogAdmissionProbe':
        return withModelCatalogLease(async () => {
          const admission = await admitCatalogModel(command.modelId);
          return { modelId: admission.model.id, ownerBound: Boolean(admission.model.ownerCredentialBinding) };
        });
      case 'catalogNestedProbe':
        return withModelCatalogLease(async () => {
          const nested = await withModelCatalogLease(() => admitCatalogModel(command.modelId));
          let writeRejected = false;
          try { await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [])); }
          catch (error) { writeRejected = String(error).includes('active model call'); }
          return { modelId: nested.model.id, writeRejected };
        });
      case 'catalogGateEnter': {
        if (catalogGates.has(command.token)) throw new Error('Duplicate catalog gate token');
        let release;
        let entered;
        let rejected;
        const finish = new Promise(resolve => { release = resolve; });
        const started = new Promise((resolve, reject) => { entered = resolve; rejected = reject; });
        const state = { held: false, release, done: undefined };
        catalogGates.set(command.token, state);
        const task = async () => {
          let modelId;
          if (command.mode === 'reader' && command.modelId) {
            state.admission = await admitCatalogModel(command.modelId);
            modelId = state.admission.model.id;
          }
          if (command.mode === 'writer' && command.models) {
            await saveItem(StorageKey.MODELS, command.models);
          }
          state.held = true;
          state.runInContext = AsyncLocalStorage.snapshot();
          entered({ pid: process.pid, held: true, modelId });
          await finish;
          return { released: true };
        };
        const parentState = command.parentToken ? catalogGates.get(command.parentToken) : undefined;
        if (command.parentToken && !parentState?.runInContext) {
          throw new Error('Unknown parent catalog gate token');
        }
        const launch = () => (command.mode === 'writer'
          ? withModelCatalogWriteLease(task)
          : withModelCatalogLease(task, command.modelId ? { modelIds: [command.modelId] } : undefined));
        state.done = (parentState ? parentState.runInContext(launch) : launch())
          .catch(error => { rejected(error); throw error; });
        state.done.catch(() => {});
        return started;
      }
      case 'catalogGateLeave': {
        const state = catalogGates.get(command.token);
        if (!state) throw new Error('Unknown catalog gate token');
        state.release();
        try { return await state.done; }
        finally { catalogGates.delete(command.token); }
      }
      case 'catalogGateStatus':
        return { requested: catalogGates.has(command.token), held: catalogGates.get(command.token)?.held ?? false };
      case 'createPersona':
        await saveItem(StorageKey.MODELS, [{
          id: 'model-test',
          name: 'test-model',
          displayName: 'Test model',
          provider: 'openai',
        }]);
        await ensureTestRole();
        if (!await flowService.getFlow(command.coreFlowRef)) {
          await flowService.saveFlow({
            id: command.coreFlowRef,
            name: `Persona process core ${command.coreFlowRef}`,
            nodes: [
              {
                id: 'start',
                type: 'start',
                position: { x: 0, y: 0 },
                data: { type: 'start', label: 'Start', properties: {} },
              },
              {
                id: 'primary',
                type: 'process',
                position: { x: 240, y: 0 },
                data: {
                  type: 'process',
                  label: 'Primary behavior',
                  properties: {
                    promptTemplate: 'Complete the assigned task using the supplied Persona context.',
                    boundModel: 'model-test',
                  },
                },
              },
              {
                id: 'finish',
                type: 'finish',
                position: { x: 480, y: 0 },
                data: { type: 'finish', label: 'Finish', properties: {} },
              },
            ],
            edges: [
              {
                id: 'start-to-primary',
                source: 'start',
                target: 'primary',
              },
              {
                id: 'primary-to-finish',
                source: 'primary',
                target: 'finish',
              },
            ],
          });
        }
        return enduringAgents.createPersonaFromRole({
          name: command.name,
          roleVersionId: TEST_ROLE_VERSION_ID,
          coreFlowRef: command.coreFlowRef,
          idempotencyKey: command.idempotencyKey,
          ...(command.interruptionPolicy
            ? { interruptionPolicy: command.interruptionPolicy }
            : {}),
        });
      case 'enqueue':
        return enduringAgents.enqueuePersonaMailboxItem(command.input);
      case 'route':
        return enduringAgents.routePersonaMailboxItem(command.input);
      case 'claim': {
        const claim = await enduringAgents.claimNextPersonaActivity({
          personaId: command.personaId,
          ttlMs: command.ttlMs ?? 30_000,
        });
        return claim ? { ...claim, fence: leaseFence(claim) } : null;
      }
      case 'release':
        return enduringAgents.releasePersonaActivityLease(command.fence);
      case 'complete':
        return enduringAgents.completePersonaActivity(command.fence);
      case 'assertFence':
        return enduringAgents.assertPersonaActivityLease(command.fence);
      case 'inspect':
        return enduringAgents.listPersonaRuntimeBundle(command.personaId);
      case 'retentionCleanupOn':
        return saveItem(StorageKey.PERSONA_RUNTIME_RETENTION_STATE, {
          ...enduringAgents.initialPersonaRuntimeRetentionState(),
          mode: 'active',
        });
      case 'retentionSweep':
        countRetentionWrites(command.holdAfterWrites);
        return enduringAgents.runPersonaRuntimeRetentionSweep({ now: command.now });
      case 'retentionCheckpoint':
        return { writes: retentionWrites };
      case 'retentionState':
        return enduringAgents.readPersonaRuntimeRetentionState();
      case 'retentionRecords': {
        const store = require(path.join(repositoryRoot, 'src/backend/services/enduringAgents/store.ts'));
        return {
          mailboxItems: await store.listPersonaMailboxItems(command.personaId),
          activities: await store.listPersonaActivities(command.personaId),
        };
      }
      case 'reconcile':
        return enduringAgents.inspectAndReconcilePersonaRuntime(command.personaId);
      case 'appendEvent':
        return enduringAgents.appendPersonaRuntimeEvent(command.personaId, command.event);
      case 'readEvents':
        return enduringAgents.readPersonaRuntimeEvents(command.personaId);
      case 'shutdown':
        return { shuttingDown: true };
      default:
        throw new Error(`Unsupported Persona child command: ${command.type}`);
    }
  });
}

function serializedError(error) {
  return {
    name: error && error.name ? String(error.name) : 'Error',
    message: error && error.message ? String(error.message) : String(error),
    ...(error && error.code ? { code: String(error.code) } : {}),
  };
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', async (line) => {
  let request;
  try {
    request = JSON.parse(line);
    const value = await execute(request.command);
    const response = `${JSON.stringify({ id: request.id, ok: true, value })}\n`;
    if (request.command.type === 'shutdown') {
      process.stdout.write(response, () => {
        input.close();
        process.exit(0);
      });
    } else {
      process.stdout.write(response);
    }
  } catch (error) {
    process.stdout.write(`${JSON.stringify({
      id: request && request.id,
      ok: false,
      error: serializedError(error),
    })}\n`);
  }
});

async function announceReady() {
  // Importing the graph is not sufficient readiness on Windows: Persona lock
  // acquisition lazily launches PowerShell to establish the process birth
  // marker. Retry transient startup probes *before* advertising readiness so
  // the first lock-taking command does not race OS identity setup (issue #457).
  const deadline = Date.now() + 30_000;
  while (true) {
    try {
      await initializePersonaRuntimeLockProcessIdentity();
      break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- a pause before retrying a failed OS identity probe; the probe's own success is the signal waited for
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  process.stdout.write(`${JSON.stringify({ type: 'ready', pid: process.pid })}\n`);
}

void announceReady().catch((error) => {
  process.stderr.write(`Persona child initialization failed: ${
    error instanceof Error ? error.stack ?? error.message : String(error)
  }\n`);
  input.close();
  process.exitCode = 1;
});
}

void startPersonaFixture().catch(error => {
  process.stderr.write(`Persona child module loading failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
