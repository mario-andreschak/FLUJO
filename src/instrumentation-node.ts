/**
 * Node.js-only side of the instrumentation hook (see src/instrumentation.ts).
 *
 * This module is imported exclusively from the `NEXT_RUNTIME === 'nodejs'`
 * branch of register(), so it (and the Node-only backend code it pulls in,
 * e.g. the MCP stdio transport's child_process usage) never reaches the Edge
 * bundle. Importing it at module scope here is fine - the module itself only
 * runs in the Node.js runtime.
 */
import { createLogger, LOG_LEVEL } from '@/utils/logger';
import { migrateWorkspaceLayout } from '@/backend/services/workspace/migration';
import { waitForWorkspaceLayoutReady } from '@/backend/services/workspace/layoutReadiness';
import { assertOwnerStartup } from '@/backend/services/security/ownerStartup';

const log = createLogger('instrumentation');
const announce = createLogger('instrumentation', LOG_LEVEL.INFO);

export const STARTUP_SUCCESS = 'Server startup: all workspaces initialized';
const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 30_000;
const LOOK_FOR_PEOPLE_MS = 2_000;

export function startupRetryDelay(failures: number): number {
  return Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1));
}

const pause = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); });

async function untilItWorks(step: string, run: () => Promise<void>): Promise<void> {
  for (let failures = 1; ; failures += 1) {
    try {
      await run();
      return;
    } catch (error) {
      const wait = startupRetryDelay(failures);
      log.error(`Server startup: ${step} failed (attempt ${failures}); trying again in ${wait / 1000} s`, error);
      await pause(wait);
    }
  }
}

/**
 * Everything FLUJO goes on with by itself has the rights of somebody. While the list of people is not there nobody can be
 * looked up, so all of it stays as it is until the list is back. The first look also notes beside the workspaces that people sign in here.
 */
async function untilPeopleCanBeLookedUp(): Promise<void> {
  const [{ isWorkerMode }, { loadAccountsState }] = await Promise.all([
    import('@/backend/services/workspace/workerMode'), import('@/backend/services/accounts/store'),
  ]);
  if (isWorkerMode()) return;
  while ((await loadAccountsState()).mode === 'damaged') await pause(LOOK_FOR_PEOPLE_MS);
}

/** A Fleet machine whose data folder cannot keep owner-only permissions finds out before any private file is read (#1942). */
async function learnStoragePermissions(): Promise<void> {
  const [{ learnDataFolderPermissions }, { thisMachineKind }, { getDataDir }] = await Promise.all([
    import('@/utils/privateFileMode'), import('@/backend/services/fleet/identity'), import('@/utils/paths'),
  ]);
  const learned = await learnDataFolderPermissions(getDataDir(), { machineKind: thisMachineKind() });
  if (learned.note) announce.warn(`Server startup: ${learned.note}`);
}

export async function initializeNodeRuntime(): Promise<void> {
  await learnStoragePermissions();
  await assertOwnerStartup();
  // Refuse startup when a configured integration was not included in this build.
  const { executionExtensionAdapter } = await import('@/backend/execution/extensions');
  executionExtensionAdapter();
  log.info('Server startup: preparing workspace layout');

  // Start the barrier immediately, but do not make Next's instrumentation hook
  // await a potentially long first-run inventory. In Next 16 the hook can be
  // evaluated lazily by the first request; awaiting here makes the TCP listener
  // accept connections while returning no bytes until every legacy file has
  // been hashed. The shell and the installation-wide readiness endpoint may be
  // served during migration; every data-bearing route still awaits this exact
  // promise through withWorkspaceContext().
  void migrateWorkspaceLayout().catch(() => undefined);

  // A failed preparation is tried again on its own (#1452); the startup sweep
  // waits for the attempt that succeeds instead of giving up with the first.
  void waitForWorkspaceLayoutReady({ deadline: Number.POSITIVE_INFINITY }).then(() => {
    // MCP Apps (#97): bring up the separate-origin sandbox proxy listener only
    // after the storage barrier. If its port is unavailable, the main app stays
    // usable and reports the sandbox error normally.
    void untilItWorks('MCP Apps sandbox proxy start', async () => {
      const { startSandboxServer } = await import('@/backend/mcpApps/sandboxServer');
      startSandboxServer();
    });

    // Fleet (#1883, #1885): the join invite of a machine another FLUJO created,
    // the open lines to linked machines that cannot call this one, resuming
    // machines that were being made and putting idle cloud machines to sleep. A Codex
    // login shared with linked machines follows its refreshes (#1887).
    void untilItWorks('Fleet start', async () => {
      const { isWorkerMode } = await import('@/backend/services/workspace/workerMode');
      if (isWorkerMode()) return;
      const { startFleetRuntime } = await import('@/backend/services/fleet/runtime');
      await startFleetRuntime();
      const { startFleetPower } = await import('@/backend/services/fleet/power');
      startFleetPower();
      const { startLoginRoaming } = await import('@/backend/services/fleet/loginRoaming');
      startLoginRoaming();
    });

    void untilItWorks('package address', async () => {
      const { takeOverAdvancedRegistryAddress } = await import('@/backend/services/registry');
      await takeOverAdvancedRegistryAddress();
    });

    void untilItWorks('new versions', async () => {
      const { startNewVersions } = await import('@/backend/services/newVersions');
      await startNewVersions();
    });

    // While something works here, this computer does not fall asleep by itself.
    void untilItWorks('keeping this computer awake', async () => {
      const { startStayingAwake } = await import('@/backend/services/stayAwake');
      await startStayingAwake();
    });

    // Enumerating all workspaces ensures inactive workspaces still arm
    // automations; slow MCP connections do not hold Next's readiness gate open.
    return untilItWorks('workspace initialization', async () => {
      await untilPeopleCanBeLookedUp();
      const { ensureAllWorkspacesInitialized } = await import('@/backend/init');
      await ensureAllWorkspacesInitialized();
    }).then(() => announce.info(STARTUP_SUCCESS));
  }).catch(error => log.error('Server startup: workspace initialization failed', error));
}
