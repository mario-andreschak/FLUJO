// Statistics records of one logical run: started, paused and finished.
import { SharedState } from '@/backend/execution/flow/types';
import {
  classifyStatisticsError,
  createStatisticsEvent,
  recordStatisticsEvent,
} from '@/backend/services/statistics';
import { queueSubflowRunOutcome, type SubflowRunner } from '@/backend/execution/flow/subflowRecovery';
import type { FlowRunInput, FlowRunResult } from './runFlowContract';
import { traceSpan } from './turnTrace';
import { currentAccountPrincipal, currentAutomationStarter } from '@/backend/services/accounts/context';
import { describeStatisticsRun, forgetStatisticsRun } from '@/backend/services/statistics/runContext';
import { STATISTICS_WORKSPACE_OWNER } from '@/shared/types/statistics';
import { flowService } from '@/backend/services/flow/index';
import { statisticsRevisionId } from '@/backend/services/statistics/metadata';
import { fileProblemReportTicket } from './problemReportTickets';

/** What the run statistics need from runFlow. `state` returns the run's current state object. */
export type RunStatisticsContext = {
  state: () => SharedState;
  input: FlowRunInput;
  logicalRunId: string;
  effectiveConvId: string;
  startTime: number;
  /** runFlow itself: a finished subflow run resumes its waiting parent with it. */
  runFlow: SubflowRunner;
};

/**
 * Records the run.started, run.paused and run.finished statistics of one
 * logical run, once each, and queues the finished run for subflow recovery.
 * The planned execution and Persona attribution are read when this is
 * created, as runFlow did at that point.
 */
export function createRunStatistics(context: RunStatisticsContext): {
  ensureRunStarted: () => void;
  finalizeRun: (result: Omit<FlowRunResult, 'runId'>) => FlowRunResult;
} {
  const { state, input, logicalRunId, effectiveConvId, startTime, runFlow } = context;
  const created = state();
  const flowSnapshot = () => ({
    id: state().flowId || input.flowId || input.flowDefinition?.id || input.modelName || 'unknown',
    name: state().statisticsFlowName ?? state().flowSnapshot?.name ?? input.flowDefinition?.name,
  });
  const plannedExecution = created.plannedExecutionId
    ? {
        id: created.plannedExecutionId,
        name: created.statisticsPlannedExecutionName,
      }
    : undefined;
  const runPersonaAttribution = created.personaAttribution
    ? { ...created.personaAttribution }
    : undefined;
  // Lineage: the spawning run's logical id travels with every lifecycle record
  // so a child run can be rolled up under its parent without in-memory state.
  const runRevisions = () => (state().statisticsFlowRevisionId
    ? { flowRevisionId: state().statisticsFlowRevisionId }
    : undefined);
  // Every record names the run's agent, chat and person, so work past midnight or after a restart counts for them.
  const startedAt = () => state().statisticsRunStartedAt ?? startTime;
  const describeRun = () => describeStatisticsRun(logicalRunId, {
    context: {
      source: input.source,
      flow: flowSnapshot(),
      plannedExecution,
      conversationId: effectiveConvId,
      personId: currentAccountPrincipal()?.userId ?? currentAutomationStarter() ?? STATISTICS_WORKSPACE_OWNER,
      parentRunId: state().parentRunId,
      flowRevisionId: state().statisticsFlowRevisionId,
      startedAt: new Date(startedAt()).toISOString(),
    },
    ...(runPersonaAttribution ? { personaAttribution: runPersonaAttribution } : {}),
  });
  const ensureRunStarted = () => {
    describeRun();
    if (state().statisticsRunStarted) return;
    recordStatisticsEvent(createStatisticsEvent({
      type: 'run.started',
      timestamp: new Date(startedAt()).toISOString(),
      runId: logicalRunId,
      source: input.source,
      flow: flowSnapshot(),
      plannedExecution,
      conversationId: effectiveConvId,
      parentRunId: state().parentRunId,
      revisions: runRevisions(),
      ...(runPersonaAttribution ? { personaAttribution: runPersonaAttribution } : {}),
    }));
    state().statisticsRunStarted = true;
  };

  const finalizeRun = (result: Omit<FlowRunResult, 'runId'>): FlowRunResult => {
    ensureRunStarted();
    const durationMs = Math.max(0, Date.now() - startedAt());
    if (result.status === 'awaiting_tool_approval' || result.status === 'paused_debug') {
      recordStatisticsEvent(createStatisticsEvent({
        type: 'run.paused',
        runId: logicalRunId,
        source: input.source,
        flow: flowSnapshot(),
        plannedExecution,
        pauseKind: result.status === 'paused_debug' ? 'debug' : 'approval',
        durationMs,
        parentRunId: state().parentRunId,
        revisions: runRevisions(),
        ...(runPersonaAttribution ? { personaAttribution: runPersonaAttribution } : {}),
      }));
    } else if (!state().statisticsRunFinished) {
      const outcome = state().isCancelled
        ? 'cancelled' as const
        : result.status === 'error'
          ? 'error' as const
          : result.status === 'capped' || state().capped
            ? 'capped' as const
            : 'completed' as const;
      recordStatisticsEvent(createStatisticsEvent({
        type: 'run.finished',
        runId: logicalRunId,
        source: input.source,
        flow: flowSnapshot(),
        plannedExecution,
        outcome,
        durationMs,
        parentRunId: state().parentRunId,
        revisions: runRevisions(),
        ...(runPersonaAttribution ? { personaAttribution: runPersonaAttribution } : {}),
        errorClass: outcome === 'error' ? classifyStatisticsError(result.error) : undefined,
        usage: result.usage ? {
          inputTokens: result.usage.promptTokens,
          outputTokens: result.usage.completionTokens,
          totalTokens: result.usage.totalTokens,
          cachedInputTokens: result.usage.cacheReadTokens,
          cacheWriteTokens: result.usage.cacheWriteTokens,
        } : undefined,
      }));
      state().statisticsRunFinished = true;
      // A finished run files what it reported as one ticket per conversation; never awaited.
      void fileProblemReportTicket(state());
    }
    const reports = state().problemReports;
    const finalized = { ...result, runId: logicalRunId, ...(reports?.length ? { problemReports: reports } : {}) };
    forgetStatisticsRun(logicalRunId);
    queueSubflowRunOutcome(finalized, runFlow);
    return finalized;
  };

  return { ensureRunStarted, finalizeRun };
}

/**
 * Fills in the flow name and the opaque revision fingerprint the run
 * statistics record, from the pinned snapshot or the saved flow. Best-effort:
 * a failed read leaves them unset; the flow id stays authoritative.
 */
export async function resolveRunFlowRevision(sharedState: SharedState): Promise<void> {
  if (
    sharedState.flowId
    && (!sharedState.statisticsFlowName || !sharedState.statisticsFlowRevisionId)
  ) {
    try {
      const executionFlow = sharedState.flowSnapshot
        ?? await flowService.getFlow(sharedState.flowId);
      sharedState.statisticsFlowName ??= executionFlow?.name;
      // Opaque, installation-local fingerprint of the execution configuration
      // (graph plus node configuration). Statistics store only the fingerprint;
      // the conversation's snapshot separately preserves its definition.
      if (executionFlow && !sharedState.statisticsFlowRevisionId) {
        sharedState.statisticsFlowRevisionId = await traceSpan('stats.revisionId', () => statisticsRevisionId('flow', {
          id: executionFlow.id,
          nodes: executionFlow.nodes,
          edges: executionFlow.edges,
        }));
      }
    } catch {
      // Snapshot names are best-effort; the stable flow id remains authoritative.
    }
  }
}
