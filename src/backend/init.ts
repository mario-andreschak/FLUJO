import { Cron } from 'croner';
import { deleteCollection, verifyStorage } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { mcpService } from '@/backend/services/mcp';
import { settleMcpRuntimeRetirements } from '@/backend/services/mcp/connection';
import { endStdioServersNow } from '@/backend/services/mcp/stdioProcess';
import { armIdleToolServerSweep } from '@/backend/services/mcp/idleToolServerSweep';
import { tidyUpWhenDiskIsShort } from '@/backend/services/storageCare';
import { sweepUnsavedRunStores } from '@/backend/execution/flow/stepToolResults';
import { flushStatisticsEvents, packStatistics, replayStatisticsEvents } from '@/backend/services/statistics';
import { sweepAbandonedUploads } from '@/backend/services/uploads';
import { sweepUnfinished } from '@/backend/services/workspace/unfinishedFolders';
import { startConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { learnRunOwner } from '@/backend/execution/flow/runOwner';
import { closeConversationSearch, startConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { startConversationTrash } from '@/backend/execution/flow/conversationTrash';
import { packModelTurns } from '@/backend/execution/flow/modelTurnPacking';
import { forgetLeftoverHistories } from '@/backend/services/sharedItems/forgetHistory';
import { clearExpiredTrash } from '@/backend/services/trash';
import { cleanEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { packFinishedTasks, reconcileOrphanedTasks } from '@/backend/services/subflowTasks';
import { loadAgentCapacitySettings } from '@/backend/services/agentCapacity';
import { refreshSpotlightServers } from '@/backend/services/spotlight';
import { getSchedulerService } from '@/backend/services/scheduler';
import { describeWorkerEncryptionLock, getEncryptionStatus, hasUnlockStep, isEncryptionLocked } from '@/utils/encryption/secure';
import { allWaitingSaves, tryWaitingSavesNow } from '@/utils/durableSave';
import { hasLauncher, talkToLauncher } from '@/backend/launcher';
import { beginOwnPrograms, ownProgramsEnded } from '@/backend/ownPrograms';
import { createLogger } from '@/utils/logger';
import { openCollectionIndexes } from '@/utils/storage/collectionIndex';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { lookWhenSaved } from '@/utils/storage/lookWhenSaved';
import { AgentNotReadableError } from '@/backend/services/flow/agentNotReadable';
import { adoptSavedModelForDefaultAgent, ensureDefaultFlujoAgent } from '@/backend/services/flow/defaultAgent';
import {
  pruneWorkspacePersonaLeaseHistories,
  reconcilePersonaRoleBehaviors,
  repairPersonasAtRest,
  repairPersonasAtWork,
  runPersonaRuntimeRetentionSweep,
  startPersonaFlowDispatcher,
  startPersonaGoalRuntime,
  stopPersonaGoalRuntime,
  sweepMemoryCandidates,
} from '@/backend/services/enduringAgents';
import { migrateShippedMcpServers } from '@/backend/services/mcp/shippedServerMigration';
import {
  startToolServersOfOpenedWorkspace,
  startToolServersOnFirstUse,
  toolServersWaitForFirstUse,
} from '@/backend/services/mcp/workspaceToolServerStart';
import { migrateEnduringAgentDirectoryShards } from '@/backend/services/enduringAgents/directoryShardingMigration';
import { expireMcpRemoteTasks } from '@/backend/services/mcp/remoteTaskStore';
import { resumeRemoteMcpTasks } from '@/backend/services/mcp/remoteTaskResume';
import { untilItWorks } from '@/backend/startup';
import { migrateWorkspaceLayout } from '@/backend/services/workspace/migration';
import { endPrograms } from '@/backend/services/newVersions/programs';
import { endToolBrowserFetch } from '@/backend/services/toolBrowser';
import { isWorkerMode, setWorkerBootstrapStatus } from '@/backend/services/workspace/workerMode';
import { START_AGAIN } from '../../bin/versions.mjs';
import {
  DEFAULT_WORKSPACE,
  ensureWorkspaceDirs,
  getCurrentWorkspace,
  listKnownWorkspaceNames,
  listWorkspaces,
  runWithWorkspace,
  workspaceDeletedAt,
  workspaceExists,
} from '@/utils/workspace';

const log = createLogger('backend/init');

declare global {
  // The in-flight (or settled) initialization promise. Global-backed so the
  // startup hook (instrumentation) and the /api/init route share the SAME run
  // instead of each kicking off their own server-startup sweep and racing.
  var __flujo_init_promise: Promise<void> | undefined;
  // The in-flight (or settled) secret-dependent startup promise (MCP sweep +
  // scheduler arm). Global-backed and memoized so that both the boot path
  // (runInitialization) and the unlock transition (onUnlocked) drive it exactly
  // once per process — neither double-starts servers nor double-arms triggers.
  // Deliberately NOT captured by __flujo_init_promise: while USER encryption is
  // locked this work is skipped at boot and only runs later, at unlock.
  var __flujo_secret_services_promise: Promise<void> | undefined;
  // The hourly run-resource retention sweep cron (issue #251). Global-guarded so
  // Next.js hot-reload / duplicate module instantiation can't arm it twice
  // (mirrors __flujo_run_resources / the scheduler singletons).
  var __flujo_retention_cron: Cron | undefined;
  // Every-minute Human step sweep (#1095): deadlines and saved answers to pick up.
  var __flujo_human_task_cron: Cron | undefined;
  // Every-minute chat goal sweep (#1225): goals to pick up after a restart or a wait.
  var __flujo_chat_goal_cron: Cron | undefined;
  var __flujo_go_on_cron: Cron | undefined;
  var __flujo_backup_cron: Cron | undefined;
  var __flujo_deletion_cron: Cron | undefined;
  var __flujo_chat_import_cron: Cron | undefined;
  var __flujo_app_installation_cron: Cron | undefined;
  var __flujo_workflow_cron: Cron | undefined;
  var __flujo_ultrateam_cron: Cron | undefined;
  var __flujo_meeting_cron: Cron | undefined;
  var __flujo_subflow_task_retention_cron: Cron | undefined;
  var __flujo_model_turn_packing_cron: Cron | undefined;
  // Hourly retention/expiry sweep for durable REMOTE MCP task records (#404).
  var __flujo_mcp_remote_task_retention_cron: Cron | undefined;
  // Hourly snapshot storage cleanup cron (issue #414). Global-guarded so
  // Next.js hot-reload / duplicate module instantiation can't arm it twice.
  // The cleanup respects the retention policy and automatically compacts git history.
  var __flujo_snapshot_cleanup_cron: Cron | undefined;
  // Memory upkeep of every Persona (issues #452 and #465).
  var __flujo_memory_lifecycle_cron: Cron | undefined;
  // Default-off, irreversible Persona lease-history pruning sweep (issue #478).
  var __flujo_persona_lease_history_pruning_cron: Cron | undefined;
  // Persona history cleanup sweep (issue #481): measures, then cleans up by itself.
  var __flujo_persona_runtime_retention_cron: Cron | undefined;
  // Closed Persona runtime-event segment retention (issue #482).
  var __flujo_persona_runtime_event_retention_cron: Cron | undefined;
  // Workspaces (#406): per-workspace copies of the two memos above, for every
  // workspace OTHER than the default. The default workspace keeps using the
  // original globals, so existing callers and tests are untouched.
  var __flujo_workspace_init_promises: Map<string, Promise<void>> | undefined;
  var __flujo_workspace_secret_promises: Map<string, Promise<void>> | undefined;
  var __flujo_workspace_starts: Map<string, Set<Promise<void>>> | undefined;
  // Issue #413: process shutdown hooks are armed once per process, and the
  // teardown itself is memoized so several signals arriving together (SIGINT then
  // SIGTERM from a supervisor) share ONE teardown instead of racing two.
  var __flujo_shutdown_hooks_registered: boolean | undefined;
  var __flujo_shutdown_promise: Promise<void> | undefined;
}

/** Hard cap on how long MCP teardown may delay process exit. */
const SHUTDOWN_TIMEOUT_MS = 20_000;
/** What of it a disk that does not answer may take, so that there is time left to end the tools. */
const LAST_SAVE_MS = 5_000;
/** Windows ends every program of a closed window after five seconds; the launcher needs the rest of them. */
const CLOSED_WINDOW_SAVE_MS = 3_000;

/**
 * Tear down process-owned background services (issue #413).
 *
 * Before this existed FLUJO had no MCP shutdown at all: on SIGTERM/SIGINT every
 * stdio server child - and everything those had spawned - was simply abandoned to
 * the OS, which reparents rather than kills. Repeated start/stop cycles therefore
 * accumulated orphaned server trees until the machine was rebooted.
 *
 * Every workspace is torn down, because MCP runtimes are workspace-scoped (#406).
 * Memoized and never rejects: shutdown must be safe to call from several signal
 * handlers at once and must not be derailed by one uncooperative server.
 */
export function shutdownBackendServices(reason: string): Promise<void> {
  if (global.__flujo_shutdown_promise) return global.__flujo_shutdown_promise;
  const promise = (async () => {
    log.info(`Shutting down backend services (${reason})`);
    endPrograms();
    const downloadEnded = endToolBrowserFetch();
    global.__flujo_app_installation_cron?.stop();
    const activitySaved = saveActivity();
    if (isWorkerMode()) {
      await import('@/backend/services/workspace/workerMcpServers')
        .then(worker => worker.stopWorkerMcpRecheck())
        .catch(error => log.warn('Could not stop worker MCP server checks:', error));
    }
    let workspaces: string[];
    try {
      workspaces = (await listWorkspaces()).map(w => w.name);
    } catch {
      workspaces = [DEFAULT_WORKSPACE];
    }
    await Promise.all([saveIndexesNow(), ...workspaces.map(async workspace => {
      try {
        runWithWorkspace(workspace, () => stopPersonaGoalRuntime());
        await Promise.all([
          runWithWorkspace(workspace, () => flushStatisticsEvents()),
          import('@/backend/services/mcp/appInstallations').then(({ pauseInstallations }) => runWithWorkspace(workspace, pauseInstallations)),
          runWithWorkspace(workspace, () => closeConversationSearch()),
          runWithWorkspace(workspace, () => mcpService.disconnectAll(reason)),
        ]);
      } catch (error) {
        log.warn(`MCP teardown failed for workspace ${workspace}:`, error);
      }
    })]);
    // A server that stopped by itself started its cleanup without anyone
    // waiting. Finish it here, while the process may still run async work.
    await settleMcpRuntimeRetirements();
    await activitySaved;
    await saveIndexesNow();
    await downloadEnded;
    await ownProgramsEnded();
  })().catch(error => {
    log.warn('Backend shutdown encountered an error:', error);
  });
  global.__flujo_shutdown_promise = promise;
  return promise;
}

const saveActivity = () => import('@/backend/services/fleet/events')
  .then(fleet => fleet.flushFleetEvents())
  .catch(error => log.warn('Could not save the Fleet activity:', error));

async function saveOnceMore(): Promise<void> {
  if (allWaitingSaves().length) await Promise.race([tryWaitingSavesNow(), new Promise(resolve => setTimeout(resolve, LAST_SAVE_MS))]);
}

function stopFlujo(reason: string, code = 0): void {
  log.info(`Received ${reason}; tearing down MCP servers before exit`);
  const timeout = new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      log.warn(`Shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms; exiting anyway`);
      resolve();
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref?.();
  });
  void Promise.race([saveOnceMore().then(() => shutdownBackendServices(reason)), timeout]).then(endStdioServersNow).finally(() => {
    process.exit(code);
  });
}

/**
 * With the little time a closed window leaves, FLUJO only saves. It does not end with 0, so its launcher ends the tools with
 * all they started as soon as FLUJO is gone (bin/server-stop.mjs).
 */
function closeWithItsWindow(): void {
  log.info('The window was closed; saving');
  const saved = Promise.allSettled([saveOnceMore(), saveActivity(), saveIndexesNow()]);
  void Promise.race([saved, new Promise(resolve => setTimeout(resolve, CLOSED_WINDOW_SAVE_MS))]).then(() => process.exit(1));
}

/** Ends this FLUJO the ordinary way; its launcher starts it again, as the version chosen by then (bin/keeper.mjs). */
export const startAgain = () => stopFlujo('a change of version', START_AGAIN);

/**
 * Arm SIGINT/SIGTERM/SIGHUP handlers that tear down MCP servers before exit.
 *
 * The handlers exit the process themselves: installing a signal listener
 * suppresses Node's default terminate behaviour, so failing to exit would turn
 * Ctrl+C into "nothing happens". The timeout race guarantees a wedged server can
 * delay exit but never prevent it: a server that still runs then is ended with
 * everything it started. They stay armed: Ctrl+C arrives twice, from the terminal
 * and from the launcher, and a second signal without a listener would end the
 * process in the middle of the teardown.
 *
 * Ctrl+C also reaches the launcher, which may have to say first what is not saved yet. FLUJO then leaves it to its launcher.
 */
function registerProcessShutdownHooks(): void {
  if (global.__flujo_shutdown_hooks_registered) return;
  global.__flujo_shutdown_hooks_registered = true;

  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
  if (process.platform === 'win32') process.on('SIGHUP', closeWithItsWindow);
  else signals.push('SIGHUP');

  const isLaunched = hasLauncher();
  for (const signal of signals) {
    try {
      process.on(signal, () => { if (signal !== 'SIGINT' || !isLaunched) stopFlujo(signal); });
    } catch (error) {
      log.debug(`Could not arm ${signal} shutdown hook:`, error);
    }
  }
  if (isLaunched) talkToLauncher({ stop: stopFlujo });
  log.info(`Armed process shutdown hooks (${signals.join(', ')})`);
}

// --- Per-workspace startup memos --------------------------------------------
// Startup is per workspace: each one has its own MCP servers to connect and its
// own planned executions to arm. Reading/writing the memo through these helpers
// keeps the default workspace on the original global (so
// `global.__flujo_init_promise = undefined` still resets it) while giving any
// other workspace an independent, equally memoized startup.

function getMemo(kind: 'init' | 'secret'): Promise<void> | undefined {
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) {
    return kind === 'init'
      ? global.__flujo_init_promise
      : global.__flujo_secret_services_promise;
  }
  const map =
    kind === 'init'
      ? global.__flujo_workspace_init_promises
      : global.__flujo_workspace_secret_promises;
  return map?.get(workspace);
}

function setMemo(kind: 'init' | 'secret', promise: Promise<void> | undefined): void {
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) {
    if (kind === 'init') global.__flujo_init_promise = promise;
    else global.__flujo_secret_services_promise = promise;
    return;
  }
  const map =
    kind === 'init'
      ? (global.__flujo_workspace_init_promises ??= new Map())
      : (global.__flujo_workspace_secret_promises ??= new Map());
  if (promise) map.set(workspace, promise);
  else map.delete(workspace);
}

/**
 * Arm FLUJO's upkeep once per process. `unref: true` keeps a job from holding
 * the Node process alive; the global guards survive hot-reload. Nothing is
 * removed because it is old: when the disk is nearly full, what belongs to no
 * chat any more goes, oldest first.
 */
const resumeInstallationsHere = async () => {
  const { resumeInterruptedInstallations } = await import('@/backend/services/mcp/appInstallations');
  return resumeInterruptedInstallations();
};
const resumeAppInstallations = () => sweepEveryWorkspace('app installation', resumeInstallationsHere);

const sweepDeletedWorkspaces = () => import('@/backend/services/workspace/workspaceDeletion')
  .then(({ clearExpiredWorkspaces }) => clearExpiredWorkspaces())
  .catch(error => log.warn('Workspaces that were deleted long ago are removed with the next hourly sweep:', error));

const followRenamesHere = async () => {
  const { followServerRenames } = await import('@/backend/services/mcp/serverRename');
  return followServerRenames();
};
const followAppRenames = () => sweepEveryWorkspace('app rename', followRenamesHere);

function armRetentionSweep(): void {
  // Human steps (#1095): a deadline must hold even when nobody looks, and a saved answer
  // must not be lost when FLUJO stopped before the run went on. Once now, then every minute.
  if (!global.__flujo_human_task_cron) {
    const sweepHumanSteps = (full: boolean) => sweepEveryWorkspace('Human step', async () => {
      const { sweepHumanTasks } = await import('@/backend/services/humanTasks/humanTaskSweep');
      return sweepHumanTasks(new Date(), { full });
    });
    global.__flujo_human_task_cron = new Cron('* * * * *', { unref: true }, () => { void sweepHumanSteps(false); });
    void sweepHumanSteps(true);
    log.info('Armed Human step sweep (every minute)');
  }
  // Chat goals (#1225): a goal goes on after a restart, after a failed turn's wait, and
  // when FLUJO was too busy to start its next turn. Once now, then every minute.
  if (!global.__flujo_chat_goal_cron) {
    const sweepGoals = () => sweepEveryWorkspace('chat goal', async () => {
      const { sweepChatGoals } = await import('@/backend/services/chatGoals/chatGoalRuntime');
      return sweepChatGoals();
    });
    global.__flujo_chat_goal_cron = new Cron('* * * * *', { unref: true }, () => { void sweepGoals(); });
    void sweepGoals();
    log.info('Armed chat goal sweep (every minute)');
  }
  if (!global.__flujo_chat_import_cron) {
    const sweepChatImports = () => sweepEveryWorkspace('chat-import', async () => {
      const { resumeBringingIn } = await import('@/backend/services/otherChats');
      return resumeBringingIn();
    });
    global.__flujo_chat_import_cron = new Cron('* * * * *', { unref: true }, () => { void sweepChatImports(); });
    void sweepChatImports();
    log.info('Armed chat import sweep (every minute)');
  }

  // Chats that FLUJO worked on when it ended go on by themselves. Once now, then every
  // minute, because another FLUJO that uses the same data can end at any time.
  if (!global.__flujo_go_on_cron) {
    const sweepChats = (full: boolean) => sweepEveryWorkspace('chat that was cut off', async () => {
      const { goOnAfterRestart } = await import('@/backend/services/pendingInputs/goOnAfterRestart');
      return goOnAfterRestart({ full });
    });
    global.__flujo_go_on_cron = new Cron('* * * * *', { unref: true }, () => { void sweepChats(false); });
    void sweepChats(true);
    log.info('Armed sweep of chats that were cut off (every minute)');
  }
  if (!global.__flujo_backup_cron) {
    const sweepBackups = () => sweepEveryWorkspace('backup', async () => {
      const { resumeInterruptedBackups } = await import('@/backend/services/backups');
      return resumeInterruptedBackups();
    });
    global.__flujo_backup_cron = new Cron('* * * * *', { unref: true }, () => { void sweepBackups(); });
    void sweepBackups();
    log.info('Armed backup sweep (every minute)');
  }
  if (!global.__flujo_deletion_cron) {
    const sweepDeletions = () => sweepEveryWorkspace('deletion', async () => {
      if (isWorkerMode() || process.env.FLUJO_OWNER_AUTH_FILE !== undefined || await isEncryptionLocked()) return { resumed: 0 };
      const [{ getExposureMode }, { loadAccountsState }] = await Promise.all([
        import('@/utils/http/exposureMode'),
        import('@/backend/services/accounts/store'),
      ]);
      if (getExposureMode() !== 'localhost' || (await loadAccountsState()).mode !== 'off') return { resumed: 0 };
      const [{ resumeInterruptedDeletions }, { localHandsOfWorkspace }] = await Promise.all([
        import('@/backend/services/trash/deletions'),
        import('@/app/api/deletions/addresses'),
      ]);
      return resumeInterruptedDeletions(localHandsOfWorkspace(getCurrentWorkspace()));
    });
    global.__flujo_deletion_cron = new Cron('* * * * *', { unref: true }, () => { void sweepDeletions(); });
    void sweepDeletions();
    log.info('Armed deletion sweep (every minute)');
  }
  // An update or installation of an app goes on after a restart, right before the apps start.
  if (!global.__flujo_app_installation_cron) {
    global.__flujo_app_installation_cron = new Cron('* * * * *', { unref: true }, () => {
      void resumeAppInstallations();
      void followAppRenames();
    });
    log.info('Armed app installation sweep (every minute)');
  }
  // Ultracode workflows (#1706): a run FLUJO was running when it stopped goes on by
  // itself, replaying its finished helpers from the run log. Once now, then every minute.
  if (!global.__flujo_workflow_cron) {
    const sweepWorkflows = () => sweepEveryWorkspace('workflow', async () => {
      const { resumeInterruptedWorkflowRuns } = await import('@/backend/execution/flow/ultracode/workflowEngine');
      return resumeInterruptedWorkflowRuns();
    });
    global.__flujo_workflow_cron = new Cron('* * * * *', { unref: true }, () => { void sweepWorkflows(); });
    void sweepWorkflows();
    log.info('Armed workflow sweep (every minute)');
  }
  // Ultrateams (#1706): a team goes on after a restart, and its messages reach their chat. Once now, then every minute.
  if (!global.__flujo_ultrateam_cron) {
    const sweepTeams = () => sweepEveryWorkspace('Ultrateam', async () => {
      const { sweepUltrateamRuntime } = await import('@/backend/services/ultrateam');
      return sweepUltrateamRuntime();
    });
    global.__flujo_ultrateam_cron = new Cron('* * * * *', { unref: true }, () => { void sweepTeams(); });
    void sweepTeams();
    log.info('Armed Ultrateam sweep (every minute)');
  }
  // Meetings and second opinions: one that was running goes on or ends with a reason, and its answers reach their chat.
  if (!global.__flujo_meeting_cron) {
    const sweepMeetings = () => sweepEveryWorkspace('meeting', async () => {
      const { meetingEngine } = await import('@/backend/execution/meeting');
      return meetingEngine.healMeetings();
    });
    global.__flujo_meeting_cron = new Cron('* * * * *', { unref: true }, () => { void sweepMeetings(); });
    void sweepMeetings();
    log.info('Armed meeting sweep (every minute)');
  }
  if (!global.__flujo_retention_cron) {
    // Antigravity before #1478 copied the Google sign-in into each workspace; a crashed run could leave a copy.
    void import('@/backend/services/model/adapters/antigravityAcpProfile')
      .then(({ removePrintModeAntigravityTrees }) => removePrintModeAntigravityTrees())
      .catch(error => log.warn('Old Antigravity run folders are removed the next time Antigravity is used:', error));
    // A Persona recovery that was killed leaves its unfinished copy behind.
    const sweepRecoveries = () => import('@/backend/services/enduringAgents/personaRecoveryRestore')
      .then(({ removeAbandonedPersonaRecoveries }) => lookWhenSaved('Persona recovery', removeAbandonedPersonaRecoveries))
      .catch(error => log.warn('Unfinished Persona recoveries are removed on the next hourly sweep:', error));
    void sweepRecoveries();
    // Usage records make room only when removing leftovers was not enough.
    const makeRoomAndAddUpUsage = () => sweepEveryWorkspace('nearly full disk', () => tidyUpWhenDiskIsShort())
      .then(() => sweepWhereSaved('finished day of usage numbers', () => packStatistics()));
    // Now too: FLUJO may never be open at a full hour, and after an update there can be a year of old days to add up.
    void makeRoomAndAddUpUsage();
    const tidyChats = () => sweepEveryWorkspace('saved chat', async () => {
      const { noteWhoWasHere } = await import('@/backend/execution/flow/chatSetup/lastChoices');
      await noteWhoWasHere();
      const { tidySavedChats } = await import('@/backend/execution/flow/savedChatUpkeep');
      return tidySavedChats();
    });
    void tidyChats();
    global.__flujo_retention_cron = new Cron('0 * * * *', { unref: true }, () => {
      void sweepRecoveries();
      void makeRoomAndAddUpUsage();
      void tidyChats();
      void sweepUnfinished();
      void sweepDeletedWorkspaces();
      void sweepWhereSaved('unsaved-run tool result', () => sweepUnsavedRunStores());
      void sweepWhereSaved('abandoned upload', () => sweepAbandonedUploads());
    });
    log.info('Armed hourly upkeep of stored files');
  }
  if (!global.__flujo_subflow_task_retention_cron) {
    global.__flujo_subflow_task_retention_cron = new Cron('0 * * * *', { unref: true }, () => {
      void sweepWhereSaved('detached subflow task', () => packFinishedTasks());
    });
  }
  if (!global.__flujo_model_turn_packing_cron) {
    global.__flujo_model_turn_packing_cron = new Cron('23 * * * *', { unref: true, protect: true },
      () => sweepWhereSaved('archived request', () => packModelTurns()));
  }
  // Remote MCP task records (#404) are workspace-owned too. One the server no longer keeps is marked as expired.
  if (!global.__flujo_mcp_remote_task_retention_cron) {
    global.__flujo_mcp_remote_task_retention_cron = new Cron('0 * * * *', { unref: true }, () => {
      void sweepEveryWorkspace('remote MCP task', () => expireMcpRemoteTasks());
    });
  }
  // Earlier states of files: the oldest go when their room is needed.
  if (!global.__flujo_snapshot_cleanup_cron) {
    global.__flujo_snapshot_cleanup_cron = new Cron('0 * * * *', { unref: true }, () => {
      void sweepWhereSaved('earlier files', cleanEarlierFiles);
    });
    log.info('Armed the hourly care for earlier files');
  }
  // Memory upkeep (#452, #465): expiry, auto-promotion, conflict repair and merging duplicates.
  // A working Persona is left alone and gets its turn with one of the next passes.
  if (!global.__flujo_memory_lifecycle_cron) {
    global.__flujo_memory_lifecycle_cron = new Cron(
      '*/10 * * * *',
      { unref: true, protect: true },
      () => sweepEveryWorkspace('memory upkeep', () => sweepMemoryCandidates()),
    );
    log.info('Armed memory upkeep (every 10 minutes)');
  }
  // Lease-history pruning (issue #478) deletes only while the workspace's
  // measured Persona cleanup (#481) is active, rechecked before every delete.
  if (!global.__flujo_persona_lease_history_pruning_cron) {
    global.__flujo_persona_lease_history_pruning_cron = new Cron(
      '31 * * * *',
      { unref: true },
      () => {
        void sweepWhereSaved(
          'Persona lease-history pruning',
          () => pruneWorkspacePersonaLeaseHistories(),
        );
      },
    );
    log.info('Armed Persona lease-history pruning sweep (hourly)');
  }
  // Persona history cleanup (issue #481) is armed unconditionally. Each
  // workspace measures first and switches cleanup on and off by itself; the
  // runner prevents overlap per workspace and re-authorizes every write.
  if (!global.__flujo_persona_runtime_retention_cron) {
    global.__flujo_persona_runtime_retention_cron = new Cron(
      '47 * * * *',
      { unref: true },
      () => {
        void sweepWhereSaved(
          'Persona runtime retention',
          () => runPersonaRuntimeRetentionSweep(),
        );
      },
    );
    log.info('Armed Persona runtime retention sweep (hourly)');
  }
}

/**
 * Run a retention sweep once per workspace (#406).
 *
 * The crons are process-wide (armed once), but the data they prune is
 * workspace-owned, so the sweep is executed inside each workspace's context in
 * turn. One workspace's failure must not stop the others from being swept.
 */
async function sweepEveryWorkspace(label: string, sweep: () => Promise<unknown>): Promise<void> {
  let workspaces: string[];
  try {
    workspaces = await listKnownWorkspaceNames();
  } catch (error) {
    log.warn(`Could not enumerate workspaces for the ${label} retention sweep:`, error);
    workspaces = [DEFAULT_WORKSPACE];
  }
  for (const workspace of workspaces) {
    try {
      await runWithWorkspace(workspace, sweep);
    } catch (error) {
      log.warn(`${label} retention sweep failed for workspace ${workspace}:`, error);
    }
  }
}

/** The same for a job that has nothing to do where nothing was saved since it ran last. */
function sweepWhereSaved(label: string, sweep: () => Promise<unknown>): Promise<void> {
  return sweepEveryWorkspace(label, () => lookWhenSaved(label, sweep));
}

/**
 * Run server-side startup tasks exactly once per process: verify storage and
 * (unless USER encryption is locked) start all enabled MCP servers and arm the
 * scheduler.
 *
 * Memoized via a global promise so it is safe to call from multiple places
 * (the instrumentation startup hook and the /api/init route) without racing or
 * double-connecting servers. On failure the memo is cleared so a later caller
 * can retry.
 */
export function ensureBackendInitialized(): Promise<void> {
  const existing = getMemo('init');
  if (existing) return existing;
  const promise = runInitialization().catch(error => {
    // Allow a subsequent call (e.g. the /api/init route) to retry after a
    // failed startup instead of being stuck with a permanently rejected memo.
    setMemo('init', undefined);
    setWorkerBootstrapStatus({ state: 'error', error: error instanceof Error ? error.message : 'Worker initialization failed.' });
    throw error;
  });
  setMemo('init', promise);
  return promise;
}

/** For a page that shows what is known already: it starts what waits for the start, and does not wait for it. */
export function startBackendInBackground(): void {
  void ensureBackendInitialized().catch(error => log.warn('The start failed and is tried again with the next request:', error));
}

/**
 * Initialize a specific workspace (#406). The default workspace is initialized
 * at process startup; any other workspace is initialized lazily the first time a
 * request selects it, so its MCP servers connect and its triggers arm without
 * requiring a restart — and without a workspace nobody uses costing anything.
 */
export function ensureWorkspaceInitialized(workspace: string): Promise<void> {
  const start = initializeWorkspace(workspace);
  const starts = global.__flujo_workspace_starts ??= new Map<string, Set<Promise<void>>>();
  const ofWorkspace = starts.get(workspace) ?? new Set();
  starts.set(workspace, ofWorkspace.add(start));
  const leave = () => {
    ofWorkspace.delete(start);
    if (ofWorkspace.size === 0 && starts.get(workspace) === ofWorkspace) starts.delete(workspace);
  };
  start.then(leave, leave);
  return start;
}

/** What is starting in this workspace has ended, well or not. Until then it writes into its folder. */
export async function workspaceStartsEnded(workspace: string): Promise<void> {
  await Promise.allSettled(global.__flujo_workspace_starts?.get(workspace) ?? []);
}

function initializeWorkspace(workspace: string): Promise<void> {
  return runWithWorkspace(workspace, async () => {
    await ensureWorkspaceDirs(workspace);
    startConversationIndex();
    void openCollectionIndexes();
    startConversationTrash();
    if (!isWorkerMode()) startConversationSearch();
    void clearExpiredTrash().then(forgetLeftoverHistories)
      .then(() => deleteCollection(StorageKey.MEMORY_EMBEDDINGS))
      .catch(error => log.warn('Could not clear the trash yet', error));
    await ensureBackendInitialized();
  });
}

/** A deleted workspace is back: what was closed with it opens again. */
export function startWorkspaceAgain(workspace: string): Promise<void> {
  global.__flujo_workspace_init_promises?.delete(workspace);
  global.__flujo_workspace_secret_promises?.delete(workspace);
  return ensureWorkspaceInitialized(workspace);
}

/**
 * Initialize every workspace discovered at process start.
 *
 * Automations are workspace-owned background work, so waiting until a user
 * opens a tab would leave schedules and webhooks in inactive workspaces
 * unarmed. Workspaces are initialized one after the other to avoid a startup
 * stampede; one that cannot start yet (a full disk, for example) is tried again
 * by itself while the others go on, and this resolves once all of them run.
 * Failure of the installation-wide layout barrier or workspace enumeration
 * still rejects.
 * Only the default workspace starts its tool servers here; the others start
 * theirs when opened or first used (workspaceToolServerStart.ts).
 */
export async function ensureAllWorkspacesInitialized(): Promise<void> {
  await migrateWorkspaceLayout();
  void sweepUnfinished();
  void sweepDeletedWorkspaces();
  if (isWorkerMode()) {
    const { restoreConfiguredWorkerSnapshot } = await import('@/backend/services/workspace/snapshotRestore');
    const snapshot = await restoreConfiguredWorkerSnapshot();
    if (!snapshot) throw new Error('Worker snapshot was not restored.');
    await ensureWorkspaceInitialized(snapshot.workspace);
    return;
  }
  const workspaces = await listWorkspaces();
  startToolServersOnFirstUse(workspaces.map(workspace => workspace.name));
  const starting: Promise<void>[] = [];
  for (const { name } of workspaces) {
    await new Promise<void>(tried => {
      starting.push(untilItWorks(`workspace initialization of ${name}`, async () => {
        try {
          if (name === DEFAULT_WORKSPACE || await workspaceExists(name)) await ensureWorkspaceInitialized(name);
        } finally {
          tried();
        }
      }));
    });
  }
  await Promise.all(starting);
}

async function runInitialization(): Promise<void> {
  // Workspaces (#406): move/create <data root>/workspaces/default-workspace/*
  // BEFORE anything opens a path. Every storage, MCP and scheduler path is now
  // resolved inside a workspace, so running this first is what guarantees no
  // component ever reads or writes the legacy root layout mid-migration. It
  // rejects on an unresolvable source/destination conflict, which correctly
  // aborts startup rather than risking two divergent copies of the user's data.
  await migrateWorkspaceLayout();
  if (isWorkerMode()) {
    const { restoreConfiguredWorkerSnapshot, unlockWorkerSnapshot } = await import('@/backend/services/workspace/snapshotRestore');
    const snapshot = await restoreConfiguredWorkerSnapshot();
    if (!snapshot || snapshot.workspace !== getCurrentWorkspace()) {
      throw new Error('Worker initialization is restricted to the restored workspace.');
    }
    await unlockWorkerSnapshot(snapshot);
  }

  // Arm shutdown BEFORE anything spawns a child process, so an early Ctrl+C
  // during a slow startup sweep still tears down whatever already connected.
  registerProcessShutdownHooks();
  await beginOwnPrograms();
  await learnRunOwner().catch(error => log.warn('Could not learn which process this is; the next look at cut-off chats tries again:', error));

  // Verify storage first - if this throws, callers (e.g. the route) surface it.
  await verifyStorage();
  await replayStatisticsEvents();
  if (!isWorkerMode()) {
    await ensureDefaultFlujoAgent().catch((error) => {
      if (!(error instanceof AgentNotReadableError)) throw error;
      log.warn('The built-in Agent could not be read and stays as it is:', error);
    });
    adoptSavedModelForDefaultAgent().catch(error => log.warn('The FLUJO Agent could not use a saved AI:', error));
  }
  // Local detached launches can be reconciled in Worker mode too. Ownership and
  // exact child interruption checks protect copied snapshot records; this never
  // resumes tasks or replays scheduler effects. Task reads catch later recovery.
  reconcileOrphanedTasks().catch(error =>
    log.warn('Detached subflow task reconciliation failed at startup:', error)
  );
  // The capacity numbers from Settings (#1706); until they load, the automatic ones apply.
  void loadAgentCapacitySettings();
  // Ultracode's run_workflow tools (#1706), offered by steps whose `ultracode` setting is on.
  void import('@/backend/execution/flow/ultracode/ultracodeTools')
    .then(({ registerUltracodeToolSets }) => registerUltracodeToolSets())
    .catch(error => log.warn('Could not register the workflow tools:', error));

  // Refresh the Spotlight curated-server cache in the background. Deliberately
  // NOT awaited: the registry can be slow/unreachable and must never delay
  // startup — the Spotlight tab just shows the previous cache until this lands.
  if (!isWorkerMode()) {
    refreshSpotlightServers().catch(error =>
      log.warn('Spotlight refresh failed at startup:', error)
    );
  }

  // MCP servers read secret env values and the scheduler fires flows that
  // resolve ${global:...} bindings and decrypt model API keys. In locked USER
  // encryption mode those secrets are undecryptable, so this secret-dependent
  // startup must be DEFERRED until the user unlocks (see onUnlocked). In DEFAULT
  // mode — or once already unlocked — it runs immediately, exactly as before.
  if (await isEncryptionLocked()) {
    if (isWorkerMode()) setWorkerBootstrapStatus({ state: 'locked', error: await describeWorkerEncryptionLock() });
    log.info(
      'Encryption locked — deferring MCP/scheduler startup until unlock'
    );
    if (!isWorkerMode()) await retrySystemKeyUnlockLater(getCurrentWorkspace());
    return;
  }

  // #1740: a subscription already signed in on this computer becomes the first AI, without setup.
  if (!isWorkerMode()) {
    void import('@/backend/services/model/subscriptionAutoSetup')
      .then(({ addDetectedSubscriptionModels }) => addDetectedSubscriptionModels())
      .catch(error => log.warn('Could not look for AI subscriptions on this computer:', error));
    void import('@/backend/services/model/goneModels')
      .then(({ watchForGoneModels }) => watchForGoneModels())
      .catch(error => log.warn('Could not look for AI models that are gone:', error));
  }

  await startSecretDependentServices();
}

/**
 * Start the secret-dependent background services exactly once per process, in
 * order: provision shipped MCP configs, run the MCP server sweep, then arm the
 * scheduler. The scheduler is armed AFTER the MCP sweep so a catch-up or early
 * scheduled run doesn't race servers that are still connecting.
 *
 * Idempotent and concurrency-safe via a memoized global promise: safe to call
 * from both boot (runInitialization) and the unlock transition (onUnlocked)
 * without double-starting. A migration failure rejects and clears both startup
 * memos so a later initialization call can retry; downstream service failures
 * remain isolated to their existing logging paths.
 */
function startSecretDependentServices(): Promise<void> {
  const existing = getMemo('secret');
  if (!existing) {
    const promise = (async () => {
      try {
        // Persona storage must be fully relocated after unlock and before any
        // reconciliation, dispatcher, or other runtime writer can start.
        if (!isWorkerMode()) await migrateEnduringAgentDirectoryShards();
      } catch (error) {
        log.error('Failed to migrate Persona record directory shards:', error);
        setMemo('secret', undefined);
        throw error;
      }

      if (isWorkerMode()) {
        // The snapshot plan is authoritative. Adding newly shipped configs here
        // would change that plan and could launch tools the source had disabled.
        await startWorkerRuntime();
        return;
      }

      const wasDeletedMeanwhile = async () => await workspaceDeletedAt(getCurrentWorkspace()) !== undefined;
      if (await wasDeletedMeanwhile()) return;

      log.info('Initializing MCP servers');
      try {
        // Issue #346: provisioning must finish before the enabled-server sweep.
        await migrateShippedMcpServers();
      } catch (error) {
        log.error('Failed to provision shipped MCP server configurations:', error);
        // Keep the startup retryable in-process; starting without the durable
        // records would silently omit the shipped servers.
        setMemo('secret', undefined);
        throw error;
      }

      // Their files may be changed only halfway: such an app starts when it is finished.
      await resumeInstallationsHere().catch(error => log.warn('Apps that were being installed go on with the next minute:', error));
      await followRenamesHere().catch(error => log.warn('What uses a renamed app follows with the next minute:', error));
      if (await wasDeletedMeanwhile()) return;

      // startEnabledServers() never rejects in practice (it catches per-server
      // failures) and always clears the startup flag in its own finally, so we
      // don't need to manage that flag here - just guard against the unexpected.
      await mcpService.startEnabledServers({ onlyAlwaysOn: toolServersWaitForFirstUse() }).catch(error => {
        log.error('Failed to start enabled servers:', error);
      });

      // Resume durable REMOTE MCP tasks (#404) AFTER the MCP sweep: resuming
      // needs live clients so each record's server/config identity can be
      // verified before a single tasks/get is sent. Deliberately not awaited —
      // a slow remote server must never delay the scheduler.
      resumeRemoteMcpTasks().catch(error =>
        log.warn('Remote MCP task resume failed at startup:', error)
      );

      // Repair durable Persona runtime projections and resume queued dispatches
      // only after unlock + MCP startup, so recovered Behavior runs cannot race
      // unavailable secrets or tool clients. Per-Persona failures stay visible
      // through the runtime observation returned by GET /v1/personas/:id.
      try {
        await reconcilePersonaRoleBehaviors();
        await repairPersonasAtWork();
        await startPersonaFlowDispatcher();
      } catch (error) {
        log.error('Failed to start Persona Flow dispatcher:', error);
      }

      try {
        (await import('@/backend/services/harness/worker')).startHarnessWorker();
        await (await import('@/backend/services/harness/driver')).resumeHarnessRuns();
      } catch (error) {
        log.error('Tests of agents could not go on after the start:', error);
      }

      // Arm planned-execution triggers AFTER the MCP sweep so a catch-up or
      // early scheduled run doesn't race servers that are still connecting.
      // start() is idempotent and catches per-execution arming failures.
      await getSchedulerService()
        .start()
        .catch(error => log.error('Failed to start scheduler:', error));
      if (await wasDeletedMeanwhile()) return;

      // Both go through all that Personas have ever done, so nothing waits for them.
      void startPersonaGoalRuntime().catch(error => log.error('Failed to start ongoing Persona goals:', error));
      void repairPersonasAtRest().catch(error => log.warn('Personas at rest could not all be looked at:', error));

      // Arm the run-resource retention sweep (#251). Independent of secrets, but
      // armed here so it shares the once-per-process startup path.
      try {
        armRetentionSweep();
      } catch (error) {
        log.error('Failed to arm run-resource retention sweep:', error);
      }

      // Close tool servers nobody used for a while, in every workspace (#1776).
      try {
        armIdleToolServerSweep();
      } catch (error) {
        log.error('Failed to arm the idle tool server sweep:', error);
      }
    })().catch(error => {
      setMemo('secret', undefined);
      setWorkerBootstrapStatus({ state: 'error', error: error instanceof Error ? error.message : 'Worker runtime initialization failed.' });
      throw error;
    });
    setMemo('secret', promise);
    return promise;
  }
  return existing;
}

async function startWorkerRuntime(): Promise<void> {
  const { restoreConfiguredWorkerSnapshot, verifyWorkerCodexAuth } = await import('@/backend/services/workspace/snapshotRestore');
  const { reinstallWorkspaceMcpServers } = await import('@/backend/services/packages/workspaceMcpTransfer');
  const snapshot = await restoreConfiguredWorkerSnapshot();
  if (!snapshot || snapshot.workspace !== getCurrentWorkspace()) throw new Error('Worker runtime workspace mismatch.');
  setWorkerBootstrapStatus({ state: 'installing', error: undefined });
  await verifyWorkerCodexAuth(snapshot);
  const { collectWorkerMcpServers, publishWorkerMcpServers, scheduleWorkerMcpRecheck } = await import('@/backend/services/workspace/workerMcpServers');
  const installation = await reinstallWorkspaceMcpServers(snapshot.mcpTransfer);
  publishWorkerMcpServers(installation.servers);
  if (!installation.ok) throw new Error('Worker MCP dependency preparation failed. Check the worker server status.');
  await mcpService.startEnabledServers();
  const servers = await collectWorkerMcpServers(installation.servers);
  publishWorkerMcpServers(servers);
  if (servers.some(server => server.status === 'failed')) {
    throw new Error('Worker MCP startup failed. Every enabled server must connect or wait for approval before jobs are accepted.');
  }
  // Servers waiting for approval do not hold back the others; they start once approved.
  setWorkerBootstrapStatus({ state: 'ready', error: undefined });
  scheduleWorkerMcpRecheck({ reset: true });
  // This entry point preserves snapshot/Persona suppression and admits only
  // separately enrolled installation-local ordinary schedule generations.
  const { isWorkerLocalRecoveryConfigured } = await import('@/backend/services/scheduler/workerLocalRecovery');
  if (isWorkerLocalRecoveryConfigured()) await getSchedulerService().start();
}

/**
 * Unlock transition hook: start the secret-dependent services that were
 * deferred at boot while USER encryption was locked (Stage 3 of the #16 fix).
 * Called from the authenticate/unlock path once the server unlock DEK is in
 * memory — no FLUJO restart required.
 *
 * Idempotent: shares one memoized promise with the boot path, so repeated
 * unlock attempts never double-start MCP servers or double-arm the scheduler.
 * A no-op in DEFAULT mode (encryption not USER), where boot already started
 * everything.
 */
/**
 * A person opened the current workspace. Its tool servers, which waited for
 * first use since boot, start now without holding up the page. Once per
 * workspace; a no-op for the default workspace and in Worker mode.
 */
export function onWorkspaceOpened(): void {
  void startToolServersOfOpenedWorkspace(() => mcpService.startEnabledServers())
    .catch(error => log.error('Failed to start the opened workspace\'s tool servers:', error));
}

export async function onUnlocked(): Promise<void> {
  if (!(await hasUnlockStep())) {
    // DEFAULT mode: secret-dependent services started at boot already.
    return;
  }
  // Only the ambient workspace was unlocked. Sibling workspaces may use a
  // different DEK and must remain deferred until their own unlock transition.
  log.info(
    `Encryption unlocked — starting deferred MCP/scheduler startup for ${getCurrentWorkspace()}`,
  );
  const servicesAlreadyStarted = Boolean(getMemo('secret'));
  await startSecretDependentServices();
  // The once-only startup memo may already be settled when a workspace is
  // locked again and new Persona deliveries are admitted with startPump:false.
  // Every unlock therefore performs an idempotent durable kick/reconciliation
  // so those envelopes and scheduler projections cannot remain stranded.
  if (!servicesAlreadyStarted || isWorkerMode()) return;
  await startPersonaFlowDispatcher().catch(error => {
    log.error('Failed to resume Persona Flow dispatcher after unlock:', error);
  });
  await startPersonaGoalRuntime().catch(error => {
    log.error('Failed to resume ongoing Persona goals after unlock:', error);
  });
  await getSchedulerService().reconcilePersonaSchedulerProjections(false).catch(error => {
    log.error('Failed to reconcile Persona scheduler projections after unlock:', error);
  });
}

const SYSTEM_KEY_RETRY_FIRST_MS = 5_000;
const SYSTEM_KEY_RETRY_MAX_MS = 5 * 60_000;

/**
 * The system key store (#1443) did not answer at start. Try again with growing
 * pauses (5 s up to 5 minutes) and start the deferred services as soon as the
 * workspace opens, so a slow or briefly locked store never needs a restart.
 * Stops when the workspace is open (also through a recovery key) or no longer
 * protected by the system key.
 */
async function retrySystemKeyUnlockLater(workspace: string, attempt = 1): Promise<void> {
  if ((await getEncryptionStatus()).protection !== 'os-store') return;
  const pause = Math.min(SYSTEM_KEY_RETRY_MAX_MS, SYSTEM_KEY_RETRY_FIRST_MS * 2 ** (attempt - 1));
  const timer = setTimeout(() => {
    runWithWorkspace(workspace, async () => {
      if (await isEncryptionLocked()) {
        await retrySystemKeyUnlockLater(workspace, attempt + 1);
        return;
      }
      log.info(`The system key opened workspace ${workspace}; starting deferred MCP/scheduler startup`);
      await onUnlocked();
    }).catch(error => {
      log.warn('Trying the system key again failed; trying later', error);
      void runWithWorkspace(workspace, () => retrySystemKeyUnlockLater(workspace, attempt + 1)).catch(() => undefined);
    });
  }, pause);
  timer.unref?.();
}
