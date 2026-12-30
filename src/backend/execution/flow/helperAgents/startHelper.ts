import { randomUUID } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import { answersOnlyAfter, cannotAnswerNow, whileWaiting } from '@/backend/services/enduringAgents/waitingAgents';
import { closestNamesHint, theOneMeant } from '@/shared/apiNames';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { copyFolderOfChat } from '@/backend/services/projects/chatFolder';
import { createTask } from '@/backend/services/subflowTasks';
import { modelService } from '@/backend/services/model';
import { answeringModel } from '@/backend/services/model/catalogAdmission';
import { mcpService } from '@/backend/services/mcp';
import { serverConfigInUse } from '@/backend/services/mcp/retiringServers';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { flowService } from '@/backend/services/flow';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { callersWith } from '../flowCallChain';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { withConversationExecutionLock } from '../conversationExecutionLock';
import { saveConversationFile } from '../conversationFiles';
import { getConversationStates, workStartedAt } from '../conversationStateRegistry';
import { persistConversationSummary } from '../conversationSummaryStore';
import { makeRoomFor } from '../conversationTrash';
import { loadConversationState } from '../loadConversationState';
import { chatAboveOf } from '../summarizeConversation';
import { approvalLevelOf, savedLevel } from '@/backend/execution/flow/approvalSetting';
import { agentCapacityNow } from '../agentCapacityNow';
import { providerPlaceKey } from '../backgroundPlaces';
import { waitForRetryWindow } from '../retryAfter';
import { runBackgroundChildJob, type BackgroundAttempt, type BackgroundJobState } from '../backgroundChildJob';
import { detachedJobKey, detachedJobRegistry } from '../handlers/subflowDetachedInvocation';
import type { FlowRunInput, FlowRunResult } from '../runFlowContract';
import type { SharedState } from '../types';
import { buildHelperFlow, findParentStep, narrowApps, resolveHelperModel, helperFlowId, type HelperAppChoice } from './helperFlow';
import { checkAgainstSchema, schemaRetryPrompt } from './helperAnswer';
import { linkHandedDownTodo } from '../handedDownTodos';
import {
  classifyStatisticsError,
  createStatisticsEvent,
  recordStatisticsEvent,
} from '@/backend/services/statistics';
import { currentStatisticsPerson } from '@/backend/services/statistics/callsWithoutRun';
import {
  newStatisticsInvocationId,
  startStatisticsTimer,
} from '@/backend/services/statistics/metadata';
import { knownStatisticsRun } from '@/backend/services/statistics/runContext';
import type { StatisticsRunContext, StatisticsSubflowOutcome } from '@/shared/types/statistics';

/**
 * Helpers from a prompt (#1706): the one engine call behind Ultracode's
 * `agent()`, Ultrateam members and any other code that needs "an agent with
 * this prompt and this AI".
 *
 * A helper is a real child conversation: it shows in Chain Chat, its approval
 * cards reach the chat the person is looking at and the approval inbox, and it
 * stops when its parent stops. It is a background task record like a
 * `start_subflow_*` child, so it waits for a free place instead of being
 * refused, gets the stall check, and (unless the caller collects the result
 * itself) its result reaches the parent like any background child's.
 */

const log = createLogger('backend/execution/flow/helperAgents/startHelper');
const MAX_CORRECTION_PAUSE_MS = 5 * 60_000;

export interface HelperRequest {
  parentConversationId: string;
  prompt: string;
  label?: string;
  /** AI id, display name or name; defaults to the parent step's AI. */
  model?: string;
  /** Defaults to the parent step's apps; can only narrow them. */
  apps?: HelperAppChoice[];
  /** A saved agent (id or name) to run instead of a one-step helper. */
  flow?: string;
  /** The answer must be JSON matching this schema. */
  outputSchema?: Record<string, unknown>;
  /** Switches the helper's `todo` tool on and starts its list with these items. */
  checklist?: string[];
  /** FLUJO tool sets registered by code (toolSets.ts); stored on the helper's step. */
  toolSets?: string[];
  signal?: AbortSignal;
  /** The step whose AI and apps a helper inherits; defaults to the parent's current step. */
  parentNodeId?: string;
  /** Also send the result to the parent conversation like a background child's (default true). */
  deliverToParent?: boolean;
  /** A child conversation id chosen by the caller, e.g. to resume a workflow's helper. */
  childConversationId?: string;
  /** How much effort the helper should spend; a hint in its instructions. */
  effort?: 'low' | 'medium' | 'high';
  /** With `childConversationId`: add the prompt as a new turn of that conversation instead of starting it over (an Ultrateam member's next turn). */
  continueConversation?: boolean;
  /** The child conversation's own model settings (for example an Ultrateam member's reasoning effort); null clears them. */
  modelOverrides?: ConversationModelOverrides | null;
  /** Gives a promise while the helper may not start (a paused workflow); it settles when to ask again. */
  heldBack?(signal: AbortSignal): Promise<void> | undefined;
}

export interface HelperUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface HelperProgressEvent {
  childConversationId: string;
  state: 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled';
  usage?: HelperUsage;
  taskId?: string;
}

export interface HelperHooks {
  onProgress?(event: HelperProgressEvent): void;
}

export interface HelperResult {
  status: 'completed' | 'failed' | 'cancelled';
  text?: string;
  json?: unknown;
  error?: string;
  childConversationId: string;
  usage?: HelperUsage;
  taskId?: string;
  /** Why it failed, e.g. `stalled` when it showed no progress (a workflow restarts those). */
  failureReason?: SubflowTaskRecord['failureReason'];
}

type RunFlow = (input: FlowRunInput) => Promise<FlowRunResult>;

async function loadRunFlow(): Promise<RunFlow> {
  return (await import('../runFlow')).runFlow;
}

function addUsage(total: HelperUsage, result: Pick<FlowRunResult, 'usage'>): void {
  total.inputTokens += result.usage?.promptTokens ?? 0;
  total.outputTokens += result.usage?.completionTokens ?? 0;
}

/** Native structured output, as `ModelHandler.askOnce` decides it. */
export function modelHasStructuredOutput(model: Pick<Model, 'adapter' | 'supportedParameters'>): boolean {
  return model.adapter === 'codex-cli'
    || ((!model.adapter || model.adapter === 'openai' || model.adapter === 'openai-responses')
      && Boolean(model.supportedParameters?.includes('structured_outputs')));
}

async function serverToolNames(servers: Array<{ name: string; tools?: string[] }>): Promise<{ tools: Record<string, string[]> } | { error: string }> {
  const tools: Record<string, string[]> = {};
  for (const server of servers) {
    if (server.tools) { tools[server.name] = [...server.tools]; continue; }
    const listed = await mcpService.listServerTools(server.name);
    if (listed.error) return { error: `Could not read the tools of "${server.name}": ${listed.error}` };
    tools[server.name] = listed.tools.map((tool) => tool.name);
  }
  return { tools };
}

async function findSavedAgent(ref: string) {
  const { ownAgentsMeantBy } = await import('@/backend/services/scheduler/wholeAgent');
  return theOneMeant(ref, await ownAgentsMeantBy(ref));
}

interface PreparedHelper {
  flowId: string;
  statsFlowId?: string;
  personaId?: string;
  flowDefinition?: Flow;
  model?: Model;
  label: string;
  nodeId?: string;
  nodeLabel?: string;
}

async function prepareHelper(request: HelperRequest, parent: SharedState, childConversationId: string): Promise<PreparedHelper | { error: string }> {
  const stored = await modelService.loadModels();
  const models = stored.map((model) => materializeFallbackPolicy(model, stored));
  const toolSets = request.toolSets?.length ? [...new Set(request.toolSets)] : undefined;
  if (request.flow) {
    const saved = await findSavedAgent(request.flow);
    if (!saved) {
      const { listPersonas } = await import('@/backend/services/enduringAgents/store');
      const [flows, personas] = await Promise.all([flowService.loadFlows(), listPersonas()]);
      const names = [
        ...flows.filter(({ personaOwnership }) => !personaOwnership).map(({ name }) => name),
        ...personas.map(({ name }) => name),
      ];
      return { error: `There is no saved agent called "${request.flow}".${closestNamesHint(request.flow, names)}` };
    }
    const firstModel = saved.flow?.nodes.find((node) => node.type === 'process')?.data?.properties?.boundModel as string | undefined;
    const label = request.label?.trim() || saved.name || 'Helper';
    if (saved.isPersona) {
      if (toolSets) return { error: `The agent with memory "${saved.name}" cannot take helper tool sets.` };
      if (answersOnlyAfter(saved.id, callersWith(parent))) return { error: cannotAnswerNow(saved.name) };
      return { flowId: saved.id, personaId: saved.id, model: resolveHelperModel(firstModel, models), label };
    }
    const flow = saved.flow!;
    if (!toolSets) return { flowId: flow.id, model: resolveHelperModel(firstModel, models), label };
    // Tool sets live on the helper's own copy of the agent, never on the saved one.
    const copy: Flow = structuredClone(flow);
    copy.id = helperFlowId(childConversationId);
    for (const node of copy.nodes) {
      if (node.type === 'process') node.data.properties = { ...(node.data.properties ?? {}), toolSets };
    }
    return { flowId: copy.id, statsFlowId: saved.id, flowDefinition: copy, model: resolveHelperModel(firstModel, models), label };
  }

  const parentFlow = await agentOfChat(parent).catch(() => null) ?? undefined;
  const step = findParentStep(parentFlow, [request.parentNodeId, parent.currentNodeId]);
  const nodeLabel = step?.nodeId ? parentFlow?.nodes.find(n => n.id === step.nodeId)?.data?.label : undefined;
  const modelRef = request.model?.trim() || step?.model;
  if (!modelRef) return { error: 'This step has no AI a helper could use. Name one with "model".' };
  const named = resolveHelperModel(modelRef, models);
  const model = request.model?.trim() ? named : await answeringModel(named?.id ?? modelRef, models, {
    startedAt: workStartedAt(parent), allowedModels: parent.allowedModels,
  });
  if (!model) return { error: `There is no AI called "${modelRef}".` };
  const apps = narrowApps(step?.servers ?? [], request.apps);
  if (!apps.ok) return { error: apps.error };
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) return { error: configs.error ?? 'Could not load the connected apps.' };
  const configOf = (server: { name: string }) => serverConfigInUse(configs, server.name);
  const servers = request.apps ? apps.servers : apps.servers.filter(configOf);
  const missing = servers.find((server) => !configOf(server) || configOf(server)?.disabled);
  if (missing) return { error: `The app "${missing.name}" is not connected right now.` };
  const listed = await serverToolNames(servers);
  if ('error' in listed) return listed;
  const built = buildHelperFlow({
    childConversationId,
    label: request.label,
    model,
    servers,
    serverTools: listed.tools,
    knownServers: servers.map(({ name }) => name),
    models: models.includes(model) ? models : [...models, model],
    outputSchema: request.outputSchema,
    enableTodoTool: Boolean(request.checklist?.length),
    toolSets,
    effort: request.effort,
  });
  if ('error' in built) return built;
  return { flowId: built.flow.id, flowDefinition: built.flow, model, label: built.flow.name, nodeId: step?.nodeId, nodeLabel };
}

/** The chat a person looks at for this parent: where approval cards and the waiting line's fairness belong. */
function chatOf(parent: SharedState): { approvalConversationId?: string; owner: string } {
  const own = parent.conversationId!;
  return {
    approvalConversationId: parent.approvalConversationId ?? (parent.ephemeral ? undefined : own),
    owner: parent.rootConversationId ?? chatAboveOf(parent) ?? own,
  };
}

export async function ensureRestingHelperConversation(
  request: Omit<HelperRequest, 'prompt'> & { childConversationId: string },
): Promise<boolean> {
  const { childConversationId } = request;
  return withConversationExecutionLock(childConversationId, async () => {
    const existing = getConversationStates().get(childConversationId)
      ?? await loadConversationState(childConversationId).catch(() => undefined);
    if (existing) return true;
    const parent = getConversationStates().get(request.parentConversationId)
      ?? await loadConversationState(request.parentConversationId).catch(() => undefined);
    if (!parent?.conversationId) return false;
    if (parent.executionExtensionContext || isExecutionProtectedState(parent) || parent.personaAttribution) return false;
    let prepared: PreparedHelper | { error: string };
    try {
      prepared = await prepareHelper({ ...request, prompt: '' }, parent, childConversationId);
    } catch {
      return false;
    }
    if ('error' in prepared || prepared.personaId) return false;
    const { approvalConversationId, owner } = chatOf(parent);
    const now = Date.now();
    const base: SharedState = {
      conversationId: childConversationId,
      title: prepared.label || request.label || 'Helper',
      flowId: prepared.flowId,
      ...(prepared.flowDefinition ? { flowSnapshot: prepared.flowDefinition } : {}),
      ...(request.modelOverrides ? { modelOverrides: request.modelOverrides } : {}),
      trackingInfo: { executionId: `exec-${childConversationId}-${now}`, startTime: now, nodeExecutionTracker: [] },
      messages: [],
      status: undefined,
      createdAt: now,
      updatedAt: now,
      source: 'subflow',
      parentConversationId: parent.conversationId,
      parentRunId: parent.conversationId,
      rootConversationId: owner,
      ...(approvalConversationId ? { approvalConversationId } : {}),
      ...(parent.onApprovalRequired ? { onApprovalRequired: parent.onApprovalRequired } : {}),
    };
    const state: SharedState = { ...base, ...savedLevel(approvalLevelOf(parent), base) };
    await copyFolderOfChat(parent.conversationId, childConversationId);
    await makeRoomFor(childConversationId);
    await retryTransientFileOperation(() => saveConversationFile(childConversationId, state), { label: 'helper-chat-save' });
    await persistConversationSummary(childConversationId, state);
    return true;
  });
}

/**
 * Start a helper and wait for its result. Never refused for lack of room: it
 * waits for a free place and reports `waiting` meanwhile.
 */
export async function startHelper(request: HelperRequest, hooks: HelperHooks = {}): Promise<HelperResult> {
  const childConversationId = request.childConversationId ?? randomUUID();
  const usage: HelperUsage = { inputTokens: 0, outputTokens: 0 };
  const failed = (error: string): HelperResult => {
    try { hooks.onProgress?.({ childConversationId, state: 'failed' }); } catch { /* progress is advisory */ }
    return { status: 'failed', error, childConversationId };
  };
  const prompt = typeof request.prompt === 'string' ? request.prompt.trim() : '';
  if (!prompt) return failed('A helper needs a prompt.');
  if (request.signal?.aborted) return { status: 'cancelled', childConversationId };

  const parent = getConversationStates().get(request.parentConversationId)
    ?? await loadConversationState(request.parentConversationId).catch(() => undefined);
  if (!parent?.conversationId) return failed('The conversation that starts the helper was not found.');
  if (parent.executionExtensionContext || isExecutionProtectedState(parent) || parent.personaAttribution) {
    return failed('Helpers cannot be started from a Persona or extension conversation.');
  }

  let prepared: PreparedHelper | { error: string };
  try {
    prepared = await prepareHelper(request, parent, childConversationId);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  if ('error' in prepared) return failed(prepared.error);

  const deliverToParent = request.deliverToParent !== false;
  const parentRunning = parent.status === 'running' && !parent.isCancelled;
  const task = await createTask({
    status: 'working',
    originConversationId: parent.conversationId,
    ...(prepared.nodeId ? { originNodeId: prepared.nodeId } : {}),
    ...(parentRunning && parent.logicalRunId ? { originLogicalRunId: parent.logicalRunId } : {}),
    flowId: prepared.flowId,
    flowName: prepared.label,
    childConversationId,
    input: { prompt },
    ...(prepared.flowDefinition ? { flowSnapshot: prepared.flowDefinition } : {}),
    helper: {
      ...(request.label ? { label: request.label } : {}),
      ...(request.toolSets?.length ? { toolSets: [...new Set(request.toolSets)] } : {}),
      ...(request.outputSchema ? { outputSchema: request.outputSchema } : {}),
      ...(request.checklist?.length ? { checklist: request.checklist } : {}),
      deliverToParent,
    },
  });
  if (!task) return failed('Could not save the helper\'s task record.');
  // A handed-down checklist: an item of the parent's own list follows the helper's progress (#1706 step 6).
  if (request.checklist?.length) {
    linkHandedDownTodo({ parentConversationId: parent.conversationId, childConversationId, childName: prepared.label, task: prompt, checklist: request.checklist });
  }
  if (deliverToParent && parentRunning) {
    parent.launchedTaskIds = [...new Set([...(parent.launchedTaskIds ?? []), task.taskId])];
  }

  const controller = new AbortController();
  const stopWithCaller = () => controller.abort();
  request.signal?.addEventListener('abort', stopWithCaller, { once: true });
  if (request.signal?.aborted) stopWithCaller();
  const { approvalConversationId, owner } = chatOf(parent);
  const childEmit = executionEventBus.emitterFor(childConversationId);
  const progress = (state: BackgroundJobState) => {
    try { hooks.onProgress?.({ childConversationId, state, usage: { ...usage }, taskId: task.taskId }); }
    catch (error) { log.warn('A helper progress listener failed', { taskId: task.taskId, error }); }
  };
  let json: unknown;
  let schemaFailure: string | undefined;
  let lastChildError: unknown;
  let lastChildRunId: string | undefined;
  const parentRunId = parent.logicalRunId ?? parent.conversationId;
  const knownParent = parent.logicalRunId ? knownStatisticsRun(parent.logicalRunId) : undefined;
  const parentFlowName = parent.statisticsFlowName ?? parent.flowSnapshot?.name;
  const parentContext: StatisticsRunContext = knownParent?.context ?? {
    source: parent.source ?? 'chat',
    ...(parent.flowId ? { flow: { id: parent.flowId, ...(parentFlowName ? { name: parentFlowName } : {}) } } : {}),
    ...(parent.plannedExecutionId ? {
      plannedExecution: {
        id: parent.plannedExecutionId,
        ...(parent.statisticsPlannedExecutionName ? { name: parent.statisticsPlannedExecutionName } : {}),
      },
    } : {}),
    conversationId: parent.conversationId,
    personId: currentStatisticsPerson(),
    ...(parent.parentRunId ? { parentRunId: parent.parentRunId } : {}),
    ...(parent.statisticsFlowRevisionId ? { flowRevisionId: parent.statisticsFlowRevisionId } : {}),
    ...(parent.statisticsRunStartedAt ? { startedAt: new Date(parent.statisticsRunStartedAt).toISOString() } : {}),
  };
  const parentPersona = knownParent?.personaAttribution ?? parent.personaAttribution;
  const invocationId = newStatisticsInvocationId();
  const invocationTimer = startStatisticsTimer();
  let recordedInvocation = false;
  const recordHelperInvocation = (outcome: StatisticsSubflowOutcome, error?: unknown): void => {
    if (recordedInvocation) return;
    recordedInvocation = true;
    try {
      const durationMs = invocationTimer.elapsedMs();
      recordStatisticsEvent(createStatisticsEvent({
        type: 'subflow.invocation',
        runId: parentRunId,
        run: parentContext,
        personaAttribution: parentPersona,
        node: prepared.nodeId ? {
          id: prepared.nodeId,
          ...(prepared.nodeLabel ? { name: prepared.nodeLabel } : {}),
        } : undefined,
        subflow: {
          id: prepared.statsFlowId ?? prepared.flowId,
          ...(prepared.label ? { name: prepared.label } : {}),
        },
        mode: 'detached',
        invocationId,
        childRunId: lastChildRunId ?? childConversationId,
        outcome,
        durationMs,
        waitMs: 0,
        phases: { subflowExecution: durationMs },
        errorClass: outcome === 'error'
          ? classifyStatisticsError(error)
          : outcome === 'timeout'
            ? 'timeout'
            : undefined,
      }));
    } catch {
      // Metadata instrumentation never changes helper behaviour.
    }
  };

  const runChild = async (signal: AbortSignal, touch: BackgroundAttempt['touch'], input: Partial<FlowRunInput>): Promise<FlowRunResult> => {
    if (prepared.personaId) {
      await copyFolderOfChat(parent.conversationId!, childConversationId);
      const {
        cancelPersonaFlowDispatchById,
        submitPersonaFlowDispatch,
        waitForPersonaFlowDispatch,
      } = await import('@/backend/services/enduringAgents/personaDispatcher');
      const submission = await submitPersonaFlowDispatch({
        personaId: prepared.personaId,
        idempotencyKey: `helper:${childConversationId}:${randomUUID()}`,
        kind: 'interactive_chat',
        source: { kind: 'chat', sourceId: childConversationId },
        relationKey: childConversationId,
        relatedAction: 'steer',
        summary: prepared.label || 'Workflow helper',
        flowInput: {
          ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
          ...(input.messages !== undefined ? { messages: input.messages } : {}),
          ...(input.resumeAsNewTurn !== undefined ? { resumeAsNewTurn: input.resumeAsNewTurn } : {}),
          ...(input.todos !== undefined ? { todos: input.todos } : {}),
          source: 'internal',
          mode: 'conversation',
          conversationId: childConversationId,
          title: prepared.label || buildConversationTitle(prompt),
          flujo: true,
          requireApproval: approvalLevelOf(parent),
          onApprovalRequired: parent.onApprovalRequired,
          debug: false,
          userTurn: true,
          chainDepth: (parent.chainDepth ?? 0) + 1,
        },
      }, { waitForCompletion: false });
      let record = submission.dispatch;
      if (record.state !== 'completed' && record.state !== 'error' && record.state !== 'cancelled') {
        const onAbort = () => {
          void cancelPersonaFlowDispatchById({
            personaId: prepared.personaId!,
            dispatchId: record.id,
            reason: 'Caller cancelled helper.',
          }).catch(() => undefined);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        try {
          record = await whileWaiting(callersWith(parent), prepared.personaId, () => waitForPersonaFlowDispatch(submission.dispatch.id));
        } finally {
          signal.removeEventListener('abort', onAbort);
        }
      }
      const answered = getConversationStates().get(childConversationId) ?? await loadConversationState(childConversationId).catch(() => undefined);
      addUsage(usage, { usage: answered?.usage });
      lastChildRunId = record.outcome?.runId;
      progress('running');
      const isCancelled = record.state === 'cancelled' || signal.aborted;
      const isFailed = record.state === 'error' || isCancelled;
      return {
        status: isFailed ? 'error' : 'completed',
        outputText: record.outcome?.outputText ?? '',
        runId: record.outcome?.runId ?? record.id,
        ...(record.error ? { error: { message: record.error.message, code: record.error.code } } : {}),
        sharedState: { isCancelled } as SharedState,
      } as FlowRunResult;
    }
    const runFlow = await loadRunFlow();
    const result = await runFlow({
      ...(prepared.flowDefinition ? { flowDefinition: prepared.flowDefinition } : { flowId: prepared.flowId }),
      ...input,
      ...(request.modelOverrides !== undefined ? { modelOverrides: request.modelOverrides } : {}),
      ...(parent.requestModelOverrides ? { requestModelOverrides: parent.requestModelOverrides } : {}),
      source: 'subflow',
      mode: 'conversation',
      conversationId: childConversationId,
      title: prepared.label || buildConversationTitle(prompt),
      flujo: true,
      requireApproval: approvalLevelOf(parent),
      ...(approvalConversationId ? { approvalConversationId } : {}),
      onApprovalRequired: parent.onApprovalRequired,
      debug: false,
      userTurn: false,
      depth: (parent.runDepth ?? 0) + 1,
      chainDepth: parent.chainDepth ?? 0,
      parentRunId: parent.conversationId,
      abortSignal: signal,
      emit: (event) => { touch(event.type === 'recovery:retry' ? event.retryAt : undefined); childEmit(event); },
    });
    lastChildRunId = result.runId;
    addUsage(usage, result);
    progress('running');
    return result;
  };

  const settleSchema = async (signal: AbortSignal, touch: BackgroundAttempt['touch'], { outputText: answer, runId }: FlowRunResult): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
    const schema = request.outputSchema!;
    let text = answer;
    let check = checkAgainstSchema(text, schema);
    if (check.ok) { json = check.json; return { ok: true, text }; }
    if (prepared.model && modelHasStructuredOutput(prepared.model)) {
      // The AI's own structured output: ask it to put its answer into the schema.
      try {
        const [{ ModelHandler }, { admitCatalogModel }] = await Promise.all([
          import('../handlers/ModelHandler'), import('@/backend/services/model/catalogAdmission'),
        ]);
        const reply = await ModelHandler.askOnce(
          await admitCatalogModel(prepared.model!.id, {}),
          {
            system: 'Put the answer below into JSON that matches the given schema. Keep every fact; invent nothing.',
            user: `Schema:\n${JSON.stringify(schema)}\n\nAnswer:\n${text}`,
            outputSchema: schema,
            runId,
            shouldAbort: () => signal.aborted,
          },
        );
        if (reply.success && reply.value.content) {
          const structured = checkAgainstSchema(reply.value.content, schema);
          if (structured.ok) { json = structured.json; return { ok: true, text: reply.value.content }; }
        }
      } catch (error) {
        log.info('Structured output was not available; asking again in the conversation', { error });
      }
    }
    const seenAnswers = new Set([text.trim()]);
    for (let corrections = 0; ; corrections++) {
      const pauseMs = corrections === 0 ? 0 : Math.min(MAX_CORRECTION_PAUSE_MS, 1_000 * 2 ** (corrections - 1));
      touch(Date.now() + pauseMs);
      if (await waitForRetryWindow(pauseMs, { signal }) === 'aborted') return { ok: false, error: 'Stopped.' };
      const again = await runChild(signal, touch, {
        messages: [{ role: 'user', content: schemaRetryPrompt(check.reasons, schema) }],
        resumeAsNewTurn: true,
      });
      if (again.status !== 'completed' && again.status !== 'capped') {
        lastChildError = again.error;
        return { ok: false, error: again.error?.message ?? 'The helper stopped.' };
      }
      text = again.outputText;
      check = checkAgainstSchema(text, schema);
      if (check.ok) { json = check.json; return { ok: true, text }; }
      const fingerprint = text.trim();
      if (seenAnswers.has(fingerprint)) {
        lastChildError = { code: 'schema_validation' };
        return { ok: false, error: `The helper gave the same invalid answer again: ${check.reasons.join('; ')}` };
      }
      seenAnswers.add(fingerprint);
    }
  };

  const launch = bindToCurrentWorkspace(() => runBackgroundChildJob({
    task,
    owner,
    provider: providerPlaceKey(prepared.model),
    controller,
    stallMs: agentCapacityNow().stallMinutes * 60_000,
    approvalConversationId,
    deliverToParent,
    heldBack: request.heldBack,
    canRestart: async () => !getConversationStates().get(childConversationId)?.recovery?.manualActionRequired,
    onState: (state) => progress(state),
    run: async ({ signal, touch, restart }) => {
      const first = await runChild(signal, touch, restart
        ? {}
        : request.continueConversation && request.childConversationId
          ? { prompt, resumeAsNewTurn: true }
          : { prompt, ...(request.checklist?.length ? { todos: request.checklist } : {}) });
      if (first.status !== 'completed' && first.status !== 'capped') {
        if (signal.aborted || first.sharedState.isCancelled) return { status: 'cancelled' };
        lastChildError = first.error;
        return { status: 'failed', error: first.error?.message ?? 'The helper stopped before it answered.' };
      }
      if (!request.outputSchema) return { status: 'completed', outputText: first.outputText };
      const settled = await settleSchema(signal, touch, first);
      if (settled.ok) return { status: 'completed', outputText: settled.text };
      schemaFailure = settled.error;
      return { status: 'failed', error: settled.error };
    },
  }));

  const job = launch();
  const registryKey = detachedJobKey(task.taskId);
  detachedJobRegistry.set(registryKey, { controller, promise: job.then(() => undefined) });
  let finished: SubflowTaskRecord;
  try {
    finished = await job;
  } catch (error) {
    recordHelperInvocation('error', error);
    throw error;
  } finally {
    detachedJobRegistry.delete(registryKey);
    request.signal?.removeEventListener('abort', stopWithCaller);
  }
  const base = { childConversationId, usage: { ...usage }, taskId: task.taskId };
  if (finished.status === 'completed') {
    recordHelperInvocation('completed');
    return { ...base, status: 'completed', text: finished.outputText ?? '', ...(json !== undefined ? { json } : {}) };
  }
  if (finished.status === 'cancelled') {
    recordHelperInvocation('cancelled');
    return { ...base, status: 'cancelled' };
  }
  const failureMessage = schemaFailure ?? finished.error ?? 'The helper failed.';
  recordHelperInvocation(finished.failureReason === 'stalled' ? 'timeout' : 'error', lastChildError ?? new Error(failureMessage));
  return { ...base, status: 'failed', error: failureMessage,
    ...(finished.failureReason ? { failureReason: finished.failureReason } : {}) };
}
