// Unattended runs: keep a run going when a step ends on plain text.
import { createLogger } from '@/utils/logger';
import type { EmitFn } from '@/shared/types/execution/events';
import type { SharedState } from '@/backend/execution/flow/types';
import { flowService } from '@/backend/services/flow/index';
import type { Flow } from '@/shared/types/flow';
import { pushStepNotice } from './flujoControlMessage';
import { addProblemReport, offersReportProblem } from './handlers/reportProblemTool';
import { waitForRetryWindow } from './retryAfter';

const log = createLogger('backend/execution/flow/unattendedDriveForward');

const FIRST_NUDGE_PAUSE_MS = 1_000;
const MAX_NUDGE_PAUSE_MS = 5 * 60_000;

export interface UnattendedProgress {
  answer: string;
  pauseMs: number;
}

export type UnattendedOutcome = 'advanced' | 'nudged' | 'complete';

/**
 * The reminder for a step that ended without handing off while nobody
 * watches: it names the step's hand-off tools and, where offered, the way to
 * report a blocker. Plain facts, no capitals (#1701).
 */
export function unattendedNudgeText(state: SharedState, forwardTargets: readonly string[]): string {
  const handoffTools = Object.entries(state.handoffNameMap ?? {})
    .filter(([, targetId]) => forwardTargets.includes(targetId))
    .map(([toolName]) => toolName)
    .sort();
  const route = handoffTools.length > 0
    ? `Hand off with one of your hand-off tools (${handoffTools.join(', ')}) when this step is done.`
    : 'Hand off with one of your hand-off tools when this step is done.';
  const report = offersReportProblem(state) ? ' If something blocks you, call report_problem and say what.' : '';
  return 'You ended your turn without handing off. This run goes on without a person, so it cannot stop at this step. '
    + `${route}${report} No one is waiting on this run; take the rounds you need within the limits shown.`;
}

/**
 * A step that still did not hand off after its reminder: the run ends there,
 * marked stalled and with a problem report, instead of passing as a success.
 */
function markCircle(state: SharedState, nodeId: string, label: unknown): void {
  state.stalled = { nodeId };
  const step = typeof label === 'string' && label.trim() ? label.trim() : undefined;
  addProblemReport(state, {
    kind: 'other',
    detail: `${step ? `“${step}”` : 'A step'} gave the same answer again without choosing a route. The run stopped because the step is in a real circle.`,
    systemDetail: { kind: 'step_circle', ...(step ? { step } : {}) },
    canContinue: false,
    nodeId,
  });
}

/**
 * Unattended drive-forward (issue #218). Called when a step returned
 * FINAL_RESPONSE_ACTION (a Process node ended its turn on plain text with no
 * tool call / handoff). In a normal run that silently completes the flow — a
 * problem for headless runs where the model "narrates and stops" instead of
 * handing off, leaving the flow dead halfway (labels not moved, no commit,
 * status reported as success). In UNATTENDED mode:
 *   - exactly ONE forward (non-returning) control successor  -> auto-advance to
 *     it (the author's unambiguous continuation);
 *   - MORE THAN ONE                                          -> re-prompt the
 *     model with growing pauses until it chooses or repeats the same answer;
 *   - ZERO (a genuine leaf, e.g. a simple answer flow)       -> complete as
 *     today.
 * "Forward" excludes explicit bidirectional back-edges AND one-way terminal
 * Subflows (both return to their caller rather than progress toward a finish),
 * plus MCP/resource attachments. Only Process nodes are driven; a Finish node
 * reaching FINAL_RESPONSE_ACTION completes normally.
 */
export async function unattendedDriveForward(
  state: SharedState,
  emit: EmitFn,
  nudges: Map<string, UnattendedProgress>,
): Promise<UnattendedOutcome> {
  if (!state.unattended) return 'complete';

  const nodeId = state.currentNodeId;
  if (!nodeId) return 'complete';

  let flow: Flow | undefined;
  try {
    flow = state.flowSnapshot
      ?? (state.flowId ? (await flowService.getFlow(state.flowId)) ?? undefined : undefined);
  } catch (err) {
    log.debug('[Unattended] flow load failed; completing normally', { err });
    return 'complete';
  }
  if (!flow) return 'complete';

  const node = flow.nodes?.find(n => n.id === nodeId);
  // Only Process nodes stall on plain text. A finish node (or anything else)
  // reaching here means the flow genuinely ended — complete normally.
  if (!node || node.type !== 'process') return 'complete';

  const flowNodes = flow.nodes ?? [];
  const flowEdges = flow.edges ?? [];
  const mcpNodeIds = new Set(flowNodes.filter(n => n.type === 'mcp').map(n => n.id));

  // Mirror FlowConverter's control-successor rules. A Subflow has an explicit
  // onward path when it authors a non-attachment outgoing edge, or when a
  // bidirectional edge pointing at it supplies a reverse successor. Without
  // either, Process -> Subflow is an implicit call/return and must not be
  // mistaken for unattended forward progress.
  const hasRuntimeControlSuccessor = (subflowId: string): boolean =>
    flowEdges.some((edge) => {
      const data = edge.data as { edgeType?: string; bidirectional?: boolean } | undefined;
      const attachment =
        edge.type === 'mcpEdge' ||
        data?.edgeType === 'mcp' ||
        data?.edgeType === 'resource';
      if (attachment) return false;
      return edge.source === subflowId || (edge.target === subflowId && data?.bidirectional === true);
    });

  const isImplicitReturningSubflow = (targetId: string): boolean => {
    const target = flowNodes.find(candidate => candidate.id === targetId);
    return target?.type === 'subflow' && !hasRuntimeControlSuccessor(targetId);
  };

  const forwardTargets = Array.from(
    new Set(
      flowEdges
        .filter(e =>
          e.source === nodeId &&
          e.type !== 'mcpEdge' &&
          (e.data as { edgeType?: string; bidirectional?: boolean } | undefined)?.edgeType !== 'mcp' &&
          (e.data as { edgeType?: string; bidirectional?: boolean } | undefined)?.edgeType !== 'resource' &&
          (e.data as { edgeType?: string; bidirectional?: boolean } | undefined)?.bidirectional !== true &&
          !mcpNodeIds.has(e.target) &&
          !isImplicitReturningSubflow(e.target),
        )
        .map(e => e.target),
    ),
  ).filter(t => flowNodes.some(n => n.id === t));

  if (forwardTargets.length === 1) {
    const nextNodeId = forwardTargets[0];
    log.info(
      `[Unattended] Process node ${nodeId} ended on plain text; auto-advancing to sole forward successor ${nextNodeId} for conv ${state.conversationId}.`,
    );
    const fromNodeId = state.currentNodeId;
    state.currentNodeId = nextNodeId;
    state.handoffRequested = undefined;
    nudges.delete(nodeId);
    emit({
      type: 'handoff',
      from: fromNodeId ? { nodeId: fromNodeId } : undefined,
      toNodeId: nextNodeId,
      edgeId: `unattended-auto:${nodeId}->${nextNodeId}`,
    });
    return 'advanced';
  }

  if (forwardTargets.length > 1) {
    const answer = typeof state.lastResponse === 'string' ? state.lastResponse.trim() : '';
    const previous = nudges.get(nodeId);
    if (previous?.answer === answer) {
      log.warn(`[Unattended] Process node ${nodeId} repeated the same answer without choosing a route.`);
      markCircle(state, nodeId, node.data?.label);
      return 'complete';
    }
    if (previous) {
      const waited = await waitForRetryWindow(previous.pauseMs, {
        signal: state.abortSignal,
        shouldAbort: () => Boolean(state.isCancelled),
      });
      if (waited === 'aborted') return 'complete';
    }
    nudges.set(nodeId, {
      answer,
      pauseMs: Math.min(MAX_NUDGE_PAUSE_MS, (previous?.pauseMs ?? FIRST_NUDGE_PAUSE_MS) * 2),
    });
    log.info(`[Unattended] Process node ${nodeId} ended on plain text with ${forwardTargets.length} forward successors; asking it to choose a route.`);
    pushStepNotice(state, 'unattended_nudge', unattendedNudgeText(state, forwardTargets), nodeId);
    return 'nudged';
  }

  // Zero forward successors: a genuine leaf. Nothing to drive to — complete.
  return 'complete';
}
