import { createLogger } from '@/utils/logger';
import type { EmitFn, NodeRef } from '@/shared/types/execution/events';
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';
import {
  createTask,
  getTask,
  listTasks,
  requestCancel,
  toTaskHandle,
} from '@/backend/services/subflowTasks';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { flowService } from '@/backend/services/flow';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import {
  classifyStatisticsError,
  createStatisticsEvent,
  recordStatisticsEvent,
} from '@/backend/services/statistics';
import {
  newStatisticsInvocationId,
  startStatisticsTimer,
} from '@/backend/services/statistics/metadata';
import { knownStatisticsRun, type KnownRun } from '@/backend/services/statistics/runContext';
import type { StatisticsSubflowOutcome } from '@/shared/types/statistics';
import type { SubflowLanePlan, SubflowNodePrepResult, SubflowNodeProperties, ToolDefinition } from '../types';
import { bindToCurrentWorkspace, DEFAULT_WORKSPACE, getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { runInWriteChain } from '@/utils/storage/backend';
import { assertFlowExecutionCurrent, commitFlowDurableMutation, rethrowFlowExecutionAuthorityError, subflowExecutionAuthority } from '../executionAuthority';
import { pinnedSubflowDefinition } from '../subflowDependencies';
import { runBackgroundChildJob, WAITING_FOR_A_PLACE } from '../backgroundChildJob';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { backgroundPlaceDiagnostics } from '../backgroundPlaces';
import { agentCapacityNow } from '../agentCapacityNow';
import { loadConversationState } from '../loadConversationState';
import { stopChat } from '../stopChat';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { outsideAntigravityRun } from '@/backend/services/model/adapters/antigravitySignIn';
import { taskTiming } from '@/backend/services/subflowTasks/timing';
import { emptyBriefError } from '../handoffArgumentCheck';
import { checklistFrom, linkHandedDownTodo, withChecklist } from '../handedDownTodos';
import { HANDED_DOWN_CHECKLIST_PROPERTIES } from '../handedDownTodoSchema';

const log = createLogger('backend/flow/execution/handlers/subflowDetachedInvocation');
export const SUBFLOW_DETACHED_TOOL_PREFIX = 'start_subflow_';

export interface DetachedJobEntry { controller: AbortController; promise: Promise<void>; }
const runtime = globalThis as typeof globalThis & { __flujoDetachedJobs?: Map<string, DetachedJobEntry> };
export const detachedJobRegistry = runtime.__flujoDetachedJobs ??= new Map<string, DetachedJobEntry>();

/** Registry key of a running background job, so a task cancel can stop it. */
export function detachedJobKey(taskId: string): string {
  return getCurrentWorkspace() === DEFAULT_WORKSPACE ? taskId : workspaceCacheKey(taskId);
}

export function buildDetachedSubflowTool(
  name: string,
  target: { id: string; label: string },
  description: string,
  taskMandatory: boolean,
): ToolDefinition {
  return {
    name,
    description: `${description}\n\nStarts "${target.label}" in the background and returns a task handle at once, so you can keep working while it runs. When many children already work, it waits for a free place (its status says so) and starts by itself. subflow_send_message steers it or answers it, subflow_wait waits for news, subflow_task_get reads its result and subflow_task_cancel stops it.`,
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: taskMandatory ? 'Task for the background job. The subflow has no input of its own, so a start without a task is refused.' : 'Optional task; defaults to the subflow configuration.' },
        ...HANDED_DOWN_CHECKLIST_PROPERTIES,
      },
      required: taskMandatory ? ['task'] : [],
    },
  };
}

/**
 * Parent-side telemetry context for a DETACHED subflow call.
 *
 * The parent run id and the durable child conversation id are captured at spawn
 * time, so the call can still be correlated after the parent run has ended and
 * without relying on in-memory state. So is what the parent run is about: its
 * call still counts for its agent, chat and person when the helper ends days later.
 */
interface DetachedSubflowTelemetry {
  parentRunId?: string;
  parentRun?: KnownRun;
  invocationId: string;
  subflow: { id: string; name?: string };
  node?: { id: string; name?: string };
  childRunId?: string;
}

async function runDetachedJob(
  task: SubflowTaskRecord,
  prep: SubflowNodePrepResult,
  nodeRef: NodeRef,
  input: { prompt: string },
  controller: AbortController,
  telemetry?: DetachedSubflowTelemetry,
  checklist?: string[],
): Promise<void> {
  const timer = startStatisticsTimer();
  let recorded = false;
  // Detached calls never make the parent wait, so there is no wait phase; the
  // duration is the child's own execution time observed by the launcher.
  const record = (outcome: StatisticsSubflowOutcome, error?: unknown): void => {
    if (!telemetry?.parentRunId || recorded) return;
    recorded = true;
    try {
      const durationMs = timer.elapsedMs();
      recordStatisticsEvent(createStatisticsEvent({
        type: 'subflow.invocation',
        runId: telemetry.parentRunId,
        run: telemetry.parentRun?.context,
        personaAttribution: telemetry.parentRun?.personaAttribution,
        node: telemetry.node,
        subflow: telemetry.subflow,
        mode: 'detached',
        invocationId: telemetry.invocationId,
        childRunId: telemetry.childRunId,
        outcome,
        durationMs,
        waitMs: 0,
        phases: { subflowExecution: durationMs },
        errorClass: outcome === 'error' ? classifyStatisticsError(error) : undefined,
      }));
    } catch {
      // Metadata instrumentation never changes detached subflow behaviour.
    }
  };
  prep.executionAuthority?.signal.addEventListener('abort', () => controller.abort(), { once: true });
  try {
    const finished = await runBackgroundChildJob({
      task,
      owner: task.originConversationId,
      controller,
      stallMs: agentCapacityNow().stallMinutes * 60_000,
      deliverToParent: true,
      canRestart: async () => !prep.personaAttribution
        && !getConversationStates().get(task.childConversationId)?.recovery?.manualActionRequired,
      run: async (attempt) => {
        const watched = (target: EmitFn | undefined): EmitFn => (event) => {
          attempt.touch(event.type === 'recovery:retry' ? event.retryAt : undefined);
          target?.(event);
        };
        const { runFlow } = await import('../runFlow');
        if (attempt.restart) {
          // Continue the stalled child where it stopped; it gets no new input.
          const outcome = await runFlow({
            conversationId: task.childConversationId, mode: 'conversation', source: 'subflow', flujo: true,
            requireApproval: prep.requireApproval, userTurn: false,
            depth: prep.depth, chainDepth: prep.chainDepth, parentRunId: prep.parentRunId, abortSignal: attempt.signal,
            emit: watched(executionEventBus.emitterFor(task.childConversationId)),
            ...(prep.executionAuthority ? { executionAuthority: prep.executionAuthority } : {}),
            ...(prep.requestModelOverrides ? { requestModelOverrides: prep.requestModelOverrides } : {}),
          });
          if (outcome.status === 'completed' || outcome.status === 'capped') {
            return { status: 'completed', outputText: outcome.outputText };
          }
          if (attempt.signal.aborted || outcome.sharedState.isCancelled) return { status: 'cancelled' };
          return { status: 'failed', error: outcome.error?.message ?? 'Detached subflow failed.' };
        }
        const { runSubflowLanes } = await import('../nodes/SubflowNode');
        const result = await runSubflowLanes({ ...prep, abortSignal: attempt.signal, emit: watched(prep.emit) }, withChecklist(runFlow, checklist), nodeRef, input);
        if (result.success) return { status: 'completed', outputText: result.outputText };
        if (attempt.signal.aborted) return { status: 'cancelled' };
        return { status: 'failed', error: result.error ?? 'Detached subflow failed.' };
      },
    });
    record(finished.status === 'completed' ? 'completed' : finished.status === 'cancelled' ? 'cancelled' : 'error',
      finished.status === 'failed' ? new Error(finished.error ?? 'Detached subflow failed.') : undefined);
  } catch (error) {
    record('error', error);
  } finally {
    // A job that ends without any terminal record (process death, unexpected
    // early return) is reported as incomplete instead of a success or failure.
    record('incomplete');
    detachedJobRegistry.delete(detachedJobKey(task.taskId));
  }
}

export async function executeDetachedSubflowStart(
  name: string, args: Record<string, unknown>, ctx: { conversationId?: string; emit?: EmitFn },
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  // Parallel tool calls must share admission, or each can observe the same
  // spare slot and exceed the workspace's worker limit.
  return runInWriteChain(workspaceCacheKey('subflow-task-admission'), () => startDetachedSubflow(name, args, ctx));
}

async function startDetachedSubflow(
  name: string,
  args: Record<string, unknown>,
  ctx: { conversationId?: string; emit?: EmitFn },
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  const originConversationId = ctx.conversationId;
  if (!originConversationId) return { success: false, error: 'No active conversation to start a detached subflow.' };
  try {
    const shared = getConversationStates().get(originConversationId);
    // A detached start persists a task before it fabricates SubflowNode prep.
    // Protected parents have no owner-issued child authority yet, so stop before
    // either the task mutation or prompt projection, including stale tool maps.
    if (shared && (shared.executionExtensionContext || isExecutionProtectedState(shared))) {
      return { success: false, error: 'execution_subflow_child_authority_required' };
    }
    const targetNodeId = shared?.subflowDetachedToolNameMap?.[name];
    if (!shared || !targetNodeId) return { success: false, error: `Unknown detached subflow tool "${name}".` };
    await assertFlowExecutionCurrent(shared);
    if (shared.isCancelled || shared.executionAuthority?.signal.aborted) {
      return { success: false, error: 'The launching conversation was cancelled.' };
    }

    const flow = await agentOfChat(shared);
    const node = flow?.nodes.find(item => item.id === targetNodeId);
    const props = node?.data?.properties as SubflowNodeProperties | undefined;
    if (!props?.subflowId) return { success: false, error: 'Target subflow node has no configured subflowId.' };
    const pinned = pinnedSubflowDefinition({ personaAttribution: shared.personaAttribution, parentFlowSnapshot: shared.flowSnapshot, nodeId: targetNodeId }, props.subflowId);
    const rawTask = typeof args.task === 'string' ? args.task.trim() : '';
    const prompt = rawTask || props.promptTemplate || '';
    if (!prompt.trim()) return { success: false, error: emptyBriefError('task', name) };
    const checklist = checklistFrom(args.checklist);
    if (checklist && 'error' in checklist) return { success: false, error: checklist.error };
    const task = await commitFlowDurableMutation(shared, () => createTask({
      status: 'working',
      pollInterval: props.detachedPollIntervalMs,
      // SharedState.conversationId is optional; the launching conversation id is
      // the durable owner of the task, so fall back to it rather than widening
      // the record type to `string | undefined`.
      originConversationId: shared.conversationId ?? originConversationId,
      originNodeId: targetNodeId,
      originLogicalRunId: shared.logicalRunId,
      flowId: props.subflowId!,
      childConversationId: crypto.randomUUID(),
      input: { prompt },
      ...(pinned.flowDefinition ? { flowSnapshot: pinned.flowDefinition, personaAttribution: shared.personaAttribution } : {}),
    }));
    if (!task) return { success: false, error: 'Unable to persist detached subflow task.' };

    shared.launchedTaskIds = [...new Set([...(shared.launchedTaskIds ?? []), task.taskId])];
    shared.subflowOrchestratorNodeId = shared.currentNodeId;
    const controller = new AbortController();
    const lane: SubflowLanePlan = { subflowId: props.subflowId, conversationId: task.childConversationId, input: { prompt: prompt }, laneTitle: buildConversationTitle(prompt || 'Detached subflow') };
    const prep: SubflowNodePrepResult = {
      nodeId: targetNodeId, nodeType: 'subflow', subflowId: props.subflowId,
      nodeName: node?.data?.label, depth: (shared.runDepth ?? 0) + 1,
      chainDepth: shared.chainDepth, plannedExecutionId: shared.plannedExecutionId,
      parentRunId: task.originConversationId,
      personaAttribution: shared.personaAttribution,
      executionAuthority: subflowExecutionAuthority(shared.executionAuthority),
      requestModelOverrides: shared.requestModelOverrides,
      parentFlowSnapshot: shared.flowSnapshot,
      abortSignal: controller.signal,
      persistConversation: true, showSteps: true, emit: ctx.emit, lanes: [lane],
      concurrencyLimit: 1, joinSeparator: '\n\n', errorStrategy: 'collect-all',
    };
    let subflowName: string | undefined;
    try {
      subflowName = pinned.flowDefinition?.name ?? (await flowService.getFlow(props.subflowId))?.name;
    } catch {
      // Display names are best-effort; the stable subflow id is authoritative.
    }
    // Bind the fire-and-forget job explicitly: it outlives the request that
    // launched it and every storage/cache operation must retain that workspace.
    // It also outlives this tool call, so it does not use the Antigravity run
    // of the model that called the tool.
    // A handed-down checklist: the child's list starts with it and an item of this agent's list follows it (#1706).
    if (checklist?.length) {
      linkHandedDownTodo({ parentConversationId: task.originConversationId, childConversationId: task.childConversationId,
        childName: subflowName ?? node?.data?.label, task: prompt, checklist, todoItem: args.todoItem });
    }
    const launchDetachedJob = bindToCurrentWorkspace(runDetachedJob);
    const telemetry: DetachedSubflowTelemetry = {
      parentRunId: shared.logicalRunId,
      ...(shared.logicalRunId ? { parentRun: knownStatisticsRun(shared.logicalRunId) } : {}),
      invocationId: newStatisticsInvocationId(),
      subflow: { id: props.subflowId, ...(subflowName ? { name: subflowName } : {}) },
      node: {
        id: targetNodeId,
        ...(node?.data?.label ? { name: node.data.label } : {}),
      },
      childRunId: task.childConversationId,
    };
    const job = outsideAntigravityRun(() => launchDetachedJob(
      task,
      prep,
      { nodeId: targetNodeId, nodeName: node?.data?.label, nodeType: 'subflow' },
      { prompt: prompt },
      controller,
      telemetry,
      checklist,
    ));
    detachedJobRegistry.set(detachedJobKey(task.taskId), { controller, promise: job });
    void job;
    const places = backgroundPlaceDiagnostics();
    const waits = places.waiting > 0 || places.running >= places.capacity;
    return { success: true, data: { ...toTaskHandle(task), ...taskTiming(task), ...(waits ? { statusMessage: WAITING_FOR_A_PLACE } : {}),
      childConversationId: task.childConversationId, parentConversationId: task.originConversationId } };
  } catch (error) {
    rethrowFlowExecutionAuthorityError(error);
    log.warn('Failed to start detached subflow', error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function canAccessTask(task: SubflowTaskRecord, ctx: { conversationId?: string }, allowChild: boolean): Promise<boolean> {
  if (!ctx.conversationId) return false;
  const caller = getConversationStates().get(ctx.conversationId);
  if (!caller) return false;
  await assertFlowExecutionCurrent(caller);
  if (caller.isCancelled || caller.executionAuthority?.signal.aborted) return false;
  if (allowChild && task.childConversationId === ctx.conversationId) return true;
  return task.originConversationId === ctx.conversationId
    && (!task.originLogicalRunId || task.originLogicalRunId === caller.logicalRunId);
}

export async function executeTaskGet(taskId: string, ctx: { conversationId?: string } = {}) {
  const task = await getTask(taskId);
  return task && await canAccessTask(task, ctx, true) ? { success: true, data: { task: toTaskHandle(task), ...taskTiming(task), childConversationId: task.childConversationId, parentConversationId: task.originConversationId, ...(task.status === 'completed' ? { result: task.outputText } : {}), ...(task.error ? { error: task.error } : {}) } } : { success: false, error: 'Task not found.' };
}

export async function cancelDetachedTasksForChild(childConversationId: string): Promise<boolean> {
  const working = (await listTasks({ status: 'working' }))
    .filter((candidate) => candidate.childConversationId === childConversationId);
  if (working.length === 0) return false;
  for (const candidate of working) {
    await requestCancel(candidate.taskId);
    detachedJobRegistry.get(detachedJobKey(candidate.taskId))?.controller.abort();
  }
  return true;
}

/** Trusted local-user API; model callers must use the relationship-checked wrapper. */
export async function cancelDetachedTask(taskId: string): Promise<SubflowTaskRecord | null> {
  const task = await requestCancel(taskId);
  if (task?.status !== 'cancelled') return task;
  const job = detachedJobRegistry.get(detachedJobKey(taskId));
  if (job) {
    job.controller.abort();
    return task;
  }
  const child = await loadConversationState(task.childConversationId);
  if (child?.status === 'running' || child?.status === 'awaiting_tool_approval') await stopChat(task.childConversationId, `task-cancel-${taskId}`);
  return task;
}

export async function executeTaskCancel(taskId: string, ctx: { conversationId?: string } = {}) {
  const current = await getTask(taskId);
  if (!current || !await canAccessTask(current, ctx, false)) return { success: false, error: 'Task not found.' };
  const task = await cancelDetachedTask(taskId);
  return task ? { success: true, data: toTaskHandle(task) } : { success: false, error: 'Task not found.' };
}
