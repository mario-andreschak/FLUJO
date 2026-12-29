import { EndedByAutomationError } from '@/backend/execution/flow/cancellation';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { isHeldBack, waitForWorkspaceRunAdmission, type Passing } from '@/backend/execution/flow/runBarrier';
import { clearPendingApprovals } from '@/backend/execution/flow/toolApprovalRegistry';
import { cancelAllToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import { clearPendingQuestions } from '@/backend/services/questionRegistry';
import { clearPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { CallStopped } from '@/shared/utils/stoppedCall';
import type { AloneAutomation } from '@/shared/types/execution/events';
import { getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';

const ACTIVE_FLOW_STATUSES = new Set([
  'running',
  'awaiting_tool_approval',
  'paused_debug',
]);

interface CancellableRun {
  identity: string;
  workspace: string;
  runId?: string;
  conversationId?: string;
  controller: AbortController;
}

const globalCoordinator = globalThis as typeof globalThis & {
  __flujoCancellableRuns?: Map<string, Map<string, CancellableRun>>;
};

const runRegistries = globalCoordinator.__flujoCancellableRuns
  ?? (globalCoordinator.__flujoCancellableRuns = new Map());

function runsKey(): string {
  return workspaceCacheKey('cancellable-runs');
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
  bindConversation?: (conversationId: string) => void;
  release: () => void;
}

/**
 * Register every runFlow invocation so workspace EMERGENCY cancellation can
 * actively abort provider/tool work instead of only preventing the next loop.
 */
export async function registerCancellableRun(input: {
  runId?: string;
  conversationId?: string;
  personaAttribution?: Passing['personaAttribution'];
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
    if (!isHeldBack(input)) {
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
      const entry: CancellableRun = {
        identity,
        workspace: getCurrentWorkspace(),
        runId: input.runId,
        conversationId: input.conversationId,
        controller,
      };
      runs.set(identity, entry);
      return {
        signal: controller.signal,
        bindConversation: (conversationId: string) => {
          if (!entry.conversationId) entry.conversationId = conversationId;
        },
        release: () => {
          const active = runRegistries.get(key);
          active?.delete(identity);
          if (active?.size === 0) runRegistries.delete(key);
        },
      };
    }
    await waitForWorkspaceRunAdmission(input, input.signal);
  }
}

/** A runFlow invocation for this conversation is registered and still going. */
export function hasRegisteredRun(conversationId: string): boolean {
  for (const run of currentRuns().values()) {
    if (run.conversationId === conversationId) return true;
  }
  return false;
}

/** The runs that go on right now, in every workspace. */
export function runsGoingOn(): Array<Pick<CancellableRun, 'workspace' | 'conversationId'>> {
  return [...runRegistries.values()].flatMap((runs) => [...runs.values()]);
}

/** Ends the runs of one conversation that go on right now, with this reason. */
export function abortConversationRuns(conversationId: string, reason: Error): boolean {
  let aborted = false;
  for (const run of currentRuns().values()) {
    if (run.conversationId !== conversationId || run.controller.signal.aborted) continue;
    run.controller.abort(reason);
    aborted = true;
  }
  return aborted;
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
  /** The EMERGENCY automation that ends the work. */
  by?: AloneAutomation;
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
  const stopped = input.by ? new EndedByAutomationError(input.by) : new CallStopped('emergency');

  for (const run of runs) {
    if (run.runId && run.runId === input.exceptRunId) continue;
    try {
      run.controller.abort(stopped);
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

  for (const [conversationId, state] of getConversationStates()) {
    if (!state || !ACTIVE_FLOW_STATUSES.has(state.status ?? '')) continue;
    if (state.logicalRunId && state.logicalRunId === input.exceptRunId) continue;
    state.isCancelled = true;
    const scope = state.conversationId ?? conversationId;
    cancelAllToolCalls(scope, stopped);
    if (state.logicalRunId && state.logicalRunId !== scope) {
      cancelAllToolCalls(state.logicalRunId, stopped);
    }
    clearPendingApprovals(scope);
    clearPendingQuestions(scope);
    clearPendingElicitations(scope);
    if (!report.conversationIds.includes(scope)) report.conversationIds.push(scope);
  }

  try {
    const {
      cancelPersonaFlowDispatchById,
      listPersonaFlowDispatches,
    } = await import('@/backend/services/enduringAgents/personaDispatcher');
    const dispatches = await listPersonaFlowDispatches(undefined, ({ state }) => state === 'open');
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
    Array.from(currentRuns().values()).some((run) => run.runId !== input.exceptRunId)
    && Date.now() < deadline
  ) {
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  return report;
}
