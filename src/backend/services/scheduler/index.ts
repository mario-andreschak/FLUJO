import { AsyncResource } from 'node:async_hooks';
import { decideBackgroundAccess } from '@/backend/services/accounts/access';
import { backgroundWorkPause } from '@/backend/services/accounts/background';
import { runWithAccountPrincipal, runWithoutAccountPrincipal } from '@/backend/services/accounts/context';
import { loadAccountsState } from '@/backend/services/accounts/store';
import type { AccountPrincipal } from '@/shared/types/accounts';
import { hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { assertBundledFlujoWorkloadEffectCurrent, BundledFlujoWorkloadError, getAuthorizedBundledFlujoWorkloadToolNames } from '@/backend/services/security/bundledFlujoWorkload';
import { v4 as uuidv4 } from 'uuid';
import { FILE_RECORD_ID_RULE, newRecordId } from '@/shared/recordId';
import { createHash } from 'crypto';
import { flowMayWaitForPerson } from '@/utils/shared/flowApproval';
import { saveItem, loadItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import {
  isPersonaControlledPlannedExecution,
  MCP_EVENT_DELIVERY_MODES,
  mcpEventDelivery,
  mcpEventSource,
  validateAutomationAiGate,
  withoutLegacyAiGate,
  normalizeStartRestrictions,
  OverlapStrategy,
  PlannedExecution,
  PlannedExecutionsFile,
  PlannedExecutionStatus,
  RunRecord,
  TriggerFirePayload,
  type WorkerRecoveryStatus,
} from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import {
  acquireWorkspaceRunBarrier,
  acquireWorkspaceRunBarrierWhenAvailable,
  cancelAllRunningConversations,
  registerDeferredWorkspaceRunBarrier,
  registerScheduledRunPrincipal,
  waitForWorkspaceRunAdmission,
} from '@/backend/execution/flow/cancellationCoordinator';
import { withPersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { DEFAULT_WORKSPACE, getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { ArmedTrigger } from './triggers/types';
import {
  armSchedule,
  catchUpOccurrence,
  validateSchedule,
} from './triggers/schedule';
import { armFileWatch } from './triggers/fileWatch';
import { armMcpPoll } from './triggers/mcpPoll';
import { armMcpEvent, mcpEventDeliveryUrl, mcpEventSubscriptionKey, newMcpEventSecret } from './triggers/mcpEvent';
import { armClaudeChannel } from './triggers/claudeChannel';
import { armMcpEventStream } from './triggers/mcpEventStream';
import { armMcpEventPoll } from './triggers/mcpEventPoll';
import type { McpEventOccurrence } from '@/backend/services/mcp/serverEvents';
import type { McpEventStreamHandlers } from '@/backend/services/mcp/serverEventStream';
import { subscribeInboundEvents } from '@/backend/services/mcp/inboundEvents';
import { healDeadConnection, withLiveConnection } from '@/backend/services/mcp/liveConnection';
import { composeTriggerPrompt } from './triggerPrompt';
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
  anonymizeRunHistoryPersonaAttribution,
  deleteRunHistory,
  drainStableTerminalPublications,
  loadLastRunRecord,
  loadRunRecords,
  updateRunRecord,
  upsertStableRunRecord,
  type StableRunRecordUpsertResult,
  type StableTerminalPublicationReceipt,
} from './runHistory';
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
import type { FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { AiGateVerdict } from './triggers/llmGate';
import {
  BehaviorSlotKeySchema,
  EnduringAgentIdSchema,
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

const log = createLogger('backend/services/scheduler/index');

/** Final assistant output is truncated to this many chars in run history. */
const MAX_STORED_OUTPUT_CHARS = 4096;
/** Events per poll; a larger backlog arrives in the next polls at once. */
const MCP_EVENT_POLL_BATCH = 50;

const EMPTY_FILE: PlannedExecutionsFile = { version: 1, paused: false, executions: [] };
const CONFIG_MUTATION_LOCK_ID = 'scheduler_planned_executions';
const INCOMPLETE_PERSONA_EXECUTION_ERROR =
  'Persona planned execution ownership metadata is incomplete';

type ScheduledStarterAccess =
  | { readonly paused: true; readonly reason: string }
  | { readonly paused: false; readonly principal: AccountPrincipal | undefined };

async function resolveScheduledStarterAccess(
  workspace: string,
  startedBy: string | undefined,
  now = Date.now(),
): Promise<ScheduledStarterAccess> {
  if (isWorkerMode()) {
    return { paused: false, principal: undefined };
  }
  const pause = await backgroundWorkPause(workspace, now, startedBy);
  if (pause.paused) {
    return { paused: true, reason: pause.reason };
  }
  if (!startedBy) {
    return { paused: false, principal: undefined };
  }
  let state: Awaited<ReturnType<typeof loadAccountsState>>;
  try {
    state = await loadAccountsState();
  } catch {
    return {
      paused: true,
      reason: 'Paused: the accounts file is damaged. It runs again once an admin fixes it.',
    };
  }
  if (state.mode === 'off') {
    return { paused: false, principal: undefined };
  }
  if (state.mode === 'damaged') {
    return {
      paused: true,
      reason: 'Paused: the accounts file is damaged. It runs again once an admin fixes it.',
    };
  }
  const decision = decideBackgroundAccess(
    state.accounts,
    workspace,
    { kind: 'background', startedBy },
    now,
  );
  const starter = state.accounts.users.find((user) => user.id === startedBy);
  if (!decision.allowed || !starter || starter.disabled) {
    const starterLostAccess = !decision.allowed && decision.denial === 'starter-lost-access';
    return {
      paused: true,
      reason: starterLostAccess || !starter || starter.disabled
        ? 'Paused: the person who set this up can no longer run things in this workspace. It runs again by itself once they can, or after someone who can changes it.'
        : 'Paused: the owner of this workspace is turned off or missing. It runs again by itself once an admin turns the owner on or gives the workspace to an active person.',
    };
  }
  return {
    paused: false,
    principal: Object.freeze({
      kind: 'session',
      userId: starter.id,
      sessionId: `scheduler_starter_${starter.id}`,
      generation: starter.generation,
    }),
  };
}
const STALE_PERSONA_EXECUTION_AUTHORITY_ERROR =
  'Persona planned execution authority changed before firing';

function hasOwn(value: object, field: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, field);
}

function runtimeConfiguration(execution: PlannedExecution): string {
  const config: Partial<PlannedExecution> = { ...execution };
  delete config.folder;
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

export interface PlannedExecutionListEntry {
  execution: PlannedExecution;
  status: PlannedExecutionStatus;
  lastRun: RunRecord | null;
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

/** A fire deferred by the 'queue' overlap strategy (issue #121). */
interface QueuedFire {
  execution: PlannedExecution;
  payload: TriggerFirePayload;
  runId: string;
  /** Resolved with the RunRecord once the queued fire actually runs. */
  resolve: (record: RunRecord) => void;
}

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

export interface ApprovedPersonaTerminalInput {
  executionId: string;
  runId: string;
  status: 'completed' | 'error';
  finishedAt: string;
  outputText?: string;
  usage?: RunRecord['usage'];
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
  private workerRecoveryStatuses = new Map<string, WorkerRecoveryStatus>();
  private workerLocalClaims = new Set<string>();
  /** Armed trigger per enabled execution id. */
  private armed = new Map<string, ArmedTrigger>();
  /** Config captured by each callback; unchanged timers survive reconciliation. */
  private armedConfigurations = new Map<string, string>();
  private scheduleStateChains = new Map<string, Promise<unknown>>();
  /**
   * In-flight runs per execution id, mapped runId → ISO start time. A nested
   * map (rather than a single start time) lets the 'parallel' overlap strategy
   * (issue #121) hold MORE THAN ONE concurrent run per execution while still
   * surfacing a live "Running…" state + earliest-start elapsed timer via
   * getStatus() — issue #50.
   */
  private running = new Map<string, Map<string, string>>();
  /** Executions with a "Run now" still going; a second one is refused (#1553). */
  private manualRuns = new Set<string>();
  /**
   * Fires deferred by the 'queue' overlap strategy (issue #121), FIFO per
   * execution id. Drained one at a time as each run finishes; bounded by
   * MAX_QUEUE_DEPTH so a webhook/poll burst can't grow it without limit.
   */
  private queued = new Map<string, QueuedFire[]>();
  /** Hard cap on the per-execution overlap queue depth (issue #121). */
  private static readonly MAX_QUEUE_DEPTH = 50;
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
  /**
   * Exclusive executions waiting for the scheduler to drain to idle so they
   * can acquire the lock (issue #171). FIFO; bounded by MAX_QUEUE_DEPTH.
   */
  private exclusiveWaiting: QueuedFire[] = [];
  /**
   * Non-exclusive fires deferred because an exclusive execution holds/awaits
   * the lock with nonExclusiveBehavior 'queue' (issue #171). FIFO; bounded.
   */
  private blockedByExclusive: QueuedFire[] = [];
  /** Most recent trigger-level error (watcher/poll failures), for the UI. */
  private lastTriggerErrors = new Map<string, string>();
  /** Serializes reconcile/arm mutations so concurrent API calls can't interleave. */
  private reconcileChain: Promise<unknown> = Promise.resolve();
  /** Pause state as of the last reconcile (for synchronous status reads). */
  private pausedCache = false;
  private started = false;
  /** Process-local joins for durable projection reconciliation; disk is source of truth. */
  private personaProjectionCompletions = new Map<string, Promise<RunRecord>>();
  /** Joins duplicate live/startup drains of the same durable file batch. */
  private fileWatchIntentAdmissions = new Map<string, Promise<void>>();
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

  /** Idempotent process-startup entry point (called from backend/init.ts). */
  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    log.info('Starting scheduler');
    await this.reconcile();
    // Worker snapshots never resume Persona deliveries, file-watch intents or
    // terminal event fan-out. Only explicitly enrolled ordinary cron plans arm.
    if (isWorkerMode()) return;
    // Subscribers are armed by reconcile before recovery publication, so a
    // terminal event pending from the prior process cannot be dropped at boot.
    await this.drainTerminalPublications();
    await this.reconcileDurableFileWatchIntents(false);
    await this.reconcilePersonaSchedulerProjections(false);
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
        return this.serviceResource.runInAsyncScope(() => this.inWorkspace(() => this.doReconcile(committed)));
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
    if (!current || !current.enabled || current.personaRetired || current.personaArchived) return true;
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
    const file = await this.loadFile();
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
    const configurations = new Map(file.executions
      .filter(execution => !file.paused && execution.enabled
        && !execution.personaRetired && !execution.personaArchived
        && !isIncompletePersonaControlledExecution(execution)
        && (!isWorkerMode() || this.workerRecoveryStatuses.get(execution.id)?.eligible === true))
      .map(execution => [execution.id, runtimeConfiguration(execution)] as const));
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
      if (!execution.enabled || execution.personaRetired || execution.personaArchived) {
        continue;
      }
      if (isIncompletePersonaControlledExecution(execution)) {
        this.lastTriggerErrors.set(execution.id, INCOMPLETE_PERSONA_EXECUTION_ERROR);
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
      arming.push(this.armExecution(execution).then(() => {
        if (this.armed.has(execution.id)) {
          this.armedConfigurations.set(execution.id, configurations.get(execution.id)!);
        }
      }).catch(error => {
        this.armed.get(execution.id)?.dispose();
        this.armed.delete(execution.id);
        this.armedConfigurations.delete(execution.id);
        const message = error instanceof Error ? error.message : String(error);
        this.lastTriggerErrors.set(execution.id, message);
        log.error(`Failed to arm "${execution.name}" (${execution.id}):`, error);
      }));
    }
    // Install all cron timers before awaiting any cursor initialization.
    await Promise.all(arming);
    log.info(`Scheduler armed ${this.armed.size} execution(s)`);
  }

  private withScheduleState<T>(id: string, task: () => Promise<T>): Promise<T> {
    const pending = (this.scheduleStateChains.get(id) ?? Promise.resolve())
      .catch(() => undefined).then(task);
    this.scheduleStateChains.set(id, pending);
    void pending.finally(() => {
      if (this.scheduleStateChains.get(id) === pending) this.scheduleStateChains.delete(id);
    }).catch(() => undefined);
    return pending;
  }

  private initializeSchedule(execution: PlannedExecution, armedAt: number): Promise<void> {
    return this.withScheduleState(execution.id, () => this.initializeScheduleState(execution, armedAt));
  }

  private async assertCurrentSchedule(execution: PlannedExecution): Promise<void> {
    if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before effect');
  }

  private async isCurrentSchedule(execution: PlannedExecution): Promise<boolean> {
    const file = await this.loadFile();
    const current = file.executions.find(candidate => candidate.id === execution.id);
    const recovery = current ? await inspectWorkerRecovery(current, file.paused, this.workerLocalClaims) : undefined;
    return (!isWorkerMode() || recovery?.eligible === true)
      && !file.paused && !!current?.enabled && !current.personaRetired && !current.personaArchived
      && runtimeConfiguration(current) === runtimeConfiguration(execution);
  }

  private async initializeScheduleState(execution: PlannedExecution, armedAt: number): Promise<void> {
    const trigger = execution.trigger;
    if (trigger.type !== 'schedule') return;
    const state = await loadExecutionState(execution.id);
    if (!await this.isCurrentSchedule(execution)) return;
    const baseline = new Date(armedAt).toISOString();
    if (!state.lastScheduledFireAt) {
      await advanceLastScheduledFireAt(execution.id, baseline, () => this.assertCurrentSchedule(execution));
      return;
    }
    // Catch up only occurrences due before arming. A future tick during slow
    // storage initialization is owned by the already-installed live timer.
    const occurrence = trigger.catchUp
      ? catchUpOccurrence(trigger, state.lastScheduledFireAt, armedAt)
      : null;
    if (!occurrence) return;
    const payload: TriggerFirePayload = {
      kind: 'schedule-catchup',
      summary: 'Schedule (missed while FLUJO was closed — ran once at startup)',
      context: { scheduledOccurrence: occurrence.toISOString() },
      ...(execution.personaId
        ? { deliveryId: this.sourceDeliveryId(execution, 'schedule', occurrence.toISOString()) }
        : {}),
    };
    if (execution.personaId) {
      const admitted = await this.admitPersonaFire(execution, payload);
      await advanceLastScheduledFireAt(execution.id, baseline, () => this.assertCurrentSchedule(execution));
      void admitted.completion.catch(error =>
        log.error(`Catch-up continuation failed for ${execution.id}:`, error));
    } else {
      await advanceLastScheduledFireAt(execution.id, baseline, () => this.assertCurrentSchedule(execution));
      void this.fireOrdinarySchedule(execution, payload, occurrence.toISOString()).catch(error => {
        const reason = error instanceof Error ? error.message : String(error);
        this.lastTriggerErrors.set(execution.id, `Schedule catch-up failed: ${reason.slice(0, 1024)}`);
        log.error(`Catch-up fire failed for ${execution.id}:`, error);
      });
    }
  }

  private async armExecution(execution: PlannedExecution): Promise<void> {
    if (!await this.isCurrentSchedule(execution)) return;
    const trigger = execution.aiGate !== undefined ? withoutLegacyAiGate(execution.trigger) : execution.trigger;
    switch (trigger.type) {
      case 'schedule': {
        const armedAt = Date.now();
        // Arm synchronously before loading/priming the cursor. A tick during
        // that I/O waits for initialization rather than disappearing entirely.
        this.armed.set(execution.id, armSchedule(trigger, this.bindToWorkspace(async (occurrence) => {
          try {
            await initialized;
            const payload: TriggerFirePayload = {
              kind: 'schedule',
              summary: 'Schedule',
              context: { scheduledOccurrence: occurrence.toISOString() },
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
              if (execution.personaId) {
                const admitted = await this.admitPersonaFire(execution, payload);
                completion = admitted.completion;
              }
              await advanceLastScheduledFireAt(execution.id, occurrence.toISOString(), () => this.assertCurrentSchedule(execution));
              this.lastTriggerErrors.delete(execution.id);
              if (!execution.personaId) completion = this.fireOrdinarySchedule(execution, payload, occurrence.toISOString());
            });
            // Cursor/admission serialization does not serialize Flow lifetimes:
            // the authored overlap policy still handles later occurrences.
            await completion;
          } catch (error) {
            // Operators must see a failed callback even when storage failure
            // prevents writing the history/cursor for this occurrence.
            const reason = error instanceof Error ? error.message : String(error);
            this.lastTriggerErrors.set(execution.id,
              `Schedule occurrence ${occurrence.toISOString()} failed: ${reason.slice(0, 1024)}`);
            log.error(`Scheduled fire failed for ${execution.id}:`, error);
          }
        })));
        const initialized = this.initializeSchedule(execution, armedAt);
        await initialized;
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
            this.bindToWorkspace(async ({ events, observedAt }) => {
              this.lastTriggerErrors.delete(execution.id);
              const payload: TriggerFirePayload = {
                kind: 'file',
                summary:
                  events.length === 1
                    ? `File ${events[0].event === 'unlink' ? 'deleted' : events[0].event === 'add' ? 'added' : 'changed'}`
                    : `${events.length} file changes`,
                context: { watchedPath: trigger.path, events },
                ...(execution.personaId
                  ? {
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
                    }
                  : {}),
              };
              if (execution.personaId && payload.deliveryId) {
                const intent = await putDurableFileWatchIntent({
                  schemaVersion: 1,
                  id: `file-intent-${payload.deliveryId}`,
                  execution: execution as PlannedExecution & { personaId: string },
                  payload: payload as TriggerFirePayload & { kind: 'file'; deliveryId: string },
                  createdAt: observedAt,
                });
                // The watcher can now release its batch: the journal survives a
                // crash. Retirement happens only after mailbox admission.
                void this.admitDurableFileWatchIntent(intent).catch((error) => {
                  this.lastTriggerErrors.set(
                    execution.id,
                    error instanceof Error ? error.message : String(error),
                  );
                  log.warn(`File-watch intent ${intent.id} remains pending:`, error);
                });
                return;
              }
              // Preserve legacy direct-Flow fire-and-forget behavior.
              void this.fire(execution, payload);
            }),
            this.bindToWorkspace(message => this.lastTriggerErrors.set(execution.id, message))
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
            this.lastTriggerErrors.set(
              execution.id,
              `MCP server '${trigger.serverName}' is disabled — enable it on the MCP page or change the trigger`
            );
          }
        })
          .catch(error =>
            log.warn(`Arm-time disabled-server check failed for ${execution.id}:`, error)
          );
        this.armed.set(
          execution.id,
          armMcpPoll(trigger, {
            callTool: this.bindToWorkspace(async (serverName, toolName, args) =>
              this.withAutomaticStarterPrincipal(execution, async () => {
                // Lazy import: don't pull the MCP stack into scheduler tests.
                const { mcpService } = await import('@/backend/services/mcp');
                if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before polling');
                const response = await mcpService.callTool(serverName, toolName, args);
                return {
                  success: response.success === true,
                  data: response.data,
                  error: typeof response.error === 'string' ? response.error : undefined,
                };
              })),
            loadState: this.bindToWorkspace(() => loadExecutionState(execution.id)),
            saveState: this.bindToWorkspace(async patch => {
              await updateExecutionState(execution.id, current => ({ ...current, ...patch }),
                () => this.assertCurrentSchedule(execution));
            }),
            // Await the run and report its outcome so the poll can advance its
            // change baseline only after a successful run (commit-after-success,
            // issue #75). Keeping the trigger busy for the run's duration also
            // naturally prevents an overlapping poll of the same trigger.
            onFire: this.bindToWorkspace(async ({ summary, context, deliveryId }) => {
              this.lastTriggerErrors.delete(execution.id);
              await assertBundledFlujoWorkloadEffectCurrent();
              const record = await this.fire(execution, {
                kind: 'mcp-poll',
                summary,
                context,
                ...(execution.personaId ? { deliveryId } : {}),
              });
              return { status: record.status, conditionRejected: record.conditionRejected };
            }),
            onError: this.bindToWorkspace(message => this.lastTriggerErrors.set(execution.id, message)),
            onSuccess: this.bindToWorkspace(() => this.lastTriggerErrors.delete(execution.id)),
            evaluateAiGate: this.bindToWorkspace(async (result, gateConfig, state) =>
              this.withAutomaticStarterPrincipal(execution, async () => {
                // Lazy import: the gate pulls in the model/flow stack.
                const { evaluateAiGate } = await import('./triggers/llmGate');
                if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before AI gate');
                return evaluateAiGate(result, gateConfig, state);
              })),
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
              connect: this.bindToWorkspace(async () =>
                this.withAutomaticStarterPrincipal(execution, async () => {
                  const { mcpService } = await import('@/backend/services/mcp');
                  if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before connecting');
                  await healDeadConnection(mcpService, trigger.serverName);
                  return mcpService.connectClaudeChannel(trigger.serverName);
                })),
              pin: this.bindToWorkspace(async () => {
                const { mcpService } = await import('@/backend/services/mcp');
                mcpService.pinServer(trigger.serverName, pin);
              }),
              unpin: this.bindToWorkspace(async () => {
                const { mcpService } = await import('@/backend/services/mcp');
                mcpService.unpinServer(trigger.serverName, pin);
              }),
              listen: this.bindToWorkspace(listener => subscribeInboundEvents(trigger.serverName, listener)),
              deliver: this.bindToWorkspace(async (batch) => {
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
              onError: (message) => { this.lastTriggerErrors.set(execution.id, message); },
              onSuccess: () => { this.lastTriggerErrors.delete(execution.id); },
            })
          );
          break;
        }
        const eventPin = {
          pin: this.bindToWorkspace(async () => {
            const { mcpService } = await import('@/backend/services/mcp');
            mcpService.pinServer(trigger.serverName, pin);
          }),
          unpin: this.bindToWorkspace(async () => {
            const { mcpService } = await import('@/backend/services/mcp');
            mcpService.unpinServer(trigger.serverName, pin);
          }),
        };
        const eventCursor = {
          loadCursor: this.bindToWorkspace(async () => {
            const { resumeCursor } = await import('./mcpEventDelivery');
            return resumeCursor(await loadExecutionState(execution.id), trigger);
          }),
          saveCursor: this.bindToWorkspace(async (cursor: string) => {
            const { withEventCursor } = await import('./mcpEventDelivery');
            await updateExecutionState(execution.id, current => withEventCursor(current, trigger, cursor),
              () => this.assertCurrentSchedule(execution));
          }),
        };
        const deliverOccurrences = (delivery: 'push' | 'poll') => this.bindToWorkspace(async (batch: McpEventOccurrence[]) => {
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
              open: this.bindToWorkspace(async (cursor: string | null, handlers: McpEventStreamHandlers) =>
                this.withAutomaticStarterPrincipal(execution, async () => {
                  const { mcpService } = await import('@/backend/services/mcp');
                  if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before opening the event stream');
                  return withLiveConnection(mcpService, trigger.serverName, () => mcpService.openServerEventStream(trigger.serverName, {
                    name: trigger.eventName,
                    arguments: trigger.arguments,
                    cursor,
                  }, handlers));
                })),
              ...eventCursor,
              deliver: deliverOccurrences('push'),
              ...eventPin,
              onError: (message) => { this.lastTriggerErrors.set(execution.id, message); },
              onSuccess: () => { this.lastTriggerErrors.delete(execution.id); },
            })
          );
          break;
        }
        if (delivery === 'poll') {
          this.armed.set(
            execution.id,
            armMcpEventPoll({
              poll: this.bindToWorkspace(async (cursor: string | null) =>
                this.withAutomaticStarterPrincipal(execution, async () => {
                  const { mcpService } = await import('@/backend/services/mcp');
                  if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before polling');
                  return withLiveConnection(mcpService, trigger.serverName, () => mcpService.pollServerEvent(trigger.serverName, {
                    name: trigger.eventName,
                    arguments: trigger.arguments,
                    cursor,
                    maxEvents: MCP_EVENT_POLL_BATCH,
                  }));
                })),
              ...eventCursor,
              deliver: deliverOccurrences('poll'),
              ...eventPin,
              onError: (message) => { this.lastTriggerErrors.set(execution.id, message); },
              onSuccess: () => { this.lastTriggerErrors.delete(execution.id); },
            })
          );
          break;
        }
        this.armed.set(
          execution.id,
          armMcpEvent({
            subscribe: this.bindToWorkspace(async (ttlMs: number) =>
              this.withAutomaticStarterPrincipal(execution, async () => {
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
              })),
            unsubscribe: this.bindToWorkspace(async () => {
              const { mcpService } = await import('@/backend/services/mcp');
              await mcpService.unsubscribeServerEvent(trigger.serverName, {
                name: trigger.eventName,
                arguments: trigger.arguments,
                url: mcpEventDeliveryUrl(execution.id, trigger, getCurrentWorkspace()),
              });
            }),
            ...eventPin,
            onError: (message) => { this.lastTriggerErrors.set(execution.id, message); },
            onSuccess: () => { this.lastTriggerErrors.delete(execution.id); },
          })
        );
        break;
      }
      case 'url-watch': {
        this.armed.set(
          execution.id,
          armUrlWatch(trigger, {
            assertCurrent: this.bindToWorkspace(async () => {
              if (!await this.isCurrentSchedule(execution)) throw new Error('Schedule changed before URL effect');
            }),
            loadState: this.bindToWorkspace(() => loadExecutionState(execution.id)),
            saveState: this.bindToWorkspace(async patch => {
              await updateExecutionState(execution.id, current => ({ ...current, ...patch }),
                () => this.assertCurrentSchedule(execution));
            }),
            // Await + report outcome so the baseline hash advances only after a
            // successful run (commit-after-success, issue #75).
            onFire: this.bindToWorkspace(async ({ summary, context, deliveryId }) => {
              this.lastTriggerErrors.delete(execution.id);
              await assertBundledFlujoWorkloadEffectCurrent();
              const record = await this.fire(execution, {
                kind: 'url-watch',
                summary,
                context,
                ...(execution.personaId ? { deliveryId } : {}),
              });
              return { status: record.status, conditionRejected: record.conditionRejected };
            }),
            onError: this.bindToWorkspace(message => this.lastTriggerErrors.set(execution.id, message)),
            onSuccess: this.bindToWorkspace(() => this.lastTriggerErrors.delete(execution.id)),
          })
        );
        break;
      }
      case 'flow-event': {
        this.armed.set(
          execution.id,
          armFlowEvent(trigger, {
            onFire: this.bindToWorkspace(({
              summary,
              context,
              chainDepth,
              sourceConversationId,
              deliveryId,
            }) => {
              this.lastTriggerErrors.delete(execution.id);
              const firePayload: TriggerFirePayload = {
                kind: 'flow-event',
                summary,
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
            onSkip: this.bindToWorkspace(reason => {
              const at = new Date().toISOString();
              const runId = uuidv4();
              this.recordSchedulerSkip(execution, runId, reason);
              void appendRunRecord(execution.id, {
                runId,
                conversationId: '',
                firedAt: at,
                finishedAt: at,
                status: 'skipped',
                triggerSummary: 'Flow event',
                error: reason,
              }).catch(error =>
                log.warn(`Failed to record flow-event skip for ${execution.id}:`, error)
              );
            }),
            onError: this.bindToWorkspace(message => this.lastTriggerErrors.set(execution.id, message)),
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
    return {
      version: 1,
      paused: file.paused === true,
      executions: Array.isArray(file.executions)
        ? file.executions.map(execution => ({
            ...execution,
            ...normalizeStartRestrictions(execution),
          }))
        : [],
    };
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

  async setPaused(paused: boolean): Promise<void> {
    await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      await lock.assertOwned();
      await this.saveFile({ ...file, paused });
    });
    await this.reconcile();
    // Pausing must stop deferred fires too, not just disarm triggers (issue
    // #122): a queued fire would otherwise run a flow while globally paused.
    // Cancel every queued fire (storage still exists, so audit the skip).
    if (paused) {
      for (const id of [...this.queued.keys()]) {
        await this.cancelQueued(id, 'scheduler paused', true);
      }
      // Exclusive waiters and exclusive-blocked fires must not run while paused
      // either (issue #171); cancel them so their awaiters never hang.
      await this.cancelAllExclusiveWaiting('scheduler paused', true);
    }
  }

  async list(): Promise<PlannedExecutionListEntry[]> {
    const file = await this.loadFile();
    return Promise.all(
      file.executions.map(async execution => {
        const recovery = await this.refreshWorkerRecoveryStatus(execution, file.paused);
        if (recovery) this.workerRecoveryStatuses.set(execution.id, recovery);
        return { execution, status: this.getStatus(execution), lastRun: await loadLastRunRecord(execution.id) };
      })
    );
  }

  /**
   * A note from an event source (skipped events, an ended subscription) shown on
   * the automation card. It clears itself on the trigger's next successful check.
   */
  reportTriggerNotice(id: string, message: string): void {
    this.lastTriggerErrors.set(id, message);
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

  private async fireOrdinarySchedule(execution: PlannedExecution, payload: TriggerFirePayload,
    occurrenceAt: string): Promise<RunRecord> {
    if (!isWorkerMode()) return this.fire(execution, payload);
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
        triggerSummary: payload.summary, error: `Worker schedule suppressed: ${admitted}` };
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
        for (const id of affectedExecutionIds) {
          await this.cancelQueued(id, 'Persona retired', false);
          await this.cancelExclusiveWaiting(id, 'Persona retired', false);
          this.lastTriggerErrors.delete(id);
        }
      }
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
  ): Promise<{ execution?: PlannedExecution; error?: string; conflict?: boolean }> {
    const restrictionError = this.validateRestrictionFields(input);
    if (restrictionError) return { error: restrictionError };
    const normalizedInput = {
      ...input,
      ...normalizeStartRestrictions(input),
      trigger: this.normalizeTrigger(input.trigger),
    };
    const error = this.validateInput(normalizedInput);
    if (error) {
      return { error };
    }
    const personaTargetError = await this.validatePersonaTarget(normalizedInput);
    if (personaTargetError) return { error: personaTargetError };
    // newRecordId also refuses `.` and `..`, so an id can never walk out of the
    // per-run storage folder (planned-execution-state/<id>.json).
    const newId = newRecordId(input.id);
    if (!newId.ok) return { error: newId.error };
    const now = new Date().toISOString();
    const execution = omitUndefinedPersonaTargetFields({
      ...normalizedInput,
      // Treat a blank folder as "unfiled" and keep folder names tidy at the
      // persistence boundary, regardless of whether the caller is the UI/API.
      folder: input.folder?.trim() || undefined,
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
  ): Promise<{ execution?: PlannedExecution; error?: string }> {
    const mutation = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const index = file.executions.findIndex(e => e.id === id);
      if (index < 0) {
        return { error: `No planned execution with id "${id}"` };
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
        return { error: 'A retired Persona planned execution is read-only' };
      }
      const merged = omitUndefinedPersonaTargetFields({
        ...current,
        ...patch,
        // An explicit blank folder clears the assignment. When folder is absent
        // from the patch, retain the current assignment.
        ...(Object.prototype.hasOwnProperty.call(patch, 'folder')
          ? { folder: typeof rawFolder === 'string' ? rawFolder.trim() || undefined : undefined }
          : {}),
        ...(patch.trigger ? { trigger: this.normalizeTrigger(patch.trigger) } : {}),
        id,
        generationId: this.executionGenerationId(current),
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
        ...normalizeStartRestrictions({ ...current, ...patch }),
      });
      const error = this.validateInput(merged);
      if (error) return { error };
      const personaTargetError = await this.validatePersonaTarget(merged);
      if (personaTargetError) return { error: personaTargetError };
      const executions = [...file.executions];
      executions[index] = merged;
      await lock.assertOwned();
      await this.saveFile({ ...file, executions });
      return { execution: merged };
    });
    if (!mutation.execution) return mutation;
    const merged = mutation.execution;
    // Folder changes are organizational metadata only. Avoid re-arming every
    // trigger or cancelling queued work just because a card was moved.
    const runtimeConfigChanged = Object.keys(patch).some(key => key !== 'folder');
    if (!runtimeConfigChanged) {
      return { execution: merged };
    }
    await this.reconcileCommitted(merged);
    // A queued fire captured the PRE-update snapshot (stale flowId/prompt/
    // overlapStrategy) at enqueue time (issue #122). Cancel those stale fires
    // rather than silently running the old config; storage still exists so the
    // skip is audited. Fresh fires re-enqueue against the updated config.
    await this.cancelQueued(id, 'execution updated', true);
    // Same staleness reasoning for the exclusive-mode global queues (issue #171).
    await this.cancelExclusiveWaiting(id, 'execution updated', true);
    return { execution: merged };
  }

  async delete(id: string): Promise<{ success: boolean; error?: string }> {
    const deleted = await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async (lock) => {
      const file = await this.loadFile();
      const current = file.executions.find(e => e.id === id);
      if (!current) return false;
      await lock.assertOwned();
      await this.saveFile({
        ...file,
        executions: file.executions.filter(e => e.id !== id),
      });
      // Fence scheduler projections while the config mutation remains
      // serialized. A same-id create cannot clear the execution fence between
      // removal and tombstone persistence.
      await removePersonaSchedulerProjectionsForExecution(
        id,
        this.executionGenerationId(current),
      );
      await removeDurableFileWatchIntentsForExecution(
        id,
        this.executionGenerationId(current),
      );
      return true;
    });
    if (!deleted) {
      return { success: false, error: `No planned execution with id "${id}"` };
    }
    await this.reconcile();
    this.lastTriggerErrors.delete(id);
    // Cancel deferred fires BEFORE erasing history (issue #122). appendAudit is
    // false so appendRunRecord can't recreate planned-execution-runs/<id>.json
    // — the reported resurrection bug.
    await this.cancelQueued(id, 'execution deleted', false);
    // Drop any exclusive-mode waiters for this id before erasing history so a
    // drain can't resurrect storage (issue #171, mirrors cancelQueued).
    await this.cancelExclusiveWaiting(id, 'execution deleted', false);
    await deleteRunHistory(id);
    await deleteExecutionState(id);
    return { success: true };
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
    if (trigger?.type === 'mcp-poll' && !trigger.cron) {
      return { ...trigger, cron: intervalMsToCron(trigger.intervalMs) };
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
    if (input.folder !== undefined && typeof input.folder !== 'string') {
      return 'Folder must be text';
    }
    if (input.folder && input.folder.trim().length > 120) {
      return 'Folder must be 120 characters or fewer';
    }
    if (!input.flowId) {
      return 'A flow is required';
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
    if (typeof input.prompt !== 'string') {
      return 'A prompt is required (may be empty)';
    }
    if (
      input.overlapStrategy !== undefined &&
      !['skip', 'queue', 'parallel', 'error'].includes(input.overlapStrategy)
    ) {
      return 'Overlap strategy must be one of: skip, queue, parallel, error';
    }
    if (input.exclusive !== undefined && typeof input.exclusive !== 'boolean') {
      return 'Exclusive must be true or false';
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
      normalizeStartRestrictions(input).startRestriction === 'singleton'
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
    const trigger = input.trigger;
    if (!trigger || typeof trigger !== 'object') {
      return 'A trigger is required';
    }
    switch (trigger.type) {
      case 'schedule': {
        const result = validateSchedule(trigger.cron, trigger.timezone);
        return result.valid ? null : `Invalid schedule: ${result.error}`;
      }
      case 'webhook':
        return null;
      case 'file-watch':
        if (!trigger.path?.trim()) {
          return 'A folder or file path to watch is required';
        }
        if (!Array.isArray(trigger.events) || trigger.events.length === 0) {
          return 'At least one file event is required';
        }
        return null;
      case 'mcp-poll': {
        if (!trigger.serverName || !trigger.toolName) {
          return 'A server and tool are required';
        }
        if (trigger.cron) {
          const result = validateSchedule(trigger.cron, trigger.timezone);
          if (!result.valid) {
            return `Invalid schedule: ${result.error}`;
          }
        }
        if (trigger.evaluate?.mode === 'new-items' && !trigger.evaluate.idField?.trim()) {
          return 'An id field is required to detect new items';
        }
        if (
          (trigger.evaluate?.mode === 'llm-gate' || trigger.evaluate?.mode === 'flow-gate') &&
          !trigger.evaluate.condition?.trim()
        ) {
          return 'A condition is required for the AI to check';
        }
        if (trigger.evaluate?.mode === 'llm-gate' && !trigger.evaluate.modelId) {
          return 'A model is required to check the condition';
        }
        if (trigger.evaluate?.mode === 'flow-gate' && !trigger.evaluate.flowId) {
          return 'A flow is required to check the condition';
        }
        return null;
      }
      case 'mcp-event':
        if (trigger.source !== undefined && trigger.source !== 'events' && trigger.source !== 'claude-channel') {
          return 'Unknown event source';
        }
        if (!trigger.serverName) return 'A server is required';
        if (mcpEventSource(trigger) === 'events' && !trigger.eventName) {
          return 'A server and event are required';
        }
        if (trigger.delivery !== undefined && !MCP_EVENT_DELIVERY_MODES.includes(trigger.delivery)) {
          return 'Events arrive by push, poll or webhook';
        }
        if (trigger.steerConversationId !== undefined
          && (typeof trigger.steerConversationId !== 'string'
            || !FILE_RECORD_ID_RULE.pattern.test(trigger.steerConversationId))) {
          return 'The conversation to steer must be a conversation id';
        }
        return null;
      case 'url-watch': {
        try {
          const parsed = new URL(trigger.url ?? '');
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return 'The URL must start with http:// or https://';
          }
        } catch {
          return 'A valid URL is required';
        }
        const result = validateSchedule(trigger.cron, trigger.timezone);
        return result.valid ? null : `Invalid schedule: ${result.error}`;
      }
      case 'flow-event': {
        const src = trigger.source;
        const set = [src?.executionId, src?.flowId, src?.flowName, src?.topic].filter(
          v => typeof v === 'string' && v.trim().length > 0
        );
        if (set.length !== 1) {
          return 'Choose exactly one source: a flow, a planned execution, or a signal topic';
        }
        // A topic source (issue #117) reacts to `signal` node emissions, which
        // have no completed/error status, so `on` is not required for it. A
        // flow/execution source still requires at least one terminal outcome.
        const isTopicSource = typeof src?.topic === 'string' && src.topic.trim().length > 0;
        if (!isTopicSource) {
          if (!Array.isArray(trigger.on) || trigger.on.length === 0) {
            return 'Select at least one outcome to react to (completed or error)';
          }
          if (trigger.on.some(s => s !== 'completed' && s !== 'error')) {
            return 'Outcomes must be "completed" or "error"';
          }
        }
        if (trigger.outputMatch?.regex) {
          try {
            new RegExp(trigger.outputMatch.regex);
          } catch (error) {
            return `Invalid output-match regex: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        if (
          trigger.maxChainDepth !== undefined &&
          (!Number.isInteger(trigger.maxChainDepth) || trigger.maxChainDepth < 1)
        ) {
          return 'Max chain depth must be a positive whole number';
        }
        if (
          trigger.minIntervalMs !== undefined &&
          (!Number.isFinite(trigger.minIntervalMs) || trigger.minIntervalMs < 0)
        ) {
          return 'Minimum interval must be zero or more milliseconds';
        }
        return null;
      }
      default:
        return 'Unknown trigger type';
    }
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
      if (
        persona.provisioningState !== 'ready'
        || await getPersonaDeletionTombstone(input.personaId)
      ) {
        return `Persona "${input.personaId}" is not ready to accept work`;
      }
      if (persona.lifecycleState === 'disabled') {
        return `Persona "${input.personaId}" is not accepting work`;
      }
      const slotKey = input.behaviorSlotKey ?? 'primary';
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

  /** True while at least one run for this execution is in flight. */
  isRunning(id: string): boolean {
    const runs = this.running.get(id);
    return runs !== undefined && runs.size > 0;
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
  private earliestRunningSince(id: string): string | undefined {
    const runs = this.running.get(id);
    if (!runs || runs.size === 0) {
      return undefined;
    }
    let earliest: string | undefined;
    for (const startedAt of runs.values()) {
      // ISO-8601 timestamps sort lexicographically, so a string compare is fine.
      if (earliest === undefined || startedAt < earliest) {
        earliest = startedAt;
      }
    }
    return earliest;
  }

  /**
   * Build a `skipped` RunRecord for a queued fire that was cancelled or
   * re-validated away (issue #122). Kept as a helper so delete/pause/update and
   * the drainQueue re-check produce identical, auditable outcomes.
   */
  private skippedRecord(fire: QueuedFire, reason: string): RunRecord {
    const at = new Date().toISOString();
    this.recordSchedulerSkip(fire.execution, fire.runId, reason);
    return {
      runId: fire.runId,
      conversationId: '',
      firedAt: at,
      finishedAt: at,
      status: 'skipped',
      triggerSummary: fire.payload.summary,
      error: reason,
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

  /**
   * Cancel every fire queued for an execution id and settle its awaiter so
   * poll/url-watch `onFire` callers never hang (issue #122). Each pending
   * QueuedFire resolves with a `skipped` RunRecord carrying `reason`.
   *
   * @param appendAudit when true, also persist the skipped record to run
   *   history (pause/update — storage still exists). MUST be false for a hard
   *   delete: appendRunRecord is a read-modify-write that would recreate the
   *   just-erased `planned-execution-runs/<id>.json` — the reported
   *   resurrection bug.
   */
  private async cancelQueued(id: string, reason: string, appendAudit: boolean): Promise<void> {
    const queue = this.queued.get(id);
    if (!queue || queue.length === 0) {
      return;
    }
    this.queued.delete(id);
    for (const fire of queue) {
      const record = this.skippedRecord(fire, reason);
      if (appendAudit) {
        try {
          await this.persistFireRecord(fire.execution, fire.payload, record);
        } catch (error) {
          log.warn(`Failed to record cancelled queued fire for ${id}:`, error);
        }
      }
      fire.resolve(record);
    }
    log.info(`Cancelled ${queue.length} queued fire(s) for ${id}: ${reason}`);
  }

  /**
   * Start the next queued fire ('queue' overlap strategy) once nothing is
   * running for this id. Called from fire()'s finally so the queue drains FIFO,
   * one run at a time. The dequeued run reuses fire() (so it re-checks the
   * encryption guard etc.) and resolves the caller's promise with its outcome.
   *
   * Defense-in-depth (issue #122): drainQueue runs off fire()'s finally and is
   * not awaited by the lifecycle methods, so a delete/pause/update can land
   * mid-drain. Before re-entering fire() we reload the execution and re-check
   * existence/enabled/pause; a since-deleted, disabled, or paused execution
   * resolves the queued fire `skipped` and does NOT run the flow (nor recreate
   * storage for a deleted id). The reload also means a surviving fire runs the
   * FRESH config, which resolves the update()-staleness sub-bug.
   */
  private drainQueue(id: string): void {
    const queue = this.queued.get(id);
    if (!queue || queue.length === 0) {
      return;
    }
    if (this.isRunning(id)) {
      // A run is still in flight (e.g. a parallel run) — drain when it ends.
      return;
    }
    const next = queue.shift();
    if (queue.length === 0) {
      this.queued.delete(id);
    }
    if (!next) {
      return;
    }
    void (async () => {
      const current = await this.get(id);
      if (!current || !current.enabled || this.pausedCache) {
        const reason = !current
          ? 'execution deleted'
          : !current.enabled
            ? 'execution disabled'
            : 'scheduler paused';
        // Do NOT appendRunRecord here: a deleted id would be resurrected, and a
        // disabled/paused execution's cancellation is recorded by the lifecycle
        // method that caused it. Just settle the awaiter and stop draining.
        next.resolve(this.skippedRecord(next, reason));
        return;
      }
      // Re-fire with the freshly reloaded config (keeps the original runId).
      const record = await this.fire(current, next.payload, next.runId);
      next.resolve(record);
    })().catch(error => log.error(`Queued fire failed for ${id}:`, error));
  }

  // --- exclusive mode (issue #171) -----------------------------------------

  /** True when NO run is in flight across ANY execution (scheduler-global idle). */
  private isSchedulerIdle(): boolean {
    for (const runs of this.running.values()) {
      if (runs.size > 0) {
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
      normalizeStartRestrictions(execution).startRestriction === 'exclusive'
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
    if (
      this.exclusiveHolder === null &&
      this.exclusiveWaiting.length > 0 &&
      this.isSchedulerIdle()
    ) {
      this.acquireNextExclusive();
      return;
    }
    if (!this.isExclusiveActive()) {
      this.drainBlockedByExclusive();
    }
  }

  /**
   * Pop the next waiting exclusive fire and run it, provided the scheduler is
   * idle and the lock is free. Claims the lock SYNCHRONOUSLY (before any await)
   * so no non-exclusive fire can slip through the async config re-check. The
   * re-fire reloads the fresh config (like drainQueue) and re-validates that the
   * execution still exists, is enabled, unpaused and still exclusive.
   */
  private acquireNextExclusive(): void {
    if (this.exclusiveHolder !== null || !this.isSchedulerIdle()) {
      return;
    }
    const next = this.exclusiveWaiting.shift();
    if (!next) {
      return;
    }
    const id = next.execution.id;
    // Provisionally claim the lock synchronously.
    this.exclusiveHolder = id;
    this.exclusiveHolderBehavior = next.execution.nonExclusiveBehavior ?? 'queue';
    this.exclusiveHolderPersistent = normalizeStartRestrictions(next.execution).superExclusive;
    void (async () => {
      const current = await this.get(id);
      if (
        !current
        || !current.enabled
        || this.pausedCache
        || normalizeStartRestrictions(current).startRestriction !== 'exclusive'
      ) {
        const reason = !current
          ? 'execution deleted'
          : !current.enabled
            ? 'execution disabled'
            : this.pausedCache
              ? 'scheduler paused'
              : 'no longer exclusive';
        if (this.exclusiveHolder === id) {
          this.exclusiveHolder = null;
          this.exclusiveHolderPersistent = false;
        }
        next.resolve(this.skippedRecord(next, reason));
        // Try the next waiter, or release the blocked non-exclusive backlog.
        this.drainExclusive();
        return;
      }
      // Hold against the freshest config.
      this.exclusiveHolderBehavior = current.nonExclusiveBehavior ?? 'queue';
      this.exclusiveHolderPersistent = normalizeStartRestrictions(current).superExclusive;
      const record = await this.fire(current, next.payload, next.runId);
      next.resolve(record);
    })().catch(error => {
      if (this.exclusiveHolder === id) {
        this.exclusiveHolder = null;
        this.exclusiveHolderPersistent = false;
      }
      log.error(`Exclusive acquire failed for ${id}:`, error);
      next.resolve(this.skippedRecord(next, 'exclusive acquire failed'));
      this.drainExclusive();
    });
  }

  /**
   * Release every non-exclusive fire deferred while an exclusive held the lock
   * (issue #171). Re-fires each against its fresh config, re-checking
   * existence/enabled/pause so a since-removed execution resolves `skipped`.
   */
  private drainBlockedByExclusive(): void {
    if (this.blockedByExclusive.length === 0) {
      return;
    }
    const pending = this.blockedByExclusive;
    this.blockedByExclusive = [];
    for (const fire of pending) {
      void (async () => {
        const current = await this.get(fire.execution.id);
        if (!current || !current.enabled || this.pausedCache) {
          const reason = !current
            ? 'execution deleted'
            : !current.enabled
              ? 'execution disabled'
              : 'scheduler paused';
          fire.resolve(this.skippedRecord(fire, reason));
          return;
        }
        const record = await this.fire(current, fire.payload, fire.runId);
        fire.resolve(record);
      })().catch(error =>
        log.error(`Deferred non-exclusive fire failed for ${fire.execution.id}:`, error)
      );
    }
  }

  /**
   * Cancel exclusive-mode waiting/blocked fires for ONE id (issue #171),
   * settling each awaiter with a `skipped` record so poll/url-watch onFire never
   * hang — the same contract as cancelQueued for the overlap queue.
   */
  private async cancelExclusiveWaiting(
    id: string,
    reason: string,
    appendAudit: boolean
  ): Promise<void> {
    const matches: QueuedFire[] = [];
    this.exclusiveWaiting = this.exclusiveWaiting.filter(f => {
      if (f.execution.id === id) {
        matches.push(f);
        return false;
      }
      return true;
    });
    this.blockedByExclusive = this.blockedByExclusive.filter(f => {
      if (f.execution.id === id) {
        matches.push(f);
        return false;
      }
      return true;
    });
    if (matches.length === 0) {
      return;
    }
    for (const fire of matches) {
      const record = this.skippedRecord(fire, reason);
      if (appendAudit) {
        try {
          await this.persistFireRecord(fire.execution, fire.payload, record);
        } catch (error) {
          log.warn(`Failed to record cancelled exclusive fire for ${id}:`, error);
        }
      }
      fire.resolve(record);
    }
    log.info(`Cancelled ${matches.length} exclusive-related fire(s) for ${id}: ${reason}`);
  }

  /**
   * Cancel ALL exclusive-mode waiting/blocked fires regardless of id (issue
   * #171) — used by the global pause switch. Never recreates deleted storage:
   * appendAudit is true here because pause leaves every execution's storage in
   * place.
   */
  private async cancelAllExclusiveWaiting(reason: string, appendAudit: boolean): Promise<void> {
    const all = [...this.exclusiveWaiting, ...this.blockedByExclusive];
    this.exclusiveWaiting = [];
    this.blockedByExclusive = [];
    if (all.length === 0) {
      return;
    }
    for (const fire of all) {
      const record = this.skippedRecord(fire, reason);
      if (appendAudit) {
        try {
          await this.persistFireRecord(fire.execution, fire.payload, record);
        } catch (error) {
          log.warn(`Failed to record cancelled exclusive fire for ${fire.execution.id}:`, error);
        }
      }
      fire.resolve(record);
    }
    log.info(`Cancelled ${all.length} exclusive-related fire(s): ${reason}`);
  }

  // --- status --------------------------------------------------------------

  /** Observation only: no storage, reconcile, admission, approval or timer mutation. */
  inspectOperations(executions: readonly PlannedExecution[]) {
    return {
      workspace: this.workspace,
      started: this.started,
      pausedAtLastReconcile: this.pausedCache,
      armedTriggers: this.armed.size,
      runningRuns: Array.from(this.running.values()).reduce((sum, runs) => sum + runs.size, 0),
      overlapQueued: Array.from(this.queued.values()).reduce((sum, queue) => sum + queue.length, 0),
      maxOverlapDepth: Array.from(this.queued.values()).reduce((depth, queue) => Math.max(depth, queue.length), 0),
      exclusiveWaiting: this.exclusiveWaiting.length,
      blockedByExclusive: this.blockedByExclusive.length,
      queueCap: SchedulerService.MAX_QUEUE_DEPTH,
      ownedWorkerRunIds: new Set(this.workerLocalClaims),
      statuses: executions.map(execution => ({ id: execution.id, status: this.getStatus(execution) })),
    };
  }

  getStatus(execution: PlannedExecution): PlannedExecutionStatus {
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
          && execution.trigger.type === 'webhook'
          && this.started
          && !this.pausedCache)
      );
    const runningSince = this.earliestRunningSince(execution.id);
    // When NOT armed, tell the UI *why* so it can render a truthful hint
    // instead of a bare "Not armed" (issue #118). A disabled execution is
    // never armed regardless of the global switch, so check it first; then
    // the global pause. Anything else (idle/erroring) stays undefined.
    const notArmedReason: PlannedExecutionStatus['notArmedReason'] = armed
      ? undefined
      : !execution.enabled
        ? 'disabled'
        : this.pausedCache
          ? 'paused'
          : undefined;
    // Exclusive-mode live state (issue #171): surface who holds the global lock
    // and whether this (non-exclusive) execution is currently gated by it, so
    // the UI can show an "Exclusive" badge and a "blocked by exclusive" hint.
    const exclusiveHolderId = this.exclusiveHolder ?? undefined;
    const blockedByExclusive = execution.id !== this.exclusiveHolder
      && normalizeStartRestrictions(execution).startRestriction !== 'exclusive'
      && this.isExclusiveActive();
    return {
      armed,
      ...(workerRecovery ? { workerRecovery: { ...workerRecovery, state: armed ? 'armed' as const : workerRecovery.state } } : {}),
      notArmedReason,
      nextRun: trigger?.nextRun ? trigger.nextRun() : undefined,
      lastTriggerError: this.lastTriggerErrors.get(execution.id),
      running: runningSince !== undefined,
      runningSince,
      manualRunning: this.manualRuns.has(execution.id),
      exclusiveHolderId,
      blockedByExclusive,
    };
  }

  // --- firing --------------------------------------------------------------

  /**
   * Manual "Run now" — works even when disabled or globally paused. It also
   * bypasses the overlap policy (issue #121): a manual run is an explicit user
   * action, so it always starts immediately rather than being skipped, queued,
   * or rejected by an in-flight scheduled run. It is still tracked in `running`.
   * Only one "Run now" of the same execution runs at a time: a second one
   * while the first is going is refused with `busy` (#1553).
   */
  async runNow(id: string): Promise<{ record?: RunRecord; error?: string; busy?: true }> {
    const execution = await this.get(id);
    if (!execution) {
      return { error: `No planned execution with id "${id}"` };
    }
    if (execution.personaRetired || execution.personaArchived) {
      return { error: 'A retired Persona planned execution cannot be run' };
    }
    if (this.manualRuns.has(id)) {
      return { error: 'This automation is already running from "Run now". Wait for it to finish.', busy: true };
    }
    this.manualRuns.add(id);
    try {
      const runId = uuidv4();
      await assertBundledFlujoWorkloadEffectCurrent();
      const record = await this.fire(execution, {
        kind: 'manual',
        summary: 'Manual run',
        ...(execution.personaId ? { deliveryId: `manual-${runId}` } : {}),
      }, runId, true);
      return { record };
    } finally {
      this.manualRuns.delete(id);
    }
  }

  /** Terminalize a yielded Persona run through the same durable event outbox. */
  async completeApprovedPersonaRun(
    input: ApprovedPersonaTerminalInput,
  ): Promise<RunRecord | null> {
    return this.inWorkspace(async () => {
      const currentExecution = await this.get(input.executionId);
      const records = await loadRunRecords(input.executionId);
      let existing = records.find((candidate) => candidate.runId === input.runId);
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
      const event = await this.buildFlowRunEvent(execution, record, payload);
      const receipt: StableTerminalPublicationReceipt = {
        id: event.deliveryId!,
        executionId: execution.id,
        runId: record.runId,
        event,
        record,
        createdAt: record.finishedAt ?? new Date().toISOString(),
      };
      const projectionId = this.personaProjectionId(execution, record.runId);
      const result = await withPersonaSchedulerProjectionGuard(
        execution.id,
        execution.generationId,
        projectionId,
        () => upsertStableRunRecord(execution.id, record, receipt),
      );
      if (!result) return null;
      await this.drainTerminalPublications();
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
    const deliveryId = this.stablePersonaDeliveryId(execution, payload);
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
   * Run the bound flow for a trigger fire. Never throws — every outcome
   * (including overlap skips and crashes) becomes a RunRecord.
   */
  /**
   * Public fire entry point. Triggers call this from timers/watchers/pollers,
   * i.e. with no ambient workspace context, so it re-establishes the workspace
   * this scheduler was created for before any storage access happens (#406).
   */
  fire(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId?: string,
    bypassOverlap = false
  ): Promise<RunRecord> {
    const effectiveRunId = this.effectiveRunId(execution, payload, runId);
    if (!this.arrivals.has(effectiveRunId)) this.arrivals.set(effectiveRunId, ++this.lastArrival);
    return this.inWorkspace(() =>
      this.fireInternal(execution, payload, effectiveRunId, bypassOverlap)
    ).finally(() => {
      this.conditionChecks.delete(effectiveRunId);
      this.arrivals.delete(effectiveRunId);
    });
  }

  /** Place in line of every fire still under way; a queued fire keeps its place when it is fired again. */
  private readonly arrivals = new Map<string, number>();
  private lastArrival = 0;

  /** Fires wait in the order they arrived, however long the checks before the queue took for each. */
  private waitInLine(queue: QueuedFire[], fire: QueuedFire): void {
    const place = ({ runId }: QueuedFire) => this.arrivals.get(runId) ?? Infinity;
    const next = queue.findIndex(waiting => place(waiting) > place(fire));
    queue.splice(next === -1 ? queue.length : next, 0, fire);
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
        const prior = (await loadRunRecords(execution.id)).find(record => record.runId === runId);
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
        if (count >= cap) throw new Error(`Daily AI-check budget reached (${cap}/day) — checks resume tomorrow`);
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
    const effectiveRunId = this.effectiveRunId(execution, payload, runId);
    let resolveAdmission!: PersonaAdmissionObserver['resolve'];
    let rejectAdmission!: (error: unknown) => void;
    const admission = new Promise<{ runId: string; dispatchId?: string; record?: RunRecord }>((resolve, reject) => {
      resolveAdmission = resolve;
      rejectAdmission = reject;
    });
    const completion = this.inWorkspace(() => this.fireInternal(
      execution,
      payload,
      effectiveRunId,
      false,
      { resolve: resolveAdmission, reject: rejectAdmission },
    )).finally(() => this.conditionChecks.delete(effectiveRunId));
    void completion.catch(rejectAdmission);
    const admitted = await admission;
    return { ...admitted, completion };
  }

  private admitDurableFileWatchIntent(intent: DurableFileWatchIntent): Promise<void> {
    const existing = this.fileWatchIntentAdmissions.get(intent.id);
    if (existing) return existing;
    const admission = this.inWorkspace(async () => {
      const current = await this.get(intent.execution.id);
      if (
        !current
        || this.executionGenerationId(current)
          !== this.executionGenerationId(intent.execution)
      ) {
        // This is a pre-admission source receipt. Unlike an admitted scheduler
        // projection, an explicitly deleted/recreated generation does not own
        // the old filesystem event.
        await removeDurableFileWatchIntent(intent.id);
        return;
      }
      const admitted = await this.admitPersonaFire(intent.execution, intent.payload);
      await removeDurableFileWatchIntent(intent.id);
      void admitted.completion.catch((error) =>
        log.error(`File-watch continuation failed for ${intent.execution.id}:`, error)
      );
    });
    this.fileWatchIntentAdmissions.set(intent.id, admission);
    void admission.finally(() => {
      if (this.fileWatchIntentAdmissions.get(intent.id) === admission) {
        this.fileWatchIntentAdmissions.delete(intent.id);
      }
    }).catch(() => { /* admission error belongs to the live/startup caller */ });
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
    const continuation = this.inWorkspace(async () => {
      const { getPersonaFlowDispatch } = await import(
        '@/backend/services/enduringAgents/personaDispatcher'
      );
      let dispatch = initialDispatch;
      while (
        dispatch.state === 'queued'
        || dispatch.state === 'running'
        || (
          dispatch.state === 'waiting'
          && (dispatch.waitingReason === 'delivery' || dispatch.waitingReason === 'interrupted')
        )
      ) {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        const current = await getPersonaFlowDispatch(dispatch.id);
        if (!current) throw new Error(`Persona dispatch ${dispatch.id} disappeared.`);
        dispatch = current;
      }

      const payload = projection.payload as TriggerFirePayload;
      let record = this.recordFromPersonaDispatch(execution, dispatch, {
        runId: projection.runId,
        conversationId: projection.conversationId,
        firedAt: projection.firedAt,
        payload,
      });
      if (dispatch.state === 'waiting' && dispatch.waitingReason === 'approval') {
        record = await this.registerPersonaPendingApproval(execution, record, payload);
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
    }).catch(() => { /* completion error belongs to the caller/reconciler */ });
    return continuation;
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
        const submission = await submitPersonaFlowDispatch(projection.submission, {
          startPump: !(await isEncryptionLocked()),
        });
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
    admissionObserver?: PersonaAdmissionObserver,
  ): Promise<RunRecord> {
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
      const history = await loadRunRecords(execution.id);
      const previousRun = history.length > 0 ? history[history.length - 1] : null;
      const runInfo = stableDelivery
        ? {
            executionName: execution.name,
            trigger: payload.kind,
            deliveryId: stableDelivery,
          }
        : {
            executionName: execution.name,
            trigger: payload.kind,
            now: firedAt,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            lastRun: previousRun
              ? { at: previousRun.firedAt, status: previousRun.status }
              : null,
            nextPlannedRun: this.getStatus(execution).nextRun ?? null,
          };
      const approvalPolicy = execution.approvalPolicy ?? 'auto';
      const stepApproval = approvalPolicy === 'auto' && await this.flowHasStepApproval(execution.flowId);
      const mode: 'conversation' | 'ephemeral' =
        execution.saveConversations || approvalPolicy === 'pause' || stepApproval
          ? 'conversation'
          : 'ephemeral';
      const flowInput = {
        prompt: this.composePrompt(execution.prompt, payload, runInfo),
        mode,
        conversationId,
        runId,
        source: 'schedule',
        plannedExecutionId: execution.id,
        plannedExecutionName: execution.name,
        parentRunId: payload.parentConversationId,
        chainDepth: payload.chainDepth ?? 0,
        requireApproval: approvalPolicy !== 'auto',
        onApprovalRequired: stepApproval ? 'pause' : approvalPolicy,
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
      const projectionId = this.personaProjectionId(execution, runId);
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
          chainDepth: payload.chainDepth,
          parentConversationId: payload.parentConversationId,
          deliveryId: payload.deliveryId,
        },
        submission: submissionInput,
        runId,
        conversationId,
        firedAt,
        createdAt: firedAt,
        updatedAt: firedAt,
      });

      const { submitPersonaFlowDispatch } = await import(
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
      return this.continuePersonaSchedulerProjection(
        execution,
        admittedProjection,
        submission.dispatch,
      );
    } catch (error) {
      if (!admissionSettled) admissionObserver?.reject(error);
      // The write-ahead projection remains pending. Startup/reconcile retries
      // its exact idempotent dispatcher submission; never poison the stable run
      // with a pre-admission terminal error.
      log.error(`Persona admission/continuation failed for "${execution.name}":`, error);
      if (admissionObserver) throw error;
        const retryable: RunRecord = {
          runId,
          executionGenerationId: generationId,
        conversationId,
        firedAt,
        finishedAt: new Date().toISOString(),
        status: 'skipped',
        triggerSummary: payload.summary,
        error: 'Persona work remains durably pending scheduler projection',
      };
      return retryable;
    }
  }

  private async fireInternal(
    execution: PlannedExecution,
    payload: TriggerFirePayload,
    runId: string = uuidv4(),
    /**
     * Skip the overlap policy entirely and start immediately (issue #121).
     * Used by manual runNow — an explicit user action is never skipped/queued.
     */
    bypassOverlap = false,
    admissionObserver?: PersonaAdmissionObserver,
  ): Promise<RunRecord> {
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
        firedAt, finishedAt: firedAt, status: 'skipped', triggerSummary: payload.summary,
        error: 'Worker automatic schedule execution requires a local recovery admission',
      });
    }
    // Multi-user mode (#574/#575): automatic runs act under the starter's
    // principal when `startedBy` is recorded, or the workspace owner otherwise,
    // and pause while that actor may not run work in this workspace.
    if (payload.kind !== 'manual') {
      const starterAccess = await resolveScheduledStarterAccess(
        this.workspace,
        currentExecution?.startedBy ?? execution.startedBy,
        Date.now(),
      );
      if (starterAccess.paused) {
        const record: RunRecord = {
          runId, executionGenerationId: this.executionGenerationId(execution), conversationId: '',
          firedAt, finishedAt: firedAt, status: 'skipped', triggerSummary: payload.summary, error: starterAccess.reason,
        };
        admissionObserver?.resolve({ runId, record });
        return record;
      }
      const releaseScheduledPrincipal = registerScheduledRunPrincipal(runId, starterAccess.principal);
      const executeWithStarter = () => this.fireAdmittedExecution(
        execution,
        currentExecution,
        payload,
        runId,
        firedAt,
        stablePersonaDelivery,
        bypassOverlap,
        admissionObserver,
      );
      try {
        return await (starterAccess.principal
          ? runWithAccountPrincipal(starterAccess.principal, executeWithStarter)
          : runWithoutAccountPrincipal(executeWithStarter));
      } finally {
        releaseScheduledPrincipal();
      }
    }
    return this.fireAdmittedExecution(
      execution,
      currentExecution,
      payload,
      runId,
      firedAt,
      stablePersonaDelivery,
      bypassOverlap,
      admissionObserver,
    );
  }

  private async withAutomaticStarterPrincipal<T>(
    execution: PlannedExecution,
    task: () => Promise<T>,
  ): Promise<T> {
    const current = await this.get(execution.id);
    const starterAccess = await resolveScheduledStarterAccess(
      this.workspace,
      current?.startedBy ?? execution.startedBy,
      Date.now(),
    );
    if (starterAccess.paused) {
      throw new Error(starterAccess.reason);
    }
    return starterAccess.principal
      ? runWithAccountPrincipal(starterAccess.principal, task)
      : runWithoutAccountPrincipal(task);
  }

  private async fireAdmittedExecution(
    execution: PlannedExecution,
    currentExecution: PlannedExecution | null,
    payload: TriggerFirePayload,
    runId: string,
    firedAt: string,
    stablePersonaDelivery: string | undefined,
    bypassOverlap: boolean,
    admissionObserver?: PersonaAdmissionObserver,
  ): Promise<RunRecord> {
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
        triggerSummary: payload.summary,
        error: error.message,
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
        triggerSummary: payload.summary,
        error: error.message,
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
        triggerSummary: payload.summary,
        error: error.message,
      };
    }

    // Manual "Run now" is an explicit override. All automatic sources, including
    // catch-up and flow events, check BEFORE mailbox admission or emergency work.
    if (execution.aiGate !== undefined && execution.aiGate !== null && payload.kind !== 'manual') {
      let verdict: AiGateVerdict | undefined;
      let gateError: string | undefined;
      try {
        verdict = await this.checkAutomationCondition(execution, payload, runId);
        await this.assertCurrentSchedule(execution);
      } catch (error) {
        gateError = error instanceof Error ? error.message.replace(/^config:\s*/, '') : String(error);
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
          triggerSummary: payload.summary,
          ...(gateError ? {} : { conditionRejected: true }),
          error: gateError ?? `AI condition not met${verdict?.reason ? `: ${verdict.reason}` : ''}`,
        };
        if (gateError) this.lastTriggerErrors.set(execution.id, gateError);
        else this.lastTriggerErrors.delete(execution.id);
        const persisted = await this.persistFireRecord(execution, payload, record);
        if (gateError) admissionObserver?.reject(new Error(gateError));
        else admissionObserver?.resolve({ runId, record: persisted.record });
        return persisted.record;
      }
      this.lastTriggerErrors.delete(execution.id);
    }

    const restrictions = normalizeStartRestrictions(execution);
    const isChainedFire = payload.kind === 'flow-event';
    const bypassRestrictions = bypassOverlap || isChainedFire;
    let workspaceBarrierRelease: (() => void) | null = null;
    const prepareEmergency = async () => {
      workspaceBarrierRelease = acquireWorkspaceRunBarrier(runId, { force: true });
      const report = await cancelAllRunningConversations({
        exceptRunId: runId,
        reason: `Automation EMERGENCY initiated by planned execution ${execution.id}`,
      });
      if (report.failures.length > 0) {
        log.warn(
          `EMERGENCY cancellation for "${execution.name}" settled with ${report.failures.length} failure(s)`,
        );
      }
    };

    // Persona ordering remains durable-mailbox-owned. The workspace barrier is
    // the only process-local gate applied before submission: it prevents fresh
    // Persona work racing an EMERGENCY sweep without borrowing Flow overlap state.
    if (execution.personaId) {
      if (!bypassRestrictions) {
        if (restrictions.emergency) {
          await prepareEmergency();
        } else if (restrictions.superExclusive) {
          await waitForWorkspaceRunAdmission(runId);
          workspaceBarrierRelease = registerDeferredWorkspaceRunBarrier(runId);
        } else {
          await waitForWorkspaceRunAdmission(runId);
        }
      }
      try {
        return await this.firePersonaInternal(
          execution as PlannedExecution & { personaId: string },
          payload,
          runId,
          firedAt,
          admissionObserver,
        );
      } finally {
        workspaceBarrierRelease?.();
      }
    }

    // Locked USER encryption: the flow would resolve ${global:...} bindings and
    // decrypt model API keys against a DEK that isn't in memory. Never run it —
    // record a `skipped` run with a stable, human-readable reason (mirroring the
    // overlap-skip precedent, which reuses the `error` field). This guards EVERY
    // fire path (schedule, poll, watch, catch-up, and manual runNow), since they
    // all decrypt the same secrets. Crucially, no trigger baseline is touched:
    // poll/watch onFire only advance their cursor/hash after a `completed` run,
    // so returning `skipped` here re-observes the work naturally after unlock —
    // without queueing or bursting.
    if (await isEncryptionLocked()) {
      const record: RunRecord = {
        runId,
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'skipped',
        triggerSummary: payload.summary,
        error: 'encryption locked',
      };
      this.recordSchedulerSkip(execution, runId, record.error!);
      const persisted = await this.persistFireRecord(execution, payload, record);
      log.info(`Skipped fire for "${execution.name}" — encryption locked`);
      return persisted.record;
    }

    if (!bypassRestrictions && restrictions.emergency) {
      await prepareEmergency();
    }

    // Exclusive-mode gating (issue #171): a scheduler-GLOBAL mutual-exclusion
    // lock, layered AFTER the encryption guard and BEFORE the per-execution
    // overlap policy. A manual run (bypassOverlap) is an explicit user override
    // and is exempt; a flow-event fire is emitted synchronously as another run
    // finishes, so gating it here could deadlock the chain — it too is exempt.
    if (!bypassRestrictions) {
      if (restrictions.startRestriction === 'exclusive' && !restrictions.emergency) {
        // Exclusive: only start when the scheduler is globally idle AND the lock
        // is free — unless this fire already holds it (dequeued from the
        // exclusive-waiting queue by acquireNextExclusive).
        if (this.exclusiveHolder !== execution.id) {
          if (this.exclusiveHolder !== null || !this.isSchedulerIdle()) {
            const depth = this.exclusiveWaiting.length;
            if (depth >= SchedulerService.MAX_QUEUE_DEPTH) {
              const record: RunRecord = {
                runId,
                conversationId: '',
                firedAt,
                finishedAt: firedAt,
                status: 'skipped',
                triggerSummary: payload.summary,
                error: `Exclusive wait queue full (cap ${SchedulerService.MAX_QUEUE_DEPTH}) — fire dropped`,
              };
              this.recordSchedulerSkip(execution, runId, record.error!);
              const persisted = await this.persistFireRecord(execution, payload, record);
              log.warn(`Exclusive wait queue full for "${execution.name}" — dropped fire`);
              return persisted.record;
            }
            log.info(
              `Exclusive "${execution.name}" waiting for scheduler to idle (depth ${depth + 1})`
            );
            this.recordSchedulerFire(execution, runId, 'queued');
            return new Promise<RunRecord>(resolve => {
              this.waitInLine(this.exclusiveWaiting, { execution, payload, runId, resolve });
            });
          }
          // Idle and lock free — acquire it now (synchronously, before any await).
          this.exclusiveHolder = execution.id;
          this.exclusiveHolderBehavior = execution.nonExclusiveBehavior ?? 'queue';
          this.exclusiveHolderPersistent = restrictions.superExclusive;
          log.info(`Exclusive "${execution.name}" reserved the scheduler idle window`);
        }
      } else if (!restrictions.emergency && this.isExclusiveActive()) {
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
            triggerSummary: payload.summary,
            error: 'Skipped — an exclusive execution holds the scheduler lock',
          };
          this.recordSchedulerSkip(execution, runId, record.error!);
          const persisted = await this.persistFireRecord(execution, payload, record);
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
            triggerSummary: payload.summary,
            error: 'Rejected — an exclusive execution holds the scheduler lock',
          };
          const persisted = await this.persistFireRecord(execution, payload, record);
          log.info(`Rejected non-exclusive fire for "${execution.name}" — exclusive lock held`);
          return persisted.record;
        }
        // behavior === 'queue': defer until the exclusive lock releases.
        const depth = this.blockedByExclusive.length;
        if (depth >= SchedulerService.MAX_QUEUE_DEPTH) {
          const record: RunRecord = {
            runId,
            conversationId: '',
            firedAt,
            finishedAt: firedAt,
            status: 'skipped',
            triggerSummary: payload.summary,
            error: `Exclusive-block queue full (cap ${SchedulerService.MAX_QUEUE_DEPTH}) — fire dropped`,
          };
          this.recordSchedulerSkip(execution, runId, record.error!);
          const persisted = await this.persistFireRecord(execution, payload, record);
          log.warn(`Exclusive-block queue full for "${execution.name}" — dropped fire`);
          return persisted.record;
        }
        log.info(
          `Deferred non-exclusive fire for "${execution.name}" — exclusive lock held (depth ${depth + 1})`
        );
        this.recordSchedulerFire(execution, runId, 'queued');
        return new Promise<RunRecord>(resolve => {
          this.waitInLine(this.blockedByExclusive, { execution, payload, runId, resolve });
        });
      }
    }

    // Overlap policy (issue #121): decide what to do when a fire arrives while
    // a previous run for THIS execution is still in flight. Defaults to 'skip'
    // (historical behavior). The encryption-locked guard above always wins.
    // A skipped event would be lost after the sender was told it arrived.
    const configuredStrategy: OverlapStrategy = execution.overlapStrategy ?? 'skip';
    const strategy: OverlapStrategy = execution.trigger.type === 'mcp-event' && configuredStrategy === 'skip'
      ? 'queue'
      : configuredStrategy;
    if (
      !bypassOverlap
      && !restrictions.emergency
      && stablePersonaDelivery
      && this.running.get(execution.id)?.has(runId)
    ) {
      // This is a retry of the SAME trusted delivery, not independent overlap.
      // The original fire owns the eventual history/event transition; returning
      // a process-local acknowledgement here avoids a duplicate skip/error row.
      return {
        runId,
        conversationId: '',
        firedAt,
        finishedAt: firedAt,
        status: 'skipped',
        triggerSummary: payload.summary,
        error: 'Stable delivery is already in progress',
      };
    }
    if (!bypassOverlap && !restrictions.emergency && this.isRunning(execution.id)) {
      if (strategy === 'skip') {
        const record: RunRecord = {
          runId,
          conversationId: '',
          firedAt,
          finishedAt: firedAt,
          status: 'skipped',
          triggerSummary: payload.summary,
          // Stable reason string so historical run-history rows stay consistent.
          error: 'Previous run still in progress',
        };
        this.recordSchedulerSkip(execution, runId, record.error!);
        const persisted = await this.persistFireRecord(execution, payload, record);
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
          triggerSummary: payload.summary,
          error: 'Overlapping run rejected (overlapStrategy=error)',
        };
        const persisted = await this.persistFireRecord(execution, payload, record);
        log.info(`Rejected overlapping fire for "${execution.name}" (overlapStrategy=error)`);
        return persisted.record;
      }
      if (strategy === 'queue') {
        const depth = this.queued.get(execution.id)?.length ?? 0;
        if (depth >= SchedulerService.MAX_QUEUE_DEPTH) {
          const record: RunRecord = {
            runId,
            conversationId: '',
            firedAt,
            finishedAt: firedAt,
            status: 'skipped',
            triggerSummary: payload.summary,
            error: `Overlap queue full (cap ${SchedulerService.MAX_QUEUE_DEPTH}) — fire dropped`,
          };
          this.recordSchedulerSkip(execution, runId, record.error!);
          const persisted = await this.persistFireRecord(execution, payload, record);
          log.warn(`Overlap queue full for "${execution.name}" — dropped fire`);
          return persisted.record;
        }
        log.info(`Queued overlapping fire for "${execution.name}" (depth ${depth + 1})`);
        // Resolve when the queued fire actually runs (drainQueue reuses fire()).
        // poll/url-watch onFire await THIS promise, so the commit-after-success
        // baseline still advances only on the queued run's real 'completed'.
        this.recordSchedulerFire(execution, runId, 'queued');
        return new Promise<RunRecord>(resolve => {
          const queue = this.queued.get(execution.id) ?? [];
          this.waitInLine(queue, { execution, payload, runId, resolve });
          this.queued.set(execution.id, queue);
        });
      }
      // strategy === 'parallel' — fall through and run concurrently.
    }

    // A durable Persona Super-Exclusive run can own the workspace barrier
    // without participating in this process-local scheduler lock. Wait before
    // registering scheduler state so cards/history never claim a blocked run is
    // already executing. The barrier holder passes by presenting its run id.
    if (!bypassRestrictions) {
      if (restrictions.superExclusive && !workspaceBarrierRelease) {
        workspaceBarrierRelease = await acquireWorkspaceRunBarrierWhenAvailable(runId);
      } else {
        await waitForWorkspaceRunAdmission(runId);
      }
    }

    if (!bypassRestrictions && restrictions.superExclusive) {
      this.exclusiveHolder = execution.id;
      this.exclusiveHolderBehavior = execution.nonExclusiveBehavior ?? 'queue';
      this.exclusiveHolderPersistent = true;
      log.info(`Super-Exclusive "${execution.name}" acquired the workspace start barrier`);
    }

    this.addRunning(execution.id, runId, firedAt);
    if (this.exclusiveHolder === execution.id && !this.exclusiveHolderPersistent) {
      this.exclusiveHolder = null;
      this.exclusiveHolderPersistent = false;
      this.drainExclusive();
    }
    // EMERGENCY without Super-Exclusive protects the cancellation sweep and
    // admission only. Once this run is dispatched, ordinary work may start.
    if (workspaceBarrierRelease && restrictions.emergency && !restrictions.superExclusive) {
      workspaceBarrierRelease();
      workspaceBarrierRelease = null;
    }

    const conversationId = stablePersonaDelivery
      ? `conversation-${createHash('sha256')
        .update(`${execution.id}\0${this.executionGenerationId(execution)}\0${stablePersonaDelivery}`)
        .digest('hex')
        .slice(0, 48)}`
      : uuidv4();
    this.recordSchedulerFire(execution, runId, 'fired', conversationId);
    let record: RunRecord;
    try {
      log.info(`Firing "${execution.name}" (${payload.kind})`);
      // Timing metadata for the flow: what time it is, when this execution
      // last ran, and when it will run next. Read BEFORE appending the
      // current record, so lastRun is genuinely the previous one.
      const history = await loadRunRecords(execution.id);
      const previousRun = history.length > 0 ? history[history.length - 1] : null;
      // A trusted delivery id means this may be a transport retry. Keep the
      // serialized Persona dispatch request identical across retries; mutable
      // clock/history metadata remains available in the scheduler RunRecord.
      const runInfo = stablePersonaDelivery
        ? {
            executionName: execution.name,
            trigger: payload.kind,
            deliveryId: stablePersonaDelivery,
          }
        : {
            executionName: execution.name,
            trigger: payload.kind,
            now: firedAt,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            lastRun: previousRun
              ? { at: previousRun.firedAt, status: previousRun.status }
              : null,
            nextPlannedRun: this.getStatus(execution).nextRun ?? null,
          };
      // Headless approval policy (#115): a scheduled run has no interactive
      // approver. 'auto' (default) keeps the legacy silent auto-run; 'fail'/
      // 'pause' send tools to the approval gate (requireApproval), and the
      // onApprovalRequired policy decides what happens there. A 'pause' run must
      // persist (conversation mode) so its paused state survives to be resumed
      // via /api/approvals. 'auto' only skips the run-wide gate: a call that a flow
      // step requires approval for still waits in that inbox and never runs unasked.
      const approvalPolicy = execution.approvalPolicy ?? 'auto';
      const requireApproval = approvalPolicy !== 'auto';
      const stepApproval = approvalPolicy === 'auto' && await this.flowHasStepApproval(execution.flowId);
      const mode: 'conversation' | 'ephemeral' =
        execution.saveConversations || approvalPolicy === 'pause' || stepApproval ? 'conversation' : 'ephemeral';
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
        // Headless approval handling (#115).
        requireApproval,
        onApprovalRequired: stepApproval ? 'pause' : approvalPolicy,
        debug: false,
        // Fresh user turn: routes from the Start node and runs preflight
        // flow validation.
        userTurn: true,
      } as const;

      if (execution.personaId) {
        // Persona work is admitted durably before execution. The dispatcher
        // resolves the immutable Behavior snapshot only after it owns the
        // Activity lease; the mutable planned-execution flowId is provenance
        // only on this branch.
        const {
          getPersonaFlowDispatch,
          submitPersonaFlowDispatch,
        } = await import('@/backend/services/enduringAgents/personaDispatcher');
        const scheduled = payload.kind === 'manual'
          || payload.kind === 'schedule'
          || payload.kind === 'schedule-catchup';
        if (payload.kind !== 'manual' && !await this.isCurrentSchedule(execution)) {
          throw new Error('Schedule changed before Persona dispatch');
        }
        await assertBundledFlujoWorkloadEffectCurrent();
        const submission = await submitPersonaFlowDispatch({
          personaId: execution.personaId,
          idempotencyKey: `planned:${execution.id}:${payload.deliveryId ?? runId}`,
          kind: scheduled ? 'scheduled' : 'triggered',
          source: {
            kind: scheduled ? 'schedule' : 'trigger',
            sourceId: execution.id,
          },
          ...(execution.behaviorSlotKey
            ? { behaviorSlotKey: execution.behaviorSlotKey }
            : {}),
          relationKey: `planned-execution:${execution.id}`,
          summary: `${execution.name}: ${payload.summary}`.slice(0, 20_000),
          flowInput,
        });
        let dispatch = submission.dispatch;
        // A waiting state is a deliberate approval/debug yield. Return it to
        // run history instead of waiting forever for a future resume request.
        while (
          dispatch.state === 'queued'
          || dispatch.state === 'running'
          || (
            dispatch.state === 'waiting'
            && (dispatch.waitingReason === 'delivery' || dispatch.waitingReason === 'interrupted')
          )
        ) {
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
          const current = await getPersonaFlowDispatch(dispatch.id);
          if (!current) throw new Error(`Persona dispatch ${dispatch.id} disappeared.`);
          dispatch = current;
        }
        record = this.recordFromPersonaDispatch(execution, dispatch, {
          runId,
          conversationId,
          firedAt,
          payload,
        });
        if (dispatch.state === 'waiting' && dispatch.waitingReason === 'approval') {
          record = await this.registerPersonaPendingApproval(execution, record, payload);
        }
      } else {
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
        if (payload.kind !== 'manual' && !await this.isCurrentSchedule(execution)) {
          throw new Error('Schedule changed before execution');
        }
        await assertBundledFlujoWorkloadEffectCurrent();
        const result = await runFlow({
          flowId: execution.flowId,
          ...flowInput,
        });
        record = await this.recordFromResult(execution, result, {
          runId,
          conversationId,
          firedAt,
          payload,
        });
      }
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError) throw error;
      record = {
        runId,
        conversationId,
        firedAt,
        finishedAt: new Date().toISOString(),
        status: 'error',
        triggerSummary: payload.summary,
        error: error instanceof Error ? error.message : String(error),
      };
      log.error(`Run crashed for "${execution.name}":`, error);
    } finally {
      this.removeRunning(execution.id, runId);
      // Release the scheduler-global exclusive lock once the holder has no more
      // in-flight runs (issue #171). A self-parallel exclusive keeps the lock
      // until its LAST run drains.
      if (this.exclusiveHolder === execution.id && !this.isRunning(execution.id)) {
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
      this.drainQueue(execution.id);
    }
    if (isWorkerMode() && this.workerLocalClaims.has(runId)) {
      record.executionGenerationId = this.executionGenerationId(execution);
    }
    return this.finishFireRecord(execution, payload, record);
  }

  /**
   * Whether an automation's flow, or a sub-flow it names, may need a person (a step approval or a Human step). If the flow
   * cannot be read, the answer is yes: the run is then saved and can wait, and the
   * only cost is one saved conversation. The other answer could run a tool unasked.
   */
  private async flowHasStepApproval(flowId: string): Promise<boolean> {
    try {
      const { flowService } = await import('@/backend/services/flow');
      return flowMayWaitForPerson(await flowService.getFlow(flowId), (id) => flowService.getFlow(id));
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
    const isFailFast =
      result.status === 'error' && result.error?.details?.type === 'approval_required';
    if (isPause || isFailFast) {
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
        triggerSummary: payload.summary,
        ...(result.problemReports?.length ? { problemReports: problemReportsForHistory(result.problemReports) } : {}),
        outputText: this.truncateOutput(result.outputText),
        usage: result.usage,
        error: isFailFast
          ? result.error?.message ?? 'Tool approval required'
          : 'Awaiting tool approval',
        pendingApproval: {
          tool: pendingToolCalls[0]?.name ?? result.error?.details?.name,
          toolCallId: pendingToolCalls[0]?.id,
          pendingToolCalls: pendingToolCalls.length > 0 ? pendingToolCalls : undefined,
        },
      };
      // Only a 'pause' run is resumable (its state is persisted); register it in
      // the durable approval inbox so /api/approvals can list + resolve it.
      if (isPause) {
        await this.registerPendingApproval(execution, record, pendingToolCalls, payload);
      }
      return record;
    }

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
      triggerSummary: payload.summary,
      outputText: this.truncateOutput(result.outputText),
      usage: result.usage,
      error:
        result.status === 'completed' || result.status === 'capped'
          ? undefined
          : result.error?.message ?? `Run ended with status "${result.status}"`,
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
      triggerSummary: meta.payload.summary,
      outputText: this.truncateOutput(outcome?.outputText ?? ''),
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
        const { flowService } = await import('@/backend/services/flow');
        flowName = (await flowService.getFlow(execution.flowId))?.name ?? undefined;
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
    const persisted = admittedProjectionId
      ? await withPersonaSchedulerProjectionGuard(
          execution.id,
          execution.generationId,
          admittedProjectionId,
          () => this.persistFireRecord(execution, payload, candidate, receipt),
        )
      : await withPersonaRuntimeLock(CONFIG_MUTATION_LOCK_ID, async () => {
          // Linearize the legacy existence check with create/update/delete.
          // If delete won, no later history-lock acquisition may resurrect the
          // cleared per-execution file.
          if ((await this.get(execution.id)) === null) return null;
          return this.persistFireRecord(execution, payload, candidate, receipt);
        });
    if (!persisted) {
      // delete() won the tombstone race. Its lock-scoped projection removal is
      // authoritative, so this pinned continuation cannot resurrect history.
      return candidate;
    }
    const record = persisted.record;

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

  private async drainTerminalPublications(): Promise<void> {
    try {
      await drainStableTerminalPublications((event) => {
        return getFlowRunEventBus().publishDurably(event);
      });
    } catch (error) {
      // The receipt remains pending. Startup or the next stable terminal retry
      // replays it with the same deliveryId.
      log.warn('Failed to drain scheduler terminal publication outbox:', error);
    }
  }

  private async buildFlowRunEvent(
    execution: PlannedExecution,
    record: RunRecord,
    payload: TriggerFirePayload,
  ): Promise<FlowRunEvent> {
    let flowName: string | undefined;
    try {
      const { flowService } = await import('@/backend/services/flow');
      flowName = (await flowService.getFlow(execution.flowId))?.name ?? undefined;
    } catch (error) {
      log.debug(`Could not resolve flow name for run event (${execution.flowId}):`, error);
    }
    const firedBy: FlowRunFiredBy =
      payload.kind === 'schedule-catchup' ? 'schedule' : payload.kind;
    return {
      flowId: execution.flowId,
      flowName,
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

  private truncateOutput(text: string): string | undefined {
    if (!text) {
      return undefined;
    }
    return text.length > MAX_STORED_OUTPUT_CHARS
      ? `${text.slice(0, MAX_STORED_OUTPUT_CHARS)}…`
      : text;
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
