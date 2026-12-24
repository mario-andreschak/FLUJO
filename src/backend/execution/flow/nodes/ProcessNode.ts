// Local implementation of PocketFlow for debugging
import { requireApprovalOf } from '@/backend/execution/flow/toolApprovalGate';
import { BaseNode } from '../pocketflow';
import { propertyOf } from '@/shared/utils/records';
import { createLogger } from '@/utils/logger';
import { traceSpan } from '../turnTrace';
import { promptRenderer } from '@/backend/utils/PromptRenderer';
import {
  buildFlujoSystemPrompt,
  fillFlujoSystemSections,
  normalizeExcludedSystemPromptSections,
} from '@/shared/utils/flujoSystemPrompt';
import { ToolHandler } from '../handlers/ToolHandler';
import { ModelHandler } from '../handlers/ModelHandler';
import { createProcessNativeOriginalHost } from '../handlers/nativeOriginalHost';
import { ResourceHandler } from '../handlers/ResourceHandler';
import { buildRunResourceTools, buildReadResourceTool, READ_RESOURCE_TOOL_NAME, WRITE_RESOURCE_TOOL_NAME } from '../handlers/runResourceTools';
import { buildQuestionTool, QUESTION_TOOL_NAME } from '../handlers/runQuestionTool';
import { buildTodoTool, TODO_TOOL_NAME, formatTodoBlock, offersTodoTool } from '../handlers/todoTool';
import { buildReportProblemTool, offersReportProblem, REPORT_PROBLEM_TOOL_NAME } from '../handlers/reportProblemTool';
import { buildHandBackTools, isHandBackToolName, offersHandBackTools } from '../handlers/handedBackToolCalls';
import { hasChosenTools, makesPicturesOrVideos, markToolsLeftOut } from '../mediaModelSteps';
import { stepToolSetNames, toolSetToolsFor } from '../toolSets';
import {
  agentsMayStartTeams,
  appendMeetingConsultProtocol,
  appendMeetingParticipantProtocol,
  buildMeetingTools,
  isMeetingToolName,
  isSilentMeetingControlRequest,
} from '../handlers/meetingTools';
import { buildListMCPResourcesTool, LIST_MCP_RESOURCES_TOOL_NAME } from '../handlers/mcpResourceTools';
import { RUN_RESOURCE_SCHEME } from '@/shared/types/runResources';
import { prepareModelInputMaterialization, finalizeModelInputMaterialization } from '../materializeModelInput';
import { resolveFrozenStepPrompt } from '../systemPromptFreeze';
import { buildHandoffDescription } from '../buildHandoffDescription';
import { FINISH_ANSWER_INSTRUCTION } from '../finishAnswer';
import { buildHandoffToolNameMap, buildSubflowToolNameMap, HANDOFF_TOOL_PREFIX, SUBFLOW_TOOL_PREFIX } from '@/shared/utils/handoffNaming';
import { buildSubflowTool } from '../handlers/subflowToolInvocation';
import { buildBehaviorToolDefinitions } from '../handlers/behaviorToolInvocation';
import { buildPersonaTools } from '../handlers/personaTools';
import { harnessPersonaToolPolicy } from '@/backend/services/harness/executionScope';
import { buildDetachedSubflowTool, SUBFLOW_DETACHED_TOOL_PREFIX } from '../handlers/subflowDetachedInvocation';
import { buildSubflowCommunicationTools } from '../subflowCommunication';
import { flowService } from '@/backend/services/flow/index';
import { modelService } from '@/backend/services/model';
import { replaceResponsesSession } from '@/backend/services/model/adapters/responsesSessionState';
import { getModelConfigurationCapabilities } from '@/shared/types/model/provider';
import { admissionModelIds, admitCatalogModel, assertCatalogAdmissionCurrent, assertModelCatalogLeaseOwned, withModelCatalogLease, type ModelCatalogAdmission } from '@/backend/services/model/catalogAdmission';
import { isOwnerCredentialBoundModel, validateOwnerCredentialBinding } from '@/shared/types/model';
import { FlowNode } from '@/shared/types/flow';
import {
  SharedState,
  ProcessNodeParams,
  ProcessNodePrepResult,
  ProcessNodeExecResult,
  ToolDefinition,
  HandoffToolInfo,
  SubflowNodeProperties,
  STAY_ON_NODE_ACTION, // Keep for reference, but won't be returned directly by post
  TOOL_CALL_ACTION,    // Import new actions
  FINAL_RESPONSE_ACTION,
  ERROR_ACTION,
  ToolCallInfo
} from '../types';
import { FlujoChatMessage } from '@/shared/types/chat'; // Import FlujoChatMessage
import { selectConditionedEdge, recordVariableSource } from '@/utils/shared/edgeConditions';
import { effectiveAllowedToolNames } from '@/utils/shared/decisionRules';
import { MODEL_NOT_ALLOWED_CODE, modelsOutsideBoundary } from '@/utils/shared/flowModelBoundary';
import { resolveRunVars } from '@/utils/shared/resolveRunVars';
import { resolvePromptDynamicReferences } from '@/backend/utils/resolveDynamicReferences';
import { resolveRunResourceRefs } from '../resolveRunResourceRefs';
import { resolveKvNodeRefs, captureKvValue, type KvFlowContext } from '../resolveKvNodeRefs';
import { loadApprovedMcpSkillSelections } from '@/backend/services/mcp/skillModelContext';
import { assertFlowExecutionCurrent, rethrowFlowExecutionAuthorityError } from '../executionAuthority';
import { takeExecutionModelStepOrdinal } from '../modelStepOrdinals';
import { ExecutionExtensionError, assertExecutionExtensionCurrent, assertExecutionModelStepNodeId, executionExtensionProtectedServer, executionExtensionSignal, executionExtensionSinglePhysicalAttempt, isExecutionProtectedState } from '@/backend/execution/extensions';
import { combineAbortSignals } from '../combineAbortSignals';
import { upsertMessagesById } from '../conversationMessages';
import type { DecodedTool } from '../handlers/toolNamespace';
import { MODEL_FAILURE_PREFIX } from '@/shared/types/execution/errors';
import { addLoadedDeferredTools, attachRuntimeOnly, planStepTools } from '../toolLoading/planStepTools';
import {
  addLearnedTools,
  buildRegisterToolsTool,
  canOfferRegisterTools,
  learnedToolEncodedNames,
  resolveLearnedToolsForStep,
} from '../toolLoading/learnedTools';
import { workStartedAt } from '../conversationStateRegistry';
import { stepToolResultsFor } from '../stepToolResults';
import { refusedHandoffCalls } from '../handoffArgumentCheck';
import OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid'; // Import uuid

// Create a logger instance for this file
const log = createLogger('backend/flow/execution/nodes/ProcessNode');

/** The reasoning effort the step sets for its own AI. An AI that stands in for a deleted one uses its own. */
function stepReasoningEffort(properties: ProcessNodeParams['properties'] | undefined, answeringModelId: string): string {
  return properties?.boundModel === answeringModelId && typeof properties.reasoningEffort === 'string'
    ? properties.reasoningEffort.trim()
    : '';
}

/** Keep checked graph bindings stable across awaits and shared-state aliases. */
function freezePreparedBindings<T>(value: T): T {
  const seen = new WeakSet<object>();
  const freeze = (item: unknown): void => {
    if (!item || typeof item !== 'object' || seen.has(item)) return;
    seen.add(item);
    for (const child of Object.values(item)) freeze(child);
    Object.freeze(item);
  };
  freeze(value);
  return value;
}

/**
 * Providers report unsupported tool use through several shapes: an OpenAI SDK
 * APIError, an OpenRouter in-band error object, or FLUJO's normalized model
 * error. Match only explicit tool-capability failures so authentication,
 * routing, rate-limit, and generic 4xx errors are never retried with a
 * materially different request.
 */
function isUnsupportedToolUseError(error: unknown): boolean {
  const record = error && typeof error === 'object'
    ? error as Record<string, unknown>
    : undefined;
  let details = '';
  try {
    details = JSON.stringify(record?.details ?? record ?? '');
  } catch {
    // The normalized message/code below are sufficient if provider details are
    // circular or otherwise not serializable.
  }
  const haystack = [
    error instanceof Error ? error.message : '',
    typeof record?.message === 'string' ? record.message : '',
    typeof record?.code === 'string' ? record.code : '',
    typeof record?.type === 'string' ? record.type : '',
    details,
  ].join(' ').toLowerCase();

  return (
    haystack.includes('no endpoints found that support tool use') ||
    haystack.includes('no endpoint found that supports tool use') ||
    haystack.includes('tool use is not supported') ||
    haystack.includes('tool use not supported') ||
    haystack.includes('tools are not supported') ||
    haystack.includes('tools not supported') ||
    haystack.includes('does not support tool use') ||
    haystack.includes('does not support tools') ||
    haystack.includes('function calling is not supported') ||
    haystack.includes('tools_not_supported') ||
    haystack.includes('tool_use_not_supported') ||
    haystack.includes('unsupported_tool_use')
  );
}

export class ProcessNode extends BaseNode<ProcessNodeParams, SharedState, ProcessNodePrepResult, ProcessNodeExecResult> {
  /**
   * Generate handoff tools for each connected non-MCP node
   */
  private async generateHandoffTools(sharedState: SharedState, protectedPreparation = false): Promise<ToolDefinition[]> {
    log.info('Generating handoff tools');

    // Get all actions (edge IDs)
    const allActions = this.successors instanceof Map
      ? Array.from(this.successors.keys())
      : Object.keys(this.successors || {});

    // Filter out MCP edges - only keep standard edges for flow navigation
    const actions = allActions.filter(action =>
      !action.includes('-mcpEdge') &&
      !action.endsWith('mcpEdge') &&
      !action.includes('-mcp')
    );

    log.debug('Found standard actions for handoff tools', {
      actionsCount: actions.length,
      actions
    });

    // Collect the UNIQUE handoff targets (id/label/type). Two routes to the same
    // node — e.g. a legacy forward edge plus a bidirectional back-edge — must
    // yield a single tool (providers reject duplicate tool names, and either
    // route hands off to the same target anyway).
    const targets: { id: string; label: string; type: string }[] = [];
    const seenIds = new Set<string>();
    for (const edgeId of actions) {
      const targetNode = this.successors.get(edgeId);
      if (!targetNode) {
        log.warn(`Target node not found for edge ${edgeId}`);
        continue;
      }
      const id = targetNode.node_params?.id || 'unknown';
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      targets.push({
        id,
        label: targetNode.node_params?.label || 'Unknown Node',
        type: targetNode.node_params?.type || 'unknown',
      });
    }

    // Load the containing flow once so descriptions can read each target's
    // user-authored description and full properties (and recurse into subflows).
    // Loaded BEFORE the handoff/tool name maps are built (issue #385) so a
    // Subflow target's `invocationMode` can be read while partitioning targets.
    let flowNodesById: Map<string, FlowNode> | null = null;
    try {
      const flow = sharedState.flowSnapshot ?? await flowService.getFlow(sharedState.flowId);
      if (flow) {
        flowNodesById = new Map(flow.nodes.map(n => [n.id, n]));
      }
    } catch (err) {
      log.warn('Could not load flow for handoff descriptions; using basic descriptions', { err });
    }

    // Connecting a Subflow is sufficient: the model can call it inline, start
    // it in the background, or follow the graph handoff. Legacy invocationMode
    // and experimental flags no longer hide these capabilities.
    const hasSubflowTargets = targets.some(t => t.type === 'subflow');
    const nameMap = buildHandoffToolNameMap(targets);
    const subflowNameMap = buildSubflowToolNameMap(targets.filter(t => t.type === 'subflow'));
    // Every connected Subflow also has a non-blocking launch tool, so an
    // orchestrator can remain available for questions and steering. Reuse the
    // collision-safe naming used by callable subflows (including equal labels).
    const detachedNameMap = new Map([...buildSubflowToolNameMap(targets.filter(t => t.type === 'subflow'))]
      .map(([id, name]) => [id, name.replace(SUBFLOW_TOOL_PREFIX, SUBFLOW_DETACHED_TOOL_PREFIX)]));
    sharedState.handoffNameMap = sharedState.handoffNameMap || {};
    sharedState.handoffTargetTypes = sharedState.handoffTargetTypes || {};
    // A protected run has no owner-issued child authority. Clear any maps
    // retained from earlier turns so synthetic calls are not offered or routed.
    sharedState.subflowToolNameMap = protectedPreparation ? {} : sharedState.subflowToolNameMap || {};
    sharedState.subflowDetachedToolNameMap = protectedPreparation ? {} : sharedState.subflowDetachedToolNameMap || {};

    const handoffTools: ToolDefinition[] = [];
    for (const target of targets) {
      const flowNodeForTarget = flowNodesById?.get(target.id);

      if (target.type === 'subflow' && !protectedPreparation) {
        const toolName = detachedNameMap.get(target.id) || `${SUBFLOW_DETACHED_TOOL_PREFIX}${target.id}`;
        sharedState.subflowDetachedToolNameMap[toolName] = target.id;
        const description = !protectedPreparation && flowNodeForTarget
          ? await buildHandoffDescription(flowNodeForTarget, sharedState.personaAttribution ? sharedState.flowSnapshot : undefined, 'start')
          : `Start ${target.label} as a detached subflow`;
        const props = flowNodeForTarget?.data?.properties as SubflowNodeProperties | undefined;
        handoffTools.push(buildDetachedSubflowTool(toolName, { id: target.id, label: target.label }, description, !(props?.promptTemplate?.trim())));
      }

      if (target.type === 'subflow' && !protectedPreparation) {
        // Inline calls return structured results without changing graph nodes.
        const toolName = subflowNameMap.get(target.id) || `${SUBFLOW_TOOL_PREFIX}${target.id}`;
        sharedState.subflowToolNameMap[toolName] = target.id;
        const description = !protectedPreparation && flowNodeForTarget
          ? await buildHandoffDescription(flowNodeForTarget, sharedState.personaAttribution ? sharedState.flowSnapshot : undefined, 'call')
          : `Run ${target.label} as a callable subflow tool`;
        const subflowToolProps = flowNodeForTarget?.data?.properties as SubflowNodeProperties | undefined;
        const taskMandatory = !(subflowToolProps?.promptTemplate?.trim());
        handoffTools.push(
          buildSubflowTool(toolName, { id: target.id, label: target.label }, description, taskMandatory, subflowToolProps?.sessionScope),
        );
        log.debug('Created subflow tool-invocation tool', { toolName, targetNodeId: target.id, targetNodeLabel: target.label });
      }

      const toolName = nameMap.get(target.id) || `handoff_to_${target.id}`;
      sharedState.handoffNameMap[toolName] = target.id;
      sharedState.handoffTargetTypes[target.id] = target.type;

      const flowNode = flowNodesById?.get(target.id);
      const description = !protectedPreparation && flowNode
        ? await buildHandoffDescription(flowNode, sharedState.personaAttribution ? sharedState.flowSnapshot : undefined)
        : `Hand off execution to ${target.label} (${target.type})`;

      // A subflow OR process node in 'isolated' inputMode that opted into
      // `allowCallerPrompt` (issue #96) lets the routing model pass an
      // instruction message THROUGH the handoff to the target — so an isolated
      // process step can receive a message from the previous node, exactly like
      // an isolated subflow. Only those targets get a `prompt` parameter; every
      // other handoff tool stays byte-identically parameter-less (preserving the
      // provider prefix-cache stability from #89). The param is OPTIONAL: the
      // model may still route with no prompt, in which case the target's authored
      // isolated message (promptTemplate for a subflow, isolatedPrompt for a
      // process node) is used as the default (see SubflowNode.prep /
      // ProcessNode.prep).
      const targetProps = flowNode?.data?.properties as (SubflowNodeProperties & { isolatedPrompt?: string }) | undefined;
      // Every Subflow is a queue-backed sub-agent. The routing model may call the
      // same handoff tool any number of times in ONE turn; each call contributes
      // one job for this node's single child flow. `concurrencyLimit` on the
      // Subflow controls only how many jobs are active at once — it never limits
      // how many calls are accepted. runFlow captures all matching calls and
      // SubflowNode.prep turns them into an ordered job queue.
      const acceptsCallerSpawn = target.type === 'subflow';
      const installedCapacity = acceptsCallerSpawn && sharedState.executionExtensionContext
        ? await (await import('@/backend/execution/extensions')).executionExtensionSubflowCapacity(sharedState.executionExtensionContext, target.id)
        : undefined;
      if (installedCapacity === 0) continue;
      const acceptsCallerPrompt =
        (target.type === 'subflow' || target.type === 'process') &&
        targetProps?.inputMode === 'isolated' &&
        targetProps?.allowCallerPrompt !== false;
      // The target's OWN authored isolated message, used to decide whether a
      // caller prompt is mandatory: a subflow authors it as `promptTemplate`, a
      // process node as `isolatedPrompt`.
      const authoredIsolatedMessage =
        target.type === 'subflow' ? targetProps?.promptTemplate : targetProps?.isolatedPrompt;
      // Issue #169: for a NON-spawn, isolated, allowCallerPrompt target that has
      // NO authored message on the node itself, the caller MUST supply a prompt —
      // otherwise the target starts with an empty prompt and the chain dies
      // silently. In that exact configuration we mark `prompt` as JSON-Schema
      // `required`, turning a silent runtime dead-end into a schema-enforced
      // guarantee. Every other configuration keeps `prompt` optional as before.
      const promptIsMandatory = acceptsCallerPrompt && !acceptsCallerSpawn && !(authoredIsolatedMessage?.trim());
      const taskIsMandatory =
        acceptsCallerSpawn &&
        targetProps?.inputMode === 'isolated' &&
        !(authoredIsolatedMessage?.trim());
      const acceptsCallerSessionKey =
        target.type === 'subflow' &&
        targetProps?.sessionScope === 'per-key' &&
        targetProps?.saveConversation !== false;

      const paramProps: Record<string, unknown> = {};
      const requiredParams: string[] = [];
      const descExtras: string[] = [];
      if (target.type === 'signal') {
        paramProps.body = {
          type: "string",
          minLength: 1,
          description: "The payload the signal emits. A call without it is refused."
        };
        requiredParams.push('body');
        descExtras.push('Pass the signal data as "body"; it becomes the emitted payload.');
      } else if (acceptsCallerSpawn) {
        // `task` subsumes `prompt` for Subflow targets. One call is a normal
        // handoff; repeated calls form a queue of independently briefed jobs.
        paramProps.task = {
          type: "string",
          description: taskIsMandatory
            ? "Task for this child run. This isolated subflow has no instruction of its own, so a call without a task is refused."
            : "Task for this child run. Optional; omit it (and call the tool once) to use the subflow's configured input."
        };
        if (taskIsMandatory) requiredParams.push('task');
        descExtras.push(
          installedCapacity === 1
            ? 'This installed worker has one child conversation, so call this tool once with one complete task; more calls exceed its capacity and are refused.'
            : 'Each call queues one child run with its own "task", so you can call this tool several times in one response to split work into self-contained tasks. Up to the configured number run at once, and the results come back merged in call order.'
        );
      } else if (acceptsCallerPrompt) {
        paramProps.prompt = {
          type: "string",
          description: promptIsMandatory
            ? "Brief for the target step. It sees only this (isolated mode) and has no instruction of its own, so a call without a brief is refused."
            : "Instruction/prompt to run the target node with (isolated mode). Optional; omitted falls back to the target's default prompt."
        };
        if (promptIsMandatory) {
          requiredParams.push('prompt');
          descExtras.push('Pass the brief as "prompt": the target sees only that.');
        } else {
          descExtras.push('Optionally pass a "prompt" argument to instruct the target node; omit it to use its default prompt.');
        }
      }
      if (acceptsCallerSessionKey) {
        paramProps.sessionKey = {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description: 'Stable child-conversation handle. It overrides the authored key template for this job. Equal keys reuse and serialise access to one child chat; different keys may run concurrently.'
        };
        const knownKeys = Object.values(sharedState.subflowSessions ?? {})
          .filter((session) => session.nodeId === target.id && !!session.sessionKey)
          .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
          .slice(0, 20)
          .map((session) => session.sessionKey as string);
        descExtras.push(
          'PERSISTENT CHILD CHAT: optionally pass a stable "sessionKey". It overrides the authored key template for this job. Reusing a key appends "task" as a serialised follow-up to the same finished child conversation; different keys can run concurrently. If neither caller nor template resolves a key, the job uses a fresh one-off child.',
        );
        if (knownKeys.length > 0) {
          descExtras.push(`Existing resumable session keys for this sub-agent: ${knownKeys.map((key) => JSON.stringify(key)).join(', ')}.`);
        }
      }
      const hasParams = Object.keys(paramProps).length > 0;

      handoffTools.push({
        name: toolName,
        description: descExtras.length > 0 ? `${description}\n\n${descExtras.join('\n\n')}` : description,
        inputSchema: {
          type: "object",
          properties: hasParams ? paramProps : {}, // parameter-less for a standard handoff
          required: requiredParams
        }
      });

      log.debug(`Created handoff tool`, { toolName, targetNodeId: target.id, targetNodeLabel: target.label });
    }

    if (hasSubflowTargets || sharedState.launchedTaskIds?.length) {
      handoffTools.push(
        { name: 'subflow_task_get', description: 'Get the status and terminal result of a detached subflow task.', inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] } },
        { name: 'subflow_task_cancel', description: 'Cancel a working detached subflow task.', inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] } },
      );
    }

    log.info('Generated handoff tools', {
      toolsCount: handoffTools.length
    });

    return [
      ...handoffTools,
      ...((hasSubflowTargets || sharedState.parentRunId || sharedState.parentConversationId || sharedState.launchedTaskIds?.length || Object.keys(sharedState.subflowInvocations ?? {}).length)
        ? buildSubflowCommunicationTools() : []),
      ...(protectedPreparation ? [] : buildBehaviorToolDefinitions(sharedState.behaviorToolRegistry)),
    ];
  }

  /** When its AI cannot answer, the step begins again with the stand-in, prepared for that AI. */
  async run(sharedState: SharedState): ReturnType<BaseNode<ProcessNodeParams, SharedState, ProcessNodePrepResult, ProcessNodeExecResult>['run']> {
    for (;;) {
      try {
        return await super.run(sharedState);
      } catch (error) {
        if (!propertyOf(propertyOf(error, 'details'), 'leftToStandIn')) throw error;
      }
    }
  }

  async prep(sharedState: SharedState, node_params?: ProcessNodeParams): Promise<ProcessNodePrepResult> {
    if (isExecutionProtectedState(sharedState) && !sharedState.executionExtensionContext) {
      throw new ExecutionExtensionError('trusted_execution_context_required');
    }
    const boundModel = node_params?.properties?.boundModel;
    if (!boundModel) throw new Error('Process node requires a bound model');
    // This lease starts before the first catalog lookup and stays outside the
    // workspace mutation gate while resource/MCP preparation runs. A catalog
    // writer cannot turn a missing or ordinary model into an owner-bound model
    // between the preflight and any preparation effect.
    return withModelCatalogLease(async () => {
      const admission = await admitCatalogModel(boundModel, sharedState.executionExtensionContext ? undefined
        : { startedAt: workStartedAt(sharedState), allowedModels: sharedState.allowedModels });
      return this.prepAdmitted(sharedState, node_params, admission);
    }, { modelIds: [boundModel] });
  }

  private async prepAdmitted(
    sharedState: SharedState,
    node_params: ProcessNodeParams | undefined,
    admission: ModelCatalogAdmission,
  ): Promise<ProcessNodePrepResult> {
    log.info('prep() started');

    // Extract properties from node_params
    const nodeId = node_params?.id;
    const flowId = sharedState.flowId;
    const boundModel = admission.model.id;

    // Checked on every turn and before any prompt is rendered, so nothing is sent or
    // prepared for a model this run may not use. This also covers a model changed
    // after the flow was saved, and each member of a fallback policy.
    const outsideBoundary = modelsOutsideBoundary(admission.model, sharedState.allowedModels);
    if (outsideBoundary.length > 0) {
      const message = `This flow may not use model "${outsideBoundary.join('", "')}". Only the models on its allowed list can be used.`;
      throw Object.assign(new Error(message), { details: { code: MODEL_NOT_ALLOWED_CODE, status: 403, type: 'invalid_request_error' } });
    }
    const recordModelUsed = (modelId: string) => {
      sharedState.answeringModelId = modelId;
      if (sharedState.modelsUsed?.includes(modelId)) return;
      sharedState.modelsUsed = [...(sharedState.modelsUsed ?? []), modelId];
    };
    // A policy is recorded by the members it actually tries, which are not known yet.
    if (!admission.model.fallbackPolicy) recordModelUsed(boundModel);
    const nodeReasoningEffort = stepReasoningEffort(node_params?.properties, boundModel);
    if (nodeReasoningEffort && !admission.model.fallbackPolicy) {
      const caps = getModelConfigurationCapabilities(
        admission.model.provider,
        admission.model.adapter,
        admission.model.name,
        admission.model.reasoningEffortOptions,
      );
      if (!caps.effortLevels?.includes(nodeReasoningEffort)) {
        const allowed = caps.effortLevels?.length ? ` (allowed: ${caps.effortLevels.join(', ')})` : '';
        throw new Error(
          `Process node "${node_params?.label || nodeId || 'Process'}" sets reasoningEffort "${nodeReasoningEffort}", which is not supported by model "${admission.model.displayName || admission.model.name}"${allowed}.`,
        );
      }
    }
    const excludeModelPrompt = node_params?.properties?.excludeModelPrompt || false;
    const excludeStartNodePrompt = node_params?.properties?.excludeStartNodePrompt || false;
    const excludeSystemPrompt = node_params?.properties?.excludeSystemPrompt || false;
    const excludedSystemSections = normalizeExcludedSystemPromptSections(node_params?.properties?.excludeSystemPromptSections);
    const executionExtensionContext = sharedState.executionExtensionContext;
    if (isExecutionProtectedState(sharedState) && !executionExtensionContext) {
      throw new ExecutionExtensionError('trusted_execution_context_required');
    }
    // The protected graph may be mutated while this async preparation awaits.
    // Detach the inputs used by every MCP/resource side effect before checking
    // them, then keep using these exact admitted values through model dispatch.
    let mcpNodes = executionExtensionContext
      ? freezePreparedBindings(structuredClone(node_params?.properties?.mcpNodes ?? []))
      : node_params?.properties?.mcpNodes ?? [];
    const resourceNodes = executionExtensionContext
      ? freezePreparedBindings(structuredClone(node_params?.properties?.resourceNodes ?? []))
      : node_params?.properties?.resourceNodes ?? [];
    const currentAppId = mcpNodes[0]?.properties?.boundServer;

    log.debug('Extracted properties', {
      nodeId,
      flowId,
      boundModel,
      excludeModelPrompt: executionExtensionContext ? true : excludeModelPrompt,
      excludeStartNodePrompt,
      excludeSystemPrompt
    });

    if (!nodeId || !flowId) {
      log.error('Missing required node or flow ID', { nodeId, flowId });
      throw new Error("Process node requires node ID and flow ID");
    }

    if (!boundModel) {
      log.error('Missing bound model');
      throw new Error("Process node requires a bound model");
    }
    const terminalRouting = node_params?.properties?.terminalRouting;
    if (terminalRouting !== undefined && terminalRouting !== 'tool-free') {
      throw new Error('Invalid terminalRouting policy');
    }
    if (terminalRouting === 'tool-free') {
      const edges = this.orderedControlEdges(node_params);
      if (edges.length !== 1 || node_params?.edgeConditions?.[edges[0]]
          || this.successors.get(edges[0])?.node_params?.type !== 'finish') {
        throw new Error('Tool-free terminal routing requires a sole unconditioned Finish successor');
      }
      const props = node_params?.properties;
      if (props?.mcpNodes?.length || props?.resourceNodes?.length || props?.personaTools?.length
          || props?.allowQuestion || offersTodoTool(props, sharedState) || sharedState.mcpContext?.availableTools?.length
          || sharedState.armedSyntheticTools?.length
          || (sharedState.meetingParticipant && sharedState.meetingTurn && sharedState.meetingParticipant.controlsMode !== 'none')) {
        throw new Error('Tool-free terminal routing cannot authorize executable tools');
      }
    }

    // A contextless Process must not render resources or connect an MCP server
    // for a model that only the original owner may dispatch. ModelHandler also
    // checks this at the provider boundary, after those preparation effects.
    if (!executionExtensionContext) {
      if (isOwnerCredentialBoundModel(admission.model)) {
        if (validateOwnerCredentialBinding(admission.model)) {
          throw new ExecutionExtensionError('owner_credential_binding_invalid');
        }
        throw new ExecutionExtensionError('execution_model_step_context_required');
      }
    }
    if (isOwnerCredentialBoundModel(admission.model)) assertExecutionModelStepNodeId(nodeId);

    // Tool definitions are collected by connecting to every bound MCP server.
    // A protected run must reject foreign bindings before prompt rendering or
    // tool discovery can connect to one; filtering the advertised tools later
    // does not undo a transport handshake or a resource read.
    if (executionExtensionContext) {
      await assertExecutionExtensionCurrent(executionExtensionContext);
      const protectedServer = executionExtensionProtectedServer(executionExtensionContext);
      if (mcpNodes.some(node => node.properties?.boundServer !== protectedServer)) {
        throw new ExecutionExtensionError('execution_mcp_server_forbidden');
      }
      if (resourceNodes.some(node =>
        node.role === 'consume' && node.properties?.scope !== 'run')) {
        throw new ExecutionExtensionError('execution_external_resource_forbidden');
      }
      if (sharedState.mcpSkillSelections?.length) {
        throw new ExecutionExtensionError('execution_mcp_skills_forbidden');
      }
    }

    // Immutable Persona behavior snapshots own the native-ability boundary.
    if (sharedState.flowSnapshot) {
      sharedState.behaviorRules = structuredClone(sharedState.flowSnapshot.behaviorRules ?? []);
    }

    // Use the promptRenderer to build the complete prompt
    log.info('Using promptRenderer to build the complete prompt');
    await assertModelCatalogLeaseOwned();
    const renderedPrompt = await traceSpan('prep.renderPrompt', () => promptRenderer.renderPrompt(flowId, nodeId, {
      admittedModel: admission.model,
      renderMode: 'rendered',
      includeConversationHistory: false,
      excludeModelPrompt: executionExtensionContext ? true : excludeModelPrompt,
      excludeStartNodePrompt,
      excludeSystemPrompt,
      // FLUJO's sections describe only tools this step offers, which are
      // known after the tool set below is built.
      systemPromptContext: 'deferred',
      rejectResourceBindings: Boolean(executionExtensionContext),
      // A Persona execution is pinned to this immutable snapshot. Never fall
      // back to the mutable Flow record while one is present.
      ...(sharedState.flowSnapshot ? { flowSnapshot: sharedState.flowSnapshot } : {}),
      // Tier 3: announce each resource pill the renderer resolves as a live
      // resource:read event, attributed to this node. The renderer itself
      // stays state-agnostic — it just calls back.
      onResourceRead: (info) => sharedState.emit?.({
        type: 'resource:read',
        node: { nodeId },
        source: 'pill',
        ...info,
      }),
    }));

    // Tier 2c (named variables): inject `${var:NAME}` from the run-scoped
    // scratchpad AFTER rendering. Tier 3 then injects `${res:NAME}` resources.
    const personaContext = sharedState.personaInstructionContext;
    const appliesPersonaContext = Boolean(
      personaContext
      && sharedState.personaAttribution
      && personaContext.personaId === sharedState.personaAttribution.personaId
      && personaContext.activityId === sharedState.personaAttribution.activityId
      && personaContext.behaviorRevisionId === sharedState.personaAttribution.behaviorRevisionId
      && personaContext.rootFlowId === flowId,
    );
    const trustedPrompt = appliesPersonaContext
      ? personaContext!.instruction + '\n\n' + renderedPrompt
      : renderedPrompt;

    let completePrompt = executionExtensionContext ? trustedPrompt : await resolveRunResourceRefs(
      resolveRunVars(trustedPrompt, sharedState.variables),
      sharedState.ephemeral ? undefined : sharedState.conversationId,
      sharedState.emit,
      { nodeId },
      sharedState,
    );

    // Resolve configuration globals at execution time. The prompt-safe resolver
    // deliberately leaves secret globals as `${global:NAME}` so their values are
    // never sent to the model.
    completePrompt = executionExtensionContext ? completePrompt : await resolvePromptDynamicReferences(completePrompt, {
      conversationId: sharedState.conversationId,
      flowId,
      nodeId,
      modelId: boundModel,
      appId: currentAppId,
    }, admission.model) as string;

    // Tier 4 (persistent kv): inject `${kv:NAME}` cross-run values AFTER vars
    // and resources. Scope needs the flow's folder, fetched once (lazily) and
    // reused for the isolatedPrompt below. Plaintext, crypto-free — NOT secrets
    // (never resolveGlobalVars), and persistent unlike `${var:}` / `${res:}`.
    let kvCtx: KvFlowContext | null = null;
    const kvContext = async (): Promise<KvFlowContext> => {
      if (kvCtx) return kvCtx;
      let folder: string | undefined;
      try { folder = (await flowService.getFlow(flowId))?.folder; } catch { /* best effort */ }
      kvCtx = {
        flowId,
        folder,
        executionAuthority: sharedState.executionAuthority,
        personaAttribution: sharedState.personaAttribution,
      };
      return kvCtx;
    };
    if (!executionExtensionContext && completePrompt.includes('${kv:')) {
      completePrompt = await resolveKvNodeRefs(completePrompt, await kvContext());
    }

    // Tier 3: resource NODES wired to this step (consume role) inject their
    // contents as a "## Resources" block — the graph-visible sibling of
    // resource pills. Reads never break the run (failures render as notes).
    if (resourceNodes.length > 0) {
      await assertModelCatalogLeaseOwned();
      const resourceBlock = await ResourceHandler.processResourceNodes({
        resourceNodes,
        conversationId: sharedState.ephemeral ? undefined : sharedState.conversationId,
        emit: sharedState.emit,
        executionExtensionContext,
        executionAuthority: sharedState.executionAuthority,
        personaAttribution: sharedState.personaAttribution,
      });
      completePrompt += resourceBlock;
    }

    // Meeting participants receive a fixed protocol before the prompt is frozen
    // below. Live roster/round data stays in user inbox messages, so this system
    // prefix remains byte-identical between turns and across meeting rounds.
    // Child Subflows do not inherit meetingParticipant, keeping these coordinator
    // controls confined to the root participant flow.
    if (sharedState.meetingParticipant && sharedState.meetingTurn) {
      completePrompt = sharedState.meetingParticipant.controlsMode === 'none'
        ? appendMeetingConsultProtocol(completePrompt)
        : appendMeetingParticipantProtocol(completePrompt);
    }

    log.debug('Prompt rendered successfully', {
      completePromptLength: completePrompt.length,
      completePromptPreview: completePrompt.length > 100 ?
        completePrompt.substring(0, 100) + '...' : completePrompt
    });

    // Set the current node ID in shared state
    sharedState.currentNodeId = nodeId;

    // Check if tools are already available in shared state
    let availableTools: ToolDefinition[] = [];

    // Hoisted out of the else-branch below: the bound MCP nodes are needed for
    // resource-tool dispatch and for the synthetic-tool arming decision
    // regardless of whether the tool DEFINITIONS came from shared state or from a
    // fresh processMCPNodes call. (Previously this only ran on the fresh path, so
    // a step served from sharedState.mcpContext lost its server routing context.)
    // Issue #239: store mcpNodes for resource-tool dispatch at tool-call time.
    sharedState.currentMCPNodes = mcpNodes.length > 0 ? mcpNodes : undefined;

    if (sharedState.mcpContext && sharedState.mcpContext.availableTools && sharedState.mcpContext.availableTools.length > 0) {
      // Use tools already processed by MCPNode
      log.info('Using MCP tools from shared state', {
        toolsCount: sharedState.mcpContext.availableTools.length
      });
      availableTools = sharedState.mcpContext.availableTools;
    } else {
      if (mcpNodes.length > 0) {
        log.info('No MCP tools found in shared state, processing MCP nodes', {
          mcpNodesCount: mcpNodes.length
        });

        await assertModelCatalogLeaseOwned();
        const mcpResult = await traceSpan('prep.mcpTools', () => ToolHandler.processMCPNodes({
          mcpNodes,
          contextWindow: admission.model.contextWindow,
          signal: sharedState.abortSignal,
          executionExtensionContext,
        }));

        if (!mcpResult.success) {
          log.error('Failed to process MCP nodes', { error: mcpResult.error });
          throw new Error(`Failed to process MCP nodes: ${mcpResult.error.message}`);
        }

        availableTools = mcpResult.value.availableTools;
      }
    }

    // Dynamically learned MCP tools (via `register_tools`) materialize on steps
    // that hold cross-server discovery (`call_mcp_tool`), using the standard
    // ToolHandler pipeline so they get proper names, schemas, presets & approval.
    if (
      sharedState.learnedTools?.length &&
      canOfferRegisterTools(availableTools, {
        restricted: Boolean(executionExtensionContext) || terminalRouting === 'tool-free',
      })
    ) {
      const { mcpService } = await import('@/backend/services/mcp');
      const learned = await resolveLearnedToolsForStep(
        sharedState.learnedTools,
        availableTools,
        mcpNodes,
        mcpService,
      );
      if (learned.tools.length > 0) {
        availableTools = [...availableTools, ...learned.tools];
      }
      if (learned.mcpNodes.length > 0) {
        mcpNodes = [...mcpNodes, ...learned.mcpNodes];
        sharedState.currentMCPNodes = mcpNodes;
      }
    }

    // Generate handoff tools for each connected non-MCP node (also emits
    // `call_subflow_<slug>` tool-invocation tools for tool-mode Subflow
    // targets — issue #385 — and populates sharedState.subflowToolNameMap).
    const handoffTools = terminalRouting === 'tool-free' ? [] : await traceSpan('prep.handoffTools', () => this.generateHandoffTools(sharedState, Boolean(executionExtensionContext)));

    // Add handoff tools to available tools
    availableTools = [...availableTools, ...handoffTools];

    // Persona-native abilities are authored into the immutable Process snapshot.
    // Definitions stay in canonical order and are denied before advertisement;
    // ModelHandler remains the fenced execution boundary.
    const replayPersonaPolicy = harnessPersonaToolPolicy(sharedState.personaAttribution?.personaId);
    const personaTools = sharedState.personaAttribution
      && (replayPersonaPolicy || sharedState.executionAuthority?.commitPersonaMutation)
      ? buildPersonaTools(node_params?.properties?.personaTools, {
          maintenanceMemoryProposal: replayPersonaPolicy?.maintenanceMemoryProposal ?? Boolean(
            sharedState.executionAuthority?.proposePersonaMemoryMaintenance,
          ),
        }).filter(
          (tool) => !(sharedState.behaviorRules ?? []).some((rule) => (
            rule.effect === 'deny'
            && (rule.action === '*' || rule.action === tool.name)
            && (rule.resource === '*' || rule.resource === undefined)
          )),
        )
      : [];
    const existingToolNames = new Set(availableTools.map((tool) => tool.name));
    const collision = personaTools.find((tool) => existingToolNames.has(tool.name));
    if (collision) {
      throw new Error(`Persona tool name collides with another advertised tool: ${collision.name}`);
    }
    availableTools = [...availableTools, ...personaTools];

    // Tier 3 (issue #161): when a PRODUCE-role run-artifact resource node is
    // wired to this step, offer an explicit `write_resource` tool so the model
    // can write the artifact's real content — replacing the old passive capture
    // of the node's final text (which was empty when the step handed off). Only
    // added when such a node is wired, so resource-free steps keep byte-identical
    // tools (preserving #89 prefix-cache stability). Dispatch is handled by name
    // in ModelHandler (OpenAI path) / localToolExecutors (subscription path).
    const runResourceTools = buildRunResourceTools(resourceNodes);
    if (runResourceTools.length > 0) {
      availableTools = [...availableTools, ...runResourceTools];
    }

    // Question tool (issue #258): offer the synthetic `question` tool only when
    // this Process node explicitly opts in (`allowQuestion`). Unlike
    // read_resource it is NOT sticky-armed via armedSyntheticTools — it is
    // offered iff enabled, so flows that don't use it keep a byte-identical tool
    // set (preserving the #89 prefix-cache) and unattended flows can leave it
    // off entirely.
    const questionDeniedBySnapshot = (sharedState.behaviorRules ?? []).some(
      rule => rule.effect === 'deny'
        && rule.action === 'question'
        && (rule.resource === '*' || rule.resource === undefined),
    );
    if (node_params?.properties?.allowQuestion === true
        && !questionDeniedBySnapshot
        && !availableTools.some((t) => t.name === QUESTION_TOOL_NAME)) {
      availableTools = [...availableTools, buildQuestionTool()];
    }

    // Todo tool (issue #259): offer the synthetic `todo` tool only when this
    // Process node opts in (`enableTodoTool`) or its list is shared with its
    // family (#1706, set once, never cleared). Like the question tool, it is
    // offered iff enabled (not sticky-armed), so flows that don't use it keep a
    // byte-identical tool set (preserving the #89 prefix-cache).
    if (offersTodoTool(node_params?.properties, sharedState) &&
        !availableTools.some((t) => t.name === TODO_TOOL_NAME)) {
      availableTools = [...availableTools, buildTodoTool()];
    }
    // report_problem (#1701): offered by the conversation's first origin, which never changes, so the tool list never flips.
    if (offersReportProblem(sharedState) && !availableTools.some((t) => t.name === REPORT_PROBLEM_TOOL_NAME)) {
      availableTools = [...availableTools, buildReportProblemTool()];
    }
    // wait_tool_call / cancel_tool_call: from this conversation's first "still running" answer on.
    if (offersHandBackTools(sharedState.conversationId) && !availableTools.some((t) => isHandBackToolName(t.name))) {
      availableTools = [...availableTools, ...buildHandBackTools()];
    }
    availableTools = [...availableTools, ...toolSetToolsFor(stepToolSetNames(node_params?.properties, sharedState),
      { conversationId: sharedState.conversationId, nodeId }, new Set(availableTools.map((tool) => tool.name)))];

    // Meeting tools are coordinator-owned capabilities. Replace any colliding
    // advertised names with our fixed definitions, both to keep the block
    // deterministic and to ensure a server tool can never impersonate a meeting
    // control. Ordinary conversations retain their exact existing tool set.
    if (
      sharedState.meetingParticipant
      && sharedState.meetingTurn
      && sharedState.meetingParticipant.controlsMode !== 'none'
    ) {
      availableTools = [
        ...availableTools.filter((tool) => !isMeetingToolName(tool.name)),
        ...buildMeetingTools({ teams: agentsMayStartTeams(sharedState.meetingParticipant) }),
      ];
    }
    const leavesToolsOut = makesPicturesOrVideos(admission.model);
    const toolsLeftOut = leavesToolsOut && hasChosenTools(availableTools, sharedState.conversationId);
    if (leavesToolsOut) availableTools = [];

    // Record the model-facing-name -> (server, tool) mapping for MCP tools so the
    // model's tool calls can be decoded later, including across a tool-approval
    // resume (#16). Handoff tools have no server and are decoded by name prefix.
    if (executionExtensionContext) {
      const { executionExtensionProtectedServer, authorizeExecutionExtensionHandoffs } = await import('@/backend/execution/extensions');
      if (terminalRouting === 'tool-free' && availableTools.length) throw new Error('Tool-free terminal routing cannot authorize executable tools');
      const server = executionExtensionProtectedServer(executionExtensionContext);
      availableTools = availableTools.filter(tool =>
        tool.server === server || handoffTools.some(handoff => handoff.name === tool.name));
      sharedState.toolNameMap = {};
      const permitted=await authorizeExecutionExtensionHandoffs(executionExtensionContext, handoffTools.map(tool => tool.name));
      if(permitted)availableTools=availableTools.filter(tool=>tool.server===server||permitted.includes(tool.name));
    }
    // A decision limits connected tools only. Handoffs follow edges the flow drew, and
    // FLUJO's own helpers such as `todo` act on nothing outside the run.
    const allowedByDecision = effectiveAllowedToolNames(sharedState);
    if (allowedByDecision) {
      availableTools = availableTools.filter((tool) => !tool.server
        || allowedByDecision.includes(tool.originalName ?? tool.name));
    }
    sharedState.toolNameMap = sharedState.toolNameMap || {};
    const approvalNames = node_params?.properties?.requireApprovalFor;
    const approveWrites = node_params?.properties?.requireApprovalForWrites === true;
    for (const tool of availableTools) {
      if (tool.server && tool.originalName) {
        // Anything other than an explicit read-only hint counts as a change, so a
        // server that says nothing about a tool still gets a person to look at it.
        tool.requiresApproval = approvalNames?.includes(tool.originalName)
          || (approveWrites && tool.annotations?.readOnlyHint !== true)
          || undefined;
        tool.context = {
          conversationId: sharedState.conversationId,
          flowId,
          nodeId,
          modelId: boundModel,
          appId: tool.server,
        };
        // Issue #255: carry the advertise-time identity (client generation +
        // schema hash) so a stale dispatch after a reconnect is rejected.
        sharedState.toolNameMap[tool.name] = {
          server: tool.server,
          tool: tool.originalName,
          timeout: tool.timeout,
          nodeId: tool.nodeId,
          clientGeneration: tool.clientGeneration,
          schemaHash: tool.schemaHash,
          annotations: tool.annotations,
          requiresApproval: tool.requiresApproval,
          uiResourceUri: tool.uiResourceUri,
          presetArgs: tool.presetArgs,
          context: tool.context,
        };
      }
    }

    // #1448: large MCP tool sets reach the model as a short catalog first, with
    // full descriptions loaded on demand, and code mode may be offered. Every
    // filtered tool stays in toolNameMap, so dispatch and approval are unchanged.
    const stepToolsForPrompt = availableTools;
    const loadedNames = sharedState.learnedTools?.length
      ? [...(sharedState.loadedDeferredTools ?? []), ...learnedToolEncodedNames(sharedState.learnedTools)]
      : sharedState.loadedDeferredTools;
    const stepTools = planStepTools({
      tools: availableTools,
      nodeId,
      toolLoading: node_params?.properties?.toolLoading,
      codeMode: node_params?.properties?.codeMode,
      loadedNames,
      model: admission.model ?? undefined,
      restricted: Boolean(executionExtensionContext) || terminalRouting === 'tool-free',
    });
    availableTools = stepTools.tools;
    if (
      canOfferRegisterTools(stepToolsForPrompt, {
        restricted:
          Boolean(executionExtensionContext) ||
          terminalRouting === 'tool-free' ||
          Boolean(allowedByDecision),
      })
    ) {
      availableTools = [
        ...availableTools,
        buildRegisterToolsTool({ callThrough: stepTools.catalog.callThrough }),
      ];
    }
    attachRuntimeOnly(sharedState, 'stepToolCatalog', stepTools.catalog);

    // read_resource is armed from what this step has before any stored-result
    // link exists (see below), so the prompt can already describe it.
    const hasMcpTools = stepTools.catalog.tools.length > 0;
    const hasWriteResource = availableTools.some((t) => t.name === WRITE_RESOURCE_TOOL_NAME);
    const hasResourceNodes = resourceNodes.length > 0;
    const hasNativeResources = availableTools.some(
      (t) => t.name === LIST_MCP_RESOURCES_TOOL_NAME,
    );
    // A saved conversation stores run resources whatever its tools: the context
    // fold archives folded turns and an oversized message is stored whole (#1877).
    const savedConversation = Boolean(sharedState.conversationId) && !sharedState.ephemeral;
    const armsReadResourceAtPrep = !executionExtensionContext && terminalRouting !== 'tool-free' && (
      hasMcpTools || hasWriteResource || hasResourceNodes || hasNativeResources || savedConversation
    );
    const offersReadResource = armsReadResourceAtPrep || (
      !executionExtensionContext && (sharedState.armedSyntheticTools ?? []).includes(READ_RESOURCE_TOOL_NAME)
    );
    const promptTools = [
      ...stepToolsForPrompt,
      ...availableTools.filter((tool) => !tool.server && !stepToolsForPrompt.includes(tool)),
    ];
    completePrompt = fillFlujoSystemSections(completePrompt, buildFlujoSystemPrompt({
      tools: offersReadResource && !promptTools.some((t) => t.name === READ_RESOURCE_TOOL_NAME)
        ? [...promptTools, { name: READ_RESOURCE_TOOL_NAME }]
        : promptTools,
      handoffs: availableTools
        .filter((tool) => !tool.server && tool.name.startsWith(HANDOFF_TOOL_PREFIX))
        .map((tool) => ({
          name: tool.name,
          targetType: sharedState.handoffTargetTypes?.[sharedState.handoffNameMap?.[tool.name] ?? ''] ?? 'unknown',
        })),
      startedByAgent: Boolean(sharedState.parentRunId || sharedState.parentConversationId),
      guidance: admission.guidance?.level ?? 'full',
    }, excludedSystemSections));

  // Create a properly typed PrepResult
  const prepResult: ProcessNodePrepResult = {
    nodeId,
    nodeType: 'process',
    flowId: sharedState.flowId,
    currentPrompt: completePrompt,
    boundModel,
    mcpNodesForDispatch: mcpNodes,
    availableTools: availableTools,
    ...(toolsLeftOut ? { toolsLeftOut } : {}),
    messages: [], // Will be populated after reordering
    // Forwarded so self-orchestrating adapters can surface mid-run tool-approval
    // prompts on this conversation's event stream and honour the approval setting.
    conversationId: sharedState.conversationId,
    runId: sharedState.logicalRunId,
    toolResults: stepToolResultsFor(node_params?.properties, sharedState),
    archiveModelTurns: !sharedState.ephemeral,
    codexSession: sharedState.codexSessions?.[nodeId],
    responsesSession: sharedState.responsesSessions?.[nodeId],
    onResponsesSessionChange: (session) => {
      sharedState.responsesSessions = replaceResponsesSession(sharedState.responsesSessions, nodeId, session);
    },
    onCodexSessionChange: (session) => {
      if (session) {
        sharedState.codexSessions = { ...(sharedState.codexSessions ?? {}), [nodeId]: session };
      } else if (sharedState.codexSessions?.[nodeId]) {
        const { [nodeId]: _removed, ...remaining } = sharedState.codexSessions;
        sharedState.codexSessions = Object.keys(remaining).length > 0 ? remaining : undefined;
      }
    },
    requireToolApproval: requireApprovalOf(sharedState.requireApproval),
    onApprovalRequired: sharedState.onApprovalRequired,
    approvalConversationId: sharedState.approvalConversationId,
    // Issue #258: carry the resolved unattended flag so execCore can pass it to
    // the model call (the synthetic `question` tool degrades in unattended runs).
    unattended: sharedState.unattended,
    behaviorRules: structuredClone(sharedState.behaviorRules ?? []),
    executionAuthority: sharedState.executionAuthority,
    executionExtensionContext,
    personaAttribution: sharedState.personaAttribution,
    ...(sharedState.temperatureOverrideOnce !== undefined
      ? { temperatureOverride: sharedState.temperatureOverrideOnce }
      : {}),
    ...(sharedState.modelOverrides !== undefined
      ? { modelOverrides: sharedState.modelOverrides }
      : {}),
  };
  // The admitted model may contain an encrypted or legacy plaintext ApiKey.
  // PocketFlow logs prepResult and the debugger clones it; keep this runtime
  // capability on the same object but outside every enumerable trace surface.
  Object.defineProperty(prepResult, 'modelCatalogAdmission', {
    value: admission,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  // The cursor lives on SharedState so another visit to this Process node and
  // a saved-state resume continue the same run-wide sequence. Keep this live
  // reference out of debugger snapshots and persisted prep results.
  Object.defineProperty(prepResult, 'recordModelUsed', {
    value: recordModelUsed,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  attachRuntimeOnly(prepResult, 'toolCatalog', stepTools.catalog);
  attachRuntimeOnly(prepResult, 'markToolsLoaded', (names: readonly string[]) => addLoadedDeferredTools(sharedState, names));
  attachRuntimeOnly(prepResult, 'registerLearnedTools', (server: string, tools: readonly string[]) => addLearnedTools(sharedState, server, tools));
  Object.defineProperty(prepResult, 'takeModelStepOrdinal', {
    value: () => takeExecutionModelStepOrdinal(sharedState, nodeId, prepResult.runId),
    enumerable: false,
    writable: false,
    configurable: false,
  });

    Object.defineProperty(prepResult, 'nativeFlowSnapshot', {
      value: sharedState.personaAttribution ? sharedState.flowSnapshot : undefined,
      enumerable: false,
    });
    // runFlow's owner/cancellation-registration signal must reach the provider
    // even when the separate execution authority remains current. Keep this
    // live capability out of serialized preparation/debugger records.
    Object.defineProperty(prepResult, 'abortSignal', {
      value: sharedState.abortSignal,
      enumerable: false,
    });

    // Prompt-cache stability (issue #249): FREEZE the assembled system prompt
    // per (conversation, node) on first render and re-send it byte-identically
    // thereafter, so it forms a stable provider cache prefix (mirrors the #89
    // tool-block freeze). Drift in `${resource:}` / `${kv:}` pills (or a date
    // injection) must NOT mutate the frozen prefix — that would invalidate the
    // provider's prefix cache — and adds no message to the conversation (#1333):
    // live values come from tools, and `per-turn` steps re-render every turn.
    // Rebuilt when the step's model changes or its guidance level drops to Full (#1701).
    const requestedPromptPolicy = node_params?.properties?.systemPromptPolicy;
    if (requestedPromptPolicy !== undefined && requestedPromptPolicy !== 'stable' && requestedPromptPolicy !== 'per-turn') {
      throw new Error('Choose stable or per-turn system instructions for this step.');
    }
    const systemPromptPolicy = requestedPromptPolicy ?? 'stable';
    prepResult.systemPromptPolicy = systemPromptPolicy;
    const fresh = { content: completePrompt, modelId: boundModel, level: admission.guidance?.level ?? 'full' as const };
    const freeze = systemPromptPolicy === 'per-turn'
      ? { content: completePrompt, frozenSystemPrompts: sharedState.frozenSystemPrompts ?? {}, frozeNow: false, level: fresh.level,
        frozenSystemPromptGuidance: { ...sharedState.frozenSystemPromptGuidance, [nodeId]: { modelId: boundModel, level: fresh.level } } }
      : resolveFrozenStepPrompt(nodeId, fresh, sharedState);
    sharedState.frozenSystemPrompts = freeze.frozenSystemPrompts;
    sharedState.frozenSystemPromptGuidance = freeze.frozenSystemPromptGuidance;
    prepResult.guidanceLevel = freeze.level;
    const systemPromptContent = freeze.content;
    if (freeze.frozeNow) {
      log.info('Froze system prompt for node (first render)', {
        nodeId,
        length: completePrompt.length,
      });
    }
    // Keep prepResult.currentPrompt consistent with the (possibly frozen) content
    // actually sent on the wire.
    prepResult.currentPrompt = systemPromptContent;

    // Create our own system message with the (frozen) prompt as FlujoChatMessage
    // This injected projection is not a new conversation event. Stable identity
    // lets an unchanged archived prefix reuse its summary across steps/restarts;
    // changed prompt content still invalidates the complete source digest.
    const systemMessage: FlujoChatMessage = {
      id: `process-system:${nodeId}`,
      role: 'system',
      content: systemPromptContent,
      timestamp: sharedState.createdAt,
    };

    log.info('Added system message from prompt template', {
      contentLength: systemPromptContent.length,
      contentPreview: systemPromptContent.length > 100 ?
        systemPromptContent.substring(0, 100) + '...' : systemPromptContent
    });

    // Begin the shared immutable materialization pipeline. Runtime-only reads,
    // resource events, and tool setup remain outside it; the same pure fold /
    // scope / finalization stages are also used by the read-only preview route.
    const inputMode = node_params?.properties?.inputMode ?? 'full-history';
    // Caller handoff input (issue #96): the single-shot, node-id-scoped `prompt`
    // an upstream routing model passed via the handoff tool — the same value
    // SubflowNode.prep reads. It lets an ISOLATED process node receive a message
    // handed to it by the previous node, exactly like an isolated subflow. Read
    // WITHOUT clearing: a Process node's tool loop re-runs prep() on every
    // iteration (runFlow re-enters the node), so clearing here would lose the
    // caller prompt mid-loop. runFlow resets handoffInput at each handoff
    // transition, so it stays scoped to this node's visit and never leaks to a
    // later node or a subsequent turn.
    const handoffForThisNode =
      sharedState.handoffInput && sharedState.handoffInput.targetNodeId === node_params?.id
        ? sharedState.handoffInput
        : undefined;
    // Claude's session resume tracks a message-count watermark. An
    // output-folded history from another node no longer aligns with it, so keep
    // the full history for this eligible call. Explicit input scoping remains
    // unsafe and continues through the normal wire-view path below.
    const preserveFullHistoryForClaudeResume =
      inputMode === 'full-history' && admission.model.adapter === 'claude-cli';

    let collapsedNodeIds = new Set<string>();
    if (!preserveFullHistoryForClaudeResume) {
      try {
        const flow = sharedState.flowSnapshot ?? await flowService.getFlow(flowId);
        collapsedNodeIds = new Set(
          (flow?.nodes ?? [])
            .filter((n) => n.type === 'process' && n.data?.properties?.outputMode === 'latest-message')
            .map((n) => n.id)
        );
      } catch (err) {
        // Collapsing is a context-token optimization — never block the run on it.
        log.warn('Could not resolve outputMode collapse set; sending the full wire view', { err });
      }
    }
    const materializationBase = prepareModelInputMaterialization({
      canonicalMessages: sharedState.messages,
      systemMessage,
      collapsedNodeIds,
    });
    prepResult.messages = materializationBase.threaded;
    let wireBase = materializationBase.folded;

    // Chat references are a wire-only projection: preserve canonical serialized
    // pills in SharedState.messages, but expand only resources authorized for
    // this ProcessNode and non-secret globals before the model sees them.
    if (!executionExtensionContext && wireBase.some((message) =>
      message.role === 'user'
      && typeof message.content === 'string'
      && (message.content.includes('${') || message.content.includes('@'))
    )) {
      const resolvedWireBase = await Promise.all(wireBase.map(async (message): Promise<FlujoChatMessage> => {
        if (message.role !== 'user' || typeof message.content !== 'string') return message;
        await assertModelCatalogLeaseOwned();
        let content = await promptRenderer.resolveChatMessageReferences(
          message.content,
          mcpNodes,
          (info) => sharedState.emit?.({
            type: 'resource:read',
            node: { nodeId },
            source: 'pill',
            ...info,
          }),
        );
        content = await resolveRunResourceRefs(
          content,
          sharedState.ephemeral ? undefined : sharedState.conversationId,
          sharedState.emit,
          { nodeId },
          sharedState,
        );
        content = await resolvePromptDynamicReferences(content, {
          conversationId: sharedState.conversationId,
          flowId,
          nodeId,
          modelId: boundModel,
          appId: currentAppId,
        }, admission.model) as string;
        return content === message.content
          ? message
          : { ...message, content } as FlujoChatMessage;
      }));
      // A literal @path or unresolved reference can pass through unchanged.
      // Preserve the full-history identity in that case: a wire-only array
      // disables native session resume even when its content is identical.
      if (resolvedWireBase.some((message, index) => message !== wireBase[index])) {
        wireBase = resolvedWireBase;
      }
    }

    let resolvedIsolatedPrompt: string | undefined;
    if (inputMode !== 'full-history' || wireBase !== prepResult.messages) {
      // Runtime reference reads stay outside the immutable materializer. Their
      // resolved value is supplied as plain data to the shared scoping stage.
      const allowCallerPrompt = node_params?.properties?.allowCallerPrompt !== false;
      const callerPrompt = allowCallerPrompt ? handoffForThisNode?.prompt?.trim() : undefined;
      if (callerPrompt) {
        log.info('Using caller-supplied prompt for isolated process node', { nodeId });
      }
      const isolatedPrompt = callerPrompt || node_params?.properties?.isolatedPrompt;
      resolvedIsolatedPrompt = executionExtensionContext ? isolatedPrompt : isolatedPrompt !== undefined
        ? await resolveRunResourceRefs(
            resolveRunVars(isolatedPrompt, sharedState.variables),
            sharedState.ephemeral ? undefined : sharedState.conversationId,
            sharedState.emit,
            { nodeId },
            sharedState,
          )
        : isolatedPrompt;
      if (!executionExtensionContext && typeof resolvedIsolatedPrompt === 'string') {
        resolvedIsolatedPrompt = await resolvePromptDynamicReferences(resolvedIsolatedPrompt, {
          conversationId: sharedState.conversationId,
          flowId,
          nodeId,
          modelId: boundModel,
          appId: currentAppId,
        }, admission.model) as string;
      }
      if (!executionExtensionContext
        && typeof resolvedIsolatedPrompt === 'string'
        && resolvedIsolatedPrompt.includes('${kv:')) {
        resolvedIsolatedPrompt = await resolveKvNodeRefs(resolvedIsolatedPrompt, await kvContext());
      }
    }

      await assertModelCatalogLeaseOwned();
      const approvedMcpSkills = executionExtensionContext ? undefined : await loadApprovedMcpSkillSelections(
      sharedState.conversationId,
      sharedState.mcpSkillSelections,
    );

    let materialized = finalizeModelInputMaterialization({
      ...materializationBase,
      folded: wireBase,
      systemContent: systemPromptContent,
      inputMode,
      isolatedPrompt: resolvedIsolatedPrompt,
      mcpAppContexts: sharedState.mcpAppContexts,
      mcpSkills: approvedMcpSkills,
    });
    prepResult.wireMessages = materialized.wireChanged
      ? materialized.scoped
      : undefined;

    // Issue #168 / #239: expose the synthetic `read_resource` tool so the model
    // can dereference a `flujo://run/...` marker (left by an oversized captured
    // tool result/args, or by compaction) back to full content — even when the
    // flujo MCP server isn't attached — and can fetch native MCP resource URIs it
    // discovers via list_mcp_resources.
    //
    // Arming is FRONT-LOADED and MONOTONE, for prefix-cache stability (#89).
    // The original gate armed the tool the first turn a `flujo://run/` URI showed
    // up on the wire. That is inherently a mid-conversation flip: turn N has no
    // URI and turn N+1 does, so the tool block — which serializes AHEAD of the
    // messages — changes shape exactly once per run, invalidating the ENTIRE
    // provider prefix cache on that turn. Since compaction can mint a URI from
    // any oversized tool result, "a URI might appear later" is true for
    // essentially every tool-using step, so waiting for the marker bought no
    // token saving and cost a guaranteed full cache miss.
    //
    // Instead: decide from conditions known AT PREP TIME, before any URI exists —
    // does this step have MCP tools (whose results can be captured/compacted into
    // a URI), a write_resource tool, wired resource nodes, native resources, or a
    // saved conversation (whose context fold stores an archive, #1877)? Only a
    // run that can store nothing keeps a tool set without these two tools.
    const wireForScan = prepResult.wireMessages ?? wireBase;
    // Retained for conversations RESUMED from before this change, whose history
    // already carries a URI but whose step might not match the conditions below.
    const historyHasRunResourceUri = wireForScan.some((message) => {
      // A materialized media URI is transport metadata: the next model receives
      // its localPath as an artifact descriptor and, when supported, the bytes
      // are hydrated automatically. Only unresolved media still needs the
      // read_resource escape hatch. Other URI markers in message/tool content
      // remain model-visible and continue to arm the tool.
      const { media, ...modelVisibleMessage } = message;
      if (JSON.stringify(modelVisibleMessage).includes(RUN_RESOURCE_SCHEME)) return true;
      return media?.some(
        part => part.resourceUri?.startsWith(RUN_RESOURCE_SCHEME) && !part.localPath,
      ) ?? false;
    });
    const shouldArmReadResource = armsReadResourceAtPrep
      || (!executionExtensionContext && terminalRouting !== 'tool-free' && historyHasRunResourceUri);

    // Sticky arming: a synthetic tool offered once on this conversation keeps
    // being offered. Guards the reverse flip — e.g. a server's resource listing
    // succeeding on turn 1 (arming list_mcp_resources) and throwing on turn 2,
    // which would otherwise drop the tool and rewrite the block.
    // A private execution's approved tool set cannot acquire local capabilities
    // after the earlier filter, including sticky tools from a prior failed turn.
    const armed = new Set(executionExtensionContext || leavesToolsOut ? [] : sharedState.armedSyntheticTools ?? []);
    if (shouldArmReadResource && !leavesToolsOut) {
      armed.add(READ_RESOURCE_TOOL_NAME);
      // Any step that can mint a run resource must also be able to enumerate
      // the concrete URI afterwards. This is front-loaded alongside
      // read_resource so the provider tool block remains byte-stable.
      armed.add(LIST_MCP_RESOURCES_TOOL_NAME);
    }

    // prepResult.availableTools is the same array reference, so these are picked
    // up by execCore's toolNameMap build and the model call.
    if (armed.has(READ_RESOURCE_TOOL_NAME) &&
        !availableTools.some((t) => t.name === READ_RESOURCE_TOOL_NAME)) {
      availableTools.push(buildReadResourceTool());
    }
    if (armed.has(LIST_MCP_RESOURCES_TOOL_NAME) &&
        !availableTools.some((t) => t.name === LIST_MCP_RESOURCES_TOOL_NAME)) {
      // Built from configuration only (no probe), so the bytes match the
      // definition a successful resource probe emits on a later turn.
      availableTools.push(buildListMCPResourcesTool(mcpNodes));
    }

    if (armed.size > 0) {
      sharedState.armedSyntheticTools = Array.from(armed).sort();
    }

    // Todo state is plain data supplied to the shared immutable finalizer.
    // The canonical transcript remains untouched.
    const additionalWireMessages: FlujoChatMessage[] = [];
    if (offersTodoTool(node_params?.properties, sharedState) && (sharedState.todos?.length ?? 0) > 0) {
      const todoBlock = formatTodoBlock(sharedState.todos);
      if (todoBlock) {
        additionalWireMessages.push({
          id: uuidv4(),
          role: 'user',
          content: todoBlock,
          timestamp: Date.now(),
        } as FlujoChatMessage);
      }
    }
    // #1419: the step handed off to Finish without an answer. Ask for it last,
    // on the wire only, so the person's transcript keeps just the answer.
    const finishAnswerTurn = Boolean(node_params?.id) && sharedState.finishAnswerTurn?.nodeId === node_params?.id;
    if (finishAnswerTurn) {
      additionalWireMessages.push({
        id: uuidv4(),
        role: 'user',
        content: FINISH_ANSWER_INSTRUCTION,
        timestamp: Date.now(),
      } as FlujoChatMessage);
    }
    if (additionalWireMessages.length > 0) {
      materialized = finalizeModelInputMaterialization({
        ...materializationBase,
        folded: wireBase,
        systemContent: systemPromptContent,
        inputMode,
        isolatedPrompt: resolvedIsolatedPrompt,
        mcpAppContexts: sharedState.mcpAppContexts,
        mcpSkills: approvedMcpSkills,
        additionalWireMessages,
      });
      prepResult.ephemeralWireMessages = additionalWireMessages;
    }
    prepResult.modelInputForArchive = materialized.snapshot;

    log.info('Assembled node context', {
      systemMessageCount: 1,
      totalMessageCount: prepResult.messages.length,
      inputMode,
      wireMessageCount: prepResult.wireMessages?.length,
    });

    // Debugger model-input visualization (issue #153): explain how this exact
    // conversation reaches the model — the resolved system message, the wire
    // conversation the model receives (after fold + scope + handoff-plumbing
    // strip), and per-message provenance. Derived from the SAME pipeline
    // functions used above, so it can never drift from behaviour. Gated on debug
    // mode so normal runs pay nothing, and carries
    // conversation content ONLY (never credentials).
    if (sharedState.debugMode) {
      try {
        prepResult.modelInput = materialized.snapshot;
        // Issue #167 (Phase 2 of #162): expose the per-model-call wire snapshots
        // this visit produced as an ordered array the debugger can page through,
        // keeping `modelInput` as the first/representative entry for backward
        // compatibility. A Process node makes exactly ONE model call per visit:
        // the FLUJO-driven tool loop re-runs the whole node each iteration (each
        // becomes its own DebugStep with its own snapshot), and a self-
        // orchestrating adapter (Claude subscription) runs its additional turns
        // internally where FLUJO cannot recompute the wire — so the outer wire is
        // the faithful representative and the array has a single entry today. The
        // plural shape lets the frontend page uniformly and is ready for any
        // future in-node multi-call loop.
        prepResult.modelInputs = [prepResult.modelInput];
      } catch (err) {
        // Observability must never break a run.
        log.warn('Could not derive model-input debug view', { err });
      }
    }

    // Graceful landing (issue #253): when runFlow has flagged this as the forced
    // final summary turn (the agentic-turn budget was exhausted), strip EVERY
    // tool so the model can only produce a text-only summary. The forced summary
    // instruction + synthetic tool-results were already appended to the history
    // by runFlow, so prepResult.messages already carries them.
    if (sharedState.forceSummaryTurn) {
      log.info(`[ProcessNode ${prepResult.nodeId}] Forced summary turn: stripping all tools for graceful landing (#253).`);
      prepResult.availableTools = [];
      prepResult.forceSummaryTurn = true;
    }
    if (finishAnswerTurn) {
      log.info(`[ProcessNode ${prepResult.nodeId}] Asking once more, without tools, for the answer it did not write before Finish (#1419).`);
      prepResult.availableTools = [];
      prepResult.finishAnswerTurn = true;
    }

    if (terminalRouting === 'tool-free' && prepResult.availableTools?.length) {
      throw new Error('Tool-free terminal routing cannot advertise executable tools');
    }
    // Written last so it reflects every late change above, such as sticky synthetic
    // tools or the forced summary turn that strips all tools.
    // Deferred tools are offered too, only not described yet (#1448).
    sharedState.offeredToolNames = [
      ...(prepResult.availableTools ?? []).map((tool) => tool.name),
      ...(prepResult.availableTools?.length ? stepTools.deferredNames : []),
    ];
    log.info('prep() completed', {
      completePromptLength: completePrompt.length,
      boundModel,
      hasTools: !!prepResult.availableTools?.length,
      toolsCount: prepResult.availableTools?.length || 0,
      messagesCount: prepResult.messages.length
    });

    return prepResult;
  }

  async execCore(prepResult: ProcessNodePrepResult, node_params?: ProcessNodeParams): Promise<ProcessNodeExecResult> {
    log.info('execCore() started', {
      boundModel: prepResult.boundModel,
      promptLength: prepResult.currentPrompt?.length,
      messagesCount: prepResult.messages?.length || 0
    });

    // Add verbose logging of the entire prepResult
    log.debug('execCore() prepResult', prepResult);
    const storedWorkflow = node_params?.properties?.workflowScript;
    if (storedWorkflow) return (await import('../ultracode/workflowStep')).runWorkflowStep(prepResult, storedWorkflow);

    try {
      if (prepResult.executionExtensionContext && !prepResult.mcpNodesForDispatch) {
        throw new ExecutionExtensionError('execution_mcp_admission_required');
      }
      // Prepare tools if available
      if (node_params?.properties?.terminalRouting === 'tool-free' && prepResult.availableTools?.length) {
        throw new Error('Tool-free terminal routing cannot prepare executable tools');
      }
      let tools: OpenAI.ChatCompletionFunctionTool[] | undefined = undefined; // Initialize tools

      if (prepResult.availableTools && prepResult.availableTools.length > 0) {
        const toolsResult = ToolHandler.prepareTools({
          availableTools: prepResult.availableTools
        });

        if (!toolsResult.success) {
          log.error('Failed to prepare tools', { error: toolsResult.error });
          throw new Error(`Failed to prepare tools: ${toolsResult.error.message}`);
        }

        tools = toolsResult.value.tools;
      }

      // Rebuild the model-facing-name -> (server, tool) map from the bound tools
      // (mirrors prep()'s SharedState.toolNameMap) so adapters that run their own
      // agentic tool loop (Claude subscription) can dispatch calls to mcpService.
      const toolNameMap: Record<string, DecodedTool> = {};
      // Deferred tools (#1448) are still the step's tools: `call_tool` and
      // code mode dispatch them through this map.
      const mappedTools = prepResult.availableTools?.length
        ? [...prepResult.availableTools, ...(prepResult.toolCatalog?.tools ?? [])]
        : [];
      for (const t of mappedTools) {
        if (t.server && t.originalName) {
          // Issue #255: preserve the identity token for the adapter dispatch path too.
          toolNameMap[t.name] = {
            server: t.server,
            tool: t.originalName,
            timeout: t.timeout,
            nodeId: t.nodeId,
            clientGeneration: t.clientGeneration,
            schemaHash: t.schemaHash,
            annotations: t.annotations,
            requiresApproval: t.requiresApproval,
            uiResourceUri: t.uiResourceUri,
            presetArgs: t.presetArgs,
            context: t.context,
          };
        }
      }

      // Get the node name for display
      const nodeName = node_params?.label || node_params?.properties?.name || 'Process Node';

      // --- Log before calling the model ---
      const lastMessage = prepResult.messages && prepResult.messages.length > 0 ? prepResult.messages[prepResult.messages.length - 1] : null;
      log.debug(`[ProcessNode ${prepResult.nodeId}] Calling ModelHandler.callModel`, {
        modelId: prepResult.boundModel,
        messageCount: prepResult.messages?.length || 0,
        toolCount: tools?.length || 0,
        lastMessageType: lastMessage?.role,
        lastMessageToolCallId: lastMessage?.role === 'tool' ? lastMessage.tool_call_id : undefined,
        lastMessageContentPreview: typeof lastMessage?.content === 'string' ? lastMessage.content.substring(0, 100) + '...' : '(non-string content)'
      });

      let modelResult;
      let usedToolFreeFallback = node_params?.properties?.terminalRouting === 'tool-free';
      // Only owner-bound completions call this reservation. The first request
      // and optional tool-free fallback consume consecutive run-wide slots.
      const processNodeId = node_params?.id;
      const takeModelStepOrdinal = (): number => {
        if (!processNodeId || node_params?.id !== processNodeId || prepResult.nodeId !== processNodeId) {
          throw new ExecutionExtensionError('execution_model_step_slot_required');
        }
        if (!prepResult.takeModelStepOrdinal) throw new ExecutionExtensionError('execution_model_step_run_state_invalid');
        return prepResult.takeModelStepOrdinal();
      };
      try {
        const callModelWithTools = async (
          attemptTools: OpenAI.ChatCompletionFunctionTool[] | undefined,
        ) => {
          await prepResult.executionAuthority?.assertCurrent();
          const result = await ModelHandler.callModel({
            modelId: prepResult.boundModel,
            modelCatalogAdmission: prepResult.modelCatalogAdmission,
            prompt: prepResult.currentPrompt,
            systemPromptPolicy: prepResult.systemPromptPolicy,
            guidanceLevel: prepResult.guidanceLevel,
            messages: prepResult.messages,
            // Scoped view for latest-message / isolated inputMode; when unset the
            // model sees `messages` verbatim (full-history). Persistence always uses
            // the full `messages`, never this.
            wireMessages: prepResult.wireMessages,
            ephemeralWireMessages: prepResult.ephemeralWireMessages,
            tools: attemptTools,
            // Per-node override of the agentic-turn cap. ModelHandler merges this with
            // the bound model's maxTurns setting and the system default (255), replacing
            // the former hard-coded 30 that aborted long Claude-subscription runs (#48).
            maxTurns: node_params?.properties?.maxTurns,
            // Per-node override of the per-completion output-token cap (#189).
            // ModelHandler resolves this against the bound model's maxTokens, then
            // lets the adapter apply its own default when both are unset.
            maxTokens: node_params?.properties?.maxTokens,
            temperatureOverride: prepResult.temperatureOverride,
            modelOverrides: (() => {
              const nodeEffort = stepReasoningEffort(node_params?.properties, prepResult.boundModel);
              if (!nodeEffort) return prepResult.modelOverrides;
              return { reasoningEffort: nodeEffort, ...(prepResult.modelOverrides ?? {}) };
            })(),
            // Thread the existing Process-node summarizing-compaction settings;
            // ModelHandler previously resolved them with `undefined` (#356).
            compactionMode: node_params?.properties?.compactionMode,
            compactionKeepTokens: node_params?.properties?.compactionKeepTokens,
            onFinalWire: prepResult.modelInput
              ? (finalWire, finalModelInput) => {
                  if (finalModelInput) {
                    prepResult.modelInput = finalModelInput;
                    prepResult.modelInputForArchive = finalModelInput;
                  }
                  const captured = finalWire.map((message, index) => ({
                    ...message,
                    id: `final-wire-${prepResult.nodeId}-${index}`,
                    timestamp: Date.now(),
                    content: Array.isArray(message.content)
                      ? message.content.map((part) => {
                          if (part && typeof part === 'object' && 'image_url' in part) {
                            const image = (part as { image_url?: { url?: string } }).image_url;
                            return { type: 'text' as const, text: `[image omitted from debugger snapshot: ${image?.url?.slice(0, 32) ?? 'unknown'}…]` };
                          }
                          return part;
                        })
                      : message.content,
                  })) as FlujoChatMessage[];
                  prepResult.modelInput!.wireMessages = captured;
                  prepResult.modelInputs = [prepResult.modelInput!];
                }
              : undefined,
            archiveModelTurns: prepResult.archiveModelTurns,
            modelInputForArchive: prepResult.modelInputForArchive,
            nodeName, // Pass the node name to be included in the response header
            nodeId: prepResult.nodeId, // Pass the node ID
            takeModelStepOrdinal,
            toolNameMap, // Lets self-orchestrating adapters dispatch tool calls to mcpService
            toolCatalog: prepResult.toolCatalog,
            markToolsLoaded: prepResult.markToolsLoaded,
            registerLearnedTools: prepResult.registerLearnedTools,
            toolResults: prepResult.toolResults,
            conversationId: prepResult.conversationId, // For mid-run tool-approval prompts
            runId: prepResult.runId,
            codexSession: prepResult.codexSession,
            onCodexSessionChange: prepResult.onCodexSessionChange,
            responsesSession: prepResult.responsesSession,
            onResponsesSessionChange: prepResult.onResponsesSessionChange,
            requireToolApproval: prepResult.requireToolApproval, // Gate tool calls on user approval
            onApprovalRequired: prepResult.onApprovalRequired,
            approvalConversationId: prepResult.approvalConversationId,
            mcpNodes: prepResult.mcpNodesForDispatch ?? node_params?.properties?.mcpNodes,
            unattended: prepResult.unattended, // Issue #258: degrade the question tool in unattended runs
            beforeToolDispatch: async () => {
              await assertFlowExecutionCurrent(prepResult);
              if (node_params?.properties?.terminalRouting === 'tool-free') throw new Error('Tool-free terminal routing denies tool dispatch');
            },
            beforeModelDispatch: () => assertFlowExecutionCurrent(prepResult),
            onModelRouted: prepResult.recordModelUsed,
            leaveToStandIn: true,
            nativeOriginalHost: await createProcessNativeOriginalHost({
              context: prepResult.executionExtensionContext,
              authority: prepResult.executionAuthority, conversationId: prepResult.conversationId,
              runId: prepResult.runId, nodeId: prepResult.nodeId, modelId: prepResult.boundModel,
              flowId: prepResult.flowId,
              flowSnapshot: prepResult.nativeFlowSnapshot,
              personaAttribution: prepResult.personaAttribution,
            }),
            executionAuthority: prepResult.executionAuthority,
            executionExtensionContext: prepResult.executionExtensionContext,
            personaAttribution: prepResult.personaAttribution,
            signal: combineAbortSignals(
              prepResult.abortSignal,
              prepResult.executionAuthority?.signal,
              prepResult.executionExtensionContext ? executionExtensionSignal(prepResult.executionExtensionContext) : undefined,
            ),
          });
          // Provider abort is cooperative. A response can arrive after the
          // Persona heartbeat/fence was lost, so reject it before any message,
          // event, node, or conversation projection observes the stale result.
          await assertFlowExecutionCurrent(prepResult);
          return result;
        };

        // Provider catalogues can tell us before the request that a model lacks
        // tool support. Strip only handoff-only plumbing when routing remains
        // deterministic; executable/MCP tools are never silently removed.
        let initialTools = tools;
        if (
          this.canRunWithoutTools(prepResult, node_params, tools) &&
          await this.discoverBoundModelToolSupport(prepResult) === false
        ) {
          log.info(
            `[ProcessNode ${prepResult.nodeId}] Provider metadata reports no tool support; calling without handoff-only tools`,
          );
          initialTools = undefined;
          usedToolFreeFallback = true;
        }

        // Unknown capabilities retain the error-driven compatibility fallback
        // below because many OpenAI-compatible providers expose only id/name.
        modelResult = await callModelWithTools(initialTools);

        // Retry exactly once without tools, but only when the removed block is
        // entirely handoff plumbing and the engine can route the plain response
        // deterministically. MCP and synthetic/executable tools are never
        // silently removed.
        if (
          !modelResult.success &&
          initialTools !== undefined &&
          this.canRetryWithoutTools(prepResult, node_params, tools, modelResult.error)
        ) {
          log.warn(
            `[ProcessNode ${prepResult.nodeId}] Provider rejected handoff-only tools; retrying once without tools`,
            {
              controlEdges: this.orderedControlEdges(node_params),
              conditionedEdges: Object.keys(node_params?.edgeConditions ?? {}),
            }
          );
          modelResult = await callModelWithTools(undefined);
          usedToolFreeFallback = modelResult.success;
        }


        // --- Log successful model call result (check success first) ---
        if (modelResult.success) {
          log.debug(`[ProcessNode ${prepResult.nodeId}] ModelHandler.callModel returned successfully`, {
            success: true, // Already checked
            hasContent: !!modelResult.value?.content,
            contentLength: modelResult.value?.content?.length || 0,
            toolCallsCount: modelResult.value?.toolCalls?.length || 0
          });
        } else {
           // Log failure if somehow success check failed here (should be caught later)
           log.warn(`[ProcessNode ${prepResult.nodeId}] ModelHandler.callModel returned failure state unexpectedly here`, { success: false, error: modelResult.error });
        }


      } catch (modelCallError) {
        // --- Log error during model call ---
        log.error(`[ProcessNode ${prepResult.nodeId}] Error calling ModelHandler.callModel`, { error: modelCallError });
        // Re-throw the error to be handled by the outer catch block
        throw modelCallError;
      } finally {
        // --- Log that the model call attempt finished ---
        log.debug(`[ProcessNode ${prepResult.nodeId}] Finished attempt to call ModelHandler.callModel`);
      }

      // --- Process the result (if successful) ---
      if (!modelResult || !modelResult.success) {
        // This case should ideally be caught by the try/catch, but handle defensively
        const errorDetails = modelResult?.error || { message: 'Unknown model execution error after call attempt.' };
        log.error('Model execution error after call attempt', { error: errorDetails });

        // CHANGE: Instead of returning an error result, throw a custom error
      const modelError = Object.assign(
        new Error(`${MODEL_FAILURE_PREFIX}${modelResult.error.message}`),
        { isModelError: true, details: {
        message: modelResult.error.message,
        type: modelResult.error.type,
        code: modelResult.error.code,
        // Only include modelId if it exists
        ...(modelResult.error.type === 'model' ? { modelId: modelResult.error.modelId } : {}),
        param: typeof modelResult.error.details?.param === 'string' ? modelResult.error.details.param : undefined,
        status: typeof modelResult.error.details?.status === 'number' ? modelResult.error.details.status : undefined,
        // Include all other details from the original error
        ...modelResult.error.details
      } });

      // Log that we're throwing a critical error
      log.error('Throwing critical model error to abort flow execution', {
        error: modelResult.error.message,
        type: modelResult.error.type,
        code: modelResult.error.code
      });

      // Throw the error to abort execution
      throw modelError;
      }

      const result = modelResult.value;
      if (prepResult.toolsLeftOut) markToolsLeftOut(result.messages, prepResult.nodeId);
      if (node_params?.properties?.terminalRouting === 'tool-free' && result.toolCalls?.length) {
        throw new Error('Tool-free terminal routing denies model tool calls');
      }

      // Create a properly typed ExecResult
      const execResult: ProcessNodeExecResult = {
        success: true,
        content: result.content || '',
        messages: result.messages, // Messages updated during tool calls
        fullResponse: result.fullResponse,
        toolCalls: result.toolCalls,
        // #253: carry the resolved turn cap out so post() can record it on
        // SharedState.turnBudgets for runFlow's per-node turn counter.
        effectiveMaxTurns: result.effectiveMaxTurns,
        // Lets post() traverse a sole bare edge when this successful response
        // came from the safe, handoff-free provider retry.
        usedToolFreeFallback,
      };

      // Log tool calls if present
      if (result.toolCalls && result.toolCalls.length > 0) {
        log.info('Tool calls found in model response', {
          toolCallsCount: result.toolCalls.length,
          toolNames: result.toolCalls.map(tc => tc.name).join(', ')
        });
      }

      log.info('execCore() completed', {
        responseLength: execResult.content?.length || 0,
        messagesCount: execResult.messages?.length || 0,
        hasToolCalls: !!execResult.toolCalls?.length
      });

      // Add verbose logging of the entire execResult
      log.verbose('execCore() execResult', execResult);

      return execResult;
    } catch (error) {
      // If this error raced a higher-level lease loss, authority failure wins and
      // escapes instead of being converted into a persistable Process-node error.
      await prepResult.executionAuthority?.assertCurrent();
      // For critical tool errors or model errors, we want to rethrow them
      // to abort the flow execution
      if (error instanceof ExecutionExtensionError ||
          (error && typeof error === 'object' &&
          ('isCriticalToolError' in error || 'isModelError' in error))) {
        const errorMessage = error instanceof Error ? error.message : String(error);

        log.error('Critical error detected - propagating to abort flow:', {
          error: errorMessage,
          isModelError: 'isModelError' in error,
          isCriticalToolError: 'isCriticalToolError' in error
        });

        // Rethrow the error to stop execution and propagate to the frontend
        throw error;
      }

      // For other errors, create an error result
      const errorResult: ProcessNodeExecResult = {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        errorDetails: error instanceof Error ? {
          message: error.message,
          name: error.name,
          stack: error.stack
        } : { message: String(error) }
      };

      log.error('execCore() failed', {
        error: errorResult.error,
        errorDetails: errorResult.errorDetails
      });

      // Add verbose logging of the error result
      log.verbose('execCore() errorResult', errorResult);

      return errorResult;
    }
  }

  /**
   * Process tool calls to check for handoff requests
   */
  private processHandoffToolCalls(
    toolCalls: ToolCallInfo[] | undefined,
    sharedState: SharedState
  ): boolean {
    if (!toolCalls || toolCalls.length === 0) {
      return false;
    }

    log.info('Processing tool calls for handoff requests', {
      toolCallsCount: toolCalls.length
    });

    // Get all actions (edge IDs)
    const allActions = this.successors instanceof Map
      ? Array.from(this.successors.keys())
      : Object.keys(this.successors || {});

    // Filter out MCP edges - only keep standard edges for flow navigation
    const actions = allActions.filter(action =>
      !action.includes('-mcpEdge') &&
      !action.endsWith('mcpEdge') &&
      !action.includes('-mcp')
    );

    // Check for handoff tool calls
    for (const toolCall of toolCalls) {
      const { name } = toolCall; // Only need the name now

      // Check for specific handoff tools
      if (name.startsWith('handoff_to_')) {
        // Decode the target node id. Tool names no longer embed the node UUID
        // (issue #38, Item A) — resolve through handoffNameMap first, then fall
        // back to stripping the prefix for legacy `handoff_to_<uuid>` names
        // (e.g. a conversation paused for tool approval before this change).
        const targetNodeId = sharedState.handoffNameMap?.[name] || name.replace('handoff_to_', '');

        // Find the edge ID that leads to this node
        for (const edgeId of actions) {
          const targetNode = this.successors.get(edgeId);

          if (targetNode && targetNode.node_params?.id === targetNodeId) {
            // Set handoff request in shared state
            sharedState.handoffRequested = {
              edgeId,
              targetNodeId
            };

            log.info(`Handoff requested to node ${targetNodeId}`, {
              edgeId,
              toolName: name
            });

            return true; // Handoff confirmed by calling the tool
          }
        } // End inner loop (edgeId)
      } // End if (name.startsWith...)
    } // End outer loop (toolCall)

    return false; // No handoff tool call found
  }

  /**
   * The node's outgoing CONTROL edge ids (routing actions) in author order,
   * for Tier 2b deterministic routing. Prefers the ordered list FlowConverter
   * recorded on node_params; falls back to the successors map (same MCP-edge
   * filter as processHandoffToolCalls) so the routing is correct even if the
   * ordered list is somehow absent. Map iteration preserves insertion order,
   * which is the edge author order.
   */
  private orderedControlEdges(node_params?: ProcessNodeParams): string[] {
    const recorded = node_params?.orderedOutgoingEdges;
    if (Array.isArray(recorded) && recorded.length > 0) return recorded;

    const allActions = this.successors instanceof Map
      ? Array.from(this.successors.keys())
      : Object.keys(this.successors || {});
    return allActions.filter(action =>
      !action.includes('-mcpEdge') &&
      !action.endsWith('mcpEdge') &&
      !action.includes('-mcp')
    );
  }

  /**
   * A tool-free response can still advance when routing is engine-owned:
   * conditioned edges are evaluated from the returned text, while a sole bare
   * edge is unambiguous and can be traversed by post(). Multiple bare edges
   * still require the model to choose a handoff and are therefore ineligible.
   */
  private hasAutomaticToolFreeRoute(node_params?: ProcessNodeParams): boolean {
    const controlEdges = this.orderedControlEdges(node_params);
    const conditions = node_params?.edgeConditions;
    const hasConditionedEdge = controlEdges.some((edgeId) => !!conditions?.[edgeId]);
    const hasSingleBareEdge =
      controlEdges.length === 1 && !conditions?.[controlEdges[0]];
    return hasConditionedEdge || hasSingleBareEdge;
  }

  private canRunWithoutTools(
    prepResult: ProcessNodePrepResult,
    node_params: ProcessNodeParams | undefined,
    tools: OpenAI.ChatCompletionFunctionTool[] | undefined,
  ): boolean {
    if (!tools?.length) return false;
    if (((prepResult.mcpNodesForDispatch ?? node_params?.properties?.mcpNodes)?.length ?? 0) > 0) return false;
    if (!this.hasAutomaticToolFreeRoute(node_params)) return false;

    const definitions = prepResult.availableTools ?? [];
    return (
      definitions.length > 0 &&
      definitions.every((tool) => !tool.server && tool.name.startsWith('handoff_to_')) &&
      tools.every(
        (tool) => tool.type === 'function' && tool.function.name.startsWith('handoff_to_')
      )
    );
  }

  /**
   * Prefer persisted capability metadata. For legacy OpenRouter models saved
   * before discovery existed, consult the cached provider catalogue so the very
   * first execution can avoid a known-invalid tool request too.
   */
  private async discoverBoundModelToolSupport(
    prepResult: ProcessNodePrepResult,
  ): Promise<boolean | undefined> {
    if (prepResult.modelCatalogAdmission) {
      return withModelCatalogLease(async () => {
        await assertCatalogAdmissionCurrent(prepResult.modelCatalogAdmission!);
        return this.discoverBoundModelToolSupportAdmitted(prepResult);
      }, { modelIds: admissionModelIds(prepResult.modelCatalogAdmission) });
    }
    return this.discoverBoundModelToolSupportAdmitted(prepResult);
  }

  private async discoverBoundModelToolSupportAdmitted(
    prepResult: ProcessNodePrepResult,
  ): Promise<boolean | undefined> {
    try {
      const model = prepResult.modelCatalogAdmission?.model
        ?? await modelService.getModel(prepResult.boundModel);
      if (!model) return undefined;
      if (model.supportsTools !== undefined) return model.supportsTools;
      if (model.provider !== 'openrouter' || !model.baseUrl) return undefined;

      // Legacy provider discovery reloads the saved model and may decrypt a
      // different credential after this policy check. Branded runs must skip
      // this optional catalogue path; ModelHandler checks the actual model
      // again before its own credential access and provider dispatch.
      if (prepResult.executionExtensionContext) {
        await executionExtensionSinglePhysicalAttempt(prepResult.executionExtensionContext, model);
        return undefined;
      }

      const discovered = await modelService.fetchProviderModels(
        model.baseUrl,
        model.id,
        model.name,
      );
      return discovered.find(candidate => candidate.id === model.name)?.supportsTools;
    } catch (error) {
      if (error instanceof ExecutionExtensionError) throw error;
      log.warn('Could not discover bound-model tool capability; using provider fallback', {
        modelId: prepResult.boundModel,
        error,
      });
      return undefined;
    }
  }

  /**
   * Stripping tools is safe only when every advertised capability is routing
   * plumbing. A bound MCP node or any synthetic/executable tool keeps the
   * original failure: silently removing those tools would change the task.
   */
  private canRetryWithoutTools(
    prepResult: ProcessNodePrepResult,
    node_params: ProcessNodeParams | undefined,
    tools: OpenAI.ChatCompletionFunctionTool[] | undefined,
    error: unknown
  ): boolean {
    return (
      isUnsupportedToolUseError(error) &&
      this.canRunWithoutTools(prepResult, node_params, tools)
    );
  }

  async post(
    prepResult: ProcessNodePrepResult,
    execResult: ProcessNodeExecResult,
    sharedState: SharedState,
    node_params?: ProcessNodeParams
  ): Promise<string> {
    // --- Log start of post method ---
    log.debug(`[ProcessNode ${node_params?.id}] post() method started.`);

    // Consume only after execCore actually ran. Debug previews and before-model
    // pauses may call prep(), but must not spend this one-turn override.
    if (prepResult.temperatureOverride !== undefined) {
      sharedState.temperatureOverrideOnce = undefined;
    }

    log.info('post() started', {
      execResultSuccess: execResult.success,
      execResultContentLength: execResult.content?.length || 0,
      messagesCount: execResult.messages?.length || 0,
      toolCallsCount: execResult.toolCalls?.length || 0
    });

    // Store the model response or error in shared state
    if (!execResult.success) {
      // Store error information in shared state
      sharedState.lastResponse = {
        success: false,
        error: execResult.error,
        errorDetails: execResult.errorDetails
      };
      // Add tracking info (as before)
      if (Array.isArray(sharedState.trackingInfo.nodeExecutionTracker)) {
        // ... (tracking logic remains the same) ...
      }
      log.warn(`Execution failed for node ${node_params?.id}. Returning ERROR_ACTION.`);
      return ERROR_ACTION; // Return error action
    } else {
       // Use the content from execResult which might include prefixes
       sharedState.lastResponse = execResult.content || '';
    }

    // Graceful landing (issue #253): record the effective agentic-turn cap this
    // node resolved so runFlow's request/response tool loop can enforce it and
    // land with a forced text summary once the budget is spent.
    if (execResult.success && node_params?.id) {
      if (typeof execResult.effectiveMaxTurns === 'number') {
        sharedState.turnBudgets = sharedState.turnBudgets ?? {};
        sharedState.turnBudgets[node_params.id] = execResult.effectiveMaxTurns;
      } else if (sharedState.turnBudgets) {
        delete sharedState.turnBudgets[node_params.id];
      }
    }

    // Tier 2c (named variables): capture this node's final output into the
    // run-scoped scratchpad so a later step can inject it via `${var:NAME}`.
    // post() mutates the shared reference once per visit, so the value is visible
    // to every later node's prep. Only on success — an errored node returns above.
    const captureVariable = node_params?.properties?.captureVariable?.trim();
    if (execResult.success && captureVariable) {
      sharedState.variables = sharedState.variables ?? {};
      sharedState.variables[captureVariable] = execResult.content ?? '';
      recordVariableSource(sharedState, captureVariable, 'model');
      log.info('Captured node output into run variable', { captureVariable, nodeId: node_params?.id });
    }

    // Tier 3 (issue #161): the produce side of a run artifact is now an EXPLICIT
    // `write_resource` tool the model calls (see ProcessNode.prep +
    // handlers/runResourceTools.ts), NOT a passive capture of this node's final
    // text. The old passive `captureResource` write lived here; it was removed
    // because a step that hands off ends with empty content, so it wrote empty
    // artifacts under the wrong name (the reported "artifacts don't work" bug).

    // Tier 4 (persistent kv): also save this node's output to a PERSISTENT
    // cross-run key with `captureKv: "NAME"` (scope-prefixable as folder/flow/
    // global). Unlike captureVariable/captureResource (run-scoped), this survives
    // across runs so a scheduled pulse can carry a counter/cursor forward. Never
    // breaks the run: a cap refusal or bad name logs and moves on.
    const captureKv = node_params?.properties?.captureKv?.trim();
    if (execResult.success && captureKv) {
      try {
        let folder: string | undefined;
        try { folder = (await flowService.getFlow(sharedState.flowId))?.folder; } catch { /* best effort */ }
        const res = await captureKvValue(captureKv, execResult.content ?? '', {
          flowId: sharedState.flowId,
          folder,
          executionAuthority: sharedState.executionAuthority,
          personaAttribution: sharedState.personaAttribution,
        });
        if ('skipped' in res) {
          log.warn('captureKv skipped', { captureKv, reason: res.skipped });
        } else {
          log.info('Captured node output into persistent kv', { captureKv, nodeId: node_params?.id });
        }
      } catch (error) {
        rethrowFlowExecutionAuthorityError(error);
        log.error('captureKv failed; continuing run', error);
      }
    }

    // Update shared state with messages from execResult — WITHOUT the node's
    // system prompt. The system message prep prepends (via buildNodeContext)
    // is the model's WIRE view, not conversation content: writing it back made
    // every persisted conversation lead with a system message, leaked it into
    // the displayed transcript, and forced special-casing in the live emitter
    // and the GET route. prep re-renders the prompt fresh every step (and
    // buildNodeContext drops any stale system messages), so nothing is lost by
    // excluding it here. (execution-core v2 Phase 3, plan §11.2.4)
    if (execResult.messages && execResult.messages.length > 0) {
      // Absence from a model-facing/result projection is never deletion. Upsert
      // returned canonical messages and preserve every existing canonical id.
      sharedState.messages = upsertMessagesById(sharedState.messages, execResult.messages.filter(message => message.role !== 'system'));

      log.info('Updated canonical messages in sharedState (system prompt excluded)', {
        messagesCount: sharedState.messages.length
      });
    }

    // Silence is terminal for this participant's current meeting round. If the
    // model emitted it in the same provider response as a handoff, route the
    // batch through the normal local-tool dispatcher first; runFlow will accept
    // the silence and end the turn without entering the handoff target.
    const silentMeetingControlRequested = Boolean(
      sharedState.meetingParticipant
      && sharedState.meetingTurn
      && execResult.toolCalls?.some((call) =>
        isSilentMeetingControlRequest(call.name, call.args)),
    );

    // Process tool calls to check for handoff requests FIRST, except when the
    // same response explicitly ended this meeting turn silently.
    // A hand-off whose required brief is empty never routes: the run answers it
    // with a tool error like an ordinary call and asks the model again.
    const refused = refusedHandoffCalls(execResult.toolCalls, prepResult.availableTools);
    sharedState.refusedHandoffs = refused;
    const handoffRequested = silentMeetingControlRequested
      ? false
      : this.processHandoffToolCalls(execResult.toolCalls?.filter((call) => !refused?.[call.id]), sharedState);
    const nonHandoffToolCalls = execResult.toolCalls?.filter(
      tc => (tc.name !== 'handoff' && !tc.name.startsWith('handoff_to_')) || refused?.[tc.id],
    );
    // A mixed response is a staged operation: execute every ordinary call,
    // then commit the already-selected handoff. Keeping handoffRequested in
    // SharedState makes approvals, debugger pauses, and process restarts able
    // to resume without asking the model to choose the route again.
    if (nonHandoffToolCalls && nonHandoffToolCalls.length > 0) {
      log.info('Non-handoff tool calls detected, returning TOOL_CALL_ACTION', {
        stagedHandoff: handoffRequested && !!sharedState.handoffRequested,
      });
      return TOOL_CALL_ACTION;
    }

    // #1419: this step only fetched the answer of a hand-off to Finish that
    // came without one (a tool it still had, such as read_resource, ran above).
    // runFlow now follows that hand-off.
    if (prepResult.finishAnswerTurn) {
      log.info('Answer step before Finish done, returning FINAL_RESPONSE_ACTION');
      return FINAL_RESPONSE_ACTION;
    }

    if (handoffRequested && sharedState.handoffRequested) {
      const edgeId = sharedState.handoffRequested.edgeId;
      log.info(`Handoff-only turn detected, returning edge ID: ${edgeId}`);
      // The service layer will clear sharedState.handoffRequested after transition.
      return edgeId;
    }

    // --- Tier 2b: deterministic conditioned routing -------------------------
    // GATED: only runs when this node has at least one conditioned outgoing edge.
    // A node whose edges are all bare is byte-for-byte unchanged (model-decided
    // handoff above; terminate on plain text below). Precedence: a handoff-only
    // model turn wins; mixed turns finish their ordinary tools first.
    const edgeConditions = node_params?.edgeConditions;
    if (edgeConditions && Object.keys(edgeConditions).length > 0) {
      // First matching predicate wins, in author order; otherwise the first BARE
      // (predicate-less) edge is the default/fallback, if any.
      const routed = selectConditionedEdge(this.orderedControlEdges(node_params), edgeConditions, sharedState.messages, undefined, sharedState);
      if (routed) {
        log.info('Deterministic edge condition routed the step', { edgeId: routed, conditioned: !!edgeConditions[routed] });
        return routed;
      }

      // Conditioned node, nothing matched, no fallback → fall through and
      // terminate (FINAL_RESPONSE_ACTION), same as an unmatched plain response.
      log.info('Conditioned node: no predicate matched and no bare fallback; terminating');
    }

    // A provider that cannot accept tools may have been retried without the
    // handoff-only tool block. In that exceptional path, one bare outgoing edge
    // is an unambiguous continuation and does not need a model-authored handoff.
    // This is deliberately marker-gated so ordinary all-bare nodes retain their
    // existing model-decided routing semantics.
    if (execResult.usedToolFreeFallback) {
      const ordered = this.orderedControlEdges(node_params);
      if (ordered.length === 1 && !edgeConditions?.[ordered[0]]) {
        log.info('Tool-free provider fallback: routing through sole bare edge', {
          edgeId: ordered[0],
        });
        return ordered[0];
      }
    }

    // If no error, no handoff, and no other tool calls, it's a final response for this step
    log.info('No tool calls or handoff requested, returning FINAL_RESPONSE_ACTION');
    return FINAL_RESPONSE_ACTION; // Return final response action
  }

  _clone(): BaseNode {
    return new ProcessNode();
  }
}
