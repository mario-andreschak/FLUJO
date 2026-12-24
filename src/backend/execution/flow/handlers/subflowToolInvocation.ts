import { createLogger } from '@/utils/logger';
import {
  ToolDefinition,
  SubflowNodePrepResult,
  SubflowLanePlan,
  SubflowNodeProperties,
} from '../types';
import { EmitFn, NodeRef } from '@/shared/types/execution/events';
import { isSubflowToolName, SUBFLOW_TOOL_PREFIX } from '@/shared/utils/handoffNaming';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { flowService } from '@/backend/services/flow/index';
import {
  classifyStatisticsError,
  createStatisticsEvent,
  recordStatisticsEvent,
} from '@/backend/services/statistics';
import {
  newStatisticsInvocationId,
  startStatisticsTimer,
} from '@/backend/services/statistics/metadata';
import type { StatisticsSubflowOutcome } from '@/shared/types/statistics';
import { pinnedSubflowDefinition } from '../subflowDependencies';
import { subflowExecutionAuthority } from '../executionAuthority';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { normalizeSessionKey, normalizeSessionTurnCap } from '../sessionManagement';
import { retainConsumedSubflowOutput, isSubflowOutputPressureError } from '../subflowOutputBudget';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { emptyBriefError } from '../handoffArgumentCheck';
import { requireApprovalOf } from '../toolApprovalGate';
import { addProblemReport } from './reportProblemTool';
import { checklistFrom, linkHandedDownTodo, settleHandedDownTodo, unfinishedItems, withChecklist } from '../handedDownTodos';
import { HANDED_DOWN_CHECKLIST_PROPERTIES } from '../handedDownTodoSchema';

/**
 * Callable-subflow TOOL invocation (issue #385, deferred Part B of #359).
 *
 * Every connected Subflow is advertised as a `call_subflow_<slug>` tool,
 * alongside its graph handoff and background launch tools. No setting or
 * per-node mode is required (see ProcessNode.generateHandoffTools).
 * Calling it does NOT transition the engine graph: it runs the target
 * Subflow's underlying flow INLINE, right here inside the tool call, through
 * the SAME bounded lane engine a parallel/spawn Subflow uses
 * (`runSubflowLanes()`, extracted from SubflowNode.execJobs), and hands the
 * structured `SubflowLaneResult[]` JSON straight back to the calling model —
 * so the model stays on its current node and keeps working with the answer.
 *
 * Dispatch mirrors the existing `question` / `todo` / `write_resource`
 * synthetic tools: a deterministic ToolDefinition offered per connected
 * target, executed by name in BOTH tool loops — ModelHandler.processToolCalls
 * (request/response path) and via `localToolExecutors` (self-orchestrating
 * Claude-subscription / Codex adapters).
 *
 * v1 scope is intentionally narrow: one call runs the target's configured
 * `subflowId` ONCE as a single lane (no fan-out/map-over-list/queueing — those
 * remain handoff-only Subflow features). It has no checkpointed graph join: no graph
 * transition means no durable join record is attached, so a mid-call crash
 * (process restart) simply loses the in-flight call; the model/caller must
 * retry. Saved child conversation memory still applies to repeat calls within
 * a persisted parent run. Full checkpointed resumability remains deferred.
 */

const log = createLogger('backend/flow/execution/handlers/subflowToolInvocation');

export { isSubflowToolName, SUBFLOW_TOOL_PREFIX };

/** A minimal reference to a Subflow node advertised as a `call_subflow_*` tool. */
export interface SubflowToolTargetRef {
  id: string;
  label: string;
}

/**
 * Build the `call_subflow_<slug>` tool definition for one tool-mode Subflow
 * target. Mirrors the `acceptsCallerSpawn` shape of a handoff tool (a `task`
 * parameter), but v1 tool-mode never queues — each call is one immediate,
 * synchronous (from the model's perspective) run.
 */
export function buildSubflowTool(
  toolName: string,
  target: SubflowToolTargetRef,
  description: string,
  taskMandatory: boolean,
  sessionScope?: SubflowNodeProperties['sessionScope'],
): ToolDefinition {
  return {
    name: toolName,
    description:
      `${description}\n\n` +
      `Calling this runs the "${target.label}" subflow now and returns its result as JSON ` +
      '(success, output or error per lane); you stay on this step and can keep working with the answer. ' +
      'Saved child conversation memory applies when configured. A call cut off by a restart is not resumed, so call it again.',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: taskMandatory
            ? 'Task for this subflow call. It has no input of its own, so a call without a task is refused.'
            : "Task/instruction for this subflow call. Optional; omitted falls back to the subflow's configured input.",
        },
        ...HANDED_DOWN_CHECKLIST_PROPERTIES,
        ...(sessionScope === 'per-key' ? { sessionKey: {
          type: 'string', minLength: 1, maxLength: 128,
          description: 'Stable child-conversation handle. Equal keys resume the same child; this overrides the saved key template.',
        } } : {}),
      },
      required: taskMandatory ? ['task'] : [],
    },
  };
}

export interface SubflowToolCallOutcome {
  success: boolean;
  data?: unknown;
  error?: string;
  errorDetails?: Record<string, unknown>;
}

/**
 * Best-effort child run correlation. Lane results carry a durable child
 * conversation/run id on some paths and nothing on others; a missing id stays
 * ABSENT rather than being invented.
 */
function childRunIdOf(result: unknown): string | undefined {
  const lanes = (result as { lanes?: unknown })?.lanes;
  if (!Array.isArray(lanes) || lanes.length === 0) return undefined;
  const lane = lanes[0] as Record<string, unknown> | undefined;
  for (const key of ['runId', 'conversationId', 'childConversationId']) {
    const value = lane?.[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * Execute one `call_subflow_<slug>` tool call: resolve the tool NAME back to a
 * target Subflow node id via the live SharedState's `subflowToolNameMap`
 * (populated by ProcessNode.generateHandoffTools), load that node's
 * configuration from the CURRENT flow, build a single-lane plan, run it
 * through `runSubflowLanes()`, and return a structured JSON-able result.
 *
 * Guarded the same way a normal Subflow child is: `runFlow` itself stops flows
 * that start each other in a circle, so tool-mode calls cannot recurse forever.
 *
 * Reads the LIVE SharedState via `FlowExecutor.conversationStates` (same
 * pattern as `todoTool.executeTodoTool`) rather than requiring the caller to
 * thread a full SharedState — or a name -> node-id map — through: both
 * dispatch sites (ModelHandler's request/response `processToolCalls` and its
 * `localToolExecutors` map for self-orchestrating adapters) only have the
 * called tool's `name` and a `conversationId` in scope.
 */
export async function executeSubflowToolCall(
  name: string,
  args: Record<string, unknown>,
  ctx: {
    conversationId?: string;
    emit?: EmitFn;
    toolCallId?: string;
  },
): Promise<SubflowToolCallOutcome> {
  const { conversationId, emit, toolCallId } = ctx;
  // Parent-side subflow telemetry. The CHILD run reports its own lifecycle under
  // its own runId, so this record never inflates logical-run counts; it measures
  // the call itself (resolution wait plus inline execution).
  const invocationTimer = startStatisticsTimer();
  let telemetry: {
    parentRunId: string;
    node?: { id: string; name?: string };
    subflow: { id: string; name?: string };
    invocationId: string;
    waitMs: number;
  } | undefined;
  const recordSubflowOutcome = (
    outcome: StatisticsSubflowOutcome,
    details?: { error?: unknown; childRunId?: string },
  ): void => {
    if (!telemetry) return;
    const context = telemetry;
    // Exactly ONE terminal record per logical invocation.
    telemetry = undefined;
    try {
      const executionMs = Math.max(0, invocationTimer.elapsedMs() - context.waitMs);
      recordStatisticsEvent(createStatisticsEvent({
        type: 'subflow.invocation',
        runId: context.parentRunId,
        node: context.node,
        subflow: context.subflow,
        mode: 'inline',
        invocationId: context.invocationId,
        childRunId: details?.childRunId,
        outcome,
        durationMs: executionMs,
        waitMs: context.waitMs,
        phases: { subflowWait: context.waitMs, subflowExecution: executionMs },
        errorClass: outcome === 'error' ? classifyStatisticsError(details?.error) : undefined,
      }));
    } catch {
      // Metadata instrumentation never changes a subflow call's behaviour.
    }
  };

  try {
    if (!conversationId) {
      return { success: false, error: 'No active conversation to run the subflow tool call in.' };
    }
    const sharedState = getConversationStates().get(conversationId);
    if (!sharedState) {
      return { success: false, error: 'Live conversation state not found for the subflow tool call.' };
    }
    // This synthetic path constructs its own SubflowNodePrepResult and skips
    // SubflowNode.prep. Until the owner can issue child authority, refuse it
    // before projecting the task or looking up any child flow.
    if (sharedState.executionExtensionContext || isExecutionProtectedState(sharedState)) {
      return { success: false, error: 'execution_subflow_child_authority_required' };
    }
    const targetNodeId = sharedState.subflowToolNameMap?.[name];
    if (!targetNodeId) {
      return { success: false, error: `Unknown call_subflow tool "${name}" — no matching target node.` };
    }
    const flow = await agentOfChat(sharedState);
    const flowNode = flow?.nodes.find((n) => n.id === targetNodeId);
    const props = flowNode?.data?.properties as SubflowNodeProperties | undefined;
    const subflowId = props?.subflowId;
    if (!subflowId) {
      return { success: false, error: 'Target subflow node has no configured subflowId.' };
    }

    const pinned = pinnedSubflowDefinition({ personaAttribution: sharedState.personaAttribution, parentFlowSnapshot: sharedState.flowSnapshot, nodeId: targetNodeId }, subflowId);
    let subflowName: string | undefined;
    try {
      subflowName = pinned.flowDefinition?.name ?? (await flowService.getFlow(subflowId))?.name;
    } catch (err) {
      log.warn('Could not resolve subflow display name; continuing without it', { err });
    }

    const rawTask = typeof args?.task === 'string' ? args.task.trim() : '';
    const task = rawTask.length > 0 ? rawTask : undefined;
    const isolatedMessage = task ?? props?.promptTemplate;
    if (props?.inputMode === 'isolated' && !isolatedMessage?.trim()) {
      return { success: false, error: emptyBriefError('task', name) };
    }
    const checklist = checklistFrom(args?.checklist);
    if (checklist && 'error' in checklist) return { success: false, error: checklist.error };
    let childConversationId: string | undefined;

    const waitingChildId = toolCallId ? sharedState.helperCalls?.[toolCallId] : undefined;
    const lane: SubflowLanePlan = {
      subflowId,
      subflowName,
      ...(waitingChildId ? { conversationId: waitingChildId, goesOn: true } : {}),
      ...(isolatedMessage ? { input: { prompt: isolatedMessage } } : {}),
      laneTitle: buildConversationTitle(isolatedMessage ?? subflowName ?? 'Subflow call'),
      callerSessionKey: normalizeSessionKey(args?.sessionKey),
    };

    const depth = (sharedState.runDepth ?? 0) + 1;
    const nodeRef: NodeRef = {
      nodeId: targetNodeId,
      nodeName: flowNode?.data?.label,
      nodeType: 'subflow',
    };

    const prepResultLike: SubflowNodePrepResult = {
      nodeId: targetNodeId,
      nodeType: 'subflow',
      subflowId,
      subflowName,
      nodeName: flowNode?.data?.label,
      depth,
      chainDepth: sharedState.chainDepth,
      parentRunId: sharedState.conversationId,
      plannedExecutionId: sharedState.plannedExecutionId,
      personaAttribution: sharedState.personaAttribution,
      executionAuthority: subflowExecutionAuthority(sharedState.executionAuthority),
      parentFlowSnapshot: sharedState.flowSnapshot,
      requireApproval: requireApprovalOf(sharedState.requireApproval),
      approvalConversationId: sharedState.approvalConversationId ?? (sharedState.ephemeral ? undefined : conversationId),
      onApprovalRequired: sharedState.onApprovalRequired,
      toolCallId,
      // Inline calls have no durable graph join. Persist only when the saved
      // memory policy resolves a reusable child, respecting explicit no-save.
      persistConversation: false,
      sessionScope: props?.sessionScope,
      sessionKeyTemplate: props?.sessionKey,
      sessionInputMode: props?.sessionInputMode ?? 'resume',
      sessionTurnCap: normalizeSessionTurnCap(props?.sessionTurnCap),
      showSteps: true,
      emit,
      lanes: [lane],
      concurrencyLimit: 1,
      joinSeparator: '\n\n',
      errorStrategy: 'collect-all',
    };

    // Lazy import breaks the same static cycle SubflowNode.execCore avoids:
    // .../nodes/SubflowNode -> runFlow -> FlowExecutor -> ... -> nodes.
    const { runFlow } = await import('../runFlow');
    const { runSubflowLanes, resolveSubflowSessionKeys } = await import('../nodes/SubflowNode');
    if (prepResultLike.sessionScope === 'per-key') {
      await resolveSubflowSessionKeys(prepResultLike, sharedState, targetNodeId);
    }
    prepResultLike.persistConversation = !sharedState.ephemeral && props?.saveConversation !== false
      && (props?.sessionScope === 'per-run'
        || (props?.sessionScope === 'per-key' && Boolean(prepResultLike.lanes?.[0]?.sessionKey)));

    if (sharedState.logicalRunId) {
      telemetry = {
        parentRunId: sharedState.logicalRunId,
        node: {
          id: targetNodeId,
          ...(flowNode?.data?.label ? { name: flowNode.data.label } : {}),
        },
        subflow: { id: subflowId, ...(subflowName ? { name: subflowName } : {}) },
        invocationId: newStatisticsInvocationId(),
        // Everything before the child starts is queue/resolution wait.
        waitMs: invocationTimer.elapsedMs(),
      };
    }

    const result = await runSubflowLanes(
      prepResultLike,
      // A handed-down checklist (#1706): the child's list starts with it and an item of this agent's list follows it.
      withChecklist(runFlow, checklist, (childId) => {
        childConversationId = childId;
        linkHandedDownTodo({ parentConversationId: conversationId, childConversationId: childId, childName: subflowName ?? flowNode?.data?.label, task: isolatedMessage ?? '', checklist: checklist!, todoItem: args?.todoItem });
      }),
      nodeRef,
      isolatedMessage ? { prompt: isolatedMessage } : { prompt: '' },
    );
    retainConsumedSubflowOutput(result);
    for (const lane of result.lanes ?? []) {
      for (const report of lane.problemReports ?? []) addProblemReport(sharedState, { ...report, nodeId: report.nodeId ?? targetNodeId });
    }
    const unfinished = childConversationId ? unfinishedItems(childConversationId) : [];
    if (childConversationId) settleHandedDownTodo(conversationId, childConversationId);

    recordSubflowOutcome(
      sharedState.isCancelled
        ? 'cancelled'
        : result.success ? 'completed' : 'error',
      { error: result.error, childRunId: childRunIdOf(result) },
    );

    return {
      success: result.success,
      data: {
        success: result.success,
        outputText: result.outputText,
        error: result.error,
        lanes: result.lanes,
        ...(unfinished.length ? { unfinishedChecklist: unfinished } : {}),
      },
      error: result.success ? undefined : result.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    recordSubflowOutcome('error', { error: err });
    log.warn('call_subflow tool execution failed', { toolName: name, err: message });
    return { success: false, error: message, ...(isSubflowOutputPressureError(err) ? { errorDetails: err.details } : {}) };
  }
}
