import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import packageJson from '../../../../package.json';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import {
  A2A_PROTOCOL_VERSION,
  type A2AAgentCard,
  type A2AAgentSkill,
  type A2AArtifact,
  type A2AJsonRpcResponse,
  type A2AMessage,
  type A2APart,
  type A2ATask,
} from '@/shared/types/a2a';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Flow } from '@/shared/types/flow';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { cancelAllToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { flowService } from '@/backend/services/flow';
import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';
import { modelService } from '@/backend/services/model';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { isDirectModelCallsEnabled } from '@/backend/services/workspace/modelAccess';
import { getStartNodeId } from '@/utils/shared/getStartNode';
import { synthesizeQuickChatFlow } from '@/utils/shared/quickChat';
import {
  cancelLiveA2ATask,
  getA2ATask,
  isSafeA2ATaskId,
  registerLiveA2ATask,
  saveA2ATask,
} from './taskStore';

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

export function normalizeIncomingA2AParts(rawParts: unknown): A2APart[] {
  if (!Array.isArray(rawParts)) return [];
  const normalized: A2APart[] = [];
  for (const part of rawParts) {
    if (!part || typeof part !== 'object') continue;
    const record = part as Record<string, unknown>;
    const kind = record.kind ?? record.type;
    if ((kind === 'text' || kind === undefined) && typeof record.text === 'string') {
      normalized.push({
        kind: 'text',
        text: record.text,
        ...(record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
          ? { metadata: record.metadata as Record<string, unknown> }
          : {}),
      });
    } else if (kind === 'data' && record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
      normalized.push({
        kind: 'data',
        data: record.data as Record<string, unknown>,
        ...(record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
          ? { metadata: record.metadata as Record<string, unknown> }
          : {}),
      });
    }
  }
  return normalized;
}

export function extractTextFromA2AParts(parts: readonly A2APart[]): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text.trim()) chunks.push(part.text);
    } else if (part.kind === 'data') {
      chunks.push(JSON.stringify(part.data));
    }
  }
  return chunks.join('\n\n').trim();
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

export async function synthesizeFlowForModel(
  modelRef: string,
  conversationId: string,
): Promise<{ flow: Flow; modelName: string } | { error: string }> {
  const quick = await buildQuickChatFlow({ conversationId, modelId: modelRef });
  const models = await modelService.loadModels();
  const matched = models.find(
    (m) =>
      m.id === modelRef
      || m.displayName?.toLowerCase() === modelRef.toLowerCase()
      || m.name?.toLowerCase() === modelRef.toLowerCase(),
  );
  const modelName = matched?.displayName?.trim() || matched?.name || modelRef;
  if (quick.success) {
    return { flow: quick.flow, modelName };
  }
  const synthesized = synthesizeQuickChatFlow(
    { conversationId, modelId: modelRef },
    {
      models: models.map((model) => materializeFallbackPolicy(model, models)),
      servers: [],
    },
  );
  if (!synthesized.flow) {
    return { error: synthesized.error ?? quick.error };
  }
  return { flow: synthesized.flow, modelName };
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
    const matchedFlow = flows.find(
      (flow) => flow.id === wanted || flow.name.toLowerCase() === wanted.toLowerCase() || `flow-${flow.name}` === wanted,
    );
    if (matchedFlow) {
      return {
        protocolVersion: A2A_PROTOCOL_VERSION,
        name: matchedFlow.name,
        description: `FLUJO agent "${matchedFlow.name}" on ${os.hostname()}.`,
        url: `${origin}/v1/a2a?agent=${encodeURIComponent(matchedFlow.id)}`,
        preferredTransport: 'JSONRPC',
        version: packageJson.version,
        provider: { organization: 'FLUJO', url: origin },
        capabilities: {
          streaming: true,
          pushNotifications: false,
          stateTransitionHistory: true,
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
    name: `FLUJO (${os.hostname()})`,
    description: 'FLUJO multi-agent workspace speaking A2A JSON-RPC 2.0.',
    url: `${origin}/v1/a2a`,
    preferredTransport: 'JSONRPC',
    version: packageJson.version,
    provider: { organization: 'FLUJO', url: origin },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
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
    const strippedModel = wanted.startsWith('model:')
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
        targetKey: `model:${built.modelName}`,
        title: `A2A · ${built.modelName}`,
        flowDefinition: built.flow,
      };
    }

    const strippedFlow = wanted.startsWith('flow-') ? wanted.slice('flow-'.length) : wanted;
    const matched = flows.find(
      (flow) =>
        flow.id === wanted
        || flow.id === strippedFlow
        || flow.name.toLowerCase() === strippedFlow.toLowerCase(),
    );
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
          targetKey: `model:${built.modelName}`,
          title: `A2A · ${built.modelName}`,
          flowDefinition: built.flow,
        };
      }
    }
    return { error: `Unknown A2A agent or skill "${wanted}".` };
  }

  const defaultFlow = flows.find((flow) => flow.id === DEFAULT_FLUJO_AGENT_ID) ?? flows[0];
  if (defaultFlow) {
    return {
      targetKey: `flow:${defaultFlow.id}`,
      title: `A2A · ${defaultFlow.name}`,
      flowId: defaultFlow.id,
    };
  }

  if (await isDirectModelCallsEnabled()) {
    const models = await modelService.loadModelsFor('outside-app');
    if (models[0]) {
      const built = await synthesizeFlowForModel(models[0].id, conversationIdHint);
      if (!('error' in built)) {
        return {
          targetKey: `model:${built.modelName}`,
          title: `A2A · ${built.modelName}`,
          flowDefinition: built.flow,
        };
      }
    }
  }

  return { error: 'No runnable Flow or outside-app Model is available on this FLUJO workspace.' };
}

interface ParsedSendParams {
  taskId: string;
  contextId: string;
  userMessage: A2AMessage;
  promptText: string;
  skillRef?: string;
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
  const parts = normalizeIncomingA2AParts(msgObj.parts);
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

  const contextId =
    (typeof msgObj.contextId === 'string' && msgObj.contextId.trim())
    || (typeof params.sessionId === 'string' && params.sessionId.trim())
    || (typeof params.contextId === 'string' && params.contextId.trim())
    || `ctx_${randomUUID()}`;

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
    userMessage,
    promptText,
    skillRef,
  };
}

async function executeA2ATaskTurn(
  parsed: ParsedSendParams,
  outerSignal?: AbortSignal,
): Promise<A2ATask> {
  const existingTask = await getA2ATask(parsed.taskId);
  const preliminaryConvId = conversationIdForA2AContext(parsed.skillRef ?? 'default', parsed.contextId);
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
      history: [...(existingTask?.history ?? []), parsed.userMessage, failedMessage],
    };
    return saveA2ATask(failedTask);
  }

  const conversationId = conversationIdForA2AContext(target.targetKey, parsed.contextId);
  const flowTarget = target.flowDefinition
    ? await synthesizeFlowForModel(
        target.targetKey.replace(/^model:/, ''),
        conversationId,
      ).then((res) => ('flow' in res ? res.flow : target.flowDefinition!))
    : undefined;

  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const unregister = registerLiveA2ATask(parsed.taskId, controller);

  const workingTask: A2ATask = {
    kind: 'task',
    id: parsed.taskId,
    contextId: parsed.contextId,
    status: {
      state: 'working',
      timestamp: new Date().toISOString(),
    },
    history: [...(existingTask?.history ?? []), parsed.userMessage],
    metadata: { conversationId, target: target.targetKey },
  };
  await saveA2ATask(workingTask);

  try {
    const loaded = await loadConversationState(conversationId);
    const previousMessages = loaded?.messages ?? [];
    const previousIds = new Set(previousMessages.map((m) => m.id));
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
      messages: [...previousMessages, newUserChatMessage],
      ...(startNodeId ? { processNodeId: startNodeId } : {}),
      flujo: true,
      requireApproval: false,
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
      return saveA2ATask(canceledTask);
    }

    if (result.status === 'error') {
      const errText = result.error?.message ?? 'A2A agent execution failed.';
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
      return saveA2ATask(failedTask);
    }

    const assistantMsg = [...result.messages]
      .reverse()
      .find(
        (m) =>
          m.role === 'assistant'
          && !previousIds.has(m.id)
          && !m.tool_calls?.length
          && Boolean(extractTextFromChatMessage(m)),
      );
    const replyText = assistantMsg
      ? extractTextFromChatMessage(assistantMsg)
      : result.outputText.trim();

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
    return saveA2ATask(completedTask);
  } catch (error) {
    const aborted = controller.signal.aborted;
    const errText = error instanceof Error ? error.message : String(error);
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
    return saveA2ATask(terminalTask);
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
  context: { origin: string; agentRef?: string; signal?: AbortSignal },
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
      const card = await buildLocalAgentCard(context.origin, { agentRef: context.agentRef });
      return { kind: 'json', status: 200, body: jsonRpcSuccess(id, card) };
    }

    case 'tasks/get': {
      const taskId = params?.id;
      if (!isSafeA2ATaskId(taskId)) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, -32602, 'params.id is required.') };
      }
      const task = await getA2ATask(taskId);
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
      const task = await getA2ATask(taskId);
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
      cancelLiveA2ATask(taskId);
      const convId = typeof task.metadata?.conversationId === 'string' ? task.metadata.conversationId : undefined;
      if (convId) {
        const liveState = FlowExecutor.conversationStates.get(convId);
        if (liveState) liveState.isCancelled = true;
        cancelAllToolCalls(convId);
      }
      const canceled: A2ATask = {
        ...task,
        status: { state: 'canceled', timestamp: new Date().toISOString() },
      };
      await saveA2ATask(canceled);
      return { kind: 'json', status: 200, body: jsonRpcSuccess(id, canceled) };
    }

    case 'message/send':
    case 'tasks/send': {
      const parsed = parseSendParams(params, context.agentRef);
      if ('code' in parsed) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, parsed.code, parsed.message) };
      }
      const task = await executeA2ATaskTurn(parsed, context.signal);
      return { kind: 'json', status: 200, body: jsonRpcSuccess(id, task) };
    }

    case 'message/stream':
    case 'tasks/sendSubscribe': {
      const parsed = parseSendParams(params, context.agentRef);
      if ('code' in parsed) {
        return { kind: 'json', status: 200, body: jsonRpcError(id, parsed.code, parsed.message) };
      }
      const encoder = new TextEncoder();
      const writeEvent = (controller: ReadableStreamDefaultController<Uint8Array>, payload: unknown) => {
        const frame = `data: ${JSON.stringify(jsonRpcSuccess(id, payload))}\n\n`;
        controller.enqueue(encoder.encode(frame));
      };
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            writeEvent(controller, {
              kind: 'status-update',
              taskId: parsed.taskId,
              contextId: parsed.contextId,
              status: { state: 'working', timestamp: new Date().toISOString() },
              final: false,
            });
            const task = await executeA2ATaskTurn(parsed, context.signal);
            if (task.artifacts?.length) {
              for (const artifact of task.artifacts) {
                writeEvent(controller, {
                  kind: 'artifact-update',
                  taskId: task.id,
                  contextId: task.contextId,
                  artifact,
                  lastChunk: true,
                });
              }
            }
            writeEvent(controller, {
              kind: 'status-update',
              taskId: task.id,
              contextId: task.contextId,
              status: task.status,
              final: true,
            });
          } catch (error) {
            const frame = `data: ${JSON.stringify(
              jsonRpcError(id, -32603, error instanceof Error ? error.message : 'Internal A2A stream error.'),
            )}\n\n`;
            controller.enqueue(encoder.encode(frame));
          } finally {
            controller.close();
          }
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
