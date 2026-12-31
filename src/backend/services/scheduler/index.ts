import { AsyncResource } from 'node:async_hooks';
import { withAutomationStarter } from '@/backend/services/accounts/automationStarter';
import { mayLookAt } from '@/backend/services/projects/ownFolders';
import { backgroundWorkPause } from '@/backend/services/accounts/background';
import {
  currentAccountPrincipal, currentStarter, runForAutomationStarter, runWithoutAccountPrincipal,
} from '@/backend/services/accounts/context';
import { hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { assertBundledFlujoWorkloadEffectCurrent, BundledFlujoWorkloadError, getAuthorizedBundledFlujoWorkloadToolNames } from '@/backend/services/security/bundledFlujoWorkload';
import isEqual from 'lodash/isEqual';
import isUndefined from 'lodash/isUndefined';
import omit from 'lodash/omit';
import omitBy from 'lodash/omitBy';
import pick from 'lodash/pick';
import uniq from 'lodash/uniq';
import zip from 'lodash/zip';
import { v4 as uuidv4 } from 'uuid';
import { newRecordId } from '@/shared/recordId';
import { createHash } from 'crypto';
import { runMayWaitForPerson } from '@/backend/services/approvals/permissions';
import { saveItem, loadItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { AutomationsBack } from '@/shared/types/backup';
import { redactBackupCredentials } from '@/backend/services/workspace/backupExport';
import {
  AutomationProblem,
  type AutomationReason,
  type FileWatchEvent,
  isPersonaControlledPlannedExecution,
  isSwitchedOn,
  mcpEventDelivery,
  mcpEventSource,
  AUTOMATION_TELLS,
  catchesUp,
  restsUntilLater,
  tellOf,
  validateAutomationAiGate,
  withoutLegacyAiGate,
  withStartRestrictions,
  OverlapStrategy,
  PlannedExecution,
  PlannedExecutionsFile,
  PlannedExecutionStatus,
  RunNow,
  RunRecord,
  TriggerFirePayload,
  type WorkerRecoveryStatus,
} from '@/shared/types/plannedExecution';
import { END_REASON, type EndReason } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { isStorageError, saveUntilStored } from '@/utils/durableSave';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { answerWhoMayTryAgain } from './mayTryAgain';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { cancelAllRunningConversations } from '@/backend/execution/flow/cancellationCoordinator';
import {
  acquireWorkspaceRunBarrier, automationAtWorkAlone, isHeldBack, isRunHeldBack, waitForWorkspaceRunAdmission,
} from '@/backend/execution/flow/runBarrier';
import { withPersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { DEFAULT_WORKSPACE, getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { ArmedTrigger } from './triggers/types';
import {
  armSchedule,
  catchUpOccurrence,
  startsBetween,
  timedStart,
  plannedNextRun,
} from './triggers/schedule';
import { armFileWatch } from './triggers/fileWatch';
import { armMcpPoll } from './triggers/mcpPoll';
import { armMcpEvent, mcpEventDeliveryUrl, mcpEventFingerprint, mcpEventSubscriptionKey, newMcpEventSecret } from './triggers/mcpEvent';
import { armClaudeChannel } from './triggers/claudeChannel';
import { armMcpEventStream } from './triggers/mcpEventStream';
import { armMcpEventPoll } from './triggers/mcpEventPoll';
import { appNamesAsNow } from '@/backend/services/mcp/appNames';
import type { McpEventOccurrence } from '@/backend/services/mcp/serverEvents';
import type { McpEventStreamHandlers } from '@/backend/services/mcp/serverEventStream';
import { subscribeInboundEvents } from '@/backend/services/mcp/inboundEvents';
import { healDeadConnection, withLiveConnection } from '@/backend/services/mcp/liveConnection';
import { composeTriggerPrompt } from '@/shared/utils/automationMessage';
import { ToldMap, tellChange } from '@/utils/workspaceChanges';
import { intervalMsToCron } from '@/utils/shared/cron';
import { armUrlWatch } from './triggers/urlWatch';
import { armFlowEvent } from './triggers/flowEvent';
import {
  getFlowRunEventBus,
  FlowRunFiredBy,
  type FlowRunEvent,
} from './flowRunEventBus';
import {
  appendRunRecord,
  appendRunRecords,
  anonymizeRunHistoryPersonaAttribution,
  deleteRunHistory,
  drainStableTerminalPublications,
  findRunRecord,
  hasPendingTerminalPublications,
  loadLastRunRecord,
  removeRunRecords,
  updateRunRecord,
  upsertStableRunRecord,
  type StableRunRecordUpsertResult,
  type StableTerminalPublicationReceipt,
} from './runHistory';
import { whatIsWrongWithStart } from './startCheck';
import { runInfoOf } from './runInfo';
import { runsNow } from './runsNow';
import { forTheWholeAgent } from './wholeAgent';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { folderOfAutomation, inFolderOf, nameOfWorker, takeToFolderOf, whoRuns } from './choicesOfAutomation';
import { isGiven } from '@/backend/execution/flow/chatSetup/requestedSetup';
import {
  listPersonaSchedulerProjections,
  markPersonaSchedulerProjectionAdmitted,
  putPersonaSchedulerProjection,
  removePersonaSchedulerProjection,
  removePersonaSchedulerProjectionsForExecution,
  removePersonaSchedulerProjectionsForPersonaId,
  restorePersonaSchedulerExecution,
  type PersonaSchedulerProjection,
  withPersonaSchedulerProjectionGuard,
} from './personaProjection';
import {
  advanceLastScheduledFireAt,
  deleteExecutionState,
  loadExecutionState,
  saveExecutionState,
  updateExecutionState,
} from './state';
import {
  listDurableFileWatchIntents,
  putDurableFileWatchIntent,
  removeDurableFileWatchIntent,
  removeDurableFileWatchIntentsForExecution,
  removeDurableFileWatchIntentsForPersonaId,
  type DurableFileWatchIntent,
} from './fileWatchOutbox';
import {
  addSchedulerStart,
  listSchedulerStarts,
  loadSchedulerStart,
  nextStartSequence,
  removeSchedulerStart,
  updateSchedulerStart,
  type ClearedStarts,
  type SchedulerStart,
} from './startLine';
import type { EventSteeringRequest } from './eventSteering';
import { deleteTrashItemForGood, discardTrashItem, putInTrash, readTrashItems, type PlaceFor } from '@/backend/services/trash';
import { agentsInTrash } from './agentsInTrash';
import type { FlowRunResult } from '@/backend/execution/flow/runFlow';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import { normalizeChatError } from '@/backend/execution/flow/normalizeError';
import type { AiGateVerdict } from './triggers/llmGate';
import {
  BehaviorSlotKeySchema,
  EnduringAgentIdSchema,
  MEMORY_UPKEEP_ROLE,
} from '@/shared/types/enduringAgent';
import {
  classifySchedulerSkip,
  createStatisticsEvent,
  recordStatisticsEvent,
} from '@/backend/services/statistics';
import { removePendingApprovalsForPersonaId } from './pendingApprovals';
import { isWorkerMode, getWorkerBootstrapStatus } from '@/backend/services/workspace/workerMode';
import { problemReportsForHistory } from '@/shared/types/execution/problemReport';
import {
  assertWorkerOccurrenceCurrent, claimWorkerOccurrence, enrollWorkerRecovery,
  inspectWorkerRecovery, observeWorkerOccurrence, recordWorkerLocalCreation,
  recordWorkerTerminalObservation, reconcileWorkerTerminalObservation,
} from './workerLocalRecovery';
import { placesChosen } from '@/backend/services/sharedValues/agreedPlaces';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { refusal, refusalOf, type Refusal } from '@/shared/refusal';

const log = createLogger('backend/services/scheduler/index');

/** Events per poll; a larger backlog arrives in the next polls at once. */
const MCP_EVENT_POLL_BATCH = 50;

const EMPTY_FILE: PlannedExecutionsFile = { version: 1, paused: false, executions: [] };
const CONFIG_MUTATION_LOCK_ID = 'scheduler_planned_executions';
const INCOMPLETE_PERSONA_EXECUTION_ERROR =
  'Persona planned execution ownership metadata is incomplete';
const STALE_PERSONA_EXECUTION_AUTHORITY_ERROR =
  'Persona planned execution authority changed before firing';

function hasOwn(value: object, field: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, field);
}

const appOf = ({ trigger }: PlannedExecution): string | undefined =>
  trigger.type === 'mcp-poll' || trigger.type === 'mcp-event' ? trigger.serverName : undefined;
const appsOf = (execution: PlannedExecution): string[] =>
  uniq([appOf(execution), ...(execution.given?.apps ?? []).map(({ server }) => server)].filter(app => app !== undefined));

const withApps = (execution: PlannedExecution, names: ReadonlyMap<string, string>): PlannedExecution => {
  const app = appOf(execution);
  return {
    ...execution,
    ...(app !== undefined ? { trigger: { ...execution.trigger, serverName: names.get(app) ?? app } as PlannedExecution['trigger'] } : {}),
    ...(execution.given?.apps ? { given: { ...execution.given, apps: execution.given.apps.map(given => ({ ...given, server: names.get(given.server) ?? given.server })) } } : {}),
    updatedAt: new Date().toISOString(),
  };
};

/** An automation from that time, with the names its apps have now. */
async function withAppsAsNow(execution: PlannedExecution, at: number): Promise<PlannedExecution> {
  const apps = appsOf(execution);
  const now = await appNamesAsNow(apps, at);
  return isEqual(now, apps) ? execution : withApps(execution, new Map(zip(apps, now) as [string, string][]));
}

function runtimeConfiguration(execution: PlannedExecution): string {
  const config: Partial<PlannedExecution> = { ...execution };
  delete config.folder;
  delete config.favorite;
  delete config.updatedAt;
  return JSON.stringify(config, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value);
}

function isIncompletePersonaControlledExecution(
  execution: PlannedExecution | null | undefined,
): boolean {
  return Boolean(
    execution
    && isPersonaControlledPlannedExecution(execution)
    && !execution.personaRetired
    && !execution.personaArchived
    && (
      !EnduringAgentIdSchema.safeParse(execution.personaId).success
      || (
        hasOwn(execution, 'behaviorSlotKey')
        && !BehaviorSlotKeySchema.safeParse(execution.behaviorSlotKey).success
      )
      || (hasOwn(execution, 'personaRetired') && execution.personaRetired !== true)
      || (hasOwn(execution, 'personaArchived') && execution.personaArchived !== true)
    ),
  );
}

function omitUndefinedPersonaTargetFields(
  execution: PlannedExecution,
): PlannedExecution {
  // Trusted TypeScript callers historically used explicit `undefined` to mean
  // "no Persona target". Canonicalize those values before returning/saving so
  // the own-property corruption guard remains reserved for persisted/imported
  // rows that bypass this mutation boundary.
    if (
      Object.prototype.hasOwnProperty.call(execution, 'personaId')
      && execution.personaId === undefined
  ) {
    delete execution.personaId;
  }
  if (
    Object.prototype.hasOwnProperty.call(execution, 'behaviorSlotKey')
    && execution.behaviorSlotKey === undefined
  ) {
    delete execution.behaviorSlotKey;
  }
  return execution;
}

/** A trigger of a backup, which holds no keys, with those the same automation has here. */
function withKeysOf<Trigger extends PlannedExecution['trigger']>(known: Trigger | undefined, archived: Trigger): Trigger {
  if (known?.type !== archived.type) return archived;
  if (isEqual(redactBackupCredentials(known), archived)) return known;
  const { token, secret } = known as { token?: string; secret?: string };
  return { ...(token ? { token } : {}), ...(secret ? { secret } : {}), ...archived };
}

export interface PlannedExecutionListEntry {
  execution: PlannedExecution;
  status: PlannedExecutionStatus;
  lastRun: RunRecord | null;
  /** The runs that go on, the newest first. */
  now: RunNow[];
}

export interface SchedulerPersonaRetirementResult {
  plannedExecutions: number;
  pendingApprovals: number;
  pendingProjections: number;
  pendingFileWatchIntents: number;
}

export interface SchedulerPersonaAnonymizationResult
  extends SchedulerPersonaRetirementResult {
  runHistories: number;
  runRecords: number;
  terminalReceipts: number;
}

/** A start this process works on, from the moment it is accepted until its run has ended. */
interface LiveStart {
  start: SchedulerStart;
  /** The automation as it was saved when the start last looked. */
  execution: PlannedExecution;
  /** Only the first start in line may go on, so a later one waits while an earlier one is still being checked. */
  state: 'checking' | 'waiting' | 'running';
  /** Sends a waiting start on its way again, with the settings that are saved then. */
  wake?: () => void;
  completion: Promise<RunRecord>;
  /** Settles when the start has to wait for the first time. */
  waits: Promise<void>;
  onWait: () => void;
  /** It stood in the line when its automation came to rest. One that a person starts by hand after that does not wait. */
  waitsForSwitch?: boolean;
  /** Why the start will not run any more. */
  dropped?: Dropped;
}

type Dropped = 'changed' | 'deleted' | 'agent-gone' | 'left-out';
const DROPPED_TEXT: Record<Dropped, string> = {
  changed: 'Automation changed',
  deleted: 'Automation deleted',
  'agent-gone': 'Persona retired',
  'left-out': 'Cleared by a person while it waited',
};

const whatStarted = ({ summary, cause, kind, changeId }: Pick<TriggerFirePayload, 'summary' | 'cause' | 'kind' | 'changeId'>) =>
  ({ triggerSummary: summary, cause: cause ?? { kind }, ...(changeId ? { changeId } : {}) });

type FileEvents = ReadonlyArray<{ event: FileWatchEvent; path: string }>;

const ENOUGH_FILES_FOR_ONE_RUN = 500;

const fileEventsOf = ({ context }: TriggerFirePayload): FileEvents => (context as { events?: FileEvents } | undefined)?.events ?? [];

function fileEventsPayload(events: FileEvents): Pick<TriggerFirePayload, 'summary' | 'cause'> {
  return {
    summary: events.length === 1
      ? `File ${events[0].event === 'unlink' ? 'deleted' : events[0].event === 'add' ? 'added' : 'changed'}`
      : `${events.length} file changes`,
    cause: { kind: 'file', count: events.length, ...(events.length === 1 ? { change: events[0].event } : {}) },
  };
}

/** The failures a person can solve: by asking somebody who may more, at an app of the agent, or at the AI that was asked last. */
async function failureReason(
  { error, flowNotFound, modelsUsed, sharedState }: FlowRunResult,
  execution?: Pick<PlannedExecution, 'flowId' | 'modelId'>,
): Promise<AutomationReason | undefined> {
  if (sharedState && isStoppedConversation(sharedState)) return { kind: 'stopped' };
  if (flowNotFound) return { kind: 'agent-gone' };
  const end = sharedState?.lastError ?? (error && normalizeChatError(error));
  if (!execution?.modelId && execution?.flowId) {
    if (end?.code === 'answerer_missing') return { kind: 'agent-gone' };
    if (end?.code === 'helper_missing') {
      const { flowService } = await import('@/backend/services/flow');
      if (!(await flowService.getFlow(execution.flowId))) return { kind: 'agent-gone' };
    }
  }
  const modelId = modelsUsed?.at(-1);
  return reasonOfEnd(end, modelId);
}

function reasonOfEnd(error: EndReason | undefined, modelId?: string): AutomationReason | undefined {
  if (!error) return undefined;
  if (error.code === HOST_ACCESS_REQUIRED) return { kind: 'host-only' };
  return error.app ?? { kind: 'ended', error: pick(error, END_REASON), ...(modelId ? { modelId } : {}) };
}

/** How an automation stood until now: not known because FLUJO was closed, or switched on, or off, or resting until a time that has come. */
type BeforeArming = 'closed' | 'on' | 'off' | { restedUntil: number };

const MISSED_TEXT = {
  'flujo-closed': 'FLUJO was closed',
  'computer-slept': 'The computer slept',
  paused: 'Paused by a person until later',
} as const;

/** A longer timer of Node would end at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** 'again': look at the settings and the line once more. 'later': nothing can start yet, try again after a pause. */
type NotStarted = 'again' | 'later';

/** Pauses before a start that could not begin is tried again. */
const START_RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000];
const TERMINAL_PUBLICATION_FIRST_RETRY_MS = 60_000;
const TERMINAL_PUBLICATION_MAX_RETRY_MS = 60 * 60_000;

export interface AdmittedPersonaFire {
  /** Stable scheduler run id derived from the trusted delivery identity. */
  runId: string;
  /** Durable dispatcher envelope id returned after mailbox routing settles. */
  dispatchId?: string;
  /** A condition can finish the event before any mailbox work is admitted. */
  record?: RunRecord;
  /** Continuation/history work; callers may deliberately leave it in background. */
  completion: Promise<RunRecord>;
}

export interface QueuedSchedulerFire {
  runId: string;
  queuedAt: string;
  completion: Promise<RunRecord>;
  /** Settles when the start has to wait in line instead of running at once. */
  waits: Promise<void>;
}

export interface ApprovedPersonaTerminalInput {
  executionId: string;
  runId: string;
  status: 'completed' | 'capped' | 'error';
  finishedAt: string;
  outputText?: string;
  usage?: RunRecord['usage'];
  cappedReason?: RunRecord['cappedReason'];
  stalled?: RunRecord['stalled'];
  problemReports?: RunRecord['problemReports'];
  error?: string;
  conversationId: string;
  firedAt: string;
  triggerSummary: string;
  personaAttribution: {
    personaId: string;
    activityId: string;
    behaviorRevisionId: string;
  };
  terminalPublication?: {
    triggerKind: TriggerFirePayload['kind'];
    chainDepth: number;
    deliveryId: string;
    execution: {
      id: string;
      generationId?: string;
      name: string;
      flowId: string;
      personaId: string;
    };
  };
}

/** A run that is not over although it holds no place here: an agent with memory works on it, or it asked a person. */
interface OpenRun {
  runId: string;
  executionId: string;
  conversationId: string;
  since: string;
  isManual: boolean;
  changeId?: string;
  asks: boolean;
  pausedInDebugger?: boolean;
}

interface PersonaAdmissionObserver {
  resolve(value: { runId: string; dispatchId?: string; record?: RunRecord }): void;
  reject(error: unknown): void;
}

/**
 * SchedulerService — Planned Executions (#10).
 *
 * Owns the persisted trigger configs (db/planned_executions.json), arms one
 * trigger per enabled execution, and runs the bound flow headlessly via
 * runFlow when a trigger fires. Runs are ephemeral by default (never touch the
 * chat sidebar); every outcome is appended to the execution's run history.
 *
 * Booted once per process from backend/init.ts. The INSTANCE lives on
 * `global.__flujo_scheduler` (same reasoning as the MCP service's global maps:
 * in production `next start`, the module instance that runs startup is not the
 * one serving API routes, and armed croner timers/watchers must live exactly
 * once).
 */
function createSchedulerServiceResource(): AsyncResource {
  // A request cannot manufacture a service context by clearing its authority.
  if (getAuthorizedBundledFlujoWorkloadToolNames() !== undefined || hasExecutionExtensionContext()) {
    throw new BundledFlujoWorkloadError();
  }
  return new AsyncResource('FLUJO:SchedulerService');
}

export class SchedulerService {
  private readonly serviceResource = createSchedulerServiceResource();
  private workerRecoveryStatuses = new ToldMap<WorkerRecoveryStatus>('automations');
  private workerLocalClaims = new Set<string>();
  /** Armed trigger per enabled execution id. */
  private armed = new ToldMap<ArmedTrigger>('automations');
  /** Config captured by each callback; unchanged timers survive reconciliation. */
  private armedConfigurations = new Map<string, string>();
  private scheduleStateChains = new Map<string, Promise<unknown>>();
  private runningRead: Promise<void> = Promise.resolve();
  private nextRead?: Promise<PlannedExecutionsFile>;
  /**
   * In-flight runs per execution id, mapped runId → ISO start time. A nested
   * map (rather than a single start time) lets the 'parallel' overlap strategy
   * (issue #121) hold MORE THAN ONE concurrent run per execution while still
   * surfacing a live "Running…" state + earliest-start elapsed timer via
   * getStatus() — issue #50.
   */
  private running = new ToldMap<Map<string, string>>('automations');
  /** By the id of the chat. */
  private open = new ToldMap<OpenRun>('automations');
  /** What runs that asked come to in the end, by the id of the chat. */
  private answers = new Map<string, Promise<RunRecord>>();
  /** Looks at the automations again when the first pause is over. */
  private pauseTimer?: NodeJS.Timeout;
  /** Every start between its acceptance and the end of its run, by run id. */
  private live = new ToldMap<LiveStart>('automations');
  /** Starts that wait for the run before them, per execution id. */
  private queued = new Map<string, LiveStart[]>();
  /** Starts that wait because automations are paused, switched off, deleted, or nothing can start yet. */
  private held: LiveStart[] = [];
  /** No start goes on before start() has armed the triggers that listen to its result. */
  private ready: Promise<void> = Promise.resolve();
  /** The last occurrence per execution id on a worker, where a waiting one may only claim its turn after it. */
  private workerOccurrences = new Map<string, Promise<unknown>>();
  /**
   * Execution id currently holding the scheduler-global exclusive lock
   * (issue #171), or null when no exclusive execution is active. While set,
   * only fires for THIS id (its own self-overlap) may start; every other
   * execution's fire is gated per `nonExclusiveBehavior`.
   */
  private exclusiveHolder: string | null = null;
  /** nonExclusiveBehavior of the current admission/barrier holder. */
  private exclusiveHolderBehavior: 'queue' | 'skip' | 'error' = 'queue';
  /** True only when the holder is a run-lifetime Super-Exclusive barrier. */
  private exclusiveHolderPersistent = false;
  /** The start the exclusive lock was taken for, until its run begins. */
  private exclusiveClaim: LiveStart | null = null;
  /** Exclusive starts that wait until nothing runs (issue #171). */
  private exclusiveWaiting: LiveStart[] = [];
  /** Other starts that wait while an exclusive one holds or awaits the lock (issue #171). */
  private blockedByExclusive: LiveStart[] = [];
  /** Most recent trigger-level error (watcher/poll failures), for the UI. */
  private startProblems = new ToldMap<{ message: string; reason?: AutomationReason }>('automations');
  /** Serializes reconcile/arm mutations so concurrent API calls can't interleave. */
  private reconcileChain: Promise<unknown> = Promise.resolve();
  /** Pause state as of the last reconcile (for synchronous status reads). */
  private pausedCache = false;
  private started = false;
  private isResting = false;
  /** False until the triggers were armed for the first time. */
  private hasArmed = false;
  /** What was switched on at the last look. One that is not among them starts from now on and has missed nothing. */
  private meantToStart?: ReadonlySet<string>;
  /** When those go on by themselves that only rest. */
  private restUntil: ReadonlyMap<string, number> = new Map();
  /** Process-local joins for durable projection reconciliation; disk is source of truth. */
  private personaProjectionCompletions = new Map<string, Promise<RunRecord>>();
  /** Joins duplicate live/startup drains of the same durable file batch. */
  private fileWatchIntentAdmissions = new Map<string, Promise<void>>();
  /** Keeps batches for one file automation in observation order. */
  private fileWatchIntentDrains = new Map<string, Promise<void>>();
  /** One bounded retry clock per file automation, however many batches wait. */
  private fileWatchIntentRetryTimers = new Map<string, NodeJS.Timeout>();
  private fileWatchIntentRetryAttempts = new Map<string, number>();
  private terminalPublicationRetryTimer?: NodeJS.Timeout;
  private terminalPublicationRetryAttempts = 0;
  /**
   * The workspace this scheduler belongs to (#406), captured at construction.
   *
   * Timers, file watchers and pollers fire long after the request that armed
   * them has finished, so there is no ambient workspace context left to inherit.
   * Every entry point re-establishes THIS workspace before touching storage,
   * otherwise a non-default workspace's triggers would silently read and write
   * the default workspace's planned executions and run history.
   */
  private readonly workspace: string = getCurrentWorkspace();

  /** Run `fn` with this scheduler's workspace as the ambient selection. */
  private inWorkspace<T>(fn: () => T): T {
    return runWithWorkspace(this.workspace, fn);
  }

  /** Bind a long-lived timer/watcher callback to this scheduler's workspace. */
  private bindToWorkspace<Args extends unknown[], Result>(
    fn: (...args: Args) => Result,
  ): (...args: Args) => Result {
    return (...args) => this.inWorkspace(() => fn(...args));
  }

  // --- lifecycle -----------------------------------------------------------

  /** While its workspace is deleted, automations wait as if a person had paused them all. */
  async rest(isResting: boolean): Promise<void> {
    this.isResting = isResting;
    if (isResting && this.terminalPublicationRetryTimer) {
      clearTimeout(this.terminalPublicationRetryTimer);
      this.terminalPublicationRetryTimer = undefined;
    }
    if (this.started) {
      await this.reconcile();
      if (!isResting) void this.drainTerminalPublications();
    }
  }

  /** Idempotent process-startup entry point (called from backend/init.ts). */
  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    log.info('Starting scheduler');
    // Worker snapshots never resume waiting starts, Persona deliveries, file-watch intents or
    // terminal event fan-out. Only explicitly enrolled ordinary cron plans arm.
    if (isWorkerMode()) return this.reconcile();
    let armed!: () => void;
    this.ready = new Promise(resolve => { armed = resolve; });
    try {
      await this.bringUpToDate().catch((error: unknown) => log.error('Automations from before are brought up to date with the next start', error));
      await this.followOpenQuestions();
      await this.resumeStartLine();
      await this.reconcile();
      // Subscribers are armed by reconcile before recovery publication, so a
      // terminal event pending from the prior process cannot be dropped at boot.
      await this.drainTerminalPublications();
      await this.reconcileDurableFileWatchIntents(false);
      // The next start of an agent with memory has its turn after the one it has already.
      await this.reconcilePersonaSchedulerProjections(false);
    } finally {
      armed();
    }
  }

  /** Automations from before go on with the whole agent instead of an inner part of it, and say in which folder they work. */
  private async bringUpToDate(): Promise<void> {
    await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      if (file.executions.length === 0) return;
      await (await import('@/backend/services/flow')).flowService.loadFlows().catch(() => undefined);
      const executions = await Promise.all(file.executions.map(async (saved) => {
        const execution = saved.workFolder === undefined ? { ...saved, workFolder: await folderOfAutomation(saved) } : saved;
        const whole = await forTheWholeAgent(execution);
        return whole === execution || await this.validatePersonaTarget(whole) ? execution : whole;
      }));
      if (executions.every((execution, index) => execution === file.executions[index])) return;
      await lock.assertOwned();
      await this.saveFile({ ...file, executions });
    });
  }

  /**
   * Reconcile armed triggers with the persisted configs. The
   * single write-path for arming state; all mutations funnel through here.
   */
  reconcile(): Promise<void> {
    return this.queueReconcile();
  }

  private reconcileCommitted(execution: PlannedExecution): Promise<void> {
    return this.queueReconcile(Object.freeze({ id: execution.id, configuration: runtimeConfiguration(execution) }));
  }

  private queueReconcile(committed?: Readonly<{ id: string; configuration: string }>): Promise<void> {
    const run = this.reconcileChain
      .catch(() => { /* prior reconcile's error surfaced to its own caller */ })
      .then(async () => {
        await assertBundledFlujoWorkloadEffectCurrent();
        // Only service-owned code enters this resource; no caller task is accepted.
        return this.serviceResource.runInAsyncScope(() => this.inWorkspace(async () => {
          await this.doReconcile(committed);
          this.hasArmed = true;
          tellChange('automations');
        }));
      });
    this.reconcileChain = run;
    return run;
  }

  /**
   * Whether an armed trigger is going away for good (deleted, switched off, or
   * listening to something else now), not just paused or re-armed with the same
   * subscription. Only then may it end outside state such as an MCP event
   * subscription: ending a subscription that is about to be renewed under the
   * same key could race the renewal.
   */
  private isRetiredTrigger(id: string, file: PlannedExecutionsFile): boolean {
    if (file.paused) return false;
    const current = file.executions.find(execution => execution.id === id);
    if (!current || !isSwitchedOn(current) || current.personaRetired || current.personaArchived) return true;
    let armedTrigger: PlannedExecution['trigger'] | undefined;
    try {
      armedTrigger = (JSON.parse(this.armedConfigurations.get(id) ?? 'null') as PlannedExecution | null)?.trigger;
    } catch {
      return false;
    }
    return mcpEventSubscriptionKey(current.trigger) !== mcpEventSubscriptionKey(armedTrigger);
  }

  private async doReconcile(committed?: Readonly<{ id: string; configuration: string }>): Promise<void> {
    // Keep timers alive while reading storage. Disposing before this await can
    // lose a due occurrence and re-arm directly at the following cron boundary.
    const file = await this.fileForStarting();
    if (committed) {
      const current = file.executions.find(execution => execution.id === committed.id);
      if (!current || runtimeConfiguration(current) !== committed.configuration) {
        throw new Error('Committed schedule changed before service admission');
      }
    }
    this.pausedCache = file.paused;
    if (isWorkerMode()) {
      this.workerRecoveryStatuses.clear();
      for (const execution of file.executions) {
        const status = await this.refreshWorkerRecoveryStatus(execution, file.paused);
        if (status) this.workerRecoveryStatuses.set(execution.id, status);
      }
    }
    const restingAgents = await agentsInTrash(file.executions);
    const rests = ({ personaId }: PlannedExecution) => !!personaId && restingAgents.has(personaId);
    const configurations = new Map(file.executions
      .filter(execution => !file.paused && isSwitchedOn(execution) && !rests(execution)
        && !execution.personaRetired && !execution.personaArchived
        && !isIncompletePersonaControlledExecution(execution)
        && (!isWorkerMode() || this.workerRecoveryStatuses.get(execution.id)?.eligible === true))
      .map(execution => [execution.id, runtimeConfiguration(execution)] as const));
    const { meantToStart, restUntil } = this;
    const now = Date.now();
    this.meantToStart = new Set(file.executions.filter(execution => !file.paused && isSwitchedOn(execution) && !rests(execution)).map(({ id }) => id));
    answerWhoMayTryAgain((id, conversationId) => this.mayTryAgain(id, conversationId));
    this.restUntil = new Map(file.executions
      .filter(execution => execution.enabled && !rests(execution) && (file.paused ? file.goesOnAt : restsUntilLater(execution, now)))
      .map(({ id, pausedUntil }) => [id, Math.max(Date.parse(file.goesOnAt ?? '') || 0, Date.parse(pausedUntil ?? '') || 0)]));
    this.lookWhenPausesEnd();
    const meantNow = this.meantToStart;
    const startsByHand = new Set(file.executions.map(({ id }) => id).filter(id => meantNow.has(id) || !meantToStart?.has(id)));
    for (const live of this.live.values()) {
      const { executionId, startedAt } = live.start;
      if (!startedAt && !meantNow.has(executionId) && (!meantToStart || meantToStart.has(executionId))) live.waitsForSwitch = true;
    }
    void this.endWhatOnlyWaits(startsByHand).catch(error => log.warn('Could not end the runs that only wait for their next try', error));
    for (const [id, trigger] of this.armed) {
      if (configurations.get(id) === this.armedConfigurations.get(id)) continue;
      try {
        if (trigger.retire && this.isRetiredTrigger(id, file)) trigger.retire();
        else trigger.dispose();
      } catch (error) {
        log.warn(`Failed to dispose trigger for ${id}:`, error);
      }
      this.armed.delete(id);
      this.armedConfigurations.delete(id);
    }
    if (file.paused) {
      log.info('Scheduler is paused — nothing armed');
      return;
    }
    const arming: Promise<void>[] = [];
    for (const execution of file.executions) {
      if (isWorkerMode() && !this.workerRecoveryStatuses.get(execution.id)?.eligible) continue;
      if (!isSwitchedOn(execution) || execution.personaRetired || execution.personaArchived || rests(execution)) {
        continue;
      }
      if (isIncompletePersonaControlledExecution(execution)) {
        this.setStartProblem(execution.id, INCOMPLETE_PERSONA_EXECUTION_ERROR, { kind: 'agent-gone' });
        log.error(
          `Refusing to arm Persona-controlled execution "${execution.name}" (${execution.id}): `
          + INCOMPLETE_PERSONA_EXECUTION_ERROR,
        );
        continue;
      }
      if (this.armed.has(execution.id)) {
        if (execution.trigger.type === 'schedule') {
          arming.push(this.initializeSchedule(execution, Date.now()));
        }
        continue;
      }
      const restedUntil = restUntil.get(execution.id) ?? Infinity;
      const before = !meantToStart ? 'closed' : meantToStart.has(execution.id) ? 'on' : restedUntil <= Date.now() ? { restedUntil } : 'off';
      arming.push(this.armExecution(execution, before).then(() => {
        if (this.armed.has(execution.id)) {
          this.armedConfigurations.set(execution.id, configurations.get(execution.id)!);
        }
      }).catch(error => {
        this.armed.get(execution.id)?.dispose();
        this.armed.delete(execution.id);
        this.armedConfigurations.delete(execution.id);
        this.setStartProblem(execution.id, error);
        log.error(`Failed to arm "${execution.name}" (${execution.id}):`, error);
      }));
    }
    // Install all cron timers before awaiting any cursor initialization.
    await Promise.all(arming);
    for (const live of [...this.held]) live.wake?.();
    log.info(`Scheduler armed ${this.armed.size} execution(s)`);
  }

  private lookWhenPausesEnd(): void {
    clearTimeout(this.pauseTimer);
    const ends = [...this.restUntil.values()];
    if (!ends.length) return;
    this.pauseTimer = setTimeout(this.bindToWorkspace(() => {
      this.reconcile().catch(error => log.error('Could not go on after a pause', error));
    }), Math.min(Math.min(...ends) - Date.now() + 1, LONGEST_TIMER_MS));
    this.pauseTimer.unref?.();
  }

  private mayTryAgain(executionId: string, conversationId: string): boolean {
    if (!this.meantToStart || this.meantToStart.has(executionId)) return true;
    const live = [...this.live.values()].find(({ start }) => start.conversationId === conversationId);
    return live ? live.start.payload.kind === 'manual' : this.open.get(conversationId)?.isManual ?? false;
  }

  /** A resting automation can still be started by hand. Such a run ends only when its automation comes to rest under it, or is deleted. */
  private async endWhatOnlyWaits(startsByHand: ReadonlySet<string>): Promise<void> {
    const waiting = [...this.live.values()].flatMap(({ start: { executionId, conversationId } }) => conversationId ? [{ executionId, conversationId }] : [])
      .concat([...this.open.values()].filter(({ asks }) => !asks))
      .filter(({ executionId, conversationId }) => !startsByHand.has(executionId) || !this.mayTryAgain(executionId, conversationId));
    if (!waiting.length) return;
    const chats = await openConversationIndex();
    for (const { conversationId } of waiting) {
      if (chatRunOf(conversationId)?.retryAt === undefined && chats.get(conversationId)?.resumesAt === undefined) continue;
      await (await import('@/backend/execution/flow/stopChat')).stopChat(conversationId, 'automation-rests');
    }
  }

  private withScheduleState<T>(id: string, task: () => Promise<T>): Promise<T> {
    return oneAfterTheOther(this.scheduleStateChains, id, task);
  }

  private initializeSchedule(execution: PlannedExecution, armedAt: number, before: BeforeArming = 'on'): Promise<void> {
    return this.withScheduleState(execution.id, () => this.initializeScheduleState(execution, armedAt, before));
  }

  private async assertCurrentSchedule(execution: PlannedExecution): Promise<void> {
    if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before effect');
  }

  private async isCurrentSchedule(execution: PlannedExecution): Promise<boolean> {
    const file = await this.fileAfterNow();
    const current = file.executions.find(candidate => candidate.id === execution.id);
    const recovery = current ? await inspectWorkerRecovery(current, file.paused, this.workerLocalClaims) : undefined;
    return (!isWorkerMode() || recovery?.eligible === true)
      && !file.paused && !!current && isSwitchedOn(current) && !current.personaRetired && !current.personaArchived
      && runtimeConfiguration(current) === runtimeConfiguration(execution)
      && !(await agentsInTrash([current])).size;
  }

  /** Writes down the starts that nothing came of between two moments. */
  private async noteMissed(execution: PlannedExecution, reason: AutomationReason, after: number, through: number): Promise<boolean> {
    const missed = !isWorkerMode() && execution.trigger.type === 'schedule' && await startsBetween(execution.trigger, after, through);
    if (!missed) return false;
    const runId = uuidv4();
    const error = MISSED_TEXT[reason.kind as keyof typeof MISSED_TEXT];
    this.recordSchedulerSkip(execution, runId, error);
    await appendRunRecord(execution.id, {
      runId, conversationId: '', firedAt: missed.to, finishedAt: missed.to, status: 'skipped',
      triggerSummary: 'Schedule', cause: { kind: 'schedule' }, error, reason, missed,
    });
    return true;
  }

  private async initializeScheduleState(execution: PlannedExecution, armedAt: number, before: BeforeArming): Promise<void> {
    const trigger = execution.trigger;
    if (trigger.type !== 'schedule') return;
    const state = await loadExecutionState(execution.id);
    if (!await this.isCurrentSchedule(execution)) return;
    const baseline = new Date(armedAt).toISOString();
    const last = state.lastScheduledFireAt === undefined ? undefined : Math.max(Date.parse(state.lastScheduledFireAt), Date.parse(execution.updatedAt));
    const hasRested = typeof before === 'object';
    const pauseEnd = hasRested ? before.restedUntil : Date.parse(execution.pausedUntil ?? '');
    const wasPaused = last !== undefined && pauseEnd > last;
    if (wasPaused) await this.noteMissed(execution, { kind: 'paused' }, last, Math.min(pauseEnd - 1, armedAt));
    if (last === undefined || before === 'off') {
      await advanceLastScheduledFireAt(execution.id, baseline, () => this.assertCurrentSchedule(execution));
      return;
    }
    // Catch up only occurrences due before arming. A future tick during slow
    // storage initialization is owned by the already-installed live timer.
    // Before its last change it was off, or had other times.
    // A start for the very moment a pause ends happens. Nothing was armed yet to start it.
    const since = wasPaused ? pauseEnd - 1 : last;
    const occurrence = hasRested || catchesUp(trigger)
      ? catchUpOccurrence(trigger, new Date(since).toISOString(), armedAt)
      : null;
    const hasMissed = before === 'closed' && await this.noteMissed(execution, { kind: 'flujo-closed' }, occurrence?.getTime() ?? since, armedAt);
    if (!occurrence) {
      if (hasMissed) await advanceLastScheduledFireAt(execution.id, baseline, () => this.assertCurrentSchedule(execution));
      return;
    }
    const payload: TriggerFirePayload = {
      ...timedStart(occurrence),
      ...(execution.personaId
        ? { deliveryId: this.sourceDeliveryId(execution, 'schedule', occurrence.toISOString()) }
        : {}),
    };
    const { completion } = await this.startOccurrence(execution, payload, occurrence.toISOString(), baseline);
    void completion.catch(error => {
      const reason = error instanceof Error ? error.message : String(error);
      this.setStartProblem(execution.id, `Schedule catch-up failed: ${reason.slice(0, 1024)}`, { kind: 'goes-on' });
      log.error(`Catch-up fire failed for ${execution.id}:`, error);
    });
  }

  /** Writes the start of one occurrence down before the schedule moves on, so a crash in between loses nothing. */
  private async startOccurrence(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    occurrenceAt: string,
    cursor: string,
  ): Promise<{ completion: Promise<RunRecord> }> {
    const advance = () =>
      advanceLastScheduledFireAt(execution.id, cursor, () => this.assertCurrentSchedule(execution));
    if (isWorkerMode() && !execution.personaId) {
      await advance();
      return { completion: this.fireWorkerOccurrence(execution, payload, occurrenceAt) };
    }
    const started = execution.personaId
      ? await this.admitPersonaFire(execution, payload)
      : await this.queueFire(execution, payload, this.sourceDeliveryId(execution, 'schedule', occurrenceAt).slice(0, 57));
    void started.completion.catch(() => undefined);
    await advance();
    return started;
  }

  /** Files are watched under the same rule as looking through the folders of the computer, for the person the automation works for. */
  private async folderProblem({ trigger, startedBy }: Pick<PlannedExecution, 'trigger' | 'startedBy'>): Promise<AutomationProblem | undefined> {
    if (trigger.type !== 'file-watch' || await runForAutomationStarter(startedBy, () => mayLookAt(trigger.path))) return undefined;
    return new AutomationProblem(
      'The person this automation works for may not look at that folder on the computer. An admin can allow that, or choose a folder of this workspace.',
      { kind: 'folder-not-allowed' },
    );
  }

  private async armExecution(execution: PlannedExecution, before: BeforeArming): Promise<void> {
    if (!await this.isCurrentSchedule(execution)) return;
    const bind = <Args extends unknown[], Result>(fn: (...args: Args) => Result) =>
      this.bindToWorkspace((...args: Args) => runForAutomationStarter(execution.startedBy, () => fn(...args)));
    const trigger = execution.aiGate !== undefined ? withoutLegacyAiGate(execution.trigger) : execution.trigger;
    switch (trigger.type) {
      case 'schedule': {
        const armedAt = Date.now();
        // Arm synchronously before loading/priming the cursor. A tick during
        // that I/O waits for initialization rather than disappearing entirely.
        this.armed.set(execution.id, armSchedule(trigger, bind(async (occurrence) => {
          const calledAt = Date.now();
          try {
            initialized = initialized.catch(initialize);
            await initialized;
            const payload: TriggerFirePayload = {
              ...timedStart(occurrence),
              ...(execution.personaId
                ? { deliveryId: this.sourceDeliveryId(execution, 'schedule', occurrence.toISOString()) }
                : {}),
            };
            let completion: Promise<RunRecord> | undefined;
            await this.withScheduleState(execution.id, async () => {
              // Config changes persist before their reconcile can finish. A
              // tick queued behind initialization must honor pause/disable/
              // deletion and replacement rather than dispatch its old snapshot.
              if (!await this.isCurrentSchedule(execution)) return;
              const current = await loadExecutionState(execution.id);
              if (current.lastScheduledFireAt
                && Date.parse(current.lastScheduledFireAt) >= occurrence.getTime()) return;
              const at = occurrence.toISOString();
              const isLate = payload.kind === 'schedule-catchup';
              if (isLate && !catchesUp(trigger)) {
                await this.noteMissed(execution, { kind: 'computer-slept' }, occurrence.getTime() - 1, calledAt);
                await advanceLastScheduledFireAt(execution.id, new Date(calledAt).toISOString(), () => this.assertCurrentSchedule(execution));
              } else {
                ({ completion } = await this.startOccurrence(execution, payload, at, isLate ? new Date(calledAt).toISOString() : at));
                if (isLate) await this.noteMissed(execution, { kind: 'computer-slept' }, occurrence.getTime(), calledAt);
              }
              this.startProblems.delete(execution.id);
            });
            // Cursor/admission serialization does not serialize Flow lifetimes:
            // the authored overlap policy still handles later occurrences.
            await completion;
          } catch (error) {
            // Operators must see a failed callback even when storage failure
            // prevents writing the history/cursor for this occurrence.
            const reason = error instanceof Error ? error.message : String(error);
            this.setStartProblem(execution.id,
              `Schedule occurrence ${occurrence.toISOString()} failed: ${reason.slice(0, 1024)}`, { kind: 'goes-on' });
            log.error(`Scheduled fire failed for ${execution.id}:`, error);
          }
        })));
        const initialize = () => this.initializeSchedule(execution, armedAt, before);
        let initialized = initialize();
        await initialized.catch(error => {
          this.setStartProblem(execution.id, error, { kind: 'goes-on' });
          log.warn(`Schedule of ${execution.id} is read again at its next start:`, error);
        });
        break;
      }
      case 'webhook':
        // Nothing to arm — the /api/webhooks/[id] route fires directly.
        break;
      case 'file-watch': {
        this.armed.set(
          execution.id,
          armFileWatch(
            trigger,
            bind(async ({ events, observedAt }, hasMoreReady) => {
              this.startProblems.delete(execution.id);
              const payload: TriggerFirePayload = {
                kind: 'file',
                ...fileEventsPayload(events),
                context: { watchedPath: trigger.path, events },
                deliveryId: this.sourceDeliveryId(
                  execution,
                  'file',
                  JSON.stringify({
                    observedAt,
                    events: events.map((entry) => ({
                      event: entry.event,
                      path: entry.path.replace(/\\/g, '/'),
                    })),
                  }),
                ),
              };
              try {
                await putDurableFileWatchIntent({
                  schemaVersion: 1,
                  id: `file-intent-${payload.deliveryId}`,
                  execution,
                  payload: payload as TriggerFirePayload & { kind: 'file'; deliveryId: string },
                  createdAt: observedAt,
                });
              } catch (error) {
                void this.reconcileDurableFileWatchIntents(false);
                throw error;
              }
              if (!hasMoreReady) {
                const pendingIntents = (await listDurableFileWatchIntents())
                  .filter((item) => item.execution.id === execution.id);
                for (const item of pendingIntents) {
                  void this.admitDurableFileWatchIntent(item).catch((error) => {
                    this.setStartProblem(execution.id, error, { kind: 'goes-on' });
                    log.warn(`File-watch intent ${item.id} remains pending:`, error);
                  });
                }
              }
            }),
            bind((message, reason) => this.setStartProblem(execution.id, message, reason)),
            bind(() => { this.startProblems.delete(execution.id); })
          )
        );
        break;
      }
      case 'mcp-poll': {
        // Arm-time pre-check (issue #54): polling a disabled server can never succeed,
        // so surface a precise trigger error immediately instead of letting the first
        // tick fail. The trigger is still armed — once the server is re-enabled the
        // next successful tick clears the error on its own (onSuccess/onFire below).
        void this.inWorkspace(async () => {
          const { mcpService } = await import('@/backend/services/mcp');
          if (await mcpService.isServerDisabled(trigger.serverName)) {
            this.setStartProblem(
              execution.id,
              `MCP server '${trigger.serverName}' is disabled — enable it on the MCP page or change the trigger`,
              { kind: 'app-off', app: trigger.serverName },
            );
          }
        })
          .catch(error =>
            log.warn(`Arm-time disabled-server check failed for ${execution.id}:`, error)
          );
        this.armed.set(
          execution.id,
          armMcpPoll(trigger, {
            callTool: bind(async (serverName, toolName, args) => {
              // Lazy import: don't pull the MCP stack into scheduler tests.
              const { mcpService } = await import('@/backend/services/mcp');
              if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before polling');
              const response = await mcpService.callTool(serverName, toolName, args);
              return {
                success: response.success === true,
                data: response.data,
                error: typeof response.error === 'string' ? response.error : undefined,
              };
            }),
            loadState: bind(() => loadExecutionState(execution.id)),
            saveState: bind(async patch => {
              await updateExecutionState(execution.id, current => ({ ...current, ...patch }),
                () => this.assertCurrentSchedule(execution));
            }),
            // Await the run and report its outcome so the poll can advance its
            // change baseline only after a successful run (commit-after-success,
            // issue #75). Keeping the trigger busy for the run's duration also
            // naturally prevents an overlapping poll of the same trigger.
            onFire: bind(async ({ summary, cause, context, deliveryId }) => {
              this.startProblems.delete(execution.id);
              await assertBundledFlujoWorkloadEffectCurrent();
              const record = await this.afterAnswer(await (this.runOfChange(execution.id, deliveryId) ?? this.fire(execution, {
                kind: 'mcp-poll',
                summary,
                cause,
                changeId: deliveryId,
                context,
                ...(execution.personaId ? { deliveryId } : {}),
              })));
              return { status: record.status, conditionRejected: record.conditionRejected };
            }),
            onError: bind((message, reason) => this.setAppStartProblem(execution.id, trigger.serverName, message, reason)),
            onSuccess: bind(() => this.startProblems.delete(execution.id)),
            evaluateAiGate: bind(async (result, gateConfig, state) => {
              // Lazy import: the gate pulls in the model/flow stack.
              const { evaluateAiGate } = await import('./triggers/llmGate');
              if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before AI gate');
              return evaluateAiGate(result, gateConfig, state);
            }),
          })
        );
        break;
      }
      case 'mcp-event': {
        const pin = `trigger:${execution.id}`;
        if (mcpEventSource(trigger) === 'claude-channel') {
          this.armed.set(
            execution.id,
            armClaudeChannel({
              connect: bind(async () => {
                const { mcpService } = await import('@/backend/services/mcp');
                if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before connecting');
                await healDeadConnection(mcpService, trigger.serverName);
                return mcpService.connectClaudeChannel(trigger.serverName);
              }),
              pin: bind(async () => {
                const { mcpService } = await import('@/backend/services/mcp');
                mcpService.pinServer(trigger.serverName, pin);
              }),
              unpin: bind(async () => {
                const { mcpService } = await import('@/backend/services/mcp');
                mcpService.unpinServer(trigger.serverName, pin);
              }),
              listen: bind(listener => subscribeInboundEvents(trigger.serverName, listener)),
              deliver: bind(async (batch) => {
                const [{ deliverClaudeChannelEvents }, { steerEventWithRuntime }] = await Promise.all([
                  import('./mcpEventDelivery'),
                  import('./eventSteering'),
                ]);
                return deliverClaudeChannelEvents({
                  scheduler: this,
                  loadState: loadExecutionState,
                  updateState: (executionId, update) => updateExecutionState(executionId, update),
                  steer: steerEventWithRuntime,
                  onBackgroundError: (message, error) => log.warn(`${message} for ${execution.id}:`, error),
                }, execution.id, batch);
              }),
              onError: bind((message, reason) => this.setAppStartProblem(execution.id, trigger.serverName, message, reason)),
              onSuccess: () => { this.startProblems.delete(execution.id); },
            })
          );
          break;
        }
        const eventPin = {
          pin: bind(async () => {
            const { mcpService } = await import('@/backend/services/mcp');
            mcpService.pinServer(trigger.serverName, pin);
          }),
          unpin: bind(async () => {
            const { mcpService } = await import('@/backend/services/mcp');
            mcpService.unpinServer(trigger.serverName, pin);
          }),
        };
        const eventCursor = {
          loadCursor: bind(async () => {
            const { resumeCursor } = await import('./mcpEventDelivery');
            return resumeCursor(await loadExecutionState(execution.id), trigger);
          }),
          saveCursor: bind(async (cursor: string) => {
            const { withEventCursor } = await import('./mcpEventDelivery');
            await updateExecutionState(execution.id, current => withEventCursor(current, trigger, cursor),
              () => this.assertCurrentSchedule(execution));
          }),
        };
        const deliverOccurrences = (delivery: 'push' | 'poll') => bind(async (batch: McpEventOccurrence[]) => {
          const [{ deliverMcpEventOccurrences }, { steerEventWithRuntime }] = await Promise.all([
            import('./mcpEventDelivery'),
            import('./eventSteering'),
          ]);
          return deliverMcpEventOccurrences({
            scheduler: this,
            loadState: loadExecutionState,
            updateState: (executionId, update) => updateExecutionState(executionId, update),
            steer: steerEventWithRuntime,
            onBackgroundError: (message, error) => log.warn(`${message} for ${execution.id}:`, error),
          }, execution.id, delivery, batch);
        });
        const delivery = mcpEventDelivery(trigger);
        if (delivery === 'push') {
          this.armed.set(
            execution.id,
            armMcpEventStream({
              open: bind(async (cursor: string | null, handlers: McpEventStreamHandlers) => {
                const { mcpService } = await import('@/backend/services/mcp');
                if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before opening the event stream');
                return withLiveConnection(mcpService, trigger.serverName, () => mcpService.openServerEventStream(trigger.serverName, {
                  name: trigger.eventName,
                  arguments: trigger.arguments,
                  cursor,
                }, handlers));
              }),
              ...eventCursor,
              deliver: deliverOccurrences('push'),
              ...eventPin,
              onError: bind((message, reason) => this.setAppStartProblem(execution.id, trigger.serverName, message, reason)),
              onSuccess: () => { this.startProblems.delete(execution.id); },
            })
          );
          break;
        }
        if (delivery === 'poll') {
          this.armed.set(
            execution.id,
            armMcpEventPoll({
              poll: bind(async (cursor: string | null) => {
                const { mcpService } = await import('@/backend/services/mcp');
                if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before polling');
                return withLiveConnection(mcpService, trigger.serverName, () => mcpService.pollServerEvent(trigger.serverName, {
                  name: trigger.eventName,
                  arguments: trigger.arguments,
                  cursor,
                  maxEvents: MCP_EVENT_POLL_BATCH,
                }));
              }),
              ...eventCursor,
              deliver: deliverOccurrences('poll'),
              ...eventPin,
              onError: bind((message, reason) => this.setAppStartProblem(execution.id, trigger.serverName, message, reason)),
              onSuccess: () => { this.startProblems.delete(execution.id); },
            })
          );
          break;
        }
        this.armed.set(
          execution.id,
          armMcpEvent({
            subscribe: bind(async (ttlMs: number) => {
              const { mcpService } = await import('@/backend/services/mcp');
              if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before subscribing');
              const cursor = await eventCursor.loadCursor();
              const granted = await withLiveConnection(mcpService, trigger.serverName, () => mcpService.subscribeServerEvent(trigger.serverName, {
                name: trigger.eventName,
                arguments: trigger.arguments,
                url: mcpEventDeliveryUrl(execution.id, trigger, getCurrentWorkspace()),
                secret: trigger.secret,
                ttlMs,
                cursor,
              }));
              // The answer carries a safe resume point, so a quiet subscription
              // does not fall behind the server's history.
              if (granted.cursor) await eventCursor.saveCursor(granted.cursor);
              return granted;
            }),
            unsubscribe: bind(async () => {
              const { mcpService } = await import('@/backend/services/mcp');
              await mcpService.unsubscribeServerEvent(trigger.serverName, {
                name: trigger.eventName,
                arguments: trigger.arguments,
                url: mcpEventDeliveryUrl(execution.id, trigger, getCurrentWorkspace()),
              });
            }),
            ...eventPin,
            onError: bind((message, reason) => this.setAppStartProblem(execution.id, trigger.serverName, message, reason)),
            onSuccess: () => { this.startProblems.delete(execution.id); },
          })
        );
        break;
      }
      case 'url-watch': {
        this.armed.set(
          execution.id,
          armUrlWatch(trigger, {
            assertCurrent: bind(async () => {
              if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before URL effect');
            }),
            loadState: bind(() => loadExecutionState(execution.id)),
            saveState: bind(async patch => {
              await updateExecutionState(execution.id, current => ({ ...current, ...patch }),
                () => this.assertCurrentSchedule(execution));
            }),
            // Await + report outcome so the baseline hash advances only after a
            // successful run (commit-after-success, issue #75).
            onFire: bind(async ({ summary, context, deliveryId }) => {
              this.startProblems.delete(execution.id);
              await assertBundledFlujoWorkloadEffectCurrent();
              const record = await this.afterAnswer(await (this.runOfChange(execution.id, deliveryId) ?? this.fire(execution, {
                kind: 'url-watch',
                summary,
                changeId: deliveryId,
                context,
                ...(execution.personaId ? { deliveryId } : {}),
              })));
              return { status: record.status, conditionRejected: record.conditionRejected };
            }),
            onError: bind((message, reason) => this.setStartProblem(execution.id, message, reason)),
            onSuccess: bind(() => this.startProblems.delete(execution.id)),
          })
        );
        break;
      }
      case 'flow-event': {
        this.armed.set(
          execution.id,
          armFlowEvent(trigger, {
            onFire: bind(({
              summary,
              cause,
              context,
              chainDepth,
              sourceConversationId,
              deliveryId,
            }) => {
              this.startProblems.delete(execution.id);
              const firePayload: TriggerFirePayload = {
                kind: 'flow-event',
                summary,
                cause,
                context,
                chainDepth,
                parentConversationId: sourceConversationId,
                ...(execution.personaId && deliveryId ? { deliveryId } : {}),
              };
              if (execution.personaId) {
                // Durable bus publication is acknowledged only after the
                // downstream Persona mailbox owns the event.
                return this.admitPersonaFire(execution, firePayload).then((admitted) => {
                  void admitted.completion.catch((error) =>
                    log.error(`Flow-event continuation failed for ${execution.id}:`, error)
                  );
                });
              }
              // Fire-and-forget: the bus listener is synchronous. Any run
              // outcome is recorded by fire() as a RunRecord. Thread the
              // upstream run's conversation as the parent (#214) so the produced
              // run records its lineage for the sidebar's per-run wave tree.
              void this.fire(execution, firePayload).catch(
                error => log.error(`Flow-event fire failed for ${execution.id}:`, error)
              );
            }),
            // Loop safety: record the depth-limit skip as a run so it's auditable.
            onSkip: bind((message, reason) => {
              const at = new Date().toISOString();
              const runId = uuidv4();
              this.recordSchedulerSkip(execution, runId, message);
              void this.recordUnstartedFire(execution, { kind: 'flow-event', summary: 'Flow event' }, {
                runId,
                conversationId: '',
                firedAt: at,
                finishedAt: at,
                status: 'skipped',
                triggerSummary: 'Flow event',
                cause: { kind: 'flow-event' },
                error: message,
                reason,
              }).catch(error =>
                log.warn(`Failed to record flow-event skip for ${execution.id}:`, error)
              );
            }),
            onError: bind((message, reason) => this.setStartProblem(execution.id, message, reason)),
            listenerKey: execution.id,
          })
        );
        break;
      }
      default:
        log.warn(
          `Trigger type "${(trigger as { type: string }).type}" is not implemented — "${execution.name}" not armed`
        );
    }
  }

  // --- persistence ---------------------------------------------------------

  private async loadFile(): Promise<PlannedExecutionsFile> {
    const file = await loadItem<PlannedExecutionsFile>(
      StorageKey.PLANNED_EXECUTIONS,
      EMPTY_FILE
    );
    // Defensive defaults so a hand-edited file can't crash the scheduler.
    const paused = file.paused === true && !(file.goesOnAt && Date.parse(file.goesOnAt) <= Date.now());
    return {
      version: 1,
      paused,
      ...(paused && file.pausedAt ? { pausedAt: file.pausedAt } : {}),
      ...(paused && file.goesOnAt ? { goesOnAt: file.goesOnAt } : {}),
      executions: Array.isArray(file.executions)
        ? file.executions.map(withStartRestrictions)
        : [],
    };
  }

  private async fileForStarting(): Promise<PlannedExecutionsFile> {
    const file = await this.loadFile();
    return this.isResting ? { ...file, paused: true } : file;
  }

  /**
   * The file as it is after this call, for callers that only look at it. Hundreds of automations
   * ask at the same time when FLUJO starts: those who ask while it is being read share the read after it.
   */
  private fileAfterNow(): Promise<PlannedExecutionsFile> {
    return this.nextRead ??= this.runningRead.then(() => {
      this.nextRead = undefined;
      const read = this.loadFile();
      this.runningRead = read.then(() => undefined, () => undefined);
      return read;
    });
  }

  private async saveFile(file: PlannedExecutionsFile): Promise<void> {
    await saveItem(StorageKey.PLANNED_EXECUTIONS, file);
  }

  /** Deterministic compatibility identity for rows persisted before Phase 2. */
  private executionGenerationId(
    execution: Pick<PlannedExecution, 'id' | 'createdAt' | 'generationId'>,
  ): string {
    return execution.generationId ?? `legacy-${createHash('sha256')
      .update(`${execution.id}\0${execution.createdAt}`)
      .digest('hex')
      .slice(0, 40)}`;
  }

  // --- CRUD ----------------------------------------------------------------

  async isPaused(): Promise<boolean> {
    return (await this.loadFile()).paused;
  }

  /** Until when all of them rest, when they go on by themselves. */
  async goesOnAt(): Promise<string | undefined> {
    return (await this.loadFile()).goesOnAt;
  }

  /** What a person paused stays paused until a person lets it go on. */
  async pauseUntil(time: Date): Promise<void> {
    if (await this.isPaused() && !await this.goesOnAt()) return;
    await this.setPaused(true, time.toISOString());
  }

  /** Ends the pause that would end by itself, and not one of a person. */
  async endPauseUntil(): Promise<void> {
    if (await this.goesOnAt()) await this.setPaused(false);
  }

  async setPaused(paused: boolean, goesOnAt?: string): Promise<void> {
    await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      await lock.assertOwned();
      await this.saveFile({ ...file, paused, pausedAt: !paused ? undefined : file.pausedAt ?? new Date().toISOString(), goesOnAt });
    });
    await this.reconcile();
  }

  async list(): Promise<PlannedExecutionListEntry[]> {
    const file = await this.loadFile();
    const waiting = this.waitingStarts();
    return Promise.all(
      file.executions.map(async execution => {
        const recovery = await this.refreshWorkerRecoveryStatus(execution, file.paused);
        if (recovery) this.workerRecoveryStatuses.set(execution.id, recovery);
        const now = await runsNow([
          ...[...this.running.get(execution.id) ?? []].map(([runId, since]) => ({ runId, since, conversationId: this.live.get(runId)?.start.conversationId })),
          ...this.openRunsOf(execution.id).map(({ runId, since, conversationId, asks, pausedInDebugger }) => ({
            runId,
            since,
            conversationId,
            ...(asks ? { asks: true as const, ...(pausedInDebugger ? { pausedInDebugger: true as const } : {}) } : {}),
          })),
        ]);
        const problem = execution.enabled ? await this.folderProblem(execution) : undefined;
        const status = this.getStatus(execution, waiting, file.paused);
        return { execution, status: problem ? { ...status, lastTriggerError: problem.message, startProblem: problem.reason } : status, lastRun: await loadLastRunRecord(execution.id), now };
      })
    );
  }

  /**
   * A note from an event source (skipped events, an ended subscription) shown on
   * the automation card. It clears itself on the trigger's next successful check.
   */
  reportTriggerNotice(id: string, message: string, reason?: AutomationReason): void {
    this.setStartProblem(id, message, reason);
  }

  /** Says it at once, and then what solves it: signing in, switching the app on, or asking it for something else. */
  private setAppStartProblem(id: string, app: string, message: string, reason?: AutomationReason): void {
    const known = this.startProblems.get(id);
    const stillKnown = known?.reason && 'app' in known.reason && known.reason.app === app ? known.reason : undefined;
    if (reason || known?.message !== message) this.setStartProblem(id, message, reason ?? stillKnown);
    if (reason) return;
    void this.inWorkspace(async () => {
      const { mcpService } = await import('@/backend/services/mcp');
      const isOff = await mcpService.isServerDisabled(app);
      const { status } = await mcpService.getServerStatus(app);
      const kind = isOff ? 'app-off'
        : status === 'requires_authentication' ? 'app-signed-out'
          : status === 'connected' ? 'app-refused' : undefined;
      if (this.startProblems.get(id)?.message === message) this.setStartProblem(id, message, kind && { kind, app });
    }).catch(error => log.warn(`Could not look at app ${app} for ${id}:`, error));
  }

  private setStartProblem(id: string, problem: unknown, reason?: AutomationReason): void {
    const said = {
      message: problem instanceof Error ? problem.message : String(problem),
      reason: problem instanceof AutomationProblem ? problem.reason : reason,
    };
    if (!isEqual(said, this.startProblems.get(id))) this.startProblems.set(id, said);
  }

  async get(id: string): Promise<PlannedExecution | null> {
    const file = await this.loadFile();
    return file.executions.find(e => e.id === id) ?? null;
  }

  /** Every saved automation's settings, without run status or history. */
  async listConfigs(): Promise<PlannedExecution[]> {
    return (await this.loadFile()).executions;
  }

  private async refreshWorkerRecoveryStatus(execution: PlannedExecution, paused: boolean) {
    let status = await inspectWorkerRecovery(execution, paused, this.workerLocalClaims);
    if (status?.pending && !this.workerLocalClaims.has(status.pending.runId)
        && ['unresolved-admission', 'not-opted-in', 'definition-changed'].includes(status.reason)) {
      // Only a signed installation-local observation can clear uncertainty.
      // Imported/caller-written history, ACKs and approval rows confer no authority.
      if (await reconcileWorkerTerminalObservation(execution)) {
        status = await inspectWorkerRecovery(execution, paused, this.workerLocalClaims);
      }
    }
    return status;
  }

  async setWorkerLocalRecovery(id: string, input: {
    enabled: boolean; expectedGenerationId: string; expectedDefinitionSha256: string;
  }): Promise<void> {
    if (!isWorkerMode() || getWorkerBootstrapStatus().state !== 'ready') {
      throw new Error('Worker is not ready for local recovery enrollment');
    }
    await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async lock => {
      const file = await this.loadFile();
      const execution = file.executions.find(candidate => candidate.id === id);
      if (!execution) throw new Error('Planned execution not found');
      if (input.enabled && this.isRunning(id)) throw new Error('Plan has a live run; enrollment cannot replace it');
      await lock.assertOwned();
      await enrollWorkerRecovery(execution, input.enabled, input.expectedGenerationId, input.expectedDefinitionSha256);
    });
    await this.reconcile();
  }

  private fireWorkerOccurrence(execution: PlannedExecution, payload: TriggerFirePayload,
    occurrenceAt: string): Promise<RunRecord> {
    const before = execution.overlapStrategy === 'skip' ? undefined : this.workerOccurrences.get(execution.id);
    const run = () => this.runWorkerOccurrence(execution, payload, occurrenceAt);
    const occurrence = before ? before.then(run, run) : run();
    this.workerOccurrences.set(execution.id, occurrence);
    const forget = () => {
      if (this.workerOccurrences.get(execution.id) === occurrence) this.workerOccurrences.delete(execution.id);
    };
    void occurrence.then(forget, forget);
    return occurrence;
  }

  private async runWorkerOccurrence(execution: PlannedExecution, payload: TriggerFirePayload,
    occurrenceAt: string): Promise<RunRecord> {
    const runId = uuidv4();
    // Register the local waiter before publishing its durable claim. A reconcile
    // crossing the atomic write must not mistake this live owner for a restart.
    this.workerLocalClaims.add(runId);
    let admitted;
    try { admitted = await claimWorkerOccurrence(execution, occurrenceAt, runId); }
    catch (error) { this.workerLocalClaims.delete(runId); throw error; }
    if (admitted !== 'eligible') {
      this.workerLocalClaims.delete(runId);
      const now = new Date().toISOString();
      const record: RunRecord = { runId, executionGenerationId: this.executionGenerationId(execution),
        conversationId: '', firedAt: now, finishedAt: now, status: 'skipped',
        ...whatStarted(payload), error: `Worker schedule suppressed: ${admitted}` };
      this.recordSchedulerSkip(execution, runId, record.error!);
      return this.finishFireRecord(execution, payload, record);
    }
    try {
      const result = await this.fire(execution, payload, runId);
      await observeWorkerOccurrence(execution, result);
      return result;
    } finally {
      this.workerLocalClaims.delete(runId);
      await this.reconcile();
    }
  }

  /**
   * Permanently retire exact Persona-targeted configs and their resumable live
   * intents while preserving retained attribution evidence. This applies to
   * every Persona deletion policy: retaining a tombstone must never leave a
   * deleted actor runnable.
   */
  async retirePersonaByPersonaId(
    personaId: string,
  ): Promise<SchedulerPersonaRetirementResult> {
    return this.inWorkspace(async () => {
      EnduringAgentIdSchema.parse(personaId);
      const affectedExecutionIds: string[] = [];
      const plannedExecutions = await withPersonaRuntimeLock(
        CONFIG_MUTATION_LOCK_ID,
        async (lock) => {
          const file = await this.loadFile();
          let changed = 0;
          const executions = file.executions.map((execution) => {
            if (execution.personaId !== personaId) return execution;
            affectedExecutionIds.push(execution.id);
            if (execution.personaRetired && !execution.enabled) return execution;
            changed += 1;
            return {
              ...execution,
              enabled: false,
              personaRetired: true as const,
            };
          });
          if (changed === 0) return 0;
          await lock.assertOwned();
          await this.saveFile({ ...file, executions });
          return changed;
        },
      );

      // Fence durable continuations before disarming process-local triggers so
      // a recovered projection cannot submit work for the deleted actor.
      const pendingProjections = await removePersonaSchedulerProjectionsForPersonaId(personaId);
      if (affectedExecutionIds.length > 0) {
        await this.reconcile();
        await this.dropStarts(affectedExecutionIds, 'agent-gone');
        for (const id of affectedExecutionIds) this.startProblems.delete(id);
      }
      const inTrash = [
        ...(await readTrashItems<PlannedExecution>({ kind: 'automation' })).map(({ id, payload }) => ({ id, execution: payload })),
        ...(await readTrashItems<ClearedStarts>({ kind: 'automation-starts' })).map(({ id, payload }) => ({ id, execution: payload.execution })),
      ];
      for (const { id, execution } of inTrash) if (execution.personaId === personaId) await deleteTrashItemForGood(id);
      const [pendingApprovals, pendingFileWatchIntents] = await Promise.all([
        removePendingApprovalsForPersonaId(personaId),
        removeDurableFileWatchIntentsForPersonaId(personaId),
      ]);
      return {
        plannedExecutions,
        pendingApprovals,
        pendingProjections,
        pendingFileWatchIntents,
      };
    });
  }

  /**
   * Retire exact Persona schedules, then erase their attribution triple from
   * durable config/history evidence. `personaArchived` is the nonidentifying
   * marker; `personaRetired` independently records the permanent runtime fence.
   */
  async anonymizePersonaAttributionByPersonaId(
    personaId: string,
  ): Promise<SchedulerPersonaAnonymizationResult> {
    EnduringAgentIdSchema.parse(personaId);
    const retirement = await this.retirePersonaByPersonaId(personaId);
    return this.inWorkspace(async () => {
      const plannedExecutions = await withPersonaRuntimeLock(
        CONFIG_MUTATION_LOCK_ID,
        async (lock) => {
          const file = await this.loadFile();
          let changed = 0;
          const executions = file.executions.map((execution) => {
            if (execution.personaId !== personaId) return execution;
            changed += 1;
            const archived = {
              ...execution,
              enabled: false,
              personaRetired: true as const,
              personaArchived: true as const,
            };
            delete archived.personaId;
            return archived;
          });
          if (changed === 0) return 0;
          await lock.assertOwned();
          await this.saveFile({ ...file, executions });
          return changed;
        },
      );
      if (plannedExecutions > 0) await this.reconcile();
      const histories = await anonymizeRunHistoryPersonaAttribution(personaId);
      return {
        ...retirement,
        plannedExecutions,
        runHistories: histories.histories,
        runRecords: histories.records,
        terminalReceipts: histories.terminalReceipts,
      };
    });
  }

  /**
   * Create a new execution. Fills timestamps/webhook-token server-side. The
   * client MAY supply the id — that's what lets the editor show the webhook URL
   * before the first save, AND what lets a package applier install a planned
   * execution under a deterministic, human-readable id (e.g. `pkg--my-flow`) so
   * upgrades/removals are idempotent without a name→id bookkeeping table
   * (issue #113, mirroring POST /api/flow). The charset is deliberately
   * restricted to a safe identifier: it excludes path separators, `..`,
   * whitespace and control chars, so a caller id can never escape the per-run
   * storage key (planned-execution-state/<id>.json, run history) it derives.
   */
  async create(
    input: Omit<
      PlannedExecution,
      | 'id'
      | 'generationId'
      | 'createdAt'
      | 'updatedAt'
      | 'personaArchived'
      | 'personaRetired'
    > & { id?: string }
  ): Promise<{ execution?: PlannedExecution; conflict?: boolean } & Partial<Refusal>> {
    input = await forTheWholeAgent(withAutomationStarter(input));
    const restrictionError = this.validateRestrictionFields(input);
    if (restrictionError) return { error: restrictionError };
    const normalizedInput = { ...withStartRestrictions(input), trigger: this.normalizeTrigger(input.trigger) };
    const error = this.validateInput(normalizedInput);
    if (error) {
      return { error };
    }
    const personaTargetError = await this.validatePersonaTarget(normalizedInput);
    if (personaTargetError) return { error: personaTargetError };
    const refusedFolder = await this.folderProblem(normalizedInput);
    if (refusedFolder) return refusal('watched-folder-not-allowed', refusedFolder.message);
    // newRecordId also refuses `.` and `..`, so an id can never walk out of the
    // per-run storage folder (planned-execution-state/<id>.json).
    const newId = newRecordId(input.id);
    if (!newId.ok) return { error: newId.error };
    const now = new Date().toISOString();
    const execution = omitUndefinedPersonaTargetFields({
      ...normalizedInput,
      tell: normalizedInput.tell ?? (normalizedInput.saveConversations === undefined ? 'always' : tellOf(normalizedInput)),
      // Treat a blank folder as "unfiled" and keep folder names tidy at the
      // persistence boundary, regardless of whether the caller is the UI/API.
      folder: input.folder?.trim() || undefined,
      workFolder: input.workFolder ?? null,
      id: newId.id,
      generationId: uuidv4(),
      createdAt: now,
      updatedAt: now,
    });
    const mutation = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      // Re-read inside the cross-process serialization boundary: two creators
      // for the same id cannot both validate against a stale snapshot.
      const file = await this.loadFile();
      if (file.executions.some(e => e.id === execution.id)) {
        return { conflict: true as const };
      }
      // Persona deletion retires schedules under this same config lock. Repeat
      // the target/tombstone lookup here so validation performed before lock
      // acquisition cannot cross deletion and persist a fresh runnable target.
      const personaTargetError = await this.validatePersonaTarget(execution);
      if (personaTargetError) return { error: personaTargetError };
      await lock.assertOwned();
      if (isWorkerMode()) {
        if (getWorkerBootstrapStatus().state !== 'ready') throw new Error('Worker is not ready for local plan creation');
        await recordWorkerLocalCreation(execution);
      }
      await this.saveFile({ ...file, executions: [...file.executions, execution] });
      await placesChosen({}, { others: [execution] });
      // A deliberate recreation establishes a new generation. Clear the
      // execution-wide admission fence while retaining old projection-id
      // tombstones, which continue fencing loaded old continuations.
      await restorePersonaSchedulerExecution(execution.id);
      return {};
    });
    if (mutation.conflict) {
      return {
        error: `A planned execution with id "${execution.id}" already exists`,
        conflict: true,
      };
    }
    if (mutation.error) return { error: mutation.error };
    await this.reconcileCommitted(execution);
    return { execution };
  }

  async update(
    id: string,
    patch: Partial<Omit<
      PlannedExecution,
      | 'id'
      | 'generationId'
      | 'createdAt'
      | 'updatedAt'
      | 'personaArchived'
      | 'personaRetired'
    >>
  ): Promise<{ execution?: PlannedExecution } & Partial<Refusal>> {
    // Folder and star only sort the list. Avoid re-arming every trigger or
    // cancelling queued work just because an automation was moved.
    const runtimeConfigChanged = Object.keys(patch).some(key => key !== 'folder' && key !== 'favorite');
    if (runtimeConfigChanged) patch = withAutomationStarter(patch);
    const mutation = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const index = file.executions.findIndex(e => e.id === id);
      if (index < 0) {
        return refusal('automation-gone', `No planned execution with id "${id}"`);
      }
      const rawFolder = (patch as { folder?: unknown }).folder;
      if (
        Object.prototype.hasOwnProperty.call(patch, 'folder')
        && rawFolder !== undefined
        && typeof rawFolder !== 'string'
      ) {
        return { error: 'Folder must be text' };
      }
      const restrictionError = this.validateRestrictionFields(patch);
      if (restrictionError) return { error: restrictionError };
      const current = file.executions[index];
      if (current.personaRetired || current.personaArchived) {
        return refusal('automation-agent-deleted', 'A retired Persona planned execution is read-only');
      }
      const merged = omitUndefinedPersonaTargetFields(await forTheWholeAgent(withStartRestrictions({
        ...current,
        ...patch,
        // An explicit blank folder clears the assignment. When folder is absent
        // from the patch, retain the current assignment.
        ...(Object.prototype.hasOwnProperty.call(patch, 'folder')
          ? { folder: typeof rawFolder === 'string' ? rawFolder.trim() || undefined : undefined }
          : {}),
        ...(patch.trigger ? { trigger: this.normalizeTrigger(patch.trigger) } : {}),
        pausedUntil: (patch.enabled && !current.enabled ? undefined : 'pausedUntil' in patch ? patch.pausedUntil : current.pausedUntil) || undefined,
        id,
        generationId: this.executionGenerationId(current),
        createdAt: current.createdAt,
        updatedAt: runtimeConfigChanged ? new Date().toISOString() : current.updatedAt,
      })));
      const error = this.validateInput(merged);
      if (error) return { error };
      const personaTargetError = await this.validatePersonaTarget(merged);
      if (personaTargetError) return { error: personaTargetError };
      const refusedFolder = runtimeConfigChanged && merged.enabled ? await this.folderProblem(merged) : undefined;
      if (refusedFolder) return refusal('watched-folder-not-allowed', refusedFolder.message);
      const executions = [...file.executions];
      executions[index] = merged;
      await lock.assertOwned();
      await this.saveFile({ ...file, executions });
      await placesChosen({ others: [current] }, { others: [merged] });
      return { execution: merged };
    });
    if (!('execution' in mutation)) return mutation;
    const merged = mutation.execution;
    if (!runtimeConfigChanged) {
      return { execution: merged };
    }
    await this.reconcileCommitted(merged);
    return { execution: merged };
  }

  /**
   * What an automation works with is again what it was before a change. `false`: it was changed since, and stays as it is.
   * It is again the automation of who had it before when nothing else was changed since, and else of who puts it back.
   */
  async putBack(before: PlannedExecution, changed: PlannedExecution): Promise<boolean> {
    const works = ({ flowId, personaId, behaviorSlotKey, trigger, aiGate, startedBy }: PlannedExecution) =>
      omitBy({ flowId, personaId, behaviorSlotKey, trigger, aiGate, startedBy }, isUndefined) as Partial<PlannedExecution>;
    const allThatRuns = (execution: PlannedExecution) => omitBy(omit(execution, 'folder', 'favorite', 'updatedAt'), isUndefined);
    const now = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const current = file.executions.find(({ id }) => id === before.id);
      if (!current || !isEqual(works(current), works(changed))) return undefined;
      const execution = {
        ...omit(current, Object.keys(works(changed))),
        ...(isEqual(allThatRuns(current), allThatRuns(changed)) ? works(before) : withAutomationStarter(works(before))),
        updatedAt: new Date().toISOString(),
      } as PlannedExecution;
      await lock.assertOwned();
      await this.saveFile({ ...file, executions: file.executions.map(each => each === current ? execution : each) });
      return execution;
    });
    if (now) await this.reconcileCommitted(now);
    return Boolean(now);
  }

  /** The app that automations wait for has another name. What they saw of it already stays seen. */
  async renameApp(from: string, to: string): Promise<void> {
    const renamed = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const changed = new Map(file.executions.filter(execution => appsOf(execution).includes(from)).map(execution => [execution, withApps(execution, new Map([[from, to]]))]));
      if (changed.size > 0) {
        await lock.assertOwned();
        await this.saveFile({ ...file, executions: file.executions.map(execution => changed.get(execution) ?? execution) });
      }
      return { changed, all: file.executions.map(execution => changed.get(execution) ?? execution) };
    });
    for (const { id, trigger } of renamed.all) {
      if (trigger.type !== 'mcp-event' || trigger.serverName !== to) continue;
      const [before, after] = [mcpEventFingerprint({ ...trigger, serverName: from }), mcpEventFingerprint(trigger)];
      await updateExecutionState(id, state => state.eventCursorFor === before ? { ...state, eventCursorFor: after } : state);
    }
    for (const now of renamed.changed.values()) await this.reconcileCommitted(now);
  }

  /** Moves an automation to the trash. What runs goes on; what waits keeps its place until the automation is back. */
  async delete(id: string, trashParentId?: string): Promise<{ success: boolean; error?: string; undoId?: string }> {
    const undoId = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const current = file.executions.find((execution) => execution.id === id);
      if (!current) return undefined;
      const deleted = await putInTrash({
        kind: 'automation', itemId: id, label: current.name, payload: current, parentId: trashParentId,
      });
      try {
        await lock.assertOwned();
        await this.saveFile({
          ...file,
          executions: file.executions.filter((execution) => execution.id !== id),
        });
      } catch (error) {
        await discardTrashItem(deleted.id);
        throw error;
      }
      return deleted.id;
    });
    if (!undoId) return { success: false, ...refusal('automation-gone', `No planned execution with id "${id}"`) };
    await this.reconcile();
    this.startProblems.delete(id);
    return { success: true, undoId };
  }

  /** Brings a deleted automation back. A new one under the same id keeps it; the old one then gets its own. */
  async restore(deleted: PlannedExecution, at: number, placeFor: PlaceFor): Promise<void> {
    const back = await forTheWholeAgent(await withAppsAsNow(deleted, at));
    const restored = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const inUse = (id: string) => file.executions.find((execution) => execution.id === id);
      const { id, isThere } = await placeFor(inUse(back.id) ? uuidv4() : back.id, (place) => Boolean(inUse(place)));
      if (isThere) return inUse(id);
      const execution = { ...back, id, updatedAt: new Date().toISOString() };
      await lock.assertOwned();
      await this.saveFile({ ...file, executions: [...file.executions, execution] });
      return execution;
    });
    if (restored) await this.reconcileCommitted(restored);
  }

  /**
   * Automations of a backup, for the person who brings them back. One with the same id is replaced and keeps its keys.
   * Only one that is on here, or was when it was deleted here, is on again: any other may still run on the computer
   * the backup comes from.
   */
  async bringBack(archived: readonly unknown[], madeAt: number): Promise<AutomationsBack & { count: number; refused: string[] }> {
    const back = { count: 0, refused: [] as string[], switchedOff: 0, newAddress: 0 };
    const deleted = await readTrashItems<PlannedExecution>({ kind: 'automation' });
    await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const executions = new Map(file.executions.map(execution => [execution.id, execution]));
      const added: string[] = [];
      for (const entry of archived) {
        const saved = await forTheWholeAgent(withAutomationStarter(entry) as PlannedExecution);
        const id = newRecordId(saved?.id);
        const current = id.ok ? executions.get(id.id) : undefined;
        const known = current ?? deleted.find(({ itemId }) => itemId === saved?.id)?.payload;
        const refusal = !id.ok ? id.error
          : isPersonaControlledPlannedExecution(saved) || isPersonaControlledPlannedExecution(current) ? 'It belongs to an agent with memory'
            : this.validateRestrictionFields(saved) ?? this.validateInput(saved);
        if (!id.ok || refusal) {
          log.warn('An automation of a backup was not brought back', { id: saved?.id, refusal });
          back.refused.push(typeof saved?.name === 'string' ? saved.name : '');
          continue;
        }
        const named = await withAppsAsNow(saved, madeAt);
        const trigger = withKeysOf(known?.trigger, named.trigger);
        const enabled = saved.enabled && known?.enabled === true;
        const now = new Date().toISOString();
        if (saved.enabled && !enabled) back.switchedOff += 1;
        if (trigger.type === 'webhook' && !trigger.token) back.newAddress += 1;
        if (!current) added.push(id.id);
        executions.set(id.id, {
          ...withStartRestrictions(named), id: id.id, trigger: this.normalizeTrigger(trigger), enabled,
          generationId: current ? this.executionGenerationId(current) : uuidv4(),
          createdAt: current?.createdAt ?? saved.createdAt ?? now, updatedAt: now,
        });
        back.count += 1;
      }
      await lock.assertOwned();
      await this.saveFile({ ...file, executions: [...executions.values()] });
      for (const id of added) await restorePersonaSchedulerExecution(id);
    });
    await this.reconcile();
    return back;
  }

  /** All automations as they are saved. */
  async saved(): Promise<PlannedExecution[]> {
    return (await this.loadFile()).executions;
  }

  /** Puts automations back as they were before a backup changed them. */
  async putSaved(executions: readonly PlannedExecution[]): Promise<void> {
    await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const all = new Map([...file.executions, ...executions].map(execution => [execution.id, execution]));
      await lock.assertOwned();
      await this.saveFile({ ...file, executions: [...all.values()] });
    });
    await this.reconcile();
  }

  /** The trash let go of an automation: its waiting starts, run history and trigger state go too. */
  async forgetDeleted(deleted: PlannedExecution): Promise<void> {
    if (await this.get(deleted.id)) return;
    const generationId = this.executionGenerationId(deleted);
    await this.dropStarts([deleted.id], 'deleted');
    for (const { conversationId } of this.openRunsOf(deleted.id)) {
      await (await import('@/backend/execution/flow/stopChat')).stopChat(conversationId, 'automation-deleted');
    }
    await removePersonaSchedulerProjectionsForExecution(deleted.id, generationId);
    await removeDurableFileWatchIntentsForExecution(deleted.id, generationId);
    await deleteRunHistory(deleted.id);
    await deleteExecutionState(deleted.id);
  }

  private async isInTrash(id: string, generationId?: string): Promise<boolean> {
    return (await readTrashItems<PlannedExecution>({ kind: 'automation', itemId: id }))
      .some(({ payload }) => !generationId || this.executionGenerationId(payload) === generationId);
  }

  /** Takes the starts that wait now out of the line. Undo puts them back in their old places. */
  async clearStarts(id: string): Promise<{ cleared: number; undoId?: string } | null> {
    const execution = await this.get(id);
    if (!execution) return null;
    const waiting = [...this.live.values()].filter(({ start, state }) => start.executionId === id && state === 'waiting');
    if (waiting.length === 0) return { cleared: 0 };
    const undoId = uuidv4();
    const keep = (lives: LiveStart[]) => putInTrash<ClearedStarts>({
      id: undoId, kind: 'automation-starts', itemId: id, label: execution.name,
      payload: { execution, starts: lives.map(({ start }) => start) }, counts: { starts: lives.length },
    });
    await keep(waiting);
    const cleared = waiting.filter(({ state }) => state === 'waiting');
    for (const live of cleared) {
      live.dropped = 'left-out';
      live.wake?.();
    }
    if (cleared.length === 0) {
      await discardTrashItem(undoId);
      return { cleared: 0 };
    }
    if (cleared.length < waiting.length) await keep(cleared);
    await appendRunRecords(id, await Promise.all(cleared.map(({ completion }) => completion)));
    return { cleared: cleared.length, undoId };
  }

  /** Each of them runs for the person it belongs to, not for the one who brings it back. */
  async restoreStarts({ execution, starts }: ClearedStarts): Promise<void> {
    await removeRunRecords(execution.id, starts.map(({ runId }) => runId));
    const current = await this.get(execution.id) ?? execution;
    for (const cleared of starts) {
      const start: SchedulerStart = { ...cleared, broughtBack: true };
      if (this.isWrittenDown(start)) await addSchedulerStart(start);
      void runWithoutAccountPrincipal(() => this.launchStart(start, current)).completion.catch(error =>
        log.error(`Start ${start.runId} failed after it was brought back:`, error));
    }
  }

  private async dropStarts(executionIds: string[], reason: Dropped): Promise<void> {
    const ids = new Set(executionIds);
    for (const live of this.live.values()) {
      if (!ids.has(live.start.executionId)) continue;
      live.dropped = reason;
      live.wake?.();
    }
    for (const start of await listSchedulerStarts()) {
      if (ids.has(start.executionId) && !this.live.has(start.runId)) await removeSchedulerStart(start.runId);
    }
  }

  /**
   * Fill server-side trigger fields: an empty webhook token generates one;
   * legacy interval-based poll configs gain an equivalent cron on save.
   */
  private normalizeTrigger(trigger: PlannedExecution['trigger']): PlannedExecution['trigger'] {
    if (trigger?.type === 'webhook' && !trigger.token) {
      return { ...trigger, token: uuidv4() };
    }
    if (trigger?.type === 'mcp-event') {
      const { steerConversationId, ...rest } = trigger;
      const steer = typeof steerConversationId === 'string' ? steerConversationId.trim() : steerConversationId;
      return {
        ...rest,
        secret: trigger.secret || newMcpEventSecret(),
        ...(steer ? { steerConversationId: steer } : {}),
      };
    }
    if (trigger?.type === 'mcp-poll') {
      return {
        ...trigger,
        ...(trigger.cron ? {} : { cron: intervalMsToCron(trigger.intervalMs) }),
        evaluate: trigger.evaluate ?? { mode: 'on-change' },
      };
    }
    return trigger;
  }

  private validateRestrictionFields(input: Partial<PlannedExecution>): string | null {
    const raw: Record<string, unknown> = { ...input };
    if (
      raw.startRestriction !== undefined
      && !['unrestricted', 'singleton', 'exclusive'].includes(String(raw.startRestriction))
    ) {
      return 'Start restriction must be one of: unrestricted, singleton, exclusive';
    }
    if (raw.superExclusive !== undefined && typeof raw.superExclusive !== 'boolean') {
      return 'Super-Exclusive must be true or false';
    }
    if (raw.emergency !== undefined && typeof raw.emergency !== 'boolean') {
      return 'Emergency must be true or false';
    }
    if (raw.exclusive !== undefined && typeof raw.exclusive !== 'boolean') {
      return 'Exclusive must be true or false';
    }
    return null;
  }

  private validateInput(
    input: Omit<PlannedExecution, 'id' | 'createdAt' | 'updatedAt'>
  ): string | null {
    const gateError = validateAutomationAiGate(input.aiGate);
    if (gateError) return gateError;
    if (
      (input as PlannedExecution).personaArchived !== undefined
      || (input as PlannedExecution).personaRetired !== undefined
    ) {
      return 'Persona retirement and archive markers are server-managed';
    }
    if (!input.name?.trim()) {
      return 'A name is required';
    }
    if (input.tell !== undefined && !AUTOMATION_TELLS.includes(input.tell)) {
      return `When it tells its answer must be one of: ${AUTOMATION_TELLS.join(', ')}`;
    }
    if (input.folder !== undefined && typeof input.folder !== 'string') {
      return 'Folder must be text';
    }
    if (input.folder && input.folder.trim().length > 120) {
      return 'Folder must be 120 characters or fewer';
    }
    if (!input.flowId && !input.modelId) {
      return 'A flow or a model is required';
    }
    if (input.modelId !== undefined && typeof input.modelId !== 'string') {
      return 'modelId must be the id of a model';
    }
    if (input.workFolder != null && typeof input.workFolder !== 'string') {
      return 'workFolder must be the path of a folder, or null for none';
    }
    if (input.given !== undefined && !isGiven(input.given)) {
      return 'given holds instructions, apps and options as the setup of a chat does';
    }
    if (input.personaId !== undefined && !EnduringAgentIdSchema.safeParse(input.personaId).success) {
      return 'Persona id must be a safe 1-64 character identifier';
    }
    if (
      input.behaviorSlotKey !== undefined
      && !BehaviorSlotKeySchema.safeParse(input.behaviorSlotKey).success
    ) {
      return 'Behavior slot must be a safe 1-64 character slot key';
    }
    if (input.behaviorSlotKey !== undefined && input.personaId === undefined) {
      return 'A Behavior slot requires a Persona target';
    }
    if (input.pausedUntil !== undefined && Number.isNaN(Date.parse(input.pausedUntil))) {
      return 'pausedUntil must be a time, such as 2027-01-04T08:00:00Z';
    }
    if (typeof input.prompt !== 'string') {
      return 'A prompt is required (may be empty)';
    }
    if (
      input.overlapStrategy !== undefined &&
      !['skip', 'queue', 'parallel', 'error'].includes(input.overlapStrategy)
    ) {
      return 'Overlap strategy must be one of: skip, queue, parallel, error';
    }
    if (
      input.startRestriction !== undefined
      && !['unrestricted', 'singleton', 'exclusive'].includes(input.startRestriction)
    ) {
      return 'Start restriction must be one of: unrestricted, singleton, exclusive';
    }
    if (input.superExclusive !== undefined && typeof input.superExclusive !== 'boolean') {
      return 'Super-Exclusive must be true or false';
    }
    if (input.emergency !== undefined && typeof input.emergency !== 'boolean') {
      return 'Emergency must be true or false';
    }
    if (
      input.startRestriction === 'singleton'
      && input.overlapStrategy === 'parallel'
    ) {
      return 'Singleton start restriction cannot use parallel overlap';
    }
    if (
      input.nonExclusiveBehavior !== undefined &&
      !['queue', 'skip', 'error'].includes(input.nonExclusiveBehavior)
    ) {
      return 'When exclusive is on, other triggers must be one of: queue, skip, error';
    }
    return whatIsWrongWithStart(input.trigger);
  }

  /** Validate a trusted Persona target before arming its trigger. */
  private async validatePersonaTarget(
    input: Pick<PlannedExecution, 'personaId' | 'behaviorSlotKey'> & { id?: string },
  ): Promise<string | null> {
    if (!input.personaId) return null;
    if (input.id !== undefined && !EnduringAgentIdSchema.safeParse(input.id).success) {
      return 'A Persona-targeted execution id must be a safe 1-64 character identifier';
    }
    try {
      const {
        getBehaviorRevision,
        getPersona,
        getPersonaDeletionTombstone,
        listBehaviorBindings,
      } = await import('@/backend/services/enduringAgents/store');
      const persona = await getPersona(input.personaId);
      if (!persona) return `Persona "${input.personaId}" was not found`;
      if (await getPersonaDeletionTombstone(input.personaId)) {
        return `Persona "${input.personaId}" is being deleted`;
      }
      if (persona.provisioningState === 'pending') {
        const { finishPersonaProvisioning } = await import('@/backend/services/enduringAgents/domainMutation');
        await finishPersonaProvisioning(input.personaId);
      }
      const slotKey = input.behaviorSlotKey ?? 'primary';
      if (slotKey === MEMORY_UPKEEP_ROLE) {
        return `Persona "${input.personaId}" cannot use internal memory upkeep`;
      }
      const binding = (await listBehaviorBindings(input.personaId))
        .find((candidate) => candidate.slotKey === slotKey);
      if (!binding) {
        return `Persona "${input.personaId}" has no active Behavior for slot "${slotKey}"`;
      }
      const revision = await getBehaviorRevision(binding.activeRevisionId);
      if (
        !revision
        || revision.personaId !== input.personaId
        || revision.behaviorId !== binding.id
        || revision.slotKey !== slotKey
      ) {
        return `Persona "${input.personaId}" has an invalid Behavior binding for slot "${slotKey}"`;
      }
      return null;
    } catch (error) {
      return `Persona target validation failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  // --- overlap tracking (issue #121) ---------------------------------------

  /** True while a run of this automation is not over, also while it waits for the answer of a person. */
  isRunning(id: string): boolean {
    return this.running.has(id) || this.openRunsOf(id).length > 0;
  }

  private openRunsOf(id: string): OpenRun[] {
    return [...this.open.values()].filter(({ executionId }) => executionId === id);
  }

  /** True while the scheduler is already watching this paused conversation to its end. */
  isFollowingApproval(conversationId: string): boolean {
    return this.answers.has(conversationId);
  }

  /** What a run came to, once the person has answered what it asked. */
  private async afterAnswer(record: RunRecord): Promise<RunRecord> {
    return await this.answers.get(record.conversationId) ?? record;
  }

  /** Days can lie between a question and its answer, and FLUJO can be closed meanwhile. The run ends when its chat does. */
  private followQuestion(
    execution: PlannedExecution,
    asked: Pick<RunRecord, 'runId' | 'conversationId' | 'firedAt' | 'pausedInDebugger'>,
    payload: TriggerFirePayload,
  ): void {
    const { runId, conversationId, firedAt } = asked;
    if (this.answers.has(conversationId)) return;
    let pausedInDebugger = Boolean(asked.pausedInDebugger);
    const run: OpenRun = { runId, executionId: execution.id, conversationId, since: firedAt, isManual: payload.kind === 'manual', changeId: payload.changeId, asks: true, pausedInDebugger };
    this.open.set(conversationId, run);
    const ended = this.inWorkspace(async () => {
      const { resultAtRest, whenAnswered } = await import('./whenAtRest');
      let result: FlowRunResult | undefined;
      for (;;) {
        this.open.set(conversationId, { ...run, asks: true, pausedInDebugger });
        this.drainExclusive();
        await whenAnswered(conversationId);
        this.open.set(conversationId, { ...run, asks: false, pausedInDebugger: false });
        result = await resultAtRest(conversationId);
        if (result?.status !== 'awaiting_tool_approval' && result?.status !== 'paused_debug') break;
        pausedInDebugger = result.status === 'paused_debug';
        if (pausedInDebugger) {
          await saveUntilStored(() => updateRunRecord(execution.id, runId, { status: 'needs_approval', pausedInDebugger: true, error: 'Paused in debugger', pendingApproval: undefined }), { kind: 'automation', id: runId });
        }
      }
      await this.live.get(runId)?.completion.catch(() => undefined);
      const record: RunRecord = result
        ? await this.recordFromResult(execution, result, { runId, conversationId, firedAt, payload })
        : { runId, conversationId, firedAt, finishedAt: new Date().toISOString(), status: 'error', ...whatStarted(payload),
          error: 'The chat of this run was deleted.', reason: { kind: 'stopped' } };
      await saveUntilStored(() => updateRunRecord(execution.id, runId, { error: undefined, pausedInDebugger: undefined, ...record, pendingApproval: undefined }), { kind: 'automation', id: runId });
      const { removePendingApproval } = await import('./pendingApprovals');
      await removePendingApproval(conversationId);
      if (record.status === 'completed' || record.status === 'error') {
        getFlowRunEventBus().publish(await this.buildFlowRunEvent(execution, record, { ...payload, chainDepth: payload.chainDepth ?? result?.sharedState?.chainDepth }));
      }
      return record;
    });
    this.answers.set(conversationId, ended);
    ended.catch(error => log.error(`Could not follow run ${runId} of "${execution.name}" to its end:`, error))
      .finally(() => {
        this.answers.delete(conversationId);
        this.open.delete(conversationId);
        this.drainQueue(execution.id);
        this.drainExclusive();
      });
  }

  /** The questions from before FLUJO was closed. Some may be answered by now. */
  private async followOpenQuestions(): Promise<void> {
    try {
      const { listPendingApprovals } = await import('./pendingApprovals');
      const executions = new Map((await this.loadFile()).executions.map(execution => [execution.id, execution]));
      for (const { plannedExecutionId: id, runId, conversationId, createdAt, triggerSummary, terminalPublication } of await listPendingApprovals()) {
        const execution = executions.get(id) ?? { id, name: id } as PlannedExecution;
        if (terminalPublication || execution.personaId) continue;
        const { cause, changeId } = await findRunRecord(id, runId) ?? {};
        this.followQuestion(execution, { runId, conversationId, firedAt: createdAt }, { kind: cause?.kind ?? 'schedule', summary: triggerSummary, cause, changeId });
      }
      for (const execution of executions.values()) {
        if (execution.personaId) continue;
        const last = await loadLastRunRecord(execution.id);
        if (last?.status === 'needs_approval' && last.pausedInDebugger && !last.reason) {
          this.followQuestion(execution, last, { kind: last.cause?.kind ?? 'schedule', summary: last.triggerSummary ?? '', cause: last.cause });
        }
      }
    } catch (error) {
      log.error('Could not read what the runs of automations asked:', error);
    }
  }

  /** Register an in-flight run (idempotent per runId). */
  private addRunning(id: string, runId: string, firedAt: string): void {
    let runs = this.running.get(id);
    if (!runs) {
      runs = new Map<string, string>();
      this.running.set(id, runs);
    }
    runs.set(runId, firedAt);
  }

  /** Clear a finished run; drops the id entirely once nothing is left running. */
  private removeRunning(id: string, runId: string): void {
    const runs = this.running.get(id);
    if (!runs) {
      return;
    }
    runs.delete(runId);
    if (runs.size === 0) {
      this.running.delete(id);
    }
  }

  /** Earliest start time among the in-flight runs (drives the live timer). */
  private earliestRunningSince(id: string, heldRuns: readonly string[]): string | undefined {
    const runs = [...this.running.get(id) ?? [], ...this.openRunsOf(id).filter(({ asks }) => !asks).map(({ runId, since }) => [runId, since] as const)];
    let earliest: string | undefined;
    for (const [runId, startedAt] of runs) {
      if (heldRuns.includes(runId)) continue;
      // ISO-8601 timestamps sort lexicographically, so a string compare is fine.
      if (earliest === undefined || startedAt < earliest) {
        earliest = startedAt;
      }
    }
    return earliest;
  }

  /** The answer for a start that will never run because its automation is gone. */
  private droppedRecord({ start, execution }: LiveStart, reason: Dropped): RunRecord {
    const at = new Date().toISOString();
    const error = DROPPED_TEXT[reason];
    this.recordSchedulerSkip(execution, start.runId, error);
    return {
      runId: start.runId,
      conversationId: '',
      firedAt: at,
      finishedAt: at,
      status: 'skipped',
      ...whatStarted(start.payload),
      ...(reason === 'left-out' ? { conditionRejected: true } : {}),
      error,
      reason: { kind: reason },
    };
  }

  private recordSchedulerFire(
    execution: PlannedExecution,
    runId: string,
    outcome: 'fired' | 'queued',
    conversationId?: string
  ): void {
    recordStatisticsEvent(createStatisticsEvent({
      type: 'scheduler.fire',
      runId,
      source: 'schedule',
      plannedExecution: { id: execution.id, name: execution.name },
      outcome,
      ...(conversationId ? { conversationId } : {}),
    }));
  }

  private recordSchedulerSkip(execution: PlannedExecution, runId: string, reason: string): void {
    recordStatisticsEvent(createStatisticsEvent({
      type: 'scheduler.skip',
      runId,
      source: 'schedule',
      plannedExecution: { id: execution.id, name: execution.name },
      reason: classifySchedulerSkip(reason),
    }));
  }

  /** Lets a start wait in `line`, in the order the starts arrived, until something wakes it. */
  private waitIn(line: LiveStart[], live: LiveStart): Promise<void> {
    const next = line.findIndex(other => other.start.sequence > live.start.sequence);
    line.splice(next === -1 ? line.length : next, 0, live);
    return new Promise(resolve => {
      this.moveTo(live, 'waiting');
      live.wake = () => {
        live.wake = undefined;
        this.moveTo(live, 'checking');
        line.splice(line.indexOf(live), 1);
        resolve();
      };
      live.onWait();
      this.releaseExclusiveClaim(live);
      this.drainQueue(live.start.executionId);
    });
  }

  /** Lets a start wait in line while another automation works alone. */
  private async waitForAutomationAlone(live: LiveStart, runId: string): Promise<void> {
    const left = new AbortController();
    void waitForWorkspaceRunAdmission({ runId }, left.signal).then(() => live.wake?.(), () => undefined);
    await this.waitIn(this.held, live);
    left.abort();
  }

  private async tryAgainLater(live: LiveStart, attempts: number): Promise<void> {
    const pause = START_RETRY_DELAYS_MS[Math.min(attempts, START_RETRY_DELAYS_MS.length - 1)];
    const timer = setTimeout(() => live.wake?.(), pause);
    timer.unref?.();
    await this.waitIn(this.held, live);
    clearTimeout(timer);
  }

  private isBeingChecked(executionId: string, before = Infinity): boolean {
    for (const { start, state } of this.live.values()) {
      if (state === 'checking' && start.executionId === executionId && start.sequence < before) return true;
    }
    return false;
  }

  /** Whether an earlier start of the same automation still has its turn before this one. */
  private hasStartBefore({ start }: LiveStart): boolean {
    const first = this.queued.get(start.executionId)?.[0];
    return (first !== undefined && first.start.sequence < start.sequence)
      || this.isBeingChecked(start.executionId, start.sequence);
  }

  /** Sends the first start waiting for this automation on its way, once nothing of it runs or is being checked. */
  private drainQueue(id: string): void {
    const next = this.queued.get(id)?.[0];
    if (next && !this.isRunning(id) && !this.isBeingChecked(id)) next.wake?.();
  }

  // --- exclusive mode (issue #171) -----------------------------------------

  /** True when NO run is actively executing across ANY execution (scheduler-global idle). */
  private isSchedulerIdle(): boolean {
    for (const runs of this.running.values()) {
      if (runs.size > 0) {
        return false;
      }
    }
    for (const run of this.open.values()) {
      if (!run.asks) {
        return false;
      }
    }
    return true;
  }

  /** True while an exclusive execution holds OR is waiting to acquire the lock. */
  private isExclusiveActive(): boolean {
    return this.exclusiveHolder !== null || this.exclusiveWaiting.length > 0;
  }

  /**
   * The nonExclusiveBehavior currently governing non-exclusive fires: the
   * holder's when the lock is held, otherwise the head waiter's; default
   * 'queue'. Config is read fresh whenever a fire (re)enters the exclusive gate.
   */
  private currentExclusiveBehavior(): 'queue' | 'skip' | 'error' {
    if (this.exclusiveHolder !== null) {
      return this.exclusiveHolderBehavior;
    }
    return this.exclusiveWaiting[0]?.execution.nonExclusiveBehavior ?? 'queue';
  }

  /**
   * For the webhook route (issue #171): if a NON-exclusive fire of this
   * execution would be gated right now by an active exclusive lock, return the
   * governing behavior; otherwise null. Lets the HTTP layer answer 423 for the
   * 'error' behavior without duplicating the gating logic.
   */
  exclusiveGateFor(execution: PlannedExecution): 'queue' | 'skip' | 'error' | null {
    if (
      execution.startRestriction === 'exclusive'
      || !this.isExclusiveActive()
    ) {
      return null;
    }
    return this.currentExclusiveBehavior();
  }

  /**
   * Progress the scheduler-global exclusive machinery after a run ends or a
   * lifecycle change (issue #171). A waiting exclusive claims the freshly-idle
   * window FIRST; only when NO exclusive is active are blocked non-exclusive
   * fires released — so a waiting exclusive never loses the idle window to the
   * non-exclusive backlog (the issue's "clean tree" guarantee).
   */
  private drainExclusive(): void {
    if (this.exclusiveHolder === null && this.exclusiveWaiting.length > 0 && this.isSchedulerIdle()) {
      this.acquireNextExclusive();
      return;
    }
    if (!this.isExclusiveActive()) {
      for (const live of [...this.blockedByExclusive]) live.wake?.();
    }
  }

  /**
   * Claims the lock for the next waiting exclusive start before it reads its settings again, so no other start slips in.
   * A start that then has to wait, or is no longer exclusive, gives the lock back (releaseExclusiveClaim).
   */
  private acquireNextExclusive(): void {
    const next = this.exclusiveWaiting[0];
    this.takeExclusiveLock(next);
    next.wake?.();
  }

  private takeExclusiveLock(live: LiveStart): void {
    this.exclusiveClaim = live;
    this.exclusiveHolder = live.execution.id;
    this.exclusiveHolderBehavior = live.execution.nonExclusiveBehavior ?? 'queue';
    this.exclusiveHolderPersistent = live.execution.superExclusive === true;
  }

  private releaseExclusiveClaim(live: LiveStart): void {
    if (this.exclusiveClaim !== live) return;
    this.exclusiveClaim = null;
    this.exclusiveHolder = null;
    this.exclusiveHolderPersistent = false;
    this.drainExclusive();
  }

  // --- status --------------------------------------------------------------

  /** Observation only: no storage, reconcile, admission, approval or timer mutation. */
  inspectOperations(executions: readonly PlannedExecution[]) {
    const waiting = this.waitingStarts();
    return {
      workspace: this.workspace,
      started: this.started,
      pausedAtLastReconcile: this.pausedCache,
      armedTriggers: this.armed.size,
      runningRuns: Array.from(this.running.values()).reduce((sum, runs) => sum + runs.size, 0)
        + [...this.open.values()].filter(({ asks }) => !asks).length,
      overlapQueued: Array.from(this.queued.values()).reduce((sum, queue) => sum + queue.length, 0),
      maxOverlapDepth: Array.from(this.queued.values()).reduce((depth, queue) => Math.max(depth, queue.length), 0),
      exclusiveWaiting: this.exclusiveWaiting.length,
      blockedByExclusive: this.blockedByExclusive.length,
      ownedWorkerRunIds: new Set(this.workerLocalClaims),
      statuses: executions.map(execution => ({ id: execution.id, status: this.getStatus(execution, waiting) })),
    };
  }

  private isHeldBack(runId: string): boolean {
    return this.inWorkspace(() => isRunHeldBack(runId));
  }

  private moveTo(live: LiveStart, state: LiveStart['state']): void {
    live.state = state;
    tellChange('automations');
  }

  private waitingStarts(): Map<string, { count: number; oldestAt: string }> {
    const waiting = new Map<string, { count: number; oldestAt: string }>();
    for (const { start, state } of this.live.values()) {
      if (state !== 'waiting') continue;
      const { count, oldestAt } = waiting.get(start.executionId) ?? { count: 0, oldestAt: start.queuedAt };
      waiting.set(start.executionId, {
        count: count + 1,
        oldestAt: start.queuedAt < oldestAt ? start.queuedAt : oldestAt,
      });
    }
    return waiting;
  }

  getStatus(execution: PlannedExecution, waitingStarts = this.waitingStarts(), paused = this.pausedCache): PlannedExecutionStatus {
    const trigger = this.armed.get(execution.id);
    const personaRuntimeBlocked = Boolean(
      execution.personaRetired
      || execution.personaArchived
      || isIncompletePersonaControlledExecution(execution),
    );
    // Webhook triggers have no armed component — they count as armed whenever
    // the execution is enabled and the scheduler isn't paused.
    const workerRecovery = this.workerRecoveryStatuses.get(execution.id);
    const armed =
      (!isWorkerMode() || workerRecovery?.eligible === true)
      &&
      !personaRuntimeBlocked
      && (
        trigger !== undefined
        || (execution.enabled
          && !restsUntilLater(execution)
          && execution.trigger.type === 'webhook'
          && this.started
          && !paused)
      );
    const heldRuns = [...this.running.get(execution.id)?.keys() ?? [], ...this.openRunsOf(execution.id).map(({ runId }) => runId)].filter(runId => this.isHeldBack(runId));
    const runningSince = this.earliestRunningSince(execution.id, heldRuns);
    // When NOT armed, tell the UI *why* so it can render a truthful hint
    // instead of a bare "Not armed" (issue #118). A disabled execution is
    // never armed regardless of the global switch, so check it first; then
    // the global pause. Anything else (idle/erroring) stays undefined.
    const notArmedReason: PlannedExecutionStatus['notArmedReason'] = armed
      ? undefined
      : !execution.enabled
        ? 'disabled'
        : paused
          ? 'paused'
          : !this.hasArmed && !personaRuntimeBlocked && !isWorkerMode()
            ? 'starting'
            : undefined;
    // Exclusive-mode live state (issue #171): surface who holds the global lock
    // and whether this (non-exclusive) execution is currently gated by it, so
    // the UI can show an "Exclusive" badge and a "blocked by exclusive" hint.
    const alone = this.inWorkspace(automationAtWorkAlone);
    const lockHolder = this.exclusiveHolder ?? this.exclusiveWaiting[0]?.start.executionId;
    const holder = alone ?? [...this.live.values()].find(({ start }) => start.executionId === lockHolder)?.execution;
    const exclusiveHolderId = alone?.id ?? this.exclusiveHolder ?? undefined;
    const waitsForExclusive = heldRuns.length > 0
      || [...this.blockedByExclusive, ...this.exclusiveWaiting].some(({ start }) => start.executionId === execution.id)
      || [...this.live.values()].some(({ start }) => start.executionId === execution.id && this.isHeldBack(start.runId));
    const blockedByExclusive = waitsForExclusive
      || (alone !== undefined && alone.id !== execution.id)
      || (execution.id !== this.exclusiveHolder && execution.startRestriction !== 'exclusive' && this.isExclusiveActive());
    const waiting = waitingStarts.get(execution.id);
    const startProblem = this.startProblems.get(execution.id);
    return {
      armed,
      ...(workerRecovery ? { workerRecovery: { ...workerRecovery, state: armed ? 'armed' as const : workerRecovery.state } } : {}),
      notArmedReason,
      nextRun: trigger?.nextRun ? trigger.nextRun()
        : !execution.enabled || paused ? undefined
          : restsUntilLater(execution) ? plannedNextRun(execution.trigger, execution.pausedUntil)
            : notArmedReason === 'starting' ? plannedNextRun(execution.trigger) : undefined,
      lastTriggerError: startProblem?.message,
      ...(startProblem?.reason ? { startProblem: startProblem.reason } : {}),
      running: runningSince !== undefined || alone?.id === execution.id,
      runningSince,
      waitingStarts: waiting?.count ?? 0,
      oldestWaitingAt: waiting?.oldestAt,
      exclusiveHolderId,
      ...(holder && holder.id !== execution.id ? { exclusiveHolderName: holder.name } : {}),
      blockedByExclusive,
      waitsForExclusive,
    };
  }

  // --- firing --------------------------------------------------------------

  /**
   * "Run now": starts at once or joins the line, also while the automation is switched off or everything is paused.
   * With `interruptedRunId` it runs an interrupted run once more, with the data that run was given.
   */
  async queueRunNow(id: string, interruptedRunId?: string): Promise<Partial<QueuedSchedulerFire> & Partial<Refusal>> {
    const execution = await this.get(id);
    if (!execution) {
      return refusal('automation-gone', `No planned execution with id "${id}"`);
    }
    if (execution.personaRetired || execution.personaArchived) {
      return refusal('automation-agent-deleted', 'A retired Persona planned execution cannot be run');
    }
    const interrupted = interruptedRunId ? await loadSchedulerStart(interruptedRunId) : null;
    const runId = uuidv4();
    await assertBundledFlujoWorkloadEffectCurrent();
    const queued = await this.queueFire(execution, {
      kind: 'manual',
      summary: 'Manual run',
      ...(interrupted?.executionId === id ? {
        summary: interrupted.payload.summary,
        cause: interrupted.payload.cause ?? { kind: interrupted.payload.kind },
        context: interrupted.payload.context,
      } : {}),
      ...(execution.personaId ? { deliveryId: `manual-${runId}` } : {}),
    }, runId);
    void queued.completion.catch(error => log.error(`Manual start failed for ${id}:`, error));
    if (interruptedRunId) {
      await updateRunRecord(id, interruptedRunId, { interrupted: undefined });
      if (interrupted?.executionId === id) await removeSchedulerStart(interruptedRunId);
    }
    return queued;
  }

  /** "Run now" for a caller that wants the result: the run's record, or that the start waits in line. */
  async runNow(id: string): Promise<{
    record?: RunRecord;
    queued?: { runId: string; queuedAt: string };
  } & Partial<Refusal>> {
    const started = await this.queueRunNow(id);
    const { completion, waits, runId, queuedAt } = started;
    if (!completion || !waits || !runId || !queuedAt) return refusalOf(started, 'The run did not start');
    return Promise.race([
      completion.then(record => ({ record })),
      waits.then(() => ({ queued: { runId, queuedAt } })),
    ]);
  }

  /** Terminalize a yielded Persona run through the same durable event outbox. */
  async completeApprovedPersonaRun(
    input: ApprovedPersonaTerminalInput,
  ): Promise<RunRecord | null> {
    return this.inWorkspace(async () => {
      const currentExecution = await this.get(input.executionId);
      let existing = await findRunRecord(input.executionId, input.runId);
      if (!existing && input.terminalPublication) {
        // Approval metadata is itself a durable recovery receipt. It can
        // reconstruct a missing pre-terminal row after dispatcher completion,
        // even if the mutable planned execution was edited in the meantime.
        existing = {
          runId: input.runId,
          executionGenerationId: input.terminalPublication.execution.generationId,
          conversationId: input.conversationId,
          firedAt: input.firedAt,
          status: 'needs_approval',
          triggerSummary: input.triggerSummary,
          cause: { kind: input.terminalPublication.triggerKind },
          personaId: input.personaAttribution.personaId,
          activityId: input.personaAttribution.activityId,
          behaviorRevisionId: input.personaAttribution.behaviorRevisionId,
        };
      }
      if (!existing) return null;
      const patch: Partial<RunRecord> = {
        status: input.status,
        finishedAt: input.finishedAt,
        outputText: input.outputText,
        usage: input.usage,
        ...(input.cappedReason !== undefined ? { cappedReason: input.cappedReason } : {}),
        ...(input.stalled ? { stalled: true as const } : {}),
        ...(input.problemReports?.length ? { problemReports: input.problemReports } : {}),
        error: input.error,
        pendingApproval: undefined,
      };
      if (!input.terminalPublication) {
        // Backward compatibility for approvals created before terminal
        // publication metadata existed, and for legacy non-Persona runs.
        return updateRunRecord(input.executionId, input.runId, patch);
      }

      const execution = {
        ...(currentExecution ?? {}),
        ...input.terminalPublication.execution,
        generationId: input.terminalPublication.execution.generationId
          ?? currentExecution?.generationId,
        personaId: input.terminalPublication.execution.personaId,
      } as PlannedExecution & { personaId: string };
      const record: RunRecord = { ...existing, ...patch, runId: input.runId };
      const payload: TriggerFirePayload = {
        kind: input.terminalPublication.triggerKind,
        summary: existing.triggerSummary,
        chainDepth: input.terminalPublication.chainDepth,
        deliveryId: input.terminalPublication.deliveryId,
      };
      const publishable = record.status === 'completed' || record.status === 'error';
      let receipt: StableTerminalPublicationReceipt | undefined;
      if (publishable) {
        const event = await this.buildFlowRunEvent(execution, record, payload);
        receipt = {
          id: event.deliveryId!,
          executionId: execution.id,
          runId: record.runId,
          event,
          record,
          createdAt: record.finishedAt ?? new Date().toISOString(),
        };
      }
      const projectionId = this.personaProjectionId(execution, record.runId);
      const result = await withPersonaSchedulerProjectionGuard(
        execution.id,
        execution.generationId,
        projectionId,
        () => upsertStableRunRecord(execution.id, record, receipt),
      );
      if (!result) return null;
      if (publishable) await this.drainTerminalPublications();
      await removePersonaSchedulerProjection(projectionId);
      return result.record;
    });
  }

  /** Hash a trusted source occurrence/change into a bounded opaque identity. */
  private sourceDeliveryId(
    execution: PlannedExecution,
    kind: string,
    identity: string,
  ): string {
    return `${kind}-${createHash('sha256')
      .update(`${execution.id}\0${this.executionGenerationId(execution)}\0${kind}\0${identity}`)
      .digest('hex')}`;
  }

  private stablePersonaDeliveryId(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
  ): string | undefined {
    return execution.personaId && payload.deliveryId
      ? payload.deliveryId
      : undefined;
  }

  private effectiveRunId(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    requested?: string,
  ): string {
    if (requested) return requested;
    const deliveryId = payload.deliveryId;
    return deliveryId
      ? `delivery-${createHash('sha256')
        .update(`${execution.id}\0${this.executionGenerationId(execution)}\0${deliveryId}`)
        .digest('hex')
        .slice(0, 48)}`
      : uuidv4();
  }

  /**
   * Legacy/random runs remain append-only. A trusted Persona delivery instead
   * owns one stable run id, so retries update/reuse that row and report whether
   * this call performed its first publishable terminal transition.
   */
  private async persistFireRecord(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    record: RunRecord,
    terminalPublication?: StableTerminalPublicationReceipt,
  ): Promise<StableRunRecordUpsertResult> {
    if (isWorkerMode() && this.workerLocalClaims.has(record.runId)) {
      record = { ...record, executionGenerationId: this.executionGenerationId(execution) };
      await recordWorkerTerminalObservation(execution, record);
    }
    if (this.stablePersonaDeliveryId(execution, payload)) {
      return upsertStableRunRecord(execution.id, record, terminalPublication);
    }
    await appendRunRecord(execution.id, record);
    return {
      record,
      inserted: true,
      firstTerminalTransition: record.status === 'completed' || record.status === 'error',
    };
  }

  /**
   * Records a fire that started no run. While the storage refuses it, it is tried again in the background, so the
   * fire is answered at once and its condition is not checked a second time.
   */
  private async recordUnstartedFire(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    record: RunRecord,
  ): Promise<StableRunRecordUpsertResult> {
    try {
      return await this.persistFireRecord(execution, payload, record);
    } catch (error) {
      if (!isStorageError(error)) throw error;
      void saveUntilStored(() => this.persistWhileItExists(execution, payload, record), {
        kind: 'automation', id: record.runId, afterFailure: error,
      }).catch(failure => log.error(`Could not record a fire of ${execution.id}:`, failure));
      return { record, inserted: true, firstTerminalTransition: record.status === 'error' };
    }
  }

  /** Orders the existence check with create, update and delete, so a deleted automation gets no history back. */
  private persistWhileItExists(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    record: RunRecord,
    receipt?: StableTerminalPublicationReceipt,
  ): Promise<StableRunRecordUpsertResult | null> {
    return withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async () => {
      if ((await this.get(execution.id)) === null && !await this.isInTrash(execution.id)) return null;
      return this.persistFireRecord(execution, payload, record, receipt);
    });
  }

  /** A poll or URL watch moves on only after a successful run, so it finds a change that did not run by itself. */
  private isFoundAgain(kind: TriggerFirePayload['kind']): boolean {
    return kind === 'mcp-poll' || kind === 'url-watch';
  }

  /** Whether a start is kept on disk until it has run. Nobody replays the line of a worker. */
  private isWrittenDown({ payload, broughtBack, startedAt }: Pick<SchedulerStart, 'payload' | 'broughtBack' | 'startedAt'>): boolean {
    return !isWorkerMode() && (broughtBack === true || startedAt !== undefined || !this.isFoundAgain(payload.kind));
  }

  /** The run that has this change already: from before a restart, or from before its automation was saved again. */
  private runOfChange(executionId: string, changeId: string): Promise<RunRecord> | undefined {
    const live = [...this.live.values()].find(({ start, dropped }) =>
      start.executionId === executionId && start.payload.changeId === changeId && !start.interruptedAt && !dropped);
    if (live) return live.completion;
    const open = this.openRunsOf(executionId).find(run => run.changeId === changeId);
    return open && this.answers.get(open.conversationId);
  }

  private launchStart(start: SchedulerStart, execution: PlannedExecution): LiveStart {
    const existing = this.live.get(start.runId);
    if (existing) return existing;
    let onWait!: () => void;
    const waits = new Promise<void>(resolve => { onWait = resolve; });
    const live = { start, execution, state: 'checking', waits, onWait } as LiveStart;
    this.live.set(start.runId, live);
    live.completion = this.inWorkspace(async () => {
      try {
        if (start.startedAt) return await this.closeInterruptedStart(live);
        const record = await this.runStart(live);
        await this.leaveLine(live);
        return record;
      } catch (error) {
        if (!live.start.startedAt) await this.leaveLine(live);
        throw error;
      } finally {
        this.live.delete(start.runId);
        this.conditionChecks.delete(start.runId);
        this.releaseExclusiveClaim(live);
        this.drainExclusive();
        this.drainQueue(start.executionId);
      }
    });
    return live;
  }

  /** Takes a start through the line until its run has ended, always with the settings saved at that moment. */
  private async runStart(live: LiveStart): Promise<RunRecord> {
    const { start } = live;
    await this.ready;
    let problem: string | undefined;
    for (let attempts = 0; ;) {
      try {
        if (live.dropped) return this.droppedRecord(live, live.dropped);
        if (!isWorkerMode() && !this.isWrittenDown(start) && !await this.isCurrentSchedule(live.execution)) {
          return this.droppedRecord(live, 'changed');
        }
        const file = await this.fileForStarting();
        const current = file.executions.find(candidate => candidate.id === start.executionId
          && this.executionGenerationId(candidate) === start.generationId);
        if (!current && !await this.isInTrash(start.executionId, start.generationId)) {
          return this.droppedRecord(live, 'deleted');
        }
        const off = file.paused || (current && !isSwitchedOn(current) && !current.personaRetired && !current.personaArchived);
        const rests = !!current && (await agentsInTrash([current])).size > 0;
        if (!current || rests || (off && (live.waitsForSwitch || start.payload.kind !== 'manual') && !isWorkerMode())) {
          await this.waitIn(this.held, live);
          continue;
        }
        live.execution = current;
        const outcome = await this.fireInternal(current, live.start.payload, live.start.runId, undefined, live);
        if (typeof outcome !== 'string') {
          if (problem && this.startProblems.get(start.executionId)?.message === problem) {
            this.startProblems.delete(start.executionId);
          }
          return outcome;
        }
        if (outcome === 'later') await this.tryAgainLater(live, attempts++);
      } catch (error) {
        if (live.start.startedAt || isWorkerMode() || error instanceof BundledFlujoWorkloadError) throw error;
        problem = error instanceof Error ? error.message : String(error);
        this.setStartProblem(start.executionId, error, { kind: 'tries-again' });
        log.warn(`Start ${start.runId} of "${live.execution.name}" could not begin and is tried again:`, error);
        await this.tryAgainLater(live, attempts++);
      }
    }
  }

  private async leaveLine(live: LiveStart): Promise<void> {
    if (!this.isWrittenDown(live.start)) return;
    try {
      await removeSchedulerStart(live.start.runId);
    } catch (error) {
      log.warn(`Could not take start ${live.start.runId} out of the line:`, error);
    }
  }

  /** From here on this start never runs again by itself, whatever happens to FLUJO. Its saved chat goes on instead. */
  private async markStarted(live: LiveStart, conversationId: string): Promise<void> {
    live.start = { ...live.start, startedAt: new Date().toISOString(), conversationId };
    if (!this.isWrittenDown(live.start)) return;
    try {
      await updateSchedulerStart(live.start);
    } catch (error) {
      log.warn(`Could not mark start ${live.start.runId} as begun:`, error);
      await this.leaveLine(live);
    }
  }

  /** The chat of a run that was cut off goes on by itself, and is still this run. */
  private async recordAfterRestart({ start, execution }: LiveStart): Promise<RunRecord | undefined> {
    const { runId, conversationId, startedAt: firedAt, payload } = start;
    if (!conversationId || !firedAt) return undefined;
    const result = await (await import('./whenAtRest')).resultAtRest(conversationId);
    if (!result || result.sharedState.recovery?.classification === 'interrupted') return undefined;
    const record = await this.recordFromResult(execution, result, { runId, conversationId, firedAt, payload });
    return await this.finishFireRecord(execution, payload, record);
  }

  /** FLUJO ended while this run was going. Where its chat cannot go on, the run history says so. */
  private async closeInterruptedStart(live: LiveStart): Promise<RunRecord> {
    const { start, execution } = live;
    const tracksRun = !start.interruptedAt && Boolean(start.conversationId && start.startedAt);
    if (tracksRun) this.addRunning(execution.id, start.runId, start.startedAt!);
    try {
      const known = await findRunRecord(start.executionId, start.runId);
      const ended = known ? undefined : await this.recordAfterRestart(live);
      if (ended) {
        await removeSchedulerStart(start.runId);
        return ended;
      }
      const record: RunRecord = known ?? {
        runId: start.runId,
        conversationId: start.conversationId ?? '',
        firedAt: start.startedAt!,
        status: 'error',
        interrupted: true,
        ...whatStarted(start.payload),
        error: 'FLUJO stopped during this run.',
      };
      if (known ? !known.interrupted : start.interruptedAt) {
        await removeSchedulerStart(start.runId);
      } else if (!known) {
        await appendRunRecord(start.executionId, record);
        live.start = { ...start, interruptedAt: new Date().toISOString() };
        await updateSchedulerStart(live.start);
      }
      return record;
    } finally {
      if (tracksRun) this.removeRunning(execution.id, start.runId);
    }
  }

  /** Writes a start down, then lets it run or wait. */
  async queueFire(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId?: string,
    steer?: EventSteeringRequest,
  ): Promise<QueuedSchedulerFire> {
    const pressedBy = payload.kind === 'manual' ? currentStarter() : undefined;
    return this.inWorkspace(async () => {
      const effectiveRunId = this.effectiveRunId(execution, payload, runId);
      if (payload.deliveryId) {
        const finished = await findRunRecord(execution.id, effectiveRunId);
        if (finished) {
          return {
            runId: effectiveRunId,
            queuedAt: finished.firedAt,
            completion: Promise.resolve(finished),
            waits: Promise.resolve(),
          };
        }
      }
      let start: SchedulerStart = {
        schemaVersion: 1,
        runId: effectiveRunId,
        sequence: nextStartSequence(),
        executionId: execution.id,
        generationId: this.executionGenerationId(execution),
        payload,
        ...(steer ? { steer } : {}),
        ...(pressedBy ? { startedBy: pressedBy } : {}),
        queuedAt: new Date().toISOString(),
      };
      if (this.isWrittenDown(start) && !this.live.has(start.runId)) {
        try {
          start = await addSchedulerStart(start);
        } catch (error) {
          if (payload.kind === 'webhook' || payload.kind === 'mcp-event' || payload.kind === 'file') throw error;
          this.setStartProblem(execution.id,
            `FLUJO could not save this start, so it would be lost if FLUJO closed now: ${(error as Error).message}`,
            { kind: 'not-saved' });
          log.error(`Start ${start.runId} of "${execution.name}" goes on without being written down:`, error);
        }
      }
      const { completion, waits } = this.launchStart(start, execution);
      return { runId: start.runId, queuedAt: start.queuedAt, completion, waits };
    });
  }

  async fire(execution: PlannedExecution, payload: TriggerFirePayload, runId?: string): Promise<RunRecord> {
    return (await this.queueFire(execution, payload, runId)).completion;
  }

  /** After a restart: starts that never began go on in order, and runs that were cut off are closed. */
  private async resumeStartLine(): Promise<void> {
    try {
      const executions = new Map((await this.loadFile()).executions.map(execution => [execution.id, execution]));
      for (const start of await listSchedulerStarts()) {
        const execution = executions.get(start.executionId)
          ?? { id: start.executionId, name: start.executionId } as PlannedExecution;
        void this.launchStart(start, execution).completion.catch(error =>
          log.error(`Start ${start.runId} failed after the restart:`, error));
      }
    } catch (error) {
      log.error('Could not read the waiting starts of automations:', error);
    }
  }

  /** Reuse a verdict while the same fire waits in an overlap/exclusive queue.
   * Never accept a client-supplied verdict from the event payload. */
  private readonly conditionChecks = new Map<string, Promise<AiGateVerdict>>();

  private checkAutomationCondition(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId: string,
  ): Promise<AiGateVerdict> {
    const existing = this.conditionChecks.get(runId);
    if (existing) return existing;
    const check = (async () => {
      const config = execution.aiGate!;
      const invalid = validateAutomationAiGate(config);
      if (invalid) throw new Error(invalid);
      await this.assertCurrentSchedule(execution);
      if (this.stablePersonaDeliveryId(execution, payload)) {
        const prior = await findRunRecord(execution.id, runId);
        if (prior?.conditionRejected) return { fire: false, reason: 'Previously checked delivery' };
        // Already admitted mailbox work owns its outcome; a delivery retry must
        // not replace it with a newly evaluated condition.
        if (prior?.status === 'completed' || prior?.status === 'needs_approval') {
          return { fire: true, reason: 'Previously admitted delivery' };
        }
      }
      if (await isEncryptionLocked()) throw new Error('encryption locked');
      const { evaluateTriggerAiGate, DEFAULT_MAX_CALLS_PER_DAY } = await import('./triggers/llmGate');
      const day = new Date().toISOString().slice(0, 10);
      const cap = config.maxCallsPerDay ?? DEFAULT_MAX_CALLS_PER_DAY;
      // Reserve before the model call, under the same cross-process state lock
      // as schedule cursor advances. Concurrent events cannot overspend the cap.
      await updateExecutionState(execution.id, state => {
        const count = state.llmCallsDay === day ? state.llmCallsCount ?? 0 : 0;
        if (count >= cap) {
          throw new AutomationProblem(`Daily AI-check budget reached (${cap}/day) — checks resume tomorrow`, { kind: 'condition-limit', limit: cap });
        }
        return { ...state, llmCallsDay: day, llmCallsCount: count + 1 };
      }, () => this.assertCurrentSchedule(execution));
      const verdict = await evaluateTriggerAiGate({
        kind: payload.kind,
        occurredAt: new Date().toISOString(),
        automationName: execution.name,
        ...('timezone' in execution.trigger ? { timezone: execution.trigger.timezone } : {}),
        summary: payload.summary,
        context: payload.context,
      }, config, payload.chainDepth);
      // Editing, pausing or deleting during the check revokes this fire.
      await this.assertCurrentSchedule(execution);
      return verdict;
    })();
    this.conditionChecks.set(runId, check);
    return check;
  }

  /**
   * Start a Persona fire and resolve only after its dispatcher envelope and
   * mailbox route are durable. Execution/history continues independently.
   */
  async admitPersonaFire(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId?: string,
  ): Promise<AdmittedPersonaFire> {
    if (!execution.personaId) {
      throw new TypeError('Durable Persona admission requires a Persona target.');
    }
    const known = this.effectiveRunId(execution, payload, runId);
    if (!isWorkerMode() && this.isRunning(execution.id) && !this.openRunsOf(execution.id).some(open => open.runId === known)) {
      const queued = await this.queueFire(execution, payload, runId);
      return { runId: queued.runId, completion: queued.completion };
    }
    const effectiveRunId = this.effectiveRunId(execution, payload, runId);
    let resolveAdmission!: PersonaAdmissionObserver['resolve'];
    let rejectAdmission!: (error: unknown) => void;
    const admission = new Promise<{ runId: string; dispatchId?: string; record?: RunRecord }>((resolve, reject) => {
      resolveAdmission = resolve;
      rejectAdmission = reject;
    });
    const completion = this.inWorkspace(async () => {
      const outcome = await this.fireInternal(execution, payload, effectiveRunId, {
        resolve: resolveAdmission,
        reject: rejectAdmission,
      });
      if (typeof outcome === 'string') throw new Error('The Persona could not take this start yet');
      return outcome;
    }).finally(() => this.conditionChecks.delete(effectiveRunId));
    void completion.catch(rejectAdmission);
    const admitted = await admission;
    return { ...admitted, completion };
  }

  private scheduleFileWatchIntentRetry(executionId: string): void {
    if (this.fileWatchIntentRetryTimers.has(executionId)) return;
    const attempt = this.fileWatchIntentRetryAttempts.get(executionId) ?? 0;
    const delay = START_RETRY_DELAYS_MS[Math.min(attempt, START_RETRY_DELAYS_MS.length - 1)];
    this.fileWatchIntentRetryAttempts.set(executionId, attempt + 1);
    const timer = setTimeout(() => {
      this.fileWatchIntentRetryTimers.delete(executionId);
      void this.reconcileDurableFileWatchIntents(false);
    }, delay);
    timer.unref?.();
    this.fileWatchIntentRetryTimers.set(executionId, timer);
  }

  private admitDurableFileWatchIntent(intent: DurableFileWatchIntent): Promise<void> {
    const existing = this.fileWatchIntentAdmissions.get(intent.id);
    if (existing) return existing;
    const executionId = intent.execution.id;
    const admission = oneAfterTheOther(this.fileWatchIntentDrains, executionId, () => this.inWorkspace(async () => {
      const generationId = this.executionGenerationId(intent.execution);
      const first = (await listDurableFileWatchIntents()).find((pending) =>
        pending.execution.id === executionId
        && this.executionGenerationId(pending.execution) === generationId
      );
      if (first && first.id !== intent.id) {
        throw new Error(`File-watch intent ${intent.id} waits for ${first.id}.`);
      }
      const current = await this.get(executionId);
      if (
        !current
        || this.executionGenerationId(current)
          !== this.executionGenerationId(intent.execution)
      ) {
        await removeDurableFileWatchIntent(intent.id);
        return;
      }
      const { completion } = current.personaId
        ? await this.admitPersonaFire(current, intent.payload)
        : await this.queueFire(current, intent.payload);
      const isInLine = current.personaId || this.isWrittenDown(intent);
      if (!isInLine) await completion;
      await removeDurableFileWatchIntent(intent.id);
      void completion.catch((error) => log.error(`File-watch continuation failed for ${executionId}:`, error));
      this.fileWatchIntentRetryAttempts.delete(executionId);
      const retryTimer = this.fileWatchIntentRetryTimers.get(executionId);
      if (retryTimer) clearTimeout(retryTimer);
      this.fileWatchIntentRetryTimers.delete(executionId);
      this.startProblems.delete(executionId);
    }));
    this.fileWatchIntentAdmissions.set(intent.id, admission);
    void admission.catch(() => this.scheduleFileWatchIntentRetry(executionId)).finally(() => {
      if (this.fileWatchIntentAdmissions.get(intent.id) === admission) {
        this.fileWatchIntentAdmissions.delete(intent.id);
      }
    });
    return admission;
  }

  async reconcileDurableFileWatchIntents(waitForAdmission = true): Promise<void> {
    const admissions = (await listDurableFileWatchIntents())
      .map((intent) => this.admitDurableFileWatchIntent(intent));
    if (waitForAdmission) {
      await Promise.all(admissions);
    } else {
      for (const admission of admissions) {
        void admission.catch((error) =>
          log.warn('Durable file-watch intent remains pending:', error)
        );
      }
    }
  }

  private personaProjectionId(execution: PlannedExecution, runId: string): string {
    return `projection-${createHash('sha256')
      .update(`${execution.id}\0${this.executionGenerationId(execution)}\0${runId}`)
      .digest('hex')
      .slice(0, 48)}`;
  }

  private continuePersonaSchedulerProjection(
    execution: PlannedExecution & { personaId: string },
    projection: PersonaSchedulerProjection,
    initialDispatch: import('@/backend/services/enduringAgents/personaDispatcher').PersonaFlowDispatchRecord,
  ): Promise<RunRecord> {
    const existing = this.personaProjectionCompletions.get(projection.id);
    if (existing) return existing;
    const { runId, conversationId, firedAt } = projection;
    const run: OpenRun = { runId, executionId: execution.id, conversationId, since: firedAt, isManual: projection.payload.kind === 'manual', asks: false };
    this.open.set(conversationId, run);
    let asks = false;
    const continuation = this.inWorkspace(async () => {
      const dispatch = await (await import('./whenAtRest')).dispatchAtRest(initialDispatch);
      const payload = projection.payload as TriggerFirePayload;
      let record = this.recordFromPersonaDispatch(execution, dispatch, {
        runId: projection.runId,
        conversationId: projection.conversationId,
        firedAt: projection.firedAt,
        payload,
      });
      if (dispatch.state === 'waiting' && dispatch.waitingReason === 'approval') {
        record = await this.registerPersonaPendingApproval(execution, record, payload);
        asks = true;
        this.open.set(conversationId, { ...run, asks });
        this.drainExclusive();
      }
      if (record.status === 'error' && !record.reason) {
        const chat = (await openConversationIndex()).get(conversationId);
        const reason: AutomationReason | undefined = chat?.recovery?.classification === 'cancelled' ? { kind: 'stopped' } : reasonOfEnd(chat?.lastError);
        if (reason) record = { ...record, reason };
      }
      if (!asks) {
        const { loadConversationState } = await import('@/backend/execution/flow/loadConversationState');
        const chat = await loadConversationState(record.conversationId).catch(() => undefined);
        if (chat?.usage) record = { ...record, usage: chat.usage };
        if (record.status === 'capped') {
          record = {
            ...record,
            cappedReason: chat?.cappedReason ?? 'maxTurns',
            ...(chat?.stalled ? { stalled: true as const } : {}),
            ...(chat?.problemReports?.length ? { problemReports: problemReportsForHistory(chat.problemReports) } : {}),
          };
        }
      }
      record = await this.finishFireRecord(execution, payload, record, projection.id);
      if (
        dispatch.state === 'completed'
        || dispatch.state === 'error'
        || dispatch.state === 'cancelled'
      ) {
        await removePersonaSchedulerProjection(projection.id);
      }
      return record;
    });
    this.personaProjectionCompletions.set(projection.id, continuation);
    void continuation.finally(() => {
      if (this.personaProjectionCompletions.get(projection.id) === continuation) {
        this.personaProjectionCompletions.delete(projection.id);
      }
      if (asks) this.followQuestionOfPersona(execution, projection, initialDispatch.id);
      else {
        this.open.delete(conversationId);
        this.drainQueue(execution.id);
        this.drainExclusive();
      }
    }).catch(() => { /* completion error belongs to the caller/reconciler */ });
    return continuation;
  }

  /** The answer lets the agent go on with the same work, and its end is the end of the run. */
  private followQuestionOfPersona(execution: PlannedExecution & { personaId: string }, projection: PersonaSchedulerProjection, dispatchId: string): void {
    const { conversationId } = projection;
    if (this.answers.has(conversationId)) return;
    const ended = this.inWorkspace(async (): Promise<RunRecord> => {
      const dispatch = await (await import('./whenAtRest')).dispatchOnceAnswered(dispatchId, conversationId);
      this.answers.delete(conversationId);
      const { removePendingApproval } = await import('./pendingApprovals');
      if (dispatch) {
        const record = await this.continuePersonaSchedulerProjection(execution, projection, dispatch);
        if (record.status === 'needs_approval') return this.afterAnswer(record);
        await removePendingApproval(conversationId);
        return record;
      }
      const { runId, firedAt, payload } = projection;
      const record: RunRecord = {
        runId, conversationId, firedAt, finishedAt: new Date().toISOString(), status: 'error', ...whatStarted(payload),
        error: 'The chat of this run was deleted.', reason: { kind: 'stopped' },
      };
      await updateRunRecord(execution.id, runId, { ...record, pendingApproval: undefined });
      await removePendingApproval(conversationId);
      await removePersonaSchedulerProjection(projection.id);
      this.open.delete(conversationId);
      this.drainQueue(execution.id);
      this.drainExclusive();
      return record;
    });
    this.answers.set(conversationId, ended);
    ended.catch(error => {
      log.error(`Could not follow run ${projection.runId} of "${execution.name}" to its end:`, error);
      this.answers.delete(conversationId);
      this.open.delete(conversationId);
      this.drainQueue(execution.id);
      this.drainExclusive();
    });
  }

  /**
   * Re-submit and project every write-ahead Persona scheduler intent. Exact
   * dispatcher idempotency plus stable history upsert make this safe alongside
   * a still-live continuation in this or another process.
   */
  async reconcilePersonaSchedulerProjections(waitForCompletion = true): Promise<void> {
    const projections = await listPersonaSchedulerProjections();
    const continuations: Promise<RunRecord>[] = [];
    for (const projection of projections) {
      try {
        const current = await this.get(projection.execution.id);
        // The projection pins the execution/Persona provenance at admission.
        // Mutable config edits cannot orphan already-admitted mailbox work.
        const execution = {
          ...(current ?? {}),
          ...projection.execution,
          personaId: projection.execution.personaId!,
        } as PlannedExecution & { personaId: string };
        const { submitPersonaFlowDispatch } = await import(
          '@/backend/services/enduringAgents/personaDispatcher'
        );
        const encryptionLocked = await isEncryptionLocked();
        const startedBy = projection.startedBy ?? (projection.payload.kind === 'manual' ? undefined : current?.startedBy);
        const submission = await runForAutomationStarter(startedBy, () => submitPersonaFlowDispatch(projection.submission, {
          startPump: !encryptionLocked,
        }));
        const admitted = await markPersonaSchedulerProjectionAdmitted(
          projection.id,
          submission.dispatch.id,
        );
        const continuation = this.continuePersonaSchedulerProjection(
          execution,
          admitted,
          submission.dispatch,
        );
        if (waitForCompletion) continuations.push(continuation);
        else void continuation.catch((error) => {
          log.warn(`Persona scheduler projection ${projection.id} remains pending:`, error);
        });
      } catch (error) {
        log.warn(`Failed to reconcile Persona scheduler projection ${projection.id}:`, error);
        if (waitForCompletion) throw error;
      }
    }
    if (waitForCompletion) await Promise.all(continuations);
  }

  private async firePersonaInternal(
    execution: PlannedExecution & { personaId: string },
    payload: TriggerFirePayload,
    runId: string,
    firedAt: string,
    superExclusive: boolean,
    admissionObserver?: PersonaAdmissionObserver,
    live?: LiveStart,
    letOthersStart?: () => void,
  ): Promise<RunRecord | NotStarted> {
    const stableDelivery = this.stablePersonaDeliveryId(execution, payload);
    const generationId = this.executionGenerationId(execution);
    const conversationId = stableDelivery
      ? `conversation-${createHash('sha256')
        .update(`${execution.id}\0${generationId}\0${stableDelivery}`)
        .digest('hex')
        .slice(0, 48)}`
      : uuidv4();
    this.recordSchedulerFire(execution, runId, 'fired', conversationId);
    let admissionSettled = false;
    try {
      log.info(`Durably admitting "${execution.name}" (${payload.kind})`);
      const runInfo = await runInfoOf(execution, payload, { firedAt, deliveryId: stableDelivery, nextRun: this.getStatus(execution).nextRun });
      const approval = await this.approvalOf(execution);
      const mode: 'conversation' | 'ephemeral' =
        tellOf(execution) !== 'never' || approval.onApprovalRequired === 'pause' ? 'conversation' : 'ephemeral';
      const flowInput = {
        prompt: this.composePrompt(execution.prompt, payload, runInfo),
        mode,
        conversationId,
        runId,
        source: 'schedule',
        plannedExecutionId: execution.id,
        plannedExecutionName: execution.name,
        ...(superExclusive ? { superExclusive } : {}),
        chainDepth: payload.chainDepth ?? 0,
        ...approval,
        debug: false,
        userTurn: true,
      } as const;

      const scheduled = payload.kind === 'manual'
        || payload.kind === 'schedule'
        || payload.kind === 'schedule-catchup';
      const submissionInput = {
        personaId: execution.personaId,
        idempotencyKey: `planned:${execution.id}:${generationId}:${payload.deliveryId ?? runId}`,
        kind: scheduled ? 'scheduled' : 'triggered',
        source: {
          kind: scheduled ? 'schedule' : 'trigger',
          sourceId: `${execution.id}:${generationId}`,
        },
        ...(execution.behaviorSlotKey
          ? { behaviorSlotKey: execution.behaviorSlotKey }
          : {}),
        relationKey: `planned-execution:${execution.id}:${generationId}`,
        summary: `${execution.name}: ${payload.summary}`.slice(0, 20_000),
        flowInput,
      } as const;
      await takeToFolderOf(execution, conversationId);
      const projectionId = this.personaProjectionId(execution, runId);
      const startedBy = currentStarter();
      const projection = await putPersonaSchedulerProjection({
        schemaVersion: 1,
        id: projectionId,
        execution: {
          id: execution.id,
          generationId,
          name: execution.name,
          flowId: execution.flowId,
          personaId: execution.personaId,
        },
        payload: {
          kind: payload.kind,
          summary: payload.summary,
          ...(payload.cause ? { cause: payload.cause } : {}),
          chainDepth: payload.chainDepth,
          parentConversationId: payload.parentConversationId,
          deliveryId: payload.deliveryId,
        },
        submission: submissionInput,
        ...(startedBy ? { startedBy } : {}),
        runId,
        conversationId,
        firedAt,
        createdAt: firedAt,
        updatedAt: firedAt,
      });

      const { pumpPersonaFlowDispatches, submitPersonaFlowDispatch } = await import(
        '@/backend/services/enduringAgents/personaDispatcher'
      );
      const encryptionLocked = await isEncryptionLocked();
      const submission = await submitPersonaFlowDispatch(projection.submission, {
        // Admission and mailbox routing remain durable while USER encryption is
        // locked, but the dispatcher must not claim/execute until the ordinary
        // post-unlock startup reconciliation pumps queued envelopes.
        startPump: !encryptionLocked,
      });
      const admittedProjection = await markPersonaSchedulerProjectionAdmitted(
        projection.id,
        submission.dispatch.id,
      );
      admissionSettled = true;
      admissionObserver?.resolve({ runId, dispatchId: submission.dispatch.id });
      // The agent has done or begun all it can do now. A run that could not begin holds nobody back.
      if (letOthersStart) {
        const atRest = encryptionLocked ? Promise.resolve() : pumpPersonaFlowDispatches(execution.personaId);
        void atRest.catch(() => undefined).finally(letOthersStart);
      }
      const completion = this.continuePersonaSchedulerProjection(
        execution,
        admittedProjection,
        submission.dispatch,
      );
      if (live) {
        this.moveTo(live, 'running');
        await this.leaveLine(live);
      }
      return completion;
    } catch (error) {
      if (error instanceof AutomationProblem && !admissionSettled) {
        const record = await this.finishFireRecord(execution, payload, {
          runId, executionGenerationId: generationId, conversationId, firedAt, finishedAt: new Date().toISOString(),
          status: 'error', ...whatStarted(payload), error: error.message, reason: error.reason,
        });
        admissionObserver?.resolve({ runId, record });
        return record;
      }
      if (!admissionSettled) admissionObserver?.reject(error);
      // The write-ahead projection remains pending. Startup/reconcile retries
      // its exact idempotent dispatcher submission; never poison the stable run
      // with a pre-admission terminal error.
      log.error(`Persona admission/continuation failed for "${execution.name}":`, error);
      if (admissionObserver) throw error;
      if (!admissionSettled) return 'later';
      const retryable: RunRecord = {
        runId,
        executionGenerationId: generationId,
        conversationId,
        firedAt,
        finishedAt: new Date().toISOString(),
        status: 'skipped',
        ...whatStarted(payload),
        error: 'Persona work remains durably pending scheduler projection',
      };
      return retryable;
    }
  }

  private async fireInternal(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId: string,
    admissionObserver?: PersonaAdmissionObserver,
    live?: LiveStart,
  ): Promise<RunRecord | NotStarted> {
    const firedAt = new Date().toISOString();
    const stablePersonaDelivery = this.stablePersonaDeliveryId(execution, payload);

    // Trigger callbacks capture a config snapshot when they are armed. Re-read
    // the durable row before dispatch so a callback already in flight cannot
    // submit work after Persona deletion retired (or anonymized) that config.
    const currentExecution = await this.get(execution.id);
    if (isWorkerMode() && (payload.kind === 'schedule' || payload.kind === 'schedule-catchup')
        && !this.workerLocalClaims.has(runId)) {
      return this.finishFireRecord(execution, payload, {
        runId, executionGenerationId: this.executionGenerationId(execution), conversationId: '',
        firedAt, finishedAt: firedAt, status: 'skipped', ...whatStarted(payload),
        error: 'Worker automatic schedule execution requires a local recovery admission',
      });
    }
    const fireNow = () => this.fireForStarter(
      execution, currentExecution, payload, runId, firedAt, stablePersonaDelivery, admissionObserver, live,
    );
    // Multi-user mode (#574): "Run now" acts for the person who pressed it, also when its turn comes after a restart.
    if (payload.kind === 'manual') {
      return currentAccountPrincipal() ? fireNow() : runForAutomationStarter(live?.start.startedBy, fireNow);
    }
    // Automatic runs act for the person who set the automation up and pause
    // while that person or the workspace owner may not run things. They run
    // again by themselves once they may, also after a restart.
    const startedBy = (currentExecution ?? execution).startedBy;
    const pause = await backgroundWorkPause(this.workspace, Date.now(), startedBy);
    const problem = pause.paused ? new AutomationProblem(pause.reason, { kind: 'person-may-not' })
      : payload.kind === 'file' ? await this.folderProblem(currentExecution ?? execution) : undefined;
    if (problem) {
      // The next tick or poll comes by itself. Anything else was told to FLUJO only once, so it waits.
      if (live && this.isWrittenDown(live.start) && !payload.kind.startsWith('schedule')) return 'later';
      const record: RunRecord = {
        runId, executionGenerationId: this.executionGenerationId(execution), conversationId: '',
        firedAt, finishedAt: firedAt, status: 'skipped', ...whatStarted(payload), error: problem.message,
        reason: problem.reason,
      };
      admissionObserver?.resolve({ runId, record });
      return record;
    }
    return runForAutomationStarter(startedBy, fireNow);
  }

  private followUpFileStartOf(executionId: string, live: LiveStart, isAtWork: boolean): LiveStart | undefined {
    const ahead = [...this.live.values()]
      .filter((candidate) =>
        candidate !== live
        && !candidate.dropped
        && candidate.state !== 'running'
        && !candidate.start.startedAt
        && candidate.start.executionId === executionId
        && candidate.start.sequence < live.start.sequence,
      )
      .sort((left, right) => left.start.sequence - right.start.sequence);
    return (isAtWork ? ahead : ahead.slice(1)).find(({ start: { payload } }) =>
      payload.kind === 'file' && fileEventsOf(payload).length < ENOUGH_FILES_FOR_ONE_RUN);
  }

  private async foldFileEvents(waiting: LiveStart, incoming: TriggerFirePayload): Promise<void> {
    if (waiting.dropped || waiting.state === 'running' || waiting.start.startedAt) return;
    const prevEvents = fileEventsOf(waiting.start.payload);
    const nextEvents = fileEventsOf(incoming);
    const seen = new Set(prevEvents.map((entry) => `${entry.event}\0${entry.path}`));
    const merged = [...prevEvents];
    for (const entry of nextEvents) {
      const key = `${entry.event}\0${entry.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
    if (merged.length === prevEvents.length) return;
    waiting.start = {
      ...waiting.start,
      payload: {
        ...waiting.start.payload,
        ...fileEventsPayload(merged),
        context: { ...waiting.start.payload.context as object, ...incoming.context as object, events: merged },
      },
    };
    this.conditionChecks.delete(waiting.start.runId);
    if (this.isWrittenDown(waiting.start)) {
      await updateSchedulerStart(waiting.start).catch((error) =>
        log.warn(`Could not update waiting file-watch start ${waiting.start.runId}:`, error));
    }
  }

  /**
   * Overlap policy (issue #121): what becomes of a start that comes while an earlier run of its automation is not over.
   * Undefined when it may go on. Nothing chosen means that it waits.
   */
  private takeTurn(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId: string,
    firedAt: string,
    live: LiveStart,
  ): Promise<RunRecord | 'again'> | undefined {
    // A skipped event would be lost after the sender was told it arrived, and
    // "Run now" is somebody asking for this very run.
    const configuredStrategy: OverlapStrategy = execution.overlapStrategy ?? 'queue';
    const isAtWork = this.isRunning(execution.id);
    const followUpFile = configuredStrategy === 'skip' && payload.kind === 'file'
      ? this.followUpFileStartOf(execution.id, live, isAtWork)
      : undefined;
    const strategy: OverlapStrategy =
      (configuredStrategy === 'skip' && (payload.kind === 'manual' || execution.trigger.type === 'mcp-event' || (payload.kind === 'file' && !followUpFile)))
      || (configuredStrategy === 'error' && payload.kind === 'manual')
        ? 'queue'
        : configuredStrategy;
    if (strategy === 'parallel') return undefined;
    if (!isAtWork && !followUpFile && !(strategy === 'queue' && this.hasStartBefore(live))) return undefined;
    const reason: AutomationReason = { kind: this.openRunsOf(execution.id).some(({ asks }) => asks) ? 'waits-for-answer' : 'still-running' };
    return this.standBack(strategy, reason, execution, payload, runId, firedAt, live, followUpFile);
  }

  private async standBack(
    strategy: Exclude<OverlapStrategy, 'parallel'>,
    reason: AutomationReason,
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId: string,
    firedAt: string,
    live: LiveStart,
    followUpFile?: LiveStart,
  ): Promise<RunRecord | 'again'> {
    if (strategy === 'skip') {
      const record: RunRecord = {
        runId,
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'skipped',
        ...whatStarted(payload),
        // Stable reason string so historical run-history rows stay consistent.
        error: 'Previous run still in progress',
        reason,
      };
      if (followUpFile) {
        await this.foldFileEvents(followUpFile, payload);
        return record;
      }
      this.recordSchedulerSkip(execution, runId, record.error!);
      const persisted = await this.recordUnstartedFire(execution, payload, record);
      log.info(`Skipped overlapping fire for "${execution.name}"`);
      return persisted.record;
    }
    if (strategy === 'error') {
      const record: RunRecord = {
        runId,
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'error',
        ...whatStarted(payload),
        error: 'Overlapping run rejected (overlapStrategy=error)',
        reason,
      };
      const persisted = await this.recordUnstartedFire(execution, payload, record);
      log.info(`Rejected overlapping fire for "${execution.name}" (overlapStrategy=error)`);
      return persisted.record;
    }
    log.info(`Queued overlapping fire for "${execution.name}"`);
    this.recordSchedulerFire(execution, runId, 'queued');
    const queue = this.queued.get(execution.id) ?? [];
    this.queued.set(execution.id, queue);
    await this.waitIn(queue, live);
    return 'again';
  }

  private async fireForStarter(
    execution: PlannedExecution,
    currentExecution: PlannedExecution | null,
    payload: TriggerFirePayload,
    runId: string,
    firedAt: string,
    stablePersonaDelivery: string | undefined,
    admissionObserver?: PersonaAdmissionObserver,
    live?: LiveStart,
  ): Promise<RunRecord | NotStarted> {
    if (
      execution.personaRetired
      || execution.personaArchived
      || currentExecution?.personaRetired
      || currentExecution?.personaArchived
    ) {
      const error = new TypeError('A retired Persona planned execution cannot be fired');
      admissionObserver?.reject(error);
      return {
        runId,
        executionGenerationId: this.executionGenerationId(execution),
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'skipped',
        ...whatStarted(payload),
        error: error.message,
        reason: { kind: 'agent-gone' },
      };
    }
    if (
      isIncompletePersonaControlledExecution(execution)
      || isIncompletePersonaControlledExecution(currentExecution)
    ) {
      const error = new TypeError(INCOMPLETE_PERSONA_EXECUTION_ERROR);
      admissionObserver?.reject(error);
      return {
        runId,
        executionGenerationId: this.executionGenerationId(execution),
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'skipped',
        ...whatStarted(payload),
        error: error.message,
        reason: { kind: 'agent-gone' },
      };
    }

    const capturedPersonaControlled = isPersonaControlledPlannedExecution(execution);
    const currentPersonaControlled = isPersonaControlledPlannedExecution(currentExecution);
    if (
      (capturedPersonaControlled || currentPersonaControlled)
      && (
        !currentExecution
        || !capturedPersonaControlled
        || !currentPersonaControlled
        || execution.personaId !== currentExecution.personaId
        || (execution.behaviorSlotKey ?? 'primary')
          !== (currentExecution.behaviorSlotKey ?? 'primary')
        || this.executionGenerationId(execution)
          !== this.executionGenerationId(currentExecution)
      )
    ) {
      const error = new TypeError(STALE_PERSONA_EXECUTION_AUTHORITY_ERROR);
      admissionObserver?.reject(error);
      return {
        runId,
        executionGenerationId: this.executionGenerationId(execution),
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'skipped',
        ...whatStarted(payload),
        error: error.message,
        reason: { kind: 'agent-gone' },
      };
    }

    // Locked USER encryption: the flow would resolve ${global:...} bindings and
    // decrypt model API keys against a DEK that isn't in memory. Never run it —
    // let the start wait until the keys are back. This guards EVERY fire path
    // (schedule, webhook, watch, catch-up, and manual runNow), since they all
    // decrypt the same secrets. Only a poll or URL watch records a skip: it
    // advances its cursor/hash after a `completed` run, so it finds the same
    // change again by itself after unlock.
    // Persona work waits in the Persona's own mailbox instead.
    if (!execution.personaId && await isEncryptionLocked()) {
      if (this.isWrittenDown({ payload })) return 'later';
      const record: RunRecord = {
        runId,
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'skipped',
        ...whatStarted(payload),
        error: 'encryption locked',
        reason: { kind: 'locked' },
      };
      this.recordSchedulerSkip(execution, runId, record.error!);
      const persisted = await this.recordUnstartedFire(execution, payload, record);
      log.info(`Skipped fire for "${execution.name}" — encryption locked`);
      return persisted.record;
    }

    // Manual "Run now" is an explicit override. All automatic sources, including
    // catch-up and flow events, check BEFORE mailbox admission or emergency work.
    if (execution.aiGate !== undefined && execution.aiGate !== null && payload.kind !== 'manual') {
      let verdict: AiGateVerdict | undefined;
      let gateError: string | undefined;
      let gateReason: AutomationReason | undefined;
      try {
        verdict = await this.checkAutomationCondition(execution, payload, runId);
        await this.assertCurrentSchedule(execution);
      } catch (error) {
        gateError = error instanceof Error ? error.message.replace(/^config:\s*/, '') : String(error);
        gateReason = error instanceof AutomationProblem ? error.reason : { kind: 'condition-unanswered' };
        if (live && !isWorkerMode()) {
          const changed = !await this.isCurrentSchedule(execution);
          if (changed || stablePersonaDelivery) {
            this.conditionChecks.delete(runId);
            if (!changed) this.setStartProblem(execution.id, gateError, gateReason);
            return changed ? 'again' : 'later';
          }
        }
      }
      if (live && live.start.payload !== payload) {
        this.conditionChecks.delete(runId);
        return 'again';
      }
      if (!verdict?.fire) {
        const record: RunRecord = {
          runId,
          executionGenerationId: this.executionGenerationId(execution),
          conversationId: '',
          firedAt,
          finishedAt: new Date().toISOString(),
          // A stable Persona delivery has not reached mailbox admission yet.
          // Keep provider/lock failures retryable; a terminal error here would
          // permanently mask the result of a later successful admission.
          status: gateError && !stablePersonaDelivery ? 'error' : 'skipped',
          ...whatStarted(payload),
          ...(gateError ? {} : { conditionRejected: true }),
          error: gateError ?? `AI condition not met${verdict?.reason ? `: ${verdict.reason}` : ''}`,
          reason: gateReason ?? { kind: 'condition-not-met', ...(verdict?.reason ? { because: verdict.reason } : {}) },
        };
        if (gateError) this.setStartProblem(execution.id, gateError, gateReason);
        else this.startProblems.delete(execution.id);
        const persisted = await this.recordUnstartedFire(execution, payload, record);
        if (gateError) admissionObserver?.reject(new Error(gateError));
        else admissionObserver?.resolve({ runId, record: persisted.record });
        return persisted.record;
      }
      this.startProblems.delete(execution.id);
    }

    if (live?.start.steer) {
      const { steerEventWithRuntime } = await import('./eventSteering');
      const { steer } = live.start;
      const { kind } = await steerEventWithRuntime(steer);
      const at = new Date().toISOString();
      if (kind === 'delivered') {
        return {
          runId,
          conversationId: steer.conversationId,
          firedAt: at,
          finishedAt: at,
          status: 'completed',
          ...whatStarted(payload),
        };
      }
      if (kind === 'busy') return 'later';
      live.start.steer = undefined;
    }

    const isChainedFire = payload.kind === 'flow-event';
    const bypassRestrictions = payload.kind === 'manual' || isChainedFire;
    let workspaceBarrierRelease: (() => void) | null = null;
    const automation = { id: execution.id, name: execution.name };
    const isEmergency = !bypassRestrictions && execution.emergency === true;
    const prepareEmergency = async (): Promise<() => void> => {
      const release = acquireWorkspaceRunBarrier(runId, { automation, force: true, personaFirst: execution.personaId });
      const report = await cancelAllRunningConversations({
        exceptRunId: runId,
        reason: `Automation EMERGENCY initiated by planned execution ${execution.id}`,
        by: automation,
      });
      if (report.failures.length > 0) {
        log.warn(
          `EMERGENCY cancellation for "${execution.name}" settled with ${report.failures.length} failure(s)`,
        );
      }
      return release;
    };

    // Persona ordering remains durable-mailbox-owned: the mailbox decides when
    // this run starts, so a Super-Exclusive run takes the barrier then. Held any
    // earlier, it would stop the work ahead of the run. An EMERGENCY has ended
    // that work, so its barrier stays closed until the run has taken it over.
    const superExclusive = !bypassRestrictions && execution.superExclusive === true;
    if (execution.personaId) {
      if (!bypassRestrictions && !isEmergency && isHeldBack({ runId })) {
        if (live) {
          await this.waitForAutomationAlone(live, runId);
          return 'again';
        }
        await waitForWorkspaceRunAdmission({ runId });
      }
      const turn = live && !execution.emergency ? this.takeTurn(execution, payload, runId, firedAt, live) : undefined;
      if (turn) return turn;
      if (live && live.start.payload !== payload) return 'again';
      const letOthersStart = isEmergency ? await prepareEmergency() : undefined;
      if (!superExclusive) letOthersStart?.();
      try {
        return await this.firePersonaInternal(
          execution as PlannedExecution & { personaId: string },
          payload,
          runId,
          firedAt,
          superExclusive,
          admissionObserver,
          live,
          letOthersStart,
        );
      } finally {
        letOthersStart?.();
      }
    }
    if (!live) throw new Error('Only a Persona start may skip the line');

    if (bypassRestrictions || execution.emergency || execution.startRestriction !== 'exclusive') {
      this.releaseExclusiveClaim(live);
    }
    if (!bypassRestrictions && execution.emergency) {
      workspaceBarrierRelease = await prepareEmergency();
    }

    // Exclusive-mode gating (issue #171): a scheduler-GLOBAL mutual-exclusion
    // lock, layered AFTER the encryption guard and BEFORE the per-execution
    // overlap policy. A manual run is an explicit user override
    // and is exempt; a flow-event fire is emitted synchronously as another run
    // finishes, so gating it here could deadlock the chain — it too is exempt.
    if (!bypassRestrictions) {
      if (execution.startRestriction === 'exclusive' && !execution.emergency) {
        // Exclusive: only start when the scheduler is globally idle AND the lock
        // is free — unless this fire already holds it (dequeued from the
        // exclusive-waiting queue by acquireNextExclusive).
        if (this.exclusiveHolder !== execution.id) {
          if (this.exclusiveHolder !== null || !this.isSchedulerIdle()) {
            log.info(`Exclusive "${execution.name}" waiting for scheduler to idle`);
            this.recordSchedulerFire(execution, runId, 'queued');
            await this.waitIn(this.exclusiveWaiting, live);
            return 'again';
          }
          // Idle and lock free — acquire it now (synchronously, before any await).
          this.takeExclusiveLock(live);
          log.info(`Exclusive "${execution.name}" reserved the scheduler idle window`);
        }
      } else if (!execution.emergency && this.isExclusiveActive()) {
        // Non-exclusive fire while an exclusive holds/awaits the lock: apply the
        // exclusive execution's nonExclusiveBehavior (default 'queue').
        const behavior = this.currentExclusiveBehavior();
        if (behavior === 'skip') {
          const record: RunRecord = {
            runId,
            conversationId: '',
            firedAt,
            finishedAt: firedAt,
            status: 'skipped',
            ...whatStarted(payload),
            error: 'Skipped — an exclusive execution holds the scheduler lock',
            reason: { kind: 'exclusive-run' },
          };
          this.recordSchedulerSkip(execution, runId, record.error!);
          const persisted = await this.recordUnstartedFire(execution, payload, record);
          log.info(`Skipped non-exclusive fire for "${execution.name}" — exclusive lock held`);
          return persisted.record;
        }
        if (behavior === 'error') {
          const record: RunRecord = {
            runId,
            conversationId: '',
            firedAt,
            finishedAt: firedAt,
            status: 'error',
            ...whatStarted(payload),
            error: 'Rejected — an exclusive execution holds the scheduler lock',
            reason: { kind: 'exclusive-run' },
          };
          const persisted = await this.recordUnstartedFire(execution, payload, record);
          log.info(`Rejected non-exclusive fire for "${execution.name}" — exclusive lock held`);
          return persisted.record;
        }
        // behavior === 'queue': defer until the exclusive lock releases.
        log.info(`Deferred non-exclusive fire for "${execution.name}" — exclusive lock held`);
        this.recordSchedulerFire(execution, runId, 'queued');
        await this.waitIn(this.blockedByExclusive, live);
        return 'again';
      }
    }

    const turn = execution.emergency ? undefined : this.takeTurn(execution, payload, runId, firedAt, live);
    if (turn) return turn;
    if (live.start.payload !== payload) return 'again';

    // Another automation, also one of an agent with memory, can work alone
    // without this scheduler's lock. Wait before registering scheduler state, so
    // nobody claims that a blocked run is already going.
    if (!bypassRestrictions && isHeldBack({ runId })) {
      await this.waitForAutomationAlone(live, runId);
      return 'again';
    }
    if (superExclusive) {
      workspaceBarrierRelease ??= acquireWorkspaceRunBarrier(runId, { automation });
      this.exclusiveHolder = execution.id;
      this.exclusiveHolderBehavior = execution.nonExclusiveBehavior ?? 'queue';
      this.exclusiveHolderPersistent = true;
      log.info(`Super-Exclusive "${execution.name}" acquired the workspace start barrier`);
    }

    this.addRunning(execution.id, runId, firedAt);
    this.moveTo(live, 'running');
    if (this.exclusiveClaim === live) this.exclusiveClaim = null;
    if (this.exclusiveHolder === execution.id && !this.exclusiveHolderPersistent) {
      this.exclusiveHolder = null;
      this.exclusiveHolderPersistent = false;
      this.drainExclusive();
    }
    // EMERGENCY without Super-Exclusive protects the cancellation sweep and
    // admission only. Once this run is dispatched, ordinary work may start.
    if (workspaceBarrierRelease && execution.emergency && !execution.superExclusive) {
      workspaceBarrierRelease();
      workspaceBarrierRelease = null;
    }

    const conversationId = uuidv4();
    this.recordSchedulerFire(execution, runId, 'fired', conversationId);
    let record: RunRecord | undefined;
    try {
      log.info(`Firing "${execution.name}" (${payload.kind})`);
      // Timing metadata for the flow: what time it is, when this execution
      // last ran, and when it will run next. Read BEFORE appending the
      // current record, so lastRun is genuinely the previous one.
      const runInfo = await runInfoOf(execution, payload, { firedAt, nextRun: this.getStatus(execution).nextRun });
      const approval = await this.approvalOf(execution);
      const mode: 'conversation' | 'ephemeral' =
        tellOf(execution) !== 'never' || approval.onApprovalRequired === 'pause' ? 'conversation' : 'ephemeral';
      const flowInput = {
        prompt: this.composePrompt(execution.prompt, payload, runInfo),
        mode,
        conversationId,
        runId,
        // Tag origin so GET /api/runs/active can surface this as a scheduled run
        // (issue #113).
        source: 'schedule',
        plannedExecutionId: execution.id,
        plannedExecutionName: execution.name,
        ...(superExclusive ? { superExclusive } : {}),
        // Runtime lineage (#214): a flow-event/signal-fired run records the
        // upstream run's conversation as its parent (runFlow sets
        // parentConversationId + rootConversationId from this), so the chat
        // sidebar can nest the real per-run tree — ap-01 run → ap-02 run → ap-03
        // run. Undefined for organic fires, which stay chain roots.
        parentRunId: payload.parentConversationId,
        // Event-chain depth (issue #116/#117): a flow-event/signal-fired run is
        // one hop deeper than the run that triggered it. Threaded onto
        // SharedState so a `signal` node inside this run emits at the right depth
        // and runaway chains trip maxChainDepth. Organic fires are depth 0.
        chainDepth: payload.chainDepth ?? 0,
        ...approval,
        debug: false,
        // Fresh user turn: routes from the Start node and runs preflight
        // flow validation.
        userTurn: true,
      } as const;

      // Lazy import keeps the execution stack out of module-load paths and
      // mirrors SubflowNode's approach to the engine's import cycles.
      const { runFlow } = await import('@/backend/execution/flow/runFlow');
      if (isWorkerMode() && this.workerLocalClaims.has(runId)) {
        const file = await this.loadFile();
        const current = file.executions.find(candidate => candidate.id === execution.id);
        if (file.paused || !current || !current.enabled || runtimeConfiguration(current) !== runtimeConfiguration(execution)) {
          throw new Error('Worker schedule definition or stop controls changed before execution');
        }
        await assertWorkerOccurrenceCurrent(current, runId);
      }
      const current = payload.kind === 'manual' || await this.isCurrentSchedule(execution);
      if (!current && isWorkerMode()) throw new Error('Schedule changed before execution');
      if (current) {
        await assertBundledFlujoWorkloadEffectCurrent();
        await this.markStarted(live, conversationId);
        const { whenAtRest } = await import('./whenAtRest');
        const result = await inFolderOf(execution, flowInput, async () => whenAtRest(await runFlow({
          ...await whoRuns(execution, conversationId),
          ...flowInput,
        })));
        record = await this.recordFromResult(execution, result, {
          runId,
          conversationId,
          firedAt,
          payload,
        });
      }
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError || (!live.start.startedAt && !isWorkerMode())) throw error;
      record = {
        runId,
        conversationId,
        firedAt,
        finishedAt: new Date().toISOString(),
        status: 'error',
        ...whatStarted(payload),
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof AutomationProblem ? { reason: error.reason } : {}),
      };
      log.error(`Run crashed for "${execution.name}":`, error);
    } finally {
      this.removeRunning(execution.id, runId);
      // Release the scheduler-global exclusive lock once the holder has no more
      // in-flight runs (issue #171). A self-parallel exclusive keeps the lock
      // until its LAST run drains.
      if (this.exclusiveHolder === execution.id && !this.running.has(execution.id)) {
        this.exclusiveHolder = null;
        this.exclusiveHolderPersistent = false;
        log.info(`Super-Exclusive "${execution.name}" released the scheduler lock`);
      }
      workspaceBarrierRelease?.();
      workspaceBarrierRelease = null;
      // Drain order (issue #171): a waiting exclusive claims the freshly-idle
      // window BEFORE blocked non-exclusive fires refill the scheduler; then the
      // per-execution overlap queue.
      this.drainExclusive();
      // Start the next queued fire (if any) now that this run has ended.
      if (record) this.drainQueue(execution.id);
      else this.moveTo(live, 'checking');
    }
    if (!record) return 'again';
    if (isWorkerMode() && this.workerLocalClaims.has(runId)) {
      record.executionGenerationId = this.executionGenerationId(execution);
    }
    return this.finishFireRecord(execution, payload, record);
  }

  /**
   * What the runs of an automation ask before they go on (#115). Nobody watches such a run, so a question waits in the
   * approval inbox until somebody answers, and the run is saved for that. 'fail' ends the run instead. 'auto' asks
   * nothing itself, but a call that a step of the flow requires approval for never runs unasked.
   */
  private async approvalOf({ approvalPolicy = 'auto', flowId, modelId }: PlannedExecution) {
    const waits = approvalPolicy === 'matters' || (approvalPolicy === 'auto' && !modelId && await this.flowHasStepApproval(flowId));
    return {
      requireApproval: approvalPolicy === 'matters' ? approvalPolicy : approvalPolicy !== 'auto',
      onApprovalRequired: waits ? 'pause' : approvalPolicy,
    } as const;
  }

  /**
   * Whether an automation's flow, or a sub-flow it names, may need a person (a step approval or a Human step). If the flow
   * cannot be read, the answer is yes: the run is then saved and can wait, and the
   * only cost is one saved conversation. The other answer could run a tool unasked.
   */
  private async flowHasStepApproval(flowId: string): Promise<boolean> {
    try {
      const { flowService } = await import('@/backend/services/flow');
      return runMayWaitForPerson(await flowService.getFlow(flowId), (id) => flowService.getFlow(id));
    } catch (error) {
      log.warn(`Could not read flow ${flowId} to check its approval rules`, error);
      return true;
    }
  }

  /**
   * Map a runFlow result to a RunRecord, handling the headless approval
   * outcomes (#115). A run that hit a tool needing approval either failed fast
   * (approvalPolicy 'fail' → a structured approval_required error) or is parked
   * awaiting approval ('pause' → awaiting_tool_approval); both map to a
   * dedicated `needs_approval` run status. Crucially `needs_approval` is not
   * `completed`, so poll/url-watch change baselines (which only advance on
   * `completed`) are not moved — the work is re-observable after resolution.
   */
  private async recordFromResult(
    execution: PlannedExecution,
    result: FlowRunResult,
    meta: { runId: string; conversationId: string; firedAt: string; payload: TriggerFirePayload }
  ): Promise<RunRecord> {
    const { runId, conversationId, firedAt, payload } = meta;
    const finishedAt = new Date().toISOString();

    const isPause = result.status === 'awaiting_tool_approval';
    const isDebugPause = result.status === 'paused_debug';
    const isFailFast =
      result.status === 'error' && result.error?.details?.type === 'approval_required';
    if (isPause || isDebugPause || isFailFast) {
      const pendingToolCalls = (result.pendingToolCalls ?? []).map(tc => ({
        id: tc.id,
        name: tc.type === 'function' ? tc.function.name : String(tc.type),
      }));
      const record: RunRecord = {
        runId,
        conversationId,
        firedAt,
        finishedAt,
        status: 'needs_approval',
        ...(isDebugPause ? { pausedInDebugger: true as const } : {}),
        ...whatStarted(payload),
        ...(result.problemReports?.length ? { problemReports: problemReportsForHistory(result.problemReports) } : {}),
        outputText: result.outputText || undefined,
        usage: result.usage,
        error: isFailFast
          ? result.error?.message ?? 'Tool approval required'
          : isDebugPause
            ? 'Paused in debugger'
            : pendingToolCalls.length > 0 ? 'Awaiting tool approval' : 'Waiting for an answer',
        ...(isFailFast ? { reason: { kind: 'had-to-ask' as const } } : {}),
        ...(isDebugPause ? {} : {
          pendingApproval: {
            tool: pendingToolCalls[0]?.name ?? result.error?.details?.name,
            toolCallId: pendingToolCalls[0]?.id,
            pendingToolCalls: pendingToolCalls.length > 0 ? pendingToolCalls : undefined,
          },
        }),
      };
      // Only a 'pause' run is resumable (its state is persisted); register it in
      // the durable approval inbox so /api/approvals can list + resolve it.
      if (isPause) {
        await this.registerPendingApproval(execution, record, pendingToolCalls, payload);
      }
      if (isPause || isDebugPause) {
        this.followQuestion(execution, record, payload);
      }
      return record;
    }

    const reason = result.status === 'error' ? await failureReason(result, execution) : undefined;
    return {
      runId,
      conversationId,
      firedAt,
      finishedAt,
      // A capped run (issue #253) is success-like: it produced a forced summary,
      // so record it distinctly ('capped') rather than collapsing it into 'error'.
      status: result.status === 'completed' ? 'completed' : result.status === 'capped' ? 'capped' : 'error',
      ...(result.status === 'capped' ? { cappedReason: result.sharedState?.cappedReason ?? 'maxTurns' } : {}),
      ...(result.problemReports?.length ? { problemReports: problemReportsForHistory(result.problemReports) } : {}),
      ...(result.sharedState?.stalled ? { stalled: true as const } : {}),
      ...whatStarted(payload),
      outputText: result.outputText || undefined,
      usage: result.usage,
      error:
        result.status === 'completed' || result.status === 'capped'
          ? undefined
          : result.error?.message ?? `Run ended with status "${result.status}"`,
      ...(reason ? { reason } : {}),
      ...(result.error?.details?.code?.startsWith('static_') ? { errorDetails: {
        type: result.error.details.type?.slice(0, 200),
        code: result.error.details.code.slice(0, 200),
        name: result.error.details.name?.slice(0, 200),
        param: result.error.details.param?.slice(0, 200),
        status: result.error.details.status,
      } } : {}),
    };
  }

  /** Map a capability-free durable Persona dispatch onto scheduler history. */
  private recordFromPersonaDispatch(
    execution: PlannedExecution,
    dispatch: import('@/backend/services/enduringAgents/personaDispatcher').PersonaFlowDispatchRecord,
    meta: { runId: string; conversationId: string; firedAt: string; payload: TriggerFirePayload },
  ): RunRecord {
    const outcome = dispatch.outcome;
    const awaitingApproval = dispatch.state === 'waiting'
      && dispatch.waitingReason === 'approval';
    const pausedDebug = dispatch.state === 'waiting'
      && dispatch.waitingReason === 'debug';
    const yielded = awaitingApproval || pausedDebug;
    const completed = dispatch.state === 'completed' && outcome?.status === 'completed';
    const capped = dispatch.state === 'completed' && outcome?.status === 'capped';
    return {
      runId: outcome?.runId ?? meta.runId,
      executionGenerationId: this.executionGenerationId(execution),
      conversationId: outcome?.conversationId ?? meta.conversationId,
      firedAt: meta.firedAt,
      finishedAt: new Date().toISOString(),
      status: yielded
        ? 'needs_approval'
        : completed
          ? 'completed'
          : capped
            ? 'capped'
            : 'error',
      ...(dispatch.state === 'cancelled' ? { reason: { kind: 'stopped' as const } } : {}),
      ...(pausedDebug ? { pausedInDebugger: true as const } : {}),
      ...whatStarted(meta.payload),
      outputText: outcome?.outputText || undefined,
      error: yielded
        ? pausedDebug
          ? 'Paused in debugger'
          : 'Awaiting tool approval'
        : completed || capped
          ? undefined
          : dispatch.state === 'waiting'
            ? dispatch.waitingReason === 'running'
              ? 'Run ended with status "running"'
              : `Persona dispatch is waiting (${dispatch.waitingReason ?? 'unknown reason'})`
          : dispatch.error?.message
            ?? `Persona dispatch ended with state "${dispatch.state}"`,
      personaId: dispatch.personaId,
      activityId: dispatch.activityId,
      behaviorRevisionId: dispatch.behaviorRevisionId,
    };
  }

  /**
   * A Persona dispatch deliberately stops polling when its Activity yields for
   * approval. Recover the persisted call metadata (ids + names only), enrich
   * the scheduler row, and place it in the same durable inbox as legacy paused
   * runs so the existing approval route can resume the pinned Activity.
   */
  private async registerPersonaPendingApproval(
    execution: PlannedExecution,
    record: RunRecord,
    payload: TriggerFirePayload,
  ): Promise<RunRecord> {
    let pendingToolCalls: Array<{ id: string; name: string }> = [];
    try {
      const { loadConversationState } = await import('@/backend/execution/flow/loadConversationState');
      const state = await loadConversationState(record.conversationId);
      pendingToolCalls = (state?.pendingToolCalls ?? []).map((toolCall) => ({
        id: toolCall.id,
        name: toolCall.type === 'function'
          ? toolCall.function.name
          : String(toolCall.type),
      }));
    } catch (error) {
      // The Activity remains durably resumable even if metadata recovery is
      // temporarily unavailable; keep the inbox registration best-effort.
      log.warn(`Failed to load Persona approval metadata for "${execution.name}":`, error);
    }

    const enriched: RunRecord = {
      ...record,
      pendingApproval: {
        tool: pendingToolCalls[0]?.name,
        toolCallId: pendingToolCalls[0]?.id,
        pendingToolCalls: pendingToolCalls.length > 0 ? pendingToolCalls : undefined,
      },
    };
    await this.registerPendingApproval(execution, enriched, pendingToolCalls, payload);
    return enriched;
  }

  /**
   * Write a durable approval-inbox entry for a paused headless run (#115), so
   * GET /api/approvals can surface it and POST /api/approvals/:id can resolve it
   * even across a process restart. Legacy registration remains best-effort.
   * Persona registration is part of projecting a durable mailbox dispatch, so
   * a write failure rejects the continuation and leaves the projection journal
   * available for startup/retry reconciliation.
   */
  private async registerPendingApproval(
    execution: PlannedExecution,
    record: RunRecord,
    pendingToolCalls: Array<{ id: string; name: string }>,
    payload: TriggerFirePayload,
  ): Promise<void> {
    try {
      let flowName: string | undefined;
      try {
        flowName = await nameOfWorker(execution);
      } catch (error) {
        log.debug(`Could not resolve flow name for pending approval (${execution.flowId}):`, error);
      }
      const { putPendingApproval } = await import('./pendingApprovals');
      await putPendingApproval({
        approvalId: record.conversationId,
        conversationId: record.conversationId,
        plannedExecutionId: execution.id,
        flowId: execution.flowId,
        flowName,
        runId: record.runId,
        triggerSummary: record.triggerSummary,
        pendingToolCalls,
        createdAt: record.firedAt,
        ...(execution.personaId && payload.deliveryId
          ? {
              terminalPublication: {
                triggerKind: payload.kind,
                chainDepth: payload.chainDepth ?? 0,
                deliveryId: payload.deliveryId,
                execution: {
                  id: execution.id,
                  generationId: this.executionGenerationId(execution),
                  name: execution.name,
                  flowId: execution.flowId,
                  personaId: execution.personaId,
                },
              },
            }
          : {}),
      });
    } catch (error) {
      log.warn(`Failed to register pending approval for "${execution.name}":`, error);
      if (execution.personaId) throw error;
    }
  }

  /**
   * Persist an outcome and publish its terminal event. Stable Persona
   * deliveries use the write-ahead outbox; legacy runs retain the historical
   * append-then-process-local-bus path byte for byte.
   */
  private async finishFireRecord(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    candidate: RunRecord,
    admittedProjectionId?: string,
  ): Promise<RunRecord> {
    const terminal = candidate.status === 'completed' || candidate.status === 'error';
    const stable = Boolean(this.stablePersonaDeliveryId(execution, payload));
    const event = terminal ? await this.buildFlowRunEvent(execution, candidate, payload) : undefined;
    const receipt: StableTerminalPublicationReceipt | undefined = stable && event
      ? {
          id: event.deliveryId!,
          executionId: execution.id,
          runId: candidate.runId,
          event,
          record: candidate,
          createdAt: candidate.finishedAt ?? new Date().toISOString(),
        }
      : undefined;
    // Only the history/outbox mutation belongs inside the deletion fence. Bus
    // publication happens after releasing it because an acknowledged event may
    // durably admit another Persona projection using the same lock.
    // A failed save lets both locks go before the next try, so deleting and changing automations goes on meanwhile.
    const persisted = await saveUntilStored(() => admittedProjectionId
      ? withPersonaSchedulerProjectionGuard(
          execution.id,
          execution.generationId,
          admittedProjectionId,
          () => this.persistFireRecord(execution, payload, candidate, receipt),
        )
      : this.persistWhileItExists(execution, payload, candidate, receipt), { kind: 'automation', id: candidate.runId });
    if (!persisted) {
      // delete() won the tombstone race. Its lock-scoped projection removal is
      // authoritative, so this pinned continuation cannot resurrect history.
      return candidate;
    }
    const record = persisted.record;
    void this.inWorkspace(async () => (await import('./chatsOfEarlierRuns')).letGoOfEarlierRuns(execution))
      .catch(error => log.warn(`The chats of the earlier runs of "${execution.name}" stay until its next run:`, error));

    if (stable) {
      // Drain even when this retry found an already-terminal row: a prior
      // process may have died after persisting the receipt/row but before bus
      // publication or acknowledgement.
      await this.drainTerminalPublications();
    } else if (terminal && persisted.firstTerminalTransition) {
      // Legacy process-local publication semantics remain unchanged.
      getFlowRunEventBus().publish(event!);
    }
    return record;
  }

  private clearTerminalPublicationRetry(): void {
    if (this.terminalPublicationRetryTimer) {
      clearTimeout(this.terminalPublicationRetryTimer);
      this.terminalPublicationRetryTimer = undefined;
    }
    this.terminalPublicationRetryAttempts = 0;
  }

  private scheduleTerminalPublicationRetry(): void {
    if (this.isResting || this.terminalPublicationRetryTimer) return;
    const delay = Math.min(
      TERMINAL_PUBLICATION_FIRST_RETRY_MS * 2 ** this.terminalPublicationRetryAttempts,
      TERMINAL_PUBLICATION_MAX_RETRY_MS,
    );
    this.terminalPublicationRetryAttempts += 1;
    const timer = setTimeout(this.bindToWorkspace(() => {
      this.terminalPublicationRetryTimer = undefined;
      void this.drainTerminalPublications();
    }), delay);
    timer.unref?.();
    this.terminalPublicationRetryTimer = timer;
  }

  private async drainTerminalPublications(): Promise<void> {
    const bus = getFlowRunEventBus();
    try {
      await drainStableTerminalPublications(
        (event) => bus.publishDurably(event, { keepDeliveryState: true }),
        { onAcknowledged: (receiptId) => bus.forgetDelivery(receiptId) },
      );
      if (!(await hasPendingTerminalPublications())) {
        this.clearTerminalPublicationRetry();
      }
    } catch (error) {
      log.warn('Failed to drain scheduler terminal publication outbox:', error);
      this.scheduleTerminalPublicationRetry();
    }
  }

  private async buildFlowRunEvent(
    execution: PlannedExecution,
    record: RunRecord,
    payload: TriggerFirePayload,
  ): Promise<FlowRunEvent> {
    let flowName: string | undefined;
    try {
      flowName = await nameOfWorker(execution);
    } catch (error) {
      log.debug(`Could not resolve flow name for run event (${execution.flowId}):`, error);
    }
    const firedBy: FlowRunFiredBy =
      payload.kind === 'schedule-catchup' ? 'schedule' : payload.kind;
    return {
      flowId: execution.flowId,
      flowName,
      personaId: execution.personaId,
      executionId: execution.id,
      runId: record.runId,
      conversationId: record.conversationId,
      status: record.status === 'completed' ? 'completed' : 'error',
      outputText: record.outputText,
      error: record.error,
      firedBy,
      chainDepth: payload.chainDepth ?? 0,
      timestamp: record.finishedAt ?? new Date().toISOString(),
      deliveryId: `terminal-${createHash('sha256')
        .update(`${execution.id}\0${record.runId}`)
        .digest('hex')}`,
    };
  }

  private composePrompt(
    base: string,
    payload: TriggerFirePayload,
    runInfo: Record<string, unknown>
  ): string {
    // Every run gets the timing metadata; the `data` field is untrusted input.
    return composeTriggerPrompt(base, payload, runInfo);
  }
}

// The scheduler INSTANCE is global-backed: armed croner timers and watchers
// must exist exactly once per process, regardless of which module instance
// (startup hook vs API routes, dev hot reloads) asks for the service.
declare global {
  var __flujo_scheduler: SchedulerService | undefined;
  // Workspaces (#406): planned executions are workspace-owned storage, so each
  // workspace needs its OWN armed timers and watchers. The default workspace
  // keeps the original global instance so nothing about the existing single-
  // workspace behaviour (or the tests that reach for __flujo_scheduler) changes.
  var __flujo_workspace_schedulers: Map<string, SchedulerService> | undefined;
}

export function getSchedulerService(): SchedulerService {
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) {
    return global.__flujo_scheduler ?? (global.__flujo_scheduler = new SchedulerService());
  }
  const byWorkspace = (global.__flujo_workspace_schedulers ??= new Map());
  let service = byWorkspace.get(workspace);
  if (!service) {
    service = new SchedulerService();
    byWorkspace.set(workspace, service);
  }
  return service;
}
