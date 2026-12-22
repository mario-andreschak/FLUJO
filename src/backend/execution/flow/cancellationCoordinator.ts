import { AsyncLocalStorage } from 'node:async_hooks';
import { combineAbortSignals } from '@/backend/execution/flow/combineAbortSignals';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { clearPendingApprovals } from '@/backend/execution/flow/toolApprovalRegistry';
import { cancelAllToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import {
  runWithAccountPrincipal,
  runWithoutAccountPrincipal,
} from '@/backend/services/accounts/context';
import type { AccountPrincipal } from '@/shared/types/accounts';
import { workspaceCacheKey } from '@/utils/workspace';

const ACTIVE_FLOW_STATUSES = new Set([
  'running',
  'awaiting_tool_approval',
  'paused_debug',
]);

interface CancellableRun {
  identity: string;
  runId?: string;
  ownerRunId?: string;
  conversationId?: string;
  controller: AbortController;
}

interface AdmissionBarrier {
  holderRunId: string;
  token: number;
  waiters: Set<() => void>;
}

interface DeferredBarrierEntry {
  claimed: boolean;
  cancelled: boolean;
  release?: () => void;
}

interface ScheduledRunPrincipalEntry {
  readonly principal: AccountPrincipal | undefined;
}

const globalCoordinator = globalThis as typeof globalThis & {
  __flujoCancellableRuns?: Map<string, Map<string, CancellableRun>>;
  __flujoAdmissionBarriers?: Map<string, AdmissionBarrier>;
  __flujoAdmissionBarrierToken?: number;
  __flujoAuthorizedBarrierRunId?: AsyncLocalStorage<string>;
  __flujoDeferredAdmissionBarriers?: Map<string, Map<string, DeferredBarrierEntry>>;
  __flujoScheduledRunPrincipals?: Map<string, Map<string, ScheduledRunPrincipalEntry>>;
};

const runRegistries = globalCoordinator.__flujoCancellableRuns
  ?? (globalCoordinator.__flujoCancellableRuns = new Map());
const barriers = globalCoordinator.__flujoAdmissionBarriers
  ?? (globalCoordinator.__flujoAdmissionBarriers = new Map());
const authorizedBarrierRunStorage = globalCoordinator.__flujoAuthorizedBarrierRunId
  ?? (globalCoordinator.__flujoAuthorizedBarrierRunId = new AsyncLocalStorage<string>());
const deferredBarriers = globalCoordinator.__flujoDeferredAdmissionBarriers
  ?? (globalCoordinator.__flujoDeferredAdmissionBarriers = new Map());
const scheduledRunPrincipals = globalCoordinator.__flujoScheduledRunPrincipals
  ?? (globalCoordinator.__flujoScheduledRunPrincipals = new Map());

function runsKey(): string {
  return workspaceCacheKey('cancellable-runs');
}

function barrierKey(): string {
  return workspaceCacheKey('run-admission-barrier');
}

function deferredBarrierKey(): string {
  return workspaceCacheKey('deferred-run-admission-barrier');
}

function scheduledPrincipalKey(): string {
  return workspaceCacheKey('scheduled-run-principals');
}

export function currentAuthorizedBarrierRunId(): string | undefined {
  return authorizedBarrierRunStorage.getStore();
}

export function withAuthorizedWorkspaceBarrierRun<T>(
  runId: string | undefined,
  task: () => T,
): T {
  const effective = authorizedBarrierRunStorage.getStore() ?? runId;
  if (!effective) return task();
  return authorizedBarrierRunStorage.run(effective, task);
}

function isAuthorizedForBarrier(
  barrier: AdmissionBarrier | undefined,
  runId?: string,
): boolean {
  if (!barrier) return true;
  const inherited = authorizedBarrierRunStorage.getStore();
  return Boolean(
    (runId && barrier.holderRunId === runId)
    || (inherited && barrier.holderRunId === inherited),
  );
}

export function hasBlockingWorkspaceRunBarrier(runId?: string): boolean {
  const barrier = barriers.get(barrierKey());
  return Boolean(barrier && !isAuthorizedForBarrier(barrier, runId));
}

export function registerDeferredWorkspaceRunBarrier(holderRunId: string): () => void {
  const key = deferredBarrierKey();
  let entries = deferredBarriers.get(key);
  if (!entries) {
    entries = new Map();
    deferredBarriers.set(key, entries);
  }
  const entry: DeferredBarrierEntry = { claimed: false, cancelled: false };
  entries.set(holderRunId, entry);
  return () => {
    entry.cancelled = true;
    const current = deferredBarriers.get(key);
    if (current?.get(holderRunId) === entry) {
      current.delete(holderRunId);
      if (current.size === 0) deferredBarriers.delete(key);
    }
    const release = entry.release;
    entry.release = undefined;
    release?.();
  };
}

export async function acquireDeferredWorkspaceRunBarrierIfNeeded(
  runId: string | undefined,
  signal?: AbortSignal,
): Promise<(() => void) | undefined> {
  if (!runId) return undefined;
  const key = deferredBarrierKey();
  const entries = deferredBarriers.get(key);
  const entry = entries?.get(runId);
  if (!entry || entry.claimed || entry.cancelled) return undefined;
  entry.claimed = true;
  const release = await acquireWorkspaceRunBarrierWhenAvailable(runId, signal);
  if (entry.cancelled) {
    release();
    return undefined;
  }
  entry.release = release;
  return () => {
    const current = deferredBarriers.get(key);
    if (current?.get(runId) === entry) {
      current.delete(runId);
      if (current.size === 0) deferredBarriers.delete(key);
    }
    const activeRelease = entry.release;
    entry.release = undefined;
    activeRelease?.();
  };
}

export function registerScheduledRunPrincipal(
  runId: string,
  principal: AccountPrincipal | undefined,
): () => void {
  const key = scheduledPrincipalKey();
  let entries = scheduledRunPrincipals.get(key);
  if (!entries) {
    entries = new Map();
    scheduledRunPrincipals.set(key, entries);
  }
  const entry: ScheduledRunPrincipalEntry = { principal };
  entries.set(runId, entry);
  return () => {
    const current = scheduledRunPrincipals.get(key);
    if (current?.get(runId) === entry) {
      current.delete(runId);
      if (current.size === 0) scheduledRunPrincipals.delete(key);
    }
  };
}

export function getScheduledRunPrincipal(
  runId: string | undefined,
): ScheduledRunPrincipalEntry | undefined {
  if (!runId) return undefined;
  return scheduledRunPrincipals.get(scheduledPrincipalKey())?.get(runId);
}

export async function withWorkspaceRunScope<T>(
  input: {
    runId?: string;
    abortSignal?: AbortSignal;
    executionAuthority?: { signal?: AbortSignal };
  },
  isHarness: boolean,
  task: () => Promise<T>,
): Promise<T> {
  const preAdmissionSignal = combineAbortSignals(input.abortSignal, input.executionAuthority?.signal);
  let deferredBarrierRelease: (() => void) | undefined;
  try {
    if (!isHarness) {
      deferredBarrierRelease = await acquireDeferredWorkspaceRunBarrierIfNeeded(
        input.runId,
        preAdmissionSignal,
      );
      if (!deferredBarrierRelease && hasBlockingWorkspaceRunBarrier(input.runId)) {
        await waitForWorkspaceRunAdmission(input.runId, preAdmissionSignal);
      }
    }
    const effectiveBarrierRunId = currentAuthorizedBarrierRunId() ?? input.runId;
    const scheduledPrincipal = getScheduledRunPrincipal(input.runId);
    const runScoped = () => withAuthorizedWorkspaceBarrierRun(effectiveBarrierRunId, task);
    if (scheduledPrincipal) {
      return await (scheduledPrincipal.principal
        ? runWithAccountPrincipal(scheduledPrincipal.principal, runScoped)
        : runWithoutAccountPrincipal(runScoped));
    }
    return await runScoped();
  } finally {
    deferredBarrierRelease?.();
  }
}

function currentRuns(): Map<string, CancellableRun> {
  const key = runsKey();
  let runs = runRegistries.get(key);
  if (!runs) {
    runs = new Map();
    runRegistries.set(key, runs);
  }
  return runs;
}

export interface CancellableRunRegistration {
  signal: AbortSignal;
  release: () => void;
}

/**
 * Register every runFlow invocation so workspace EMERGENCY cancellation can
 * actively abort provider/tool work instead of only preventing the next loop.
 */
export async function registerCancellableRun(input: {
  runId?: string;
  conversationId?: string;
  signal?: AbortSignal;
}): Promise<CancellableRunRegistration> {
  // Admission and registration must be one atomic event-loop step. Keeping the
  // barrier check inside this loop closes the gap where an EMERGENCY barrier
  // could appear after a caller finished waiting but before its controller was
  // visible to the cancellation sweep.
  while (true) {
    if (input.signal?.aborted) {
      throw input.signal.reason ?? new Error('Run cancelled while waiting for admission.');
    }
    const barrier = barriers.get(barrierKey());
    if (isAuthorizedForBarrier(barrier, input.runId)) {
      const key = runsKey();
      let runs = runRegistries.get(key);
      if (!runs) {
        runs = new Map();
        runRegistries.set(key, runs);
      }
      const identity = [
        input.runId ?? input.conversationId ?? 'anonymous',
        Date.now(),
        Math.random(),
      ].join(':');
      const controller = new AbortController();
      runs.set(identity, {
        identity,
        runId: input.runId,
        ownerRunId: input.runId ?? currentAuthorizedBarrierRunId(),
        conversationId: input.conversationId,
        controller,
      });
      return {
        signal: controller.signal,
        release: () => {
          const active = runRegistries.get(key);
          active?.delete(identity);
          if (active?.size === 0) runRegistries.delete(key);
        },
      };
    }
    await waitForWorkspaceRunAdmission(input.runId, input.signal);
  }
}

/** A runFlow invocation for this conversation is registered and still going. */
export function hasRegisteredRun(conversationId: string): boolean {
  for (const run of currentRuns().values()) {
    if (run.conversationId === conversationId) return true;
  }
  return false;
}

/**
 * Wait until no Super-Exclusive/EMERGENCY run owns the workspace admission
 * barrier. The holder itself passes by presenting the same logical run id.
 */
export async function waitForWorkspaceRunAdmission(
  runId?: string,
  signal?: AbortSignal,
): Promise<void> {
  while (true) {
    if (signal?.aborted) {
      throw signal.reason ?? new Error('Run cancelled while waiting for admission.');
    }
    const barrier = barriers.get(barrierKey());
    if (isAuthorizedForBarrier(barrier, runId)) return;

    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        barrier.waiters.delete(wake);
        reject(signal?.reason ?? new Error('Run cancelled while waiting for admission.'));
      };
      barrier.waiters.add(wake);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
}

/**
 * Wait for the current holder and reserve the next barrier in one event-loop
 * step. Callers that need ownership must use this instead of separately
 * waiting and acquiring, which would let two contenders pass the same gap.
 */
export async function acquireWorkspaceRunBarrierWhenAvailable(
  holderRunId: string,
  signal?: AbortSignal,
): Promise<() => void> {
  while (true) {
    if (signal?.aborted) {
      throw signal.reason ?? new Error('Run cancelled while waiting for admission.');
    }
    const barrier = barriers.get(barrierKey());
    if (isAuthorizedForBarrier(barrier, holderRunId)) {
      return acquireWorkspaceRunBarrier(holderRunId);
    }
    await waitForWorkspaceRunAdmission(holderRunId, signal);
  }
}

/**
 * Install a workspace admission barrier. EMERGENCY may forcefully replace an
 * existing holder; stale release callbacks are fenced by a monotonic token.
 */
export function acquireWorkspaceRunBarrier(
  holderRunId: string,
  options: { force?: boolean } = {},
): () => void {
  const key = barrierKey();
  const current = barriers.get(key);
  if (current && current.holderRunId !== holderRunId && !options.force) {
    throw new Error('Another workspace run already owns the admission barrier.');
  }
  const token = (globalCoordinator.__flujoAdmissionBarrierToken ?? 0) + 1;
  globalCoordinator.__flujoAdmissionBarrierToken = token;
  barriers.set(key, {
    holderRunId,
    token,
    waiters: current?.waiters ?? new Set(),
  });
  return () => {
    const active = barriers.get(key);
    if (!active || active.token !== token) return;
    barriers.delete(key);
    for (const wake of active.waiters) wake();
    active.waiters.clear();
  };
}

export interface WorkspaceCancellationReport {
  directRunIds: string[];
  conversationIds: string[];
  personaDispatchIds: string[];
  failures: Array<{ kind: 'direct' | 'persona'; id: string; error: string }>;
}

/**
 * Cancel all active conversations visible from the current workspace.
 *
 * Direct Flow controllers and live state are process-local. Persona dispatch
 * cancellation is durable and uses the dispatcher identity, so queued/running
 * Persona work converges on its existing single terminal record.
 */
export async function cancelAllRunningConversations(input: {
  exceptRunId?: string;
  reason: string;
  timeoutMs?: number;
}): Promise<WorkspaceCancellationReport> {
  const report: WorkspaceCancellationReport = {
    directRunIds: [],
    conversationIds: [],
    personaDispatchIds: [],
    failures: [],
  };
  const timeoutMs = input.timeoutMs ?? 10_000;
  const runs = Array.from(currentRuns().values());

  for (const run of runs) {
    if (
      (run.runId && run.runId === input.exceptRunId)
      || (run.ownerRunId && run.ownerRunId === input.exceptRunId)
    ) {
      continue;
    }
    try {
      run.controller.abort(new Error(input.reason));
      if (run.runId) report.directRunIds.push(run.runId);
      if (run.conversationId) report.conversationIds.push(run.conversationId);
    } catch (error) {
      report.failures.push({
        kind: 'direct',
        id: run.runId ?? run.conversationId ?? run.identity,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const [conversationId, state] of FlowExecutor.conversationStates) {
    if (!state || !ACTIVE_FLOW_STATUSES.has(state.status ?? '')) continue;
    if (state.logicalRunId && state.logicalRunId === input.exceptRunId) continue;
    state.isCancelled = true;
    const scope = state.conversationId ?? conversationId;
    cancelAllToolCalls(scope);
    if (state.logicalRunId && state.logicalRunId !== scope) {
      cancelAllToolCalls(state.logicalRunId);
    }
    clearPendingApprovals(scope);
    if (!report.conversationIds.includes(scope)) report.conversationIds.push(scope);
  }

  try {
    const {
      cancelPersonaFlowDispatchById,
      listPersonaFlowDispatches,
    } = await import('@/backend/services/enduringAgents/personaDispatcher');
    const dispatches = await listPersonaFlowDispatches();
    const active = dispatches.filter((dispatch) =>
      dispatch.state === 'queued'
      || dispatch.state === 'running'
      || dispatch.state === 'waiting'
    );
    const settlements = await Promise.allSettled(active.map(async (dispatch) => {
      const cancelled = await cancelPersonaFlowDispatchById(
        {
          personaId: dispatch.personaId,
          dispatchId: dispatch.id,
          reason: input.reason,
        },
        { waitForCompletion: true, timeoutMs },
      );
      report.personaDispatchIds.push(cancelled.id);
    }));
    settlements.forEach((settlement, index) => {
      if (settlement.status === 'rejected') {
        report.failures.push({
          kind: 'persona',
          id: active[index]?.id ?? 'unknown',
          error: settlement.reason instanceof Error
            ? settlement.reason.message
            : String(settlement.reason),
        });
      }
    });
  } catch (error) {
    report.failures.push({
      kind: 'persona',
      id: 'workspace',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const deadline = Date.now() + timeoutMs;
  while (
    Array.from(currentRuns().values()).some(
      (run) => run.runId !== input.exceptRunId && run.ownerRunId !== input.exceptRunId,
    )
    && Date.now() < deadline
  ) {
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  return report;
}
