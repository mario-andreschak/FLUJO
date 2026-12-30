/**
 * Tests for Stage 3 (#78) of the #16 custom-encryption fix: backend startup
 * gating + the onUnlocked() transition.
 *
 * While USER encryption is locked, boot must verify storage but DEFER the
 * secret-dependent services (the MCP sweep + arming the scheduler). Those run
 * only at unlock, via onUnlocked(), which is idempotent and a no-op in DEFAULT
 * mode (where boot already started everything). MCP must always start before
 * the scheduler arms.
 *
 * Every collaborator is mocked at its module boundary so this exercises the
 * init orchestration in isolation; the encryption helpers are flippable.
 */

// Startup arms hourly cleanup jobs. A real timer can fire long after this
// unit suite has ended (while another suite is still running), entering torn-
// down modules and writing to a disposed test workspace. Scheduling behavior
// belongs to its own tests; this suite only exercises startup orchestration.
jest.mock('croner', () => ({ Cron: jest.fn() }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));

// Plain jest.fn()s (untyped, so the `(...a)` delegators below type-check).
// Async return values are configured in beforeEach; a bare undefined return is
// harmless for the void-returning collaborators (they are awaited).
const verifyStorageMock = jest.fn();
const migrateWorkspaceLayoutMock = jest.fn();
const migrateEnduringAgentDirectoryShardsMock = jest.fn();
const migrateInternalMcpServersMock = jest.fn();
const startEnabledServersMock = jest.fn();
const refreshSpotlightMock = jest.fn();
const schedulerStartMock = jest.fn();
const isEncryptionLockedMock = jest.fn();
const hasUnlockStepMock = jest.fn();
const getEncryptionStatusMock = jest.fn();
const describeWorkerEncryptionLockMock = jest.fn();
const ensureDefaultFlujoAgentMock = jest.fn();
const reconcilePersonaRoleBehaviorsMock = jest.fn();
const repairAtWorkMock = jest.fn();
const repairAtRestMock = jest.fn();
const startPersonaFlowDispatcherMock = jest.fn();
const startPersonaGoalRuntimeMock = jest.fn();
const mockResumeHarnessRuns = jest.fn(async () => undefined);
const reconcilePersonaSchedulerProjectionsMock = jest.fn();
const restoreWorkerSnapshotMock = jest.fn();
const unlockWorkerSnapshotMock = jest.fn();
const verifyWorkerCodexAuthMock = jest.fn();
const reinstallWorkspaceMcpServersMock = jest.fn();
const loadServerConfigsMock = jest.fn();
const getServerStatusMock = jest.fn();
const reconcileOrphanedTasksMock = jest.fn();
const resumeRemoteMcpTasksMock = jest.fn();
const workerRecoveryConfiguredMock = jest.fn();
const connectServerMock = jest.fn();
const warnLogMock = jest.fn();
const packStatisticsMock = jest.fn(async () => ({ packed: 0 }));
const tidyUpWhenDiskIsShortMock = jest.fn(async () => ({ removed: 0, freedBytes: 0 }));

jest.mock('@/backend/services/statistics', () => ({ ...jest.requireActual('@/backend/services/statistics'), packStatistics: () => packStatisticsMock() }));
jest.mock('@/backend/services/storageCare', () => ({ ...jest.requireActual('@/backend/services/storageCare'), tidyUpWhenDiskIsShort: () => tidyUpWhenDiskIsShortMock() }));
jest.mock('@/utils/logger', () => {
  const actual = jest.requireActual('@/utils/logger');
  return { ...actual, createLogger: (file: string, level?: number) => {
    const real = actual.createLogger(file, level);
    return file.includes('workerMcpServers') ? { ...real, warn: (...a: unknown[]) => warnLogMock(...a) } : real;
  } };
});

jest.mock('@/backend/services/scheduler/workerLocalRecovery', () => ({
  isWorkerLocalRecoveryConfigured: () => workerRecoveryConfiguredMock(),
}));

jest.mock('@/backend/services/workspace/snapshotRestore', () => ({
  restoreConfiguredWorkerSnapshot: (...a: unknown[]) => restoreWorkerSnapshotMock(...a),
  unlockWorkerSnapshot: (...a: unknown[]) => unlockWorkerSnapshotMock(...a),
  verifyWorkerCodexAuth: (...a: unknown[]) => verifyWorkerCodexAuthMock(...a),
}));
jest.mock('@/backend/services/packages/workspaceMcpTransfer', () => ({
  reinstallWorkspaceMcpServers: (...a: unknown[]) => reinstallWorkspaceMcpServersMock(...a),
}));
jest.mock('@/backend/services/subflowTasks', () => ({
  reconcileOrphanedTasks: (...a: unknown[]) => reconcileOrphanedTasksMock(...a),
}));
jest.mock('@/backend/services/mcp/remoteTaskResume', () => ({
  resumeRemoteMcpTasks: (...a: unknown[]) => resumeRemoteMcpTasksMock(...a),
}));

jest.mock('@/utils/storage/backend', () => ({
  verifyStorage: (...a: unknown[]) => verifyStorageMock(...a),
}));
jest.mock('@/backend/services/workspace/migration', () => ({
  migrateWorkspaceLayout: (...a: unknown[]) => migrateWorkspaceLayoutMock(...a),
}));
jest.mock('@/backend/services/enduringAgents/directoryShardingMigration', () => ({
  migrateEnduringAgentDirectoryShards: (...a: unknown[]) =>
    migrateEnduringAgentDirectoryShardsMock(...a),
}));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    startEnabledServers: (...a: unknown[]) => startEnabledServersMock(...a),
    loadServerConfigs: (...a: unknown[]) => loadServerConfigsMock(...a),
    getServerStatus: (...a: unknown[]) => getServerStatusMock(...a),
    connectServer: (...a: unknown[]) => connectServerMock(...a),
  },
}));
jest.mock('@/backend/services/mcp/shippedServerMigration', () => ({
  migrateShippedMcpServers: (...a: unknown[]) => migrateInternalMcpServersMock(...a),
}));
const mockAppsLookedAfterIn: string[] = [];
const mockLooksAfterApps = async () => { mockAppsLookedAfterIn.push(jest.requireActual<typeof import('@/utils/workspace')>('@/utils/workspace').getCurrentWorkspace()); };
jest.mock('@/backend/services/mcp/appInstallations', () => ({
  ...jest.requireActual('@/backend/services/mcp/appInstallations'), resumeInterruptedInstallations: () => mockLooksAfterApps(),
}));
jest.mock('@/backend/services/spotlight', () => ({
  refreshSpotlightServers: (...a: unknown[]) => refreshSpotlightMock(...a),
}));
jest.mock('@/backend/services/harness/worker', () => ({ startHarnessWorker: jest.fn() }));
jest.mock('@/backend/services/scheduler', () => ({
  getSchedulerService: () => ({
    start: (...a: unknown[]) => schedulerStartMock(...a),
    reconcilePersonaSchedulerProjections: (...a: unknown[]) =>
      reconcilePersonaSchedulerProjectionsMock(...a),
  }),
}));
jest.mock('@/utils/encryption/secure', () => ({
  isEncryptionLocked: (...a: unknown[]) => isEncryptionLockedMock(...a),
  hasUnlockStep: (...a: unknown[]) => hasUnlockStepMock(...a),
  getEncryptionStatus: (...a: unknown[]) => getEncryptionStatusMock(...a),
  describeWorkerEncryptionLock: (...a: unknown[]) => describeWorkerEncryptionLockMock(...a),
}));
jest.mock('@/backend/services/flow/defaultAgent', () => ({
  ensureDefaultFlujoAgent: (...a: unknown[]) => ensureDefaultFlujoAgentMock(...a),
  adoptSavedModelForDefaultAgent: async () => undefined,
}));
// Startup never looks at this computer's real AI sign-ins in a test.
jest.mock('@/backend/services/model/subscriptionAutoSetup', () => ({
  addDetectedSubscriptionModels: jest.fn(async () => []),
}));
jest.mock('@/backend/services/harness/worker', () => ({ startHarnessWorker: jest.fn() }));
jest.mock('@/backend/services/harness/driver', () => ({ resumeHarnessRuns: () => mockResumeHarnessRuns() }));
jest.mock('@/backend/services/enduringAgents', () => ({
  reconcilePersonaRoleBehaviors: (...a: unknown[]) => reconcilePersonaRoleBehaviorsMock(...a),
  repairPersonasAtWork: (...a: unknown[]) => repairAtWorkMock(...a),
  repairPersonasAtRest: (...a: unknown[]) => repairAtRestMock(...a),
  startPersonaFlowDispatcher: (...a: unknown[]) => startPersonaFlowDispatcherMock(...a),
  startPersonaGoalRuntime: (...a: unknown[]) => startPersonaGoalRuntimeMock(...a),
  stopPersonaGoalRuntime: jest.fn(),
}));

import {
  ensureAllWorkspacesInitialized,
  ensureBackendInitialized,
  onUnlocked,
  startBackendInBackground,
} from '@/backend/init';
import { waitUntil } from '../helpers/waitFor';
import { DEFAULT_WORKSPACE, ensureWorkspaceDirs, getCurrentWorkspace, getWorkspaceDir, runWithWorkspace, workspaceExists } from '@/utils/workspace';
import { pauseConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { promises as fs } from 'node:fs';
import { assertWorkerRequestReady, getWorkerBootstrapStatus, setWorkerBootstrapStatus } from '@/backend/services/workspace/workerMode';
import { workerMcpServerReport } from '@/backend/services/workspace/workerMcpReason';
import { startApprovedWorkerServer, stopWorkerMcpRecheck } from '@/backend/services/workspace/workerMcpServers';
import { NextRequest } from 'next/server';
import { GET as initializeRoute } from '@/app/api/init/route';

function clearGlobals(): void {
  (global as any).__flujo_init_promise = undefined;
  (global as any).__flujo_secret_services_promise = undefined;
  (global as any).__flujo_workspace_init_promises = undefined;
  (global as any).__flujo_workspace_secret_promises = undefined;
  global.__flujo_tool_servers_on_first_use = undefined;
}

describe('backend init startup gating (#78)', () => {
  const originalWorkerMode = process.env.FLUJO_WORKER_MODE;
  beforeEach(() => {
    jest.clearAllMocks();
    clearGlobals();
    verifyStorageMock.mockResolvedValue(undefined);
    migrateWorkspaceLayoutMock.mockResolvedValue(undefined);
    migrateEnduringAgentDirectoryShardsMock.mockResolvedValue(undefined);
    ensureDefaultFlujoAgentMock.mockResolvedValue(undefined);
    reconcilePersonaRoleBehaviorsMock.mockResolvedValue(undefined);
    repairAtWorkMock.mockResolvedValue(undefined);
    repairAtRestMock.mockResolvedValue(undefined);
    startPersonaFlowDispatcherMock.mockResolvedValue(undefined);
    startPersonaGoalRuntimeMock.mockResolvedValue(undefined);
    reconcilePersonaSchedulerProjectionsMock.mockResolvedValue(undefined);
    migrateInternalMcpServersMock.mockResolvedValue(undefined);
    startEnabledServersMock.mockResolvedValue(undefined);
    refreshSpotlightMock.mockResolvedValue(undefined);
    schedulerStartMock.mockResolvedValue(undefined);
    isEncryptionLockedMock.mockResolvedValue(false);
    hasUnlockStepMock.mockResolvedValue(false);
    getEncryptionStatusMock.mockResolvedValue({ protection: 'passphrase' });
    delete process.env.FLUJO_WORKER_MODE;
    global.__flujo_worker_bootstrap_status = undefined;
    restoreWorkerSnapshotMock.mockResolvedValue({ workspace: 'default-workspace', codexAuth: 'none', encryption: 'default',
      mcpTransfer: { formatVersion: 1, sourceWorkspaceRoot: '/source', servers: [] } });
    unlockWorkerSnapshotMock.mockResolvedValue(undefined);
    verifyWorkerCodexAuthMock.mockResolvedValue(undefined);
    reinstallWorkspaceMcpServersMock.mockResolvedValue({ ok: true, servers: [{ name: 'server-one', status: 'ready' }] });
    loadServerConfigsMock.mockResolvedValue([{ name: 'server-one' }]);
    getServerStatusMock.mockResolvedValue({ status: 'connected' });
    reconcileOrphanedTasksMock.mockResolvedValue(undefined);
    resumeRemoteMcpTasksMock.mockResolvedValue(undefined);
    workerRecoveryConfiguredMock.mockReturnValue(false);
  });

  afterEach(() => {
    stopWorkerMcpRecheck();
    if (originalWorkerMode === undefined) delete process.env.FLUJO_WORKER_MODE;
    else process.env.FLUJO_WORKER_MODE = originalWorkerMode;
    global.__flujo_worker_bootstrap_status = undefined;
  });

  it('DEFAULT mode: verifies storage, then starts MCP servers, then arms the scheduler at boot', async () => {
    await ensureBackendInitialized();

    expect(migrateWorkspaceLayoutMock).toHaveBeenCalledTimes(1);
    expect(verifyStorageMock).toHaveBeenCalledTimes(1);
    expect(migrateWorkspaceLayoutMock.mock.invocationCallOrder[0]).toBeLessThan(
      verifyStorageMock.mock.invocationCallOrder[0]
    );
    expect(ensureDefaultFlujoAgentMock).toHaveBeenCalledTimes(1);
    expect(migrateInternalMcpServersMock).toHaveBeenCalledTimes(1);
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
    expect(startPersonaGoalRuntimeMock).toHaveBeenCalledTimes(1);
    expect(mockResumeHarnessRuns).toHaveBeenCalledTimes(1);
    // Ordering: migration completes before the MCP sweep, which completes before
    // the scheduler arms.
    expect(migrateInternalMcpServersMock.mock.invocationCallOrder[0]).toBeLessThan(
      startEnabledServersMock.mock.invocationCallOrder[0]
    );
    expect(startEnabledServersMock.mock.invocationCallOrder[0]).toBeLessThan(
      schedulerStartMock.mock.invocationCallOrder[0]
    );
    // FLUJO may never be open at a full hour, when the regular clean-up runs.
    await waitUntil(() => packStatisticsMock.mock.calls.length > 0, { waitingFor: 'the usage numbers to be added up' });
    // Leftovers of deleted chats make room first; records of usage cannot be made again.
    expect(tidyUpWhenDiskIsShortMock.mock.invocationCallOrder[0]).toBeLessThan(packStatisticsMock.mock.invocationCallOrder[0]);
  });

  it('starts in the background for a page that does not wait, once for all of them, and again after a failure', async () => {
    let failed!: (error: Error) => void;
    startEnabledServersMock.mockReturnValue(new Promise(() => {}));
    migrateWorkspaceLayoutMock.mockReturnValueOnce(new Promise((_, reject) => { failed = reject; }));
    startBackendInBackground();
    startBackendInBackground();
    expect(migrateWorkspaceLayoutMock).toHaveBeenCalledTimes(1);
    failed(new Error('disk busy'));
    await waitUntil(() => { startBackendInBackground(); return migrateWorkspaceLayoutMock.mock.calls.length > 1; }, { waitingFor: 'the next try' });
    await waitUntil(() => startEnabledServersMock.mock.calls.length > 0, { waitingFor: 'the apps to start' });
    expect(schedulerStartMock).not.toHaveBeenCalled();
  });

  it('does not run downstream startup when workspace migration fails, then retries cleanly', async () => {
    migrateWorkspaceLayoutMock
      .mockRejectedValueOnce(new Error('workspace migration failed'))
      .mockResolvedValueOnce(undefined);

    await expect(ensureBackendInitialized()).rejects.toThrow('workspace migration failed');

    expect(verifyStorageMock).not.toHaveBeenCalled();
    expect(ensureDefaultFlujoAgentMock).not.toHaveBeenCalled();
    expect(migrateInternalMcpServersMock).not.toHaveBeenCalled();
    expect(startEnabledServersMock).not.toHaveBeenCalled();
    expect(schedulerStartMock).not.toHaveBeenCalled();

    await ensureBackendInitialized();

    expect(migrateWorkspaceLayoutMock).toHaveBeenCalledTimes(2);
    expect(verifyStorageMock).toHaveBeenCalledTimes(1);
  });

  it('does not start the sweep until a failed migration succeeds on retry', async () => {
    migrateInternalMcpServersMock
      .mockRejectedValueOnce(new Error('migration failed'))
      .mockResolvedValueOnce(undefined);

    await expect(ensureBackendInitialized()).rejects.toThrow('migration failed');
    expect(startEnabledServersMock).not.toHaveBeenCalled();
    expect(schedulerStartMock).not.toHaveBeenCalled();

    await ensureBackendInitialized();
    expect(migrateInternalMcpServersMock).toHaveBeenCalledTimes(2);
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
  });

  it('locked USER mode: verifies storage but defers MCP/scheduler startup', async () => {
    isEncryptionLockedMock.mockResolvedValue(true);

    await ensureBackendInitialized();

    expect(verifyStorageMock).toHaveBeenCalledTimes(1);
    expect(migrateInternalMcpServersMock).not.toHaveBeenCalled();
    expect(startEnabledServersMock).not.toHaveBeenCalled();
    expect(schedulerStartMock).not.toHaveBeenCalled();
    expect(startPersonaGoalRuntimeMock).not.toHaveBeenCalled();
    expect(mockResumeHarnessRuns).not.toHaveBeenCalled();
  });

  it('locked by the system key: retries in the background and starts the deferred services once it opens (#1443)', async () => {
    isEncryptionLockedMock.mockResolvedValue(true);
    hasUnlockStepMock.mockResolvedValue(true);
    getEncryptionStatusMock.mockResolvedValue({ protection: 'os-store' });
    const realSetTimeout = global.setTimeout;
    const retries: Array<{ ms: number; run: () => void }> = [];
    jest.spyOn(global, 'setTimeout').mockImplementation(((callback: () => void, ms?: number) => {
      if (ms !== undefined && ms >= 5_000) {
        retries.push({ ms, run: callback });
        return { unref: () => undefined } as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(callback, ms);
    }) as typeof setTimeout);

    await ensureBackendInitialized();
    expect(startEnabledServersMock).not.toHaveBeenCalled();
    await waitUntil(() => retries.length === 1);
    expect(retries.map(retry => retry.ms)).toEqual([5_000]);

    retries[0].run();
    await waitUntil(() => retries.length === 2);
    expect(retries[1].ms).toBe(10_000);
    expect(startEnabledServersMock).not.toHaveBeenCalled();

    isEncryptionLockedMock.mockResolvedValue(false);
    retries[1].run();
    await waitUntil(() => startEnabledServersMock.mock.calls.length > 0);
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);
    expect(retries).toHaveLength(2);
  });

  it('the init response joins deferred services after a completed locked boot and an unlock', async () => {
    isEncryptionLockedMock.mockResolvedValue(true);
    hasUnlockStepMock.mockResolvedValue(true);
    await ensureBackendInitialized();
    expect(startEnabledServersMock).not.toHaveBeenCalled();

    isEncryptionLockedMock.mockResolvedValue(false);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const enteredGate = new Promise<void>(resolve => { entered = resolve; });
    migrateInternalMcpServersMock.mockImplementation(async () => { entered(); await gate; });
    const unlocking = onUnlocked();
    await enteredGate;
    let responded = false;
    const response = initializeRoute(new NextRequest('http://localhost/api/init'));
    void response.then(() => { responded = true; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(responded).toBe(false);
      expect(startEnabledServersMock).not.toHaveBeenCalled();
    } finally {
      release();
      await unlocking;
      await response;
    }
    expect((await response).status).toBe(200);
    expect(migrateInternalMcpServersMock).toHaveBeenCalledTimes(1);
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
  });

  it('the init response propagates deferred startup failure after a completed locked boot', async () => {
    isEncryptionLockedMock.mockResolvedValue(true);
    hasUnlockStepMock.mockResolvedValue(true);
    await ensureBackendInitialized();
    isEncryptionLockedMock.mockResolvedValue(false);
    migrateInternalMcpServersMock.mockRejectedValue(new Error('synthetic shipped-service startup failure'));
    const response = await initializeRoute(new NextRequest('http://localhost/api/init'));
    expect(response.status).toBe(500);
    expect(startEnabledServersMock).not.toHaveBeenCalled();
    expect(schedulerStartMock).not.toHaveBeenCalled();
  });

  it('the init route retains the locked boot path without starting secret-dependent effects', async () => {
    isEncryptionLockedMock.mockResolvedValue(true);
    hasUnlockStepMock.mockResolvedValue(true);
    const response = await initializeRoute(new NextRequest('http://localhost/api/init'));
    expect(response.status).toBe(200);
    expect(migrateInternalMcpServersMock).not.toHaveBeenCalled();
    expect(startEnabledServersMock).not.toHaveBeenCalled();
    expect(schedulerStartMock).not.toHaveBeenCalled();
  });

  it('onUnlocked starts services once and re-kicks durable Persona work on later unlocks', async () => {
    isEncryptionLockedMock.mockResolvedValue(true);
    hasUnlockStepMock.mockResolvedValue(true);

    await ensureBackendInitialized();
    expect(startEnabledServersMock).not.toHaveBeenCalled();

    await onUnlocked();
    expect(migrateInternalMcpServersMock).toHaveBeenCalledTimes(1);
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
    // MCP before scheduler here too.
    expect(startEnabledServersMock.mock.invocationCallOrder[0]).toBeLessThan(
      repairAtWorkMock.mock.invocationCallOrder[0]
    );
    expect(repairAtWorkMock.mock.invocationCallOrder[0]).toBeLessThan(
      startPersonaFlowDispatcherMock.mock.invocationCallOrder[0]
    );
    expect(startPersonaFlowDispatcherMock.mock.invocationCallOrder[0]).toBeLessThan(
      schedulerStartMock.mock.invocationCallOrder[0]
    );

    // MCP/scheduler startup stays once-only, while the idempotent dispatcher +
    // scheduler projection kick runs again to resume work admitted while locked.
    await onUnlocked();
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
    expect(startPersonaFlowDispatcherMock).toHaveBeenCalledTimes(2);
    expect(startPersonaGoalRuntimeMock).toHaveBeenCalledTimes(2);
    expect(reconcilePersonaSchedulerProjectionsMock).toHaveBeenCalledWith(false);
  });

  it('arms automations while it still looks through what Personas did long ago', async () => {
    startPersonaGoalRuntimeMock.mockReturnValue(new Promise(() => undefined));
    repairAtRestMock.mockReturnValue(new Promise(() => undefined));

    await ensureBackendInitialized();
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
    expect(startPersonaGoalRuntimeMock).toHaveBeenCalledTimes(1);
    expect(repairAtRestMock).toHaveBeenCalledTimes(1);
  });

  it('onUnlocked in DEFAULT mode is a no-op (boot already started everything)', async () => {
    // hasUnlockStep=false → DEFAULT mode.
    await onUnlocked();

    expect(startEnabledServersMock).not.toHaveBeenCalled();
    expect(startPersonaFlowDispatcherMock).not.toHaveBeenCalled();
    expect(startPersonaGoalRuntimeMock).not.toHaveBeenCalled();
    expect(schedulerStartMock).not.toHaveBeenCalled();
  });

  it('a later ensureBackendInitialized after unlock does not re-start the services', async () => {
    isEncryptionLockedMock.mockResolvedValue(true);
    hasUnlockStepMock.mockResolvedValue(true);

    await ensureBackendInitialized(); // deferred (locked)
    await onUnlocked(); // starts once
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);

    // e.g. the /api/init route calling in later — must not double-start.
    await ensureBackendInitialized();
    expect(startEnabledServersMock).toHaveBeenCalledTimes(1);
    expect(startPersonaFlowDispatcherMock).toHaveBeenCalledTimes(1);
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
  });

  it('initializes every discovered workspace so inactive automations are armed', async () => {
    await ensureWorkspaceDirs('research');
    mockAppsLookedAfterIn.length = 0;

    await ensureAllWorkspacesInitialized();

    expect(mockAppsLookedAfterIn.sort()).toEqual([DEFAULT_WORKSPACE, 'research'].sort());
    expect(verifyStorageMock).toHaveBeenCalledTimes(2);
    expect(startEnabledServersMock).toHaveBeenCalledTimes(2);
    expect(startPersonaFlowDispatcherMock).toHaveBeenCalledTimes(2);
    expect(schedulerStartMock).toHaveBeenCalledTimes(2);
  });

  describe('a workspace that cannot start yet', () => {
    const armed: string[] = [];
    const failsIn = (workspace: string, times: number) => {
      let left = times;
      verifyStorageMock.mockImplementation(async () => {
        if (getCurrentWorkspace() === workspace && left-- > 0) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      });
    };
    const whileTimePasses = async (condition: () => boolean) => {
      while (!condition()) {
        await new Promise(resolve => setImmediate(resolve));
        await jest.advanceTimersByTimeAsync(100);
      }
    };
    beforeEach(async () => {
      await ensureWorkspaceDirs('research');
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      armed.length = 0;
      schedulerStartMock.mockImplementation(async () => { armed.push(getCurrentWorkspace()); });
    });
    afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

    it('starts by itself once it can, without anybody opening its page', async () => {
      failsIn(DEFAULT_WORKSPACE, 2);
      void ensureAllWorkspacesInitialized();
      await whileTimePasses(() => armed.length === 2);
      expect(armed).toEqual(['research', DEFAULT_WORKSPACE]);
    });

    it('keeps no other one waiting while it goes on failing, and is let go when it is deleted', async () => {
      failsIn('research', Infinity);
      let done = false;
      void ensureAllWorkspacesInitialized().then(() => { done = true; });
      await whileTimePasses(() => verifyStorageMock.mock.calls.length >= 5);
      expect(armed).toEqual([DEFAULT_WORKSPACE]);
      expect(done).toBe(false);

      const letSearchAgain = await runWithWorkspace('research', pauseConversationSearch);
      await fs.rm(getWorkspaceDir('research'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      await whileTimePasses(() => done);
      letSearchAgain();
      expect(await workspaceExists('research')).toBe(false);
    });
  });

  it('starts only the default workspace\'s tool servers at boot; another starts its own when opened, once', async () => {
    await ensureWorkspaceDirs('research');

    const starts: Array<[string, unknown]> = [];
    startEnabledServersMock.mockImplementation(async (options: unknown) => { starts.push([getCurrentWorkspace(), options]); });

    await ensureAllWorkspacesInitialized();

    expect(starts).toEqual(expect.arrayContaining([
      [DEFAULT_WORKSPACE, { onlyAlwaysOn: false }],
      ['research', { onlyAlwaysOn: true }],
    ]));

    starts.length = 0;
    const open = (workspace: string) => runWithWorkspace(workspace, () => initializeRoute(new NextRequest('http://localhost/api/init')));
    await open('research');
    await open('research');
    await open(DEFAULT_WORKSPACE);
    await new Promise(resolve => setImmediate(resolve));

    expect(starts).toEqual([['research', undefined]]);
  });

  it('worker boot unlocks and prepares MCP dependencies without replaying copied background work', async () => {
    process.env.FLUJO_WORKER_MODE = '1';
    await ensureBackendInitialized();
    expect(unlockWorkerSnapshotMock).toHaveBeenCalledTimes(1);
    expect(reinstallWorkspaceMcpServersMock).toHaveBeenCalledTimes(1);
    expect(reinstallWorkspaceMcpServersMock.mock.invocationCallOrder[0]).toBeLessThan(startEnabledServersMock.mock.invocationCallOrder[0]);
    expect(reconcileOrphanedTasksMock).toHaveBeenCalledTimes(1);
    expect(resumeRemoteMcpTasksMock).not.toHaveBeenCalled();
    expect(reconcilePersonaRoleBehaviorsMock).not.toHaveBeenCalled();
    expect(startPersonaFlowDispatcherMock).not.toHaveBeenCalled();
    expect(schedulerStartMock).not.toHaveBeenCalled();
    expect(migrateEnduringAgentDirectoryShardsMock).not.toHaveBeenCalled();
    expect(migrateInternalMcpServersMock).not.toHaveBeenCalled();
    expect(getWorkerBootstrapStatus().state).toBe('ready');
    hasUnlockStepMock.mockResolvedValue(true);
    await onUnlocked();
    expect(startPersonaFlowDispatcherMock).not.toHaveBeenCalled();
    expect(reconcilePersonaSchedulerProjectionsMock).not.toHaveBeenCalled();
  });

  it('a locked worker reports why it is locked and how to fix it', async () => {
    process.env.FLUJO_WORKER_MODE = '1';
    isEncryptionLockedMock.mockResolvedValue(true);
    describeWorkerEncryptionLockMock.mockResolvedValue('Encrypted secrets were found in db/models.json, but the key file is missing.');
    await ensureBackendInitialized();
    expect(getWorkerBootstrapStatus()).toMatchObject({ state: 'locked',
      error: 'Encrypted secrets were found in db/models.json, but the key file is missing.' });
    expect(startEnabledServersMock).not.toHaveBeenCalled();
  });

  it('worker startup failure stays unready and can be retried', async () => {
    process.env.FLUJO_WORKER_MODE = '1';
    reinstallWorkspaceMcpServersMock.mockResolvedValueOnce({ ok: false, servers: [{ name: 'broken', status: 'failed' }] });
    await expect(ensureBackendInitialized()).rejects.toThrow('MCP dependency');
    expect(getWorkerBootstrapStatus().state).toBe('error');
    expect(startEnabledServersMock).not.toHaveBeenCalled();
    await ensureBackendInitialized();
    expect(getWorkerBootstrapStatus().state).toBe('ready');
    expect(schedulerStartMock).not.toHaveBeenCalled();
  });

  it('starts configured worker-local recovery only after all MCP dependencies are ready, once', async () => {
    process.env.FLUJO_WORKER_MODE = '1';
    workerRecoveryConfiguredMock.mockReturnValue(true);
    schedulerStartMock.mockImplementationOnce(async () => {
      expect(getWorkerBootstrapStatus().state).toBe('ready');
    });
    await ensureBackendInitialized(); await ensureBackendInitialized();
    expect(schedulerStartMock).toHaveBeenCalledTimes(1);
    expect(startEnabledServersMock.mock.invocationCallOrder[0]).toBeLessThan(schedulerStartMock.mock.invocationCallOrder[0]);
    expect(startPersonaFlowDispatcherMock).not.toHaveBeenCalled();
    expect(resumeRemoteMcpTasksMock).not.toHaveBeenCalled();
  });

  it('does not start opted-in recovery when worker dependency installation fails', async () => {
    process.env.FLUJO_WORKER_MODE = '1';
    workerRecoveryConfiguredMock.mockReturnValue(true);
    reinstallWorkspaceMcpServersMock.mockResolvedValueOnce({ ok: false, servers: [{ name: 'broken', status: 'failed' }] });
    await expect(ensureBackendInitialized()).rejects.toThrow('MCP dependency');
    expect(schedulerStartMock).not.toHaveBeenCalled();
    expect(getWorkerBootstrapStatus().state).toBe('error');
  });

  it('worker readiness rejects a server whose startup silently failed', async () => {
    process.env.FLUJO_WORKER_MODE = '1';
    workerRecoveryConfiguredMock.mockReturnValue(true);
    getServerStatusMock.mockResolvedValue({ status: 'error', message: 'credential-bearing diagnostic' });
    await expect(ensureBackendInitialized()).rejects.toThrow('MCP startup failed');
    expect(getWorkerBootstrapStatus().state).toBe('error');
    expect(JSON.stringify(getWorkerBootstrapStatus())).not.toContain('credential-bearing diagnostic');
    expect(getWorkerBootstrapStatus().servers).toEqual([expect.objectContaining({ name: 'server-one', status: 'failed',
      reason: expect.objectContaining({ code: 'CONNECT_FAILED' }) })]);
    expect(schedulerStartMock).not.toHaveBeenCalled();
  });

  describe('private-workspace worker with bundled servers (#1369)', () => {
    const bundled = ['flujo', 'filesystem', 'bash', 'browser'];
    const approved = new Set<string>();
    const consentRefusal = { success: false, statusCode: 409, errorType: 'execution-approval', requiresApproval: true,
      errorCode: 'HOST_CONSENT_REQUIRED', error: 'Owner approval required.' };

    beforeEach(() => {
      approved.clear();
      process.env.FLUJO_WORKER_MODE = '1';
      setWorkerBootstrapStatus({ workspace: 'default-workspace' });
      reinstallWorkspaceMcpServersMock.mockResolvedValue({ ok: true,
        servers: bundled.map(name => workerMcpServerReport(name, 'HOST_CONSENT_REQUIRED')) });
      loadServerConfigsMock.mockResolvedValue(bundled.map(name => ({ name, transport: 'stdio', disabled: false })));
      getServerStatusMock.mockImplementation(async (name: string) => approved.has(name) ? { status: 'connected' }
        : { status: 'requires_approval', requiresApproval: true, errorCode: 'HOST_CONSENT_REQUIRED', message: 'Owner approval required.' });
      connectServerMock.mockImplementation(async (name: string) => approved.has(name) ? { success: true } : consentRefusal);
    });

    it('starts a fresh workspace with its servers waiting for approval and says why', async () => {
      await ensureBackendInitialized();
      const status = getWorkerBootstrapStatus();
      expect(status.state).toBe('ready');
      expect(status.servers?.map(server => [server.name, server.status])).toEqual(bundled.map(name => [name, 'waiting']));
      for (const server of status.servers ?? []) {
        if (server.status !== 'waiting') throw new Error('Expected a waiting server.');
        expect(server.reason.code).toBe('HOST_CONSENT_REQUIRED');
        expect(server.reason.message).toBe('This server needs the owner\'s approval before it can run on this worker.');
        expect(server.reason.action).toContain(`/api/mcp/servers/${server.name}/host-consent`);
      }
      // The worker is usable for everything that does not need those servers.
      expect(assertWorkerRequestReady(new Request('http://worker/v1/chat/completions'), 'default-workspace')).toBeNull();
      expect(warnLogMock.mock.calls.map(call => String(call[0])).filter(line => line.includes('HOST_CONSENT_REQUIRED'))).toHaveLength(4);
    });

    it('starts a server approved later without a restart', async () => {
      await ensureBackendInitialized();
      approved.add('filesystem');
      const report = await startApprovedWorkerServer('filesystem');
      expect(report).toEqual({ name: 'filesystem', status: 'ready' });
      const status = getWorkerBootstrapStatus();
      expect(status.state).toBe('ready');
      expect(status.servers?.find(server => server.name === 'filesystem')).toEqual({ name: 'filesystem', status: 'ready' });
      expect(status.servers?.filter(server => server.status === 'waiting').map(server => server.name)).toEqual(['flujo', 'bash', 'browser']);
      expect(reinstallWorkspaceMcpServersMock).toHaveBeenCalledTimes(1);
      expect(connectServerMock).toHaveBeenCalledWith('filesystem');
      expect(connectServerMock).not.toHaveBeenCalledWith('bash');
    });

    it('keeps a real preparation failure in error with a reason and no error text', async () => {
      reinstallWorkspaceMcpServersMock.mockResolvedValueOnce({ ok: false, servers: [
        workerMcpServerReport('flujo', 'HOST_CONSENT_REQUIRED'), workerMcpServerReport('github-tools', 'INSTALL_FAILED'),
      ] });
      await expect(ensureBackendInitialized()).rejects.toThrow('MCP dependency');
      const status = getWorkerBootstrapStatus();
      expect(status.state).toBe('error');
      expect(status.servers).toEqual([
        expect.objectContaining({ name: 'flujo', status: 'waiting' }),
        { name: 'github-tools', status: 'failed', error: 'Installing this server on the worker failed.',
          reason: { code: 'INSTALL_FAILED', message: 'Installing this server on the worker failed.',
            action: 'Check that the worker can reach GitHub and the package registry. Then call /api/init or restart the worker to try again.' } },
      ]);
      expect(warnLogMock.mock.calls.some(call => String(call[0]).includes('"github-tools" is failed (INSTALL_FAILED)'))).toBe(true);
    });
  });
});
