import { createHash, randomUUID } from 'node:crypto';
import packageJson from '../../../../package.json';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import {
  A2A_PROTOCOL_VERSION,
  type A2AAgentCard,
  type A2AAgentSkill,
  type A2AArtifact,
  type A2AJsonRpcResponse,
  type A2AMessage,
  type A2ATask,
} from '@/shared/types/a2a';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Flow } from '@/shared/types/flow';
import { finalAnswerOfTurn } from '@/backend/execution/flow/finishAnswer';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { isDirectModelCallsEnabled } from '@/backend/services/workspace/modelAccess';
import { getStartNodeId } from '@/utils/shared/getStartNode';
import { synthesizeQuickChatFlow } from '@/utils/shared/quickChat';
import {
  beginCancelA2ATask,
  cancelLiveA2ATask,
  claimA2ATaskTurn,
  getA2ATask,
  isSafeA2ATaskId,
  saveA2ATask,
} from './taskStore';
import { extractTextFromA2AParts, normalizeIncomingA2AParts } from './protocol';

export { extractTextFromA2AParts, normalizeIncomingA2AParts } from './protocol';

const MAX_MESSAGE_TEXT_CHARS = 200_000;

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): A2AJsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function jsonRpcSuccess<T>(id: string | number | null, result: T): A2AJsonRpcResponse<T> {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function normalizeOrigin(origin: string): string {
  return origin.replace(/\/+$/, '');
}

function conversationIdForA2AContext(targetKey: string, contextId: string): string {
  const digest = createHash('sha256')
    .update(`${targetKey}\u0000${contextId}`)
    .digest('hex')
    .slice(0, 28);
  return `a2a_${digest}`;
}

function extractTextFromChatMessage(message: FlujoChatMessage): string {
  if (typeof message.content === 'string') return message.content.trim();
  if (!Array.isArray(message.content)) return '';
  return message.content
    .map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

function findByExactIdThenName<T extends { id: string }>(
  records: readonly T[],
  reference: string,
  names: (record: T) => readonly (string | undefined)[],
): T | undefined {
  const exact = records.find((record) => record.id === reference);
  if (exact) return exact;
  const normalized = reference.toLowerCase();
  return records.find((record) => names(record).some((name) => name?.toLowerCase() === normalized));
}

export async function synthesizeFlowForModel(
  modelRef: string,
  conversationId: string,
): Promise<{ flow: Flow; modelName: string; modelId: string } | { error: string }> {
  const models = await modelService.loadModelsFor('outside-app');
  const matched = findByExactIdThenName(
    models,
    modelRef,
    (model) => [model.displayName, model.name],
  );
  if (!matched) return { error: `Model "${modelRef}" is not available to outside apps.` };
  const modelName = matched.displayName?.trim() || matched.name || matched.id;
  const synthesized = synthesizeQuickChatFlow(
    { conversationId, modelId: matched.id },
    {
      models: models.map((model) => materializeFallbackPolicy(model, models)),
      servers: [],
    },
    {
      flowId: `a2a-direct-${conversationId}`,
      flowName: `A2A direct · ${modelName}`,
    },
  );
  if (!synthesized.flow) return { error: synthesized.error ?? 'Could not build the direct model call.' };
  return { flow: synthesized.flow, modelName, modelId: matched.id };
}

export async function buildLocalAgentCard(
  originInput: string,
  options: { agentRef?: string } = {},
): Promise<A2AAgentCard> {
  const origin = normalizeOrigin(originInput);
  const [flowsResult, directModelsAllowed] = await Promise.all([
    flowService.loadFlows(),
    isDirectModelCallsEnabled(),
  ]);
  const flows = (Array.isArray(flowsResult) ? flowsResult : []).filter((flow) => Boolean(getStartNodeId(flow)));
  const models = directModelsAllowed ? await modelService.loadModelsFor('outside-app') : [];

  if (options.agentRef) {
    const wanted = options.agentRef.trim();
    const forcedModelRef = wanted.startsWith('model:') ? wanted.slice('model:'.length) : null;
    const matchedFlow = forcedModelRef === null
      ? findByExactIdThenName(flows, wanted, (flow) => [flow.name, `flow-${flow.name}`])
      : undefined;
    if (matchedFlow) {
      return {
        protocolVersion: A2A_PROTOCOL_VERSION,
        name: matchedFlow.name,
        description: `FLUJO agent "${matchedFlow.name}".`,
        url: `${origin}/v1/a2a?agent=${encodeURIComponent(matchedFlow.id)}`,
        preferredTransport: 'JSONRPC',
        version: packageJson.version,
        provider: { organization: 'FLUJO', url: origin },
        capabilities: {
          streaming: true,
          pushNotifications: false,
          stateTransitionHistory: false,
        },
        defaultInputModes: ['text', 'text/plain', 'application/json'],
        defaultOutputModes: ['text', 'text/plain', 'application/json'],
        skills: [
          {
            id: matchedFlow.id,
            name: matchedFlow.name,
            description: `Invoke the "${matchedFlow.name}" agent workflow.`,
            tags: ['flujo', 'agent', 'flow'],
          },
        ],
      };
    }
    const modelRef = forcedModelRef ?? wanted.replace(/^model-/, '');
    const matchedModel = findByExactIdThenName(
      models,
      modelRef,
      (model) => [model.displayName, model.name],
    );
    if (matchedModel) {
      const label = matchedModel.displayName?.trim() || matchedModel.name || matchedModel.id;
      return {
        protocolVersion: A2A_PROTOCOL_VERSION,
        name: label,
        description: `FLUJO direct model "${label}".`,
        url: `${origin}/v1/a2a?agent=${encodeURIComponent(`model:${matchedModel.id}`)}`,
        preferredTransport: 'JSONRPC',
        version: packageJson.version,
        provider: { organization: 'FLUJO', url: origin },
        capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: false },
        defaultInputModes: ['text', 'text/plain', 'application/json'],
        defaultOutputModes: ['text', 'text/plain', 'application/json'],
        skills: [{
          id: `model:${matchedModel.id}`,
          name: label,
          description: `Invoke the "${label}" model.`,
          tags: ['flujo', 'model', ...(matchedModel.provider ? [matchedModel.provider] : [])],
        }],
      };
    }
    throw new Error(`Unknown A2A agent or skill "${wanted}".`);
  }

  const skills: A2AAgentSkill[] = flows.map((flow) => ({
    id: flow.id,
    name: flow.name,
    description:
      flow.id === DEFAULT_FLUJO_AGENT_ID
        ? 'Default FLUJO general-purpose agent with tool & capability discovery.'
        : `FLUJO saved agent workflow "${flow.name}".`,
    tags: flow.id === DEFAULT_FLUJO_AGENT_ID ? ['flujo', 'agent', 'default'] : ['flujo', 'agent', 'flow'],
  }));

  for (const model of models) {
    const label = (model.displayName?.trim() || model.name || model.id).trim();
    if (!label) continue;
    skills.push({
      id: `model:${model.id}`,
      name: label,
      description: `Direct model "${label}" exposed by FLUJO.`,
      tags: ['flujo', 'model', ...(model.provider ? [model.provider] : [])],
    });
  }

  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: 'FLUJO',
    description: 'FLUJO multi-agent workspace speaking A2A JSON-RPC 2.0.',
    url: `${origin}/v1/a2a`,
    preferredTransport: 'JSONRPC',
    version: packageJson.version,
    provider: { organization: 'FLUJO', url: origin },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    defaultInputModes: ['text', 'text/plain', 'application/json'],
    defaultOutputModes: ['text', 'text/plain', 'application/json'],
    skills,
  };
}

interface ResolvedA2ATarget {
  targetKey: string;
  title: string;
  flowId?: string;
  flowDefinition?: Flow;
}

async function resolveTargetForTurn(
  requestedRef: string | undefined,
  conversationIdHint: string,
): Promise<ResolvedA2ATarget | { error: string }> {
  const flowsResult = await flowService.loadFlows();
  const flows = (Array.isArray(flowsResult) ? flowsResult : []).filter((flow) => Boolean(getStartNodeId(flow)));
  const wanted = requestedRef?.trim();

  if (wanted) {
    const forcedModel = wanted.startsWith('model:');
    const exactFlow = forcedModel ? undefined : flows.find((flow) => flow.id === wanted);
    if (exactFlow) {
      return {
        targetKey: `flow:${exactFlow.id}`,
        title: `A2A · ${exactFlow.name}`,
        flowId: exactFlow.id,
      };
    }

    const strippedModel = forcedModel
      ? wanted.slice('model:'.length)
      : wanted.startsWith('model-')
        ? wanted.slice('model-'.length)
        : null;
    if (strippedModel) {
      if (!(await isDirectModelCallsEnabled())) {
        return { error: 'Direct outside-app model calls are disabled in this workspace.' };
      }
      const built = await synthesizeFlowForModel(strippedModel, conversationIdHint);
      if ('error' in built) return built;
      return {
        targetKey: `model:${built.modelId}`,
        title: `A2A · ${built.modelName}`,
        flowDefinition: built.flow,
      };
    }

    const strippedFlow = wanted.startsWith('flow-') ? wanted.slice('flow-'.length) : wanted;
    const matched = findByExactIdThenName(flows, strippedFlow, (flow) => [flow.name]);
    if (matched) {
      return {
        targetKey: `flow:${matched.id}`,
        title: `A2A · ${matched.name}`,
        flowId: matched.id,
      };
    }

    if (await isDirectModelCallsEnabled()) {
      const built = await synthesizeFlowForModel(wanted, conversationIdHint);
      if (!('error' in built)) {
        return {
          targetKey: `model:${built.modelId}`,
          title: `A2A · ${built.modelName}`,
          flowDefinition: built.flow,
        };
      }
    }
    return { error: `Unknown A2A agent or skill "${wanted}".` };
  }

  const defaultFlow = flows.find((flow) => flow.id === DEFAULT_FLUJO_AGENT_ID);
  if (!defaultFlow) {
    return { error: 'No default FLUJO agent is available. Select one of the skills from this Agent Card.' };
  }
  return {
    targetKey: `flow:${defaultFlow.id}`,
    title: `A2A · ${defaultFlow.name}`,
    flowId: defaultFlow.id,
  };
}

interface ParsedSendParams {
  taskId: string;
  contextId: string;
  contextIdProvided: boolean;
  userMessage: A2AMessage;
  promptText: string;
  skillRef?: string;
  historyLength?: number;
}

function parseSendParams(
  params: Record<string, unknown> | undefined,
  routeAgentRef?: string,
): ParsedSendParams | { code: number; message: string } {
  if (!params || typeof params !== 'object') {
    return { code: -32602, message: 'Missing JSON-RPC params object.' };
  }
  const rawMessage = params.message;
  if (!rawMessage || typeof rawMessage !== 'object' || Array.isArray(rawMessage)) {
    return { code: -32602, message: 'params.message is required.' };
  }
  const msgObj = rawMessage as Record<string, unknown>;
  if (msgObj.role !== 'user') {
    return { code: -32602, message: 'params.message.role must be "user".' };
  }
  const rawParts = Array.isArray(msgObj.parts) ? msgObj.parts : [];
  const unsupportedPart = rawParts.find((part) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return false;
    const record = part as Record<string, unknown>;
    const kind = record.kind ?? record.type;
    return kind !== undefined && kind !== 'text' && kind !== 'data';
  });
  if (unsupportedPart) {
    return { code: -32005, message: 'This A2A endpoint supports text and data parts; file parts are not supported.' };
  }
  const configuration =
    params.configuration && typeof params.configuration === 'object' && !Array.isArray(params.configuration)
      ? params.configuration as Record<string, unknown>
      : undefined;
  const historyLength = configuration?.historyLength;
  if (historyLength !== undefined && (
    typeof historyLength !== 'number' || !Number.isInteger(historyLength) || historyLength < 0
  )) {
    return { code: -32602, message: 'configuration.historyLength must be a non-negative integer.' };
  }
  const parts = normalizeIncomingA2AParts(rawParts);
  if (parts.length === 0) {
    return { code: -32602, message: 'params.message.parts must contain at least one text or data part.' };
  }
  const promptText = extractTextFromA2AParts(parts);
  if (!promptText) {
    return { code: -32602, message: 'params.message.parts text cannot be empty.' };
  }
  if (promptText.length > MAX_MESSAGE_TEXT_CHARS) {
    return { code: -32602, message: `Message exceeds ${MAX_MESSAGE_TEXT_CHARS} characters.` };
  }

  const rawTaskId =
    (typeof msgObj.taskId === 'string' && msgObj.taskId.trim())
    || (typeof params.id === 'string' && params.id.trim())
    || `task_${randomUUID()}`;
  if (!isSafeA2ATaskId(rawTaskId)) {
    return { code: -32602, message: 'Invalid taskId format.' };
  }

  const providedContextId =
    (typeof msgObj.contextId === 'string' && msgObj.contextId.trim())
    || (typeof params.sessionId === 'string' && params.sessionId.trim())
    || (typeof params.contextId === 'string' && params.contextId.trim())
    || '';
  const contextId = providedContextId || `ctx_${randomUUID()}`;

  const messageId =
    (typeof msgObj.messageId === 'string' && msgObj.messageId.trim()) || `msg_${randomUUID()}`;

  const msgMeta =
    msgObj.metadata && typeof msgObj.metadata === 'object' && !Array.isArray(msgObj.metadata)
      ? (msgObj.metadata as Record<string, unknown>)
      : undefined;
  const topMeta =
    params.metadata && typeof params.metadata === 'object' && !Array.isArray(params.metadata)
      ? (params.metadata as Record<string, unknown>)
      : undefined;

  const skillRef =
    routeAgentRef
    || (typeof topMeta?.skillId === 'string' && topMeta.skillId)
    || (typeof topMeta?.agentId === 'string' && topMeta.agentId)
    || (typeof msgMeta?.skillId === 'string' && msgMeta.skillId)
    || (typeof msgMeta?.agentId === 'string' && msgMeta.agentId)
    || undefined;

  const userMessage: A2AMessage = {
    kind: 'message',
    messageId,
    role: 'user',
    parts,
    contextId,
    taskId: rawTaskId,
    ...(msgMeta ? { metadata: msgMeta } : {}),
  };

  return {
    taskId: rawTaskId,
    contextId,
    contextIdProvided: Boolean(providedContextId),
    userMessage,
    promptText,
    skillRef,
    ...(typeof historyLength === 'number' ? { historyLength } : {}),
  };
}

function projectTaskHistory(task: A2ATask, historyLength: number | undefined): A2ATask {
  if (historyLength === undefined || !task.history) return task;
  return {
    ...task,
    history: historyLength === 0 ? [] : task.history.slice(-historyLength),
  };
}

async function executeA2ATaskTurn(
  parsed: ParsedSendParams,
  callerId: string,
  outerSignal?: AbortSignal,
  onStarted?: (task: A2ATask) => void,
): Promise<A2ATask | { code: number; message: string }> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  let claimed: Awaited<ReturnType<typeof claimA2ATaskTurn>>;
  try {
    claimed = await claimA2ATaskTurn(parsed.taskId, callerId, controller);
  } catch (error) {
    outerSignal?.removeEventListener('abort', onOuterAbort);
    throw error;
  }
  const { existingTask, unregister } = claimed;
  if (!unregister) {
    outerSignal?.removeEventListener('abort', onOuterAbort);
    return {
      code: -32004,
      message: `Task "${parsed.taskId}" is already running. Use tasks/get instead of sending another message.`,
    };
  }
  if (outerSignal?.aborted) onOuterAbort();

  try {
  if (existingTask) {
    const isRetry = existingTask.history?.some(
      (message) => message.role === 'user'
        && (!parsed.contextIdProvided || message.contextId === parsed.contextId)
        && message.messageId === parsed.userMessage.messageId,
    );
    if (isRetry) {
      return existingTask;
    }
    return {
      code: -32004,
      message: `Task "${parsed.taskId}" already exists. Leave taskId out to start a new task and keep the same contextId for a follow-up.`,
    };
  }
  const preliminaryConvId = conversationIdForA2AContext(
    `${callerId}:${parsed.skillRef ?? 'default'}`,
    parsed.contextId,
  );
  const target = await resolveTargetForTurn(parsed.skillRef, preliminaryConvId);
  if ('error' in target) {
    const failedMessage: A2AMessage = {
      kind: 'message',
      messageId: `msg_${randomUUID()}`,
      role: 'agent',
      parts: [{ kind: 'text', text: target.error }],
      contextId: parsed.contextId,
      taskId: parsed.taskId,
    };
    const failedTask: A2ATask = {
      kind: 'task',
      id: parsed.taskId,
      contextId: parsed.contextId,
      status: {
        state: 'failed',
        message: failedMessage,
        timestamp: new Date().toISOString(),
      },
      history: [parsed.userMessage, failedMessage],
    };
    return saveA2ATask(failedTask, callerId);
  }

  const conversationId = conversationIdForA2AContext(`${callerId}:${target.targetKey}`, parsed.contextId);
  const flowTarget = target.flowDefinition;

  const workingTask: A2ATask = {
    kind: 'task',
    id: parsed.taskId,
    contextId: parsed.contextId,
    status: {
      state: 'working',
      timestamp: new Date().toISOString(),
    },
    history: [parsed.userMessage],
    metadata: { conversationId, target: target.targetKey },
  };
  try {
    const storedWorking = await saveA2ATask(workingTask, callerId);
    if (['completed', 'failed', 'canceled', 'rejected'].includes(storedWorking.status.state)) {
      return storedWorking;
    }
    onStarted?.(storedWorking);
    const flow = flowTarget ?? (target.flowId ? await flowService.getFlow(target.flowId) : null);
    const startNodeId = flow ? getStartNodeId(flow) ?? undefined : undefined;

    const newUserChatMessage: FlujoChatMessage = {
      id: parsed.userMessage.messageId,
      role: 'user',
      content: parsed.promptText,
      timestamp: Date.now(),
      ...(startNodeId ? { processNodeId: startNodeId } : {}),
    };

    const result = await runFlow({
      ...(flowTarget ? { flowDefinition: flowTarget } : { flowId: target.flowId! }),
      conversationId,
      title: target.title,
      mode: 'conversation',
      messages: [newUserChatMessage],
      resumeAsNewTurn: true,
      ...(startNodeId ? { processNodeId: startNodeId } : {}),
      flujo: false,
      requireApproval: undefined,
      onApprovalRequired: 'fail',
      debug: false,
      userTurn: true,
      source: 'api',
      abortSignal: controller.signal,
    });

    if (controller.signal.aborted || result.sharedState.isCancelled) {
      const canceledTask: A2ATask = {
        ...workingTask,
        status: {
          state: 'canceled',
          timestamp: new Date().toISOString(),
        },
      };
      return saveA2ATask(canceledTask, callerId);
    }

    if (result.status !== 'completed') {
      const needsPerson = result.status === 'awaiting_tool_approval'
        || (result.status === 'error' && result.error?.details?.type === 'approval_required');
      const waitingForPerson = needsPerson || result.status === 'paused_debug';
      const errText = waitingForPerson
        ? needsPerson
          ? 'This task stopped because it needs a person in FLUJO (a tool approval or a Human step), which an A2A caller cannot provide. Ask the person on this machine, then start a new task.'
          : 'This task stopped because it is paused in FLUJO\'s debugger, which an A2A caller cannot continue. Ask the person on this machine, then start a new task.'
        : result.status === 'capped'
          ? 'The A2A agent reached its turn cap before it produced a final answer.'
          : result.status === 'running'
            ? 'The A2A agent returned while its run was still active.'
            : 'A2A agent execution failed. Open FLUJO on this machine for details.';
      const errMessage: A2AMessage = {
        kind: 'message',
        messageId: `msg_${randomUUID()}`,
        role: 'agent',
        parts: [{ kind: 'text', text: errText }],
        contextId: parsed.contextId,
        taskId: parsed.taskId,
      };
      const failedTask: A2ATask = {
        ...workingTask,
        status: {
          state: 'failed',
          message: errMessage,
          timestamp: new Date().toISOString(),
        },
        history: [...(workingTask.history ?? []), errMessage],
      };
      return saveA2ATask(failedTask, callerId);
    }

    const ownUserIndex = result.messages.findIndex(
      (message) => message.role === 'user' && message.id === parsed.userMessage.messageId,
    );
    const assistantMsg = ownUserIndex >= 0
      ? finalAnswerOfTurn(result.messages.slice(ownUserIndex + 1))
      : undefined;
    const replyText = assistantMsg
      ? extractTextFromChatMessage(assistantMsg)
      : ownUserIndex < 0
        ? result.outputText.trim()
        : '';

    if (!replyText) {
      const emptyMessage: A2AMessage = {
        kind: 'message',
        messageId: `msg_${randomUUID()}`,
        role: 'agent',
        parts: [{ kind: 'text', text: 'The A2A agent finished without producing an answer.' }],
        contextId: parsed.contextId,
        taskId: parsed.taskId,
      };
      return saveA2ATask({
        ...workingTask,
        status: {
          state: 'failed',
          message: emptyMessage,
          timestamp: new Date().toISOString(),
        },
        history: [...(workingTask.history ?? []), emptyMessage],
      }, callerId);
    }

    const agentMessage: A2AMessage = {
      kind: 'message',
      messageId: `msg_${randomUUID()}`,
      role: 'agent',
      parts: [{ kind: 'text', text: replyText }],
      contextId: parsed.contextId,
      taskId: parsed.taskId,
    };
    const artifact: A2AArtifact = {
      artifactId: `art_${randomUUID()}`,
      name: 'response',
      parts: [{ kind: 'text', text: replyText }],
    };

    const completedTask: A2ATask = {
      ...workingTask,
      status: {
        state: 'completed',
        message: agentMessage,
        timestamp: new Date().toISOString(),
      },
      artifacts: [artifact],
      history: [...(workingTask.history ?? []), agentMessage],
    };
    return saveA2ATask(completedTask, callerId);
  } catch (error) {
    const aborted = controller.signal.aborted;
    const errText = aborted ? 'A2A task canceled.' : 'A2A agent execution failed.';
    const agentMessage: A2AMessage = {
      kind: 'message',
      messageId: `msg_${randomUUID()}`,
      role: 'agent',
      parts: [{ kind: 'text', text: errText }],
      contextId: parsed.contextId,
      taskId: parsed.taskId,
    };
    const terminalTask: A2ATask = {
      ...workingTask,
      status: {
        state: aborted ? 'canceled' : 'failed',
        message: agentMessage,
        timestamp: new Date().toISOString(),
      },
      history: [...(workingTask.history ?? []), agentMessage],
    };
    return saveA2ATask(terminalTask, callerId);
  }
  } finally {
    unregister();
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

export type A2ADispatchOutcome =
  | { kind: 'json'; status: number; body: A2AJsonRpcResponse }
  | { kind: 'sse'; stream: ReadableStream<Uint8Array> };

export async function handleA2AJsonRpc(
  rawBody: unknown,
  context: { origin: string; callerId: string; agentRef?: string; signal?: AbortSignal },
): Promise<A2ADispatchOutcome> {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      kind: 'json',
      status: 400,
      body: jsonRpcError(null, -32600, 'Invalid JSON-RPC 2.0 request payload.'),
    };
  }
  const req = rawBody as Record<string, unknown>;
  const id =
    typeof req.id === 'string' || typeof req.id === 'number' || req.id === null
      ? req.id
      : null;
  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return {
      kind: 'json',
      status: 400,
      body: jsonRpcError(id, -32600, 'Request must specify jsonrpc: "2.0" and a string method.'),
    };
  }

  const params =
    req.params && typeof req.params === 'object' && !Array.isArray(req.params)
      ? (req.params as Record<string, unknown>)
      : undefined;

  switch (req.method) {
    case 'agent/getAuthenticatedExtendedCard':
    case 'agent/authenticatedExtendedCard': {
      try {
        const card = await buildLocalAgentCard(context.origin, { agentRef: context.agentRef });
        return { kind: 'json', status: 200, body: jsonRpcSuccess(id, card) };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'A2A agent not found.';
        return { kind: 'json', status: 200, body: jsonRpcError(id, -32004, message) };
      }
    }

    case 'tasks/get': {
      const taskId = params?.id;
      if (!isSafeA2ATaskId(taskId)) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, -32602, 'params.id is required.') };
      }
      const task = await getA2ATask(taskId, context.callerId);
      if (!task) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, -32001, `Task "${taskId}" not found.`) };
      }
      const historyLength =
        typeof params?.historyLength === 'number' && Number.isInteger(params.historyLength) && params.historyLength >= 0
          ? params.historyLength
          : undefined;
      const projected: A2ATask =
        historyLength !== undefined && task.history
          ? { ...task, history: historyLength === 0 ? [] : task.history.slice(-historyLength) }
          : task;
      return { kind: 'json', status: 200, body: jsonRpcSuccess(id, projected) };
    }

    case 'tasks/cancel': {
      const taskId = params?.id;
      if (!isSafeA2ATaskId(taskId)) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, -32602, 'params.id is required.') };
      }
      const finishCancel = beginCancelA2ATask(taskId, context.callerId);
      try {
        const task = await getA2ATask(taskId, context.callerId);
        if (!task) {
          return { kind: 'json', status: 200, body: jsonRpcError(id, -32001, `Task "${taskId}" not found.`) };
        }
        if (['completed', 'failed', 'canceled', 'rejected'].includes(task.status.state)) {
          return {
            kind: 'json',
            status: 200,
            body: jsonRpcError(id, -32002, `Task "${taskId}" is already in terminal state "${task.status.state}".`),
          };
        }
        cancelLiveA2ATask(taskId, context.callerId);
        const canceled: A2ATask = {
          ...task,
          status: { state: 'canceled', timestamp: new Date().toISOString() },
        };
        const saved = await saveA2ATask(canceled, context.callerId);
        return { kind: 'json', status: 200, body: jsonRpcSuccess(id, saved) };
      } finally {
        finishCancel();
      }
    }

    case 'message/send':
    case 'tasks/send': {
      const parsed = parseSendParams(params, context.agentRef);
      if ('code' in parsed) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, parsed.code, parsed.message) };
      }
      const task = await executeA2ATaskTurn(parsed, context.callerId, context.signal);
      if ('code' in task) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, task.code, task.message) };
      }
      return {
        kind: 'json',
        status: 200,
        body: jsonRpcSuccess(id, projectTaskHistory(task, parsed.historyLength)),
      };
    }

    case 'message/stream':
    case 'tasks/sendSubscribe': {
      const parsed = parseSendParams(params, context.agentRef);
      if ('code' in parsed) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, parsed.code, parsed.message) };
      }
      const encoder = new TextEncoder();
      const streamAbort = new AbortController();
      const streamSignal = context.signal
        ? AbortSignal.any([context.signal, streamAbort.signal])
        : streamAbort.signal;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const enqueue = (frame: string): boolean => {
            try {
              controller.enqueue(encoder.encode(frame));
              return true;
            } catch {
              streamAbort.abort(new Error('The A2A stream reader disconnected.'));
              return false;
            }
          };
          const writeEvent = (payload: unknown) =>
            enqueue(`data: ${JSON.stringify(jsonRpcSuccess(id, payload))}\n\n`);
          const keepAlive = setInterval(() => enqueue(': ping\n\n'), 15_000);
          try {
            const task = await executeA2ATaskTurn(
              parsed,
              context.callerId,
              streamSignal,
              (started) => writeEvent({
                kind: 'status-update',
                taskId: started.id,
                contextId: started.contextId,
                status: started.status,
                final: false,
              }),
            );
            if ('code' in task) {
              enqueue(`data: ${JSON.stringify(jsonRpcError(id, task.code, task.message))}\n\n`);
              return;
            }
            if (task.artifacts?.length) {
              for (const artifact of task.artifacts) {
                if (!writeEvent({
                  kind: 'artifact-update',
                  taskId: task.id,
                  contextId: task.contextId,
                  artifact,
                  lastChunk: true,
                })) break;
              }
            }
            writeEvent({
              kind: 'status-update',
              taskId: task.id,
              contextId: task.contextId,
              status: task.status,
              final: true,
            });
          } catch {
            enqueue(`data: ${JSON.stringify(jsonRpcError(
              id,
              -32603,
              'Internal A2A stream error.',
            ))}\n\n`);
          } finally {
            clearInterval(keepAlive);
            try {
              controller.close();
            } catch {
              streamAbort.abort();
            }
          }
        },
        cancel() {
          streamAbort.abort(new Error('The A2A stream reader disconnected.'));
        },
      });
      return { kind: 'sse', stream };
    }

    default:
      return {
        kind: 'json',
        status: 200,
        body: jsonRpcError(id, -32601, `Unsupported A2A method "${req.method}".`),
      };
  }
}
