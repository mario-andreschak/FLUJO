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
import { tellHowToOpen } from '@/backend/startMessage';
import { assertWorkerStartup } from '@/backend/services/security/ownerStartup';
import { untilItWorks } from '@/backend/startup';

const log = createLogger('instrumentation');
const announce = createLogger('instrumentation', LOG_LEVEL.INFO);

const LOOK_FOR_PEOPLE_MS = 2_000;

/**
 * Everything FLUJO goes on with by itself has the rights of somebody. While the list of people is not there nobody can be
 * looked up, so all of it stays as it is until the list is back. The first look also notes beside the workspaces that people sign in here.
 */
async function untilPeopleCanBeLookedUp(): Promise<void> {
  const [{ isWorkerMode }, { loadAccountsState }] = await Promise.all([
    import('@/backend/services/workspace/workerMode'), import('@/backend/services/accounts/store'),
  ]);
  if (isWorkerMode()) return;
  while ((await loadAccountsState()).mode === 'damaged') {
    await new Promise(resolve => { setTimeout(resolve, LOOK_FOR_PEOPLE_MS).unref?.(); });
  }
}

/** A Fleet machine whose data folder cannot keep owner-only permissions finds out before any private file is read (#1942). */
async function learnStoragePermissions(): Promise<void> {
  const [{ learnDataFolderPermissions }, { thisMachineKind }, { getDataDir }] = await Promise.all([
    import('@/utils/privateFileMode'), import('@/backend/services/fleet/identity'), import('@/utils/paths'),
  ]);
  const learned = await learnDataFolderPermissions(getDataDir(), { machineKind: thisMachineKind() });
  if (learned.note) announce.warn(`Server startup: ${learned.note}`);
}

/** Libraries ask for the report about this process to learn on which Linux they are. With the names of all connections in it, FLUJO stood still for a third of a second. */
function keepProcessReportQuick(): void {
  Object.assign(process.report, { excludeNetwork: true });
}

export async function initializeNodeRuntime(): Promise<void> {
  keepProcessReportQuick();
  await learnStoragePermissions();
  assertWorkerStartup();
  // Refuse startup when a configured integration was not included in this build.
  const { executionExtensionAdapter } = await import('@/backend/execution/extensions');
  executionExtensionAdapter();
  const { learnWhoCallsTheContainer } = await import('@/backend/services/security/containerCallers');
  void untilItWorks('who calls the container', learnWhoCallsTheContainer);
  const { announceLostWithContainer } = await import('@/backend/services/workspace/lostWithContainer');
  void untilItWorks('what the container keeps', announceLostWithContainer);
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
    tellHowToOpen();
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

    void untilItWorks('what this start worked with', async () => {
      const { noteThisStart } = await import('@/backend/services/theStart');
      await noteThisStart();
    });

    void untilItWorks('new versions', async () => {
      const { startNewVersions } = await import('@/backend/services/newVersions');
      await startNewVersions();
    });

    // Tells the phones of the people what waits for them, also while no page is open.
    void untilItWorks('messages to phones', async () => {
      const { isWorkerMode } = await import('@/backend/services/workspace/workerMode');
      if (isWorkerMode()) return;
      const { startPhones } = await import('@/backend/services/phones');
      const { wordsFor } = await import('@/app/phone/wordsForPhones');
      await startPhones(wordsFor);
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
    }).then(async () => {
      log.info('Server startup: all workspaces initialized');
      const { isWorkerMode } = await import('@/backend/services/workspace/workerMode');
      if (isWorkerMode()) return;
      const { fetchToolBrowser } = await import('@/backend/services/toolBrowser');
      await untilItWorks('looking for the browser of the browser app', fetchToolBrowser);
    });
  }).catch(error => log.error('Server startup: workspace initialization failed', error));
}
