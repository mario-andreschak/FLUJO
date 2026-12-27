import { createHash, randomUUID } from 'node:crypto';
import type { A2AFile, A2AJsonRpcResponse, A2AMessage, A2APart, A2ATask, A2ATaskState } from '@/shared/types/a2a';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { finalAnswerOfTurn } from '@/backend/execution/flow/finishAnswer';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { runFlow, type FlowRunResult } from '@/backend/execution/flow/runFlow';
import { flowService } from '@/backend/services/flow';
import { withoutUnreadable } from '@/backend/services/flow/agentNotReadable';
import { getStartNodeId } from '@/utils/shared/getStartNode';
import { mediaDataUrl, mediaTypeFromMime } from '@/shared/types/model/media';
import { buildLocalAgentCard, INPUT_MODES, resolveTargetForTurn } from './localAgents';
import { extractTextFromA2AParts, normalizeIncomingA2AParts } from './protocol';
import { getA2ATask, isFinishedA2AState, isSafeA2ATaskId, liveA2ATask, saveA2ATask, startA2ATask, type LiveA2ATask } from './taskStore';
import { answerToNewer, methodOfNewer, paramsFromNewer, spokenVersion, takesFile, VERSION_NOT_SUPPORTED, type A2AMethod } from './versions';

const KEEP_ALIVE_MS = 15_000;

const CONTENT_TYPE_NOT_SUPPORTED = -32005;

type RpcId = string | number | null;
interface RpcProblem { code: number; message: string }

export type A2ADispatchOutcome =
  | { kind: 'json'; status: number; body: A2AJsonRpcResponse }
  | { kind: 'sse'; stream: ReadableStream<Uint8Array> };

const rpcResult = <T>(id: RpcId, result: T): A2AJsonRpcResponse<T> => ({ jsonrpc: '2.0', id, result });
const rpcError = (id: RpcId, { code, message }: RpcProblem): A2AJsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });
const answer = (id: RpcId, result: unknown): A2ADispatchOutcome => ({ kind: 'json', status: 200, body: rpcResult(id, result) });
const refuse = (id: RpcId, problem: RpcProblem, status = 200): A2ADispatchOutcome => ({ kind: 'json', status, body: rpcError(id, problem) });

function conversationIdForA2AContext(targetKey: string, contextId: string): string {
  return `a2a_${createHash('sha256').update(`${targetKey}\u0000${contextId}`).digest('hex').slice(0, 28)}`;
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

type QuestionContent = Extract<FlujoChatMessage, { role: 'user' }>['content'];

/** A file of a caller as part of the question, the way the chat attaches one. */
function contentOfFile({ name, mimeType = '', bytes = '' }: A2AFile): unknown[] {
  const label = { type: 'text', text: `[Attached file "${name ?? 'attachment'}"]` };
  if (mimeType.startsWith('text/') || mimeType === 'application/json') {
    return [{ type: 'text', text: `${label.text}\n${Buffer.from(bytes, 'base64').toString('utf8')}` }];
  }
  const url = mediaDataUrl({ mimeType, data: bytes })!;
  switch (mediaTypeFromMime(mimeType)) {
    case 'image': return [label, { type: 'image_url', image_url: { url } }];
    case 'audio': return [label, { type: 'audio_url', audio_url: { url, mime_type: mimeType } }];
    default: return [label, { type: 'file', file: { file_data: url, mime_type: mimeType, ...(name ? { filename: name } : {}) } }];
  }
}

/** The files of a task are not kept with it: its history says which there were. */
const withoutContent = (part: A2APart): A2APart =>
  (part.kind === 'file' ? { kind: 'text', text: `[Attached file "${part.file.name ?? 'attachment'}"]` } : part);

interface ParsedSendParams {
  taskId: string;
  contextId: string;
  contextIdProvided: boolean;
  userMessage: A2AMessage;
  question: QuestionContent;
  skillRef?: string;
  historyLength?: number;
  /** False when the caller wants the task at once and asks for its state later. */
  blocking: boolean;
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
    return kind !== undefined && kind !== 'text' && kind !== 'data' && kind !== 'file';
  });
  if (unsupportedPart) {
    return { code: CONTENT_TYPE_NOT_SUPPORTED, message: 'FLUJO takes text, data and file parts.' };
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
  const files = parts.flatMap((part) => (part.kind === 'file' ? [part.file] : []));
  if (files.some(({ bytes }) => bytes === undefined)) {
    return { code: CONTENT_TYPE_NOT_SUPPORTED, message: 'FLUJO fetches no files. Send the content of the file in the message.' };
  }
  const refused = files.find((file) => !takesFile(INPUT_MODES, file));
  if (refused) {
    return { code: CONTENT_TYPE_NOT_SUPPORTED, message: `FLUJO does not take files of the type "${refused.mimeType ?? 'unknown'}". It takes ${INPUT_MODES.filter((mode) => mode.includes('/')).join(', ')}.` };
  }
  const promptText = extractTextFromA2AParts(parts);
  if (!promptText && files.length === 0) {
    return { code: -32602, message: 'params.message.parts text cannot be empty.' };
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
    parts: parts.map(withoutContent),
    contextId,
    taskId: rawTaskId,
    ...(msgMeta ? { metadata: msgMeta } : {}),
  };

  return {
    taskId: rawTaskId,
    contextId,
    contextIdProvided: Boolean(providedContextId),
    userMessage,
    question: files.length === 0
      ? promptText
      : [...(promptText ? [{ type: 'text', text: promptText }] : []), ...files.flatMap(contentOfFile)] as QuestionContent,
    skillRef,
    blocking: configuration?.blocking !== false,
    ...(typeof historyLength === 'number' ? { historyLength } : {}),
  };
}

/** How a run here ended, as the state and the text the caller gets. */
function endOfRun(result: FlowRunResult, questionId: string): { state: A2ATaskState; text: string } {
  if (result.status !== 'completed') {
    const needsPerson = result.status === 'awaiting_tool_approval'
      || (result.status === 'error' && result.error?.details?.type === 'approval_required');
    return {
      state: 'failed',
      text: needsPerson
        ? 'This task stopped because it needs a person in FLUJO, to allow a tool or to answer a question. Ask the person at that computer, then send the message again.'
        : result.status === 'paused_debug'
          ? 'This task stopped because it is paused in FLUJO\'s debugger. Ask the person at that computer, then send the message again.'
          : result.status === 'capped'
            ? 'The agent used up the steps it may take before it had an answer.'
            : 'The agent failed. FLUJO on that computer shows why.',
    };
  }
  const asked = result.messages.findIndex((message) => message.role === 'user' && message.id === questionId);
  const last = asked >= 0 ? finalAnswerOfTurn(result.messages.slice(asked + 1)) : undefined;
  const text = last ? extractTextFromChatMessage(last) : asked < 0 ? result.outputText.trim() : '';
  return text ? { state: 'completed', text } : { state: 'failed', text: 'The agent finished without writing an answer.' };
}

function endedTask(task: A2ATask, state: A2ATaskState, text: string): A2ATask {
  const message: A2AMessage = {
    kind: 'message', messageId: `msg_${randomUUID()}`, role: 'agent', parts: [{ kind: 'text', text }],
    contextId: task.contextId, taskId: task.id,
  };
  return {
    ...task,
    status: { state, message, timestamp: new Date().toISOString() },
    ...(state === 'completed' ? { artifacts: [{ artifactId: `art_${randomUUID()}`, name: 'response', parts: message.parts }] } : {}),
    history: [...(task.history ?? []), message],
  };
}

async function recoverFinishedTask(task: A2ATask): Promise<A2ATask | undefined> {
  const conversationId = task.metadata?.conversationId;
  const questionId = task.history?.find(({ role }) => role === 'user')?.messageId;
  if (typeof conversationId !== 'string' || !questionId) return undefined;
  const chat = await loadConversationState(conversationId, { throwOnReadError: true });
  if (!chat || chat.status !== 'completed') return undefined;
  const asked = chat.messages.findIndex(({ id, role }) => id === questionId && role === 'user');
  if (asked < 0) return undefined;
  const afterQuestion = chat.messages.slice(asked + 1);
  const nextQuestion = afterQuestion.findIndex(({ role }) => role === 'user');
  const turn = nextQuestion < 0 ? afterQuestion : afterQuestion.slice(0, nextQuestion);
  const answer = finalAnswerOfTurn(turn, chat.handoffTargetTypes);
  const text = answer ? extractTextFromChatMessage(answer) : '';
  return endedTask(task, text ? 'completed' : 'failed', text || 'The agent finished without writing an answer.');
}

/** Runs one task. It goes on when the caller's connection ends; tasks/cancel stops it. */
async function runTask(
  parsed: ParsedSendParams,
  callerId: string,
  signal: AbortSignal,
  onStarted: (task: A2ATask) => void,
): Promise<A2ATask> {
  const { taskId, contextId, skillRef, userMessage } = parsed;
  const task: A2ATask = {
    kind: 'task', id: taskId, contextId, status: { state: 'working', timestamp: new Date().toISOString() }, history: [userMessage],
  };
  const end = (state: A2ATaskState, text: string, metadata?: A2ATask['metadata']) =>
    saveA2ATask(endedTask({ ...task, ...(metadata ? { metadata } : {}) }, state, text), callerId);
  const target = await resolveTargetForTurn(skillRef, conversationIdForA2AContext(`${callerId}:${skillRef ?? 'default'}`, contextId));
  if ('error' in target) return end('failed', target.error);

  const conversationId = conversationIdForA2AContext(`${callerId}:${target.targetKey}`, contextId);
  const metadata = { conversationId, target: target.targetKey };
  let result: Awaited<ReturnType<typeof runFlow>>;
  try {
    const working = await saveA2ATask({ ...task, metadata }, callerId);
    if (isFinishedA2AState(working.status.state)) return working;
    onStarted(working);
    const flow = target.flowDefinition ?? (target.flowId ? await flowService.getFlow(target.flowId).catch(withoutUnreadable) : null);
    const startNodeId = flow ? getStartNodeId(flow) ?? undefined : undefined;
    const processNode = startNodeId ? { processNodeId: startNodeId } : {};
    const question: FlujoChatMessage = {
      id: userMessage.messageId, role: 'user', content: parsed.question, timestamp: Date.now(), ...processNode,
    };
    result = await runFlow({
      ...(target.flowDefinition ? { flowDefinition: target.flowDefinition } : { flowId: target.flowId! }),
      conversationId,
      title: target.title,
      mode: 'conversation',
      messages: [question],
      resumeAsNewTurn: true,
      ...processNode,
      flujo: false,
      requireApproval: undefined,
      onApprovalRequired: 'pause',
      debug: false,
      userTurn: true,
      source: 'api',
      abortSignal: signal,
    });
  } catch {
    return end(signal.aborted ? 'canceled' : 'failed', signal.aborted
      ? 'The task was cancelled.'
      : 'The agent failed. FLUJO on that computer shows why.', metadata);
  }
  if (signal.aborted || result.sharedState.isCancelled) return end('canceled', 'The task was cancelled.', metadata);
  const { state, text } = endOfRun(result, userMessage.messageId);
  return end(state, text, metadata);
}

/** Starts the task of a message; a message that was sent before answers the task it started then. */
async function startTask(parsed: ParsedSendParams, callerId: string): Promise<LiveA2ATask | { done: A2ATask } | RpcProblem> {
  const { taken, live } = await startA2ATask(
    parsed.taskId, callerId, (signal, onStarted) => runTask(parsed, callerId, signal, onStarted), recoverFinishedTask,
  );
  if (!taken && live) return live;
  const sentBefore = taken?.history?.some((message) => message.role === 'user'
    && (!parsed.contextIdProvided || message.contextId === parsed.contextId)
    && message.messageId === parsed.userMessage.messageId);
  if (sentBefore) return live ?? { done: taken! };
  return {
    code: -32004,
    message: live
      ? `Task "${parsed.taskId}" is already running. Use tasks/get to ask for its state.`
      : `Task "${parsed.taskId}" already exists. Leave taskId out to start a new task and keep the same contextId for a follow-up.`,
  };
}

function lastMessages(task: A2ATask, historyLength: unknown): A2ATask {
  if (typeof historyLength !== 'number' || !Number.isInteger(historyLength) || historyLength < 0 || !task.history) return task;
  return { ...task, history: historyLength === 0 ? [] : task.history.slice(-historyLength) };
}

/** What happens to a task, as events. Closing the stream leaves the task running. A caller of protocol 1.0 gets the task itself first. */
function eventsOf(id: RpcId, task: LiveA2ATask | { done: A2ATask }, speaksNewer: boolean): A2ADispatchOutcome {
  const encoder = new TextEncoder();
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let open = true;
  const close = () => {
    open = false;
    clearInterval(keepAlive);
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (frame: string) => { if (open) controller.enqueue(encoder.encode(frame)); };
      const event = (payload: unknown) => write(`data: ${JSON.stringify(rpcResult(id, speaksNewer ? answerToNewer('message/stream', payload) : payload))}\n\n`);
      const status = (now: A2ATask, final: boolean) =>
        event({ kind: 'status-update', taskId: now.id, contextId: now.contextId, status: now.status, final });
      keepAlive = setInterval(() => write(': ping\n\n'), KEEP_ALIVE_MS);
      try {
        if ('started' in task) {
          const started = await task.started;
          if (speaksNewer) event(started);
          else if (!isFinishedA2AState(started.status.state)) status(started, false);
        }
        const over = 'done' in task ? task.done : await task.finished;
        if (speaksNewer && 'done' in task) event(over);
        else {
          for (const artifact of over.artifacts ?? []) {
            event({ kind: 'artifact-update', taskId: over.id, contextId: over.contextId, artifact, lastChunk: true });
          }
          status(over, true);
        }
      } catch {
        write(`data: ${JSON.stringify(rpcError(id, { code: -32603, message: 'The task could not be saved in FLUJO. Send the message again.' }))}\n\n`);
      }
      if (open) controller.close();
      close();
    },
    cancel: close,
  });
  return { kind: 'sse', stream };
}

export async function handleA2AJsonRpc(
  rawBody: unknown,
  context: { origin: string; callerId: string; agentRef?: string; version?: string | null },
): Promise<A2ADispatchOutcome> {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return refuse(null, { code: -32600, message: 'Invalid JSON-RPC 2.0 request payload.' }, 400);
  }
  const req = rawBody as Record<string, unknown>;
  const id = typeof req.id === 'string' || typeof req.id === 'number' ? req.id : null;
  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return refuse(id, { code: -32600, message: 'Request must specify jsonrpc: "2.0" and a string method.' }, 400);
  }
  if (context.version && !spokenVersion(context.version)) {
    return refuse(id, { code: VERSION_NOT_SUPPORTED, message: `FLUJO speaks versions 0.3 and 1.0 of the A2A protocol, not "${context.version}".` });
  }
  const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params as Record<string, unknown> : undefined;
  const newer = methodOfNewer(req.method);
  if (!newer) return answerCall(id, req.method, params, context);
  const outcome = await answerCall(id, newer, paramsFromNewer(params), { ...context, speaksNewer: true });
  if (outcome.kind === 'sse' || !('result' in outcome.body)) return outcome;
  return { ...outcome, body: { ...outcome.body, result: answerToNewer(newer, outcome.body.result) } };
}

async function answerCall(
  id: RpcId,
  method: A2AMethod | (string & {}),
  params: Record<string, unknown> | undefined,
  context: { origin: string; callerId: string; agentRef?: string; speaksNewer?: boolean },
): Promise<A2ADispatchOutcome> {
  const { callerId, speaksNewer = false } = context;

  switch (method) {
    case 'agent/getAuthenticatedExtendedCard':
    case 'agent/authenticatedExtendedCard':
      try {
        return answer(id, await buildLocalAgentCard(context.origin, { agentRef: context.agentRef }));
      } catch (error) {
        return refuse(id, { code: -32004, message: error instanceof Error ? error.message : 'A2A agent not found.' });
      }

    case 'tasks/get':
    case 'tasks/cancel':
    case 'tasks/resubscribe': {
      const taskId = params?.id;
      if (!isSafeA2ATaskId(taskId)) return refuse(id, { code: -32602, message: 'params.id is required.' });
      const task = await getA2ATask(taskId, callerId, recoverFinishedTask);
      if (!task) return refuse(id, { code: -32001, message: `Task "${taskId}" not found.` });
      const live = liveA2ATask(taskId, callerId);
      if (method === 'tasks/get') return answer(id, lastMessages(task, params?.historyLength));
      if (method === 'tasks/resubscribe') return eventsOf(id, live ?? { done: task }, speaksNewer);
      if (isFinishedA2AState(task.status.state)) {
        return refuse(id, { code: -32002, message: `Task "${taskId}" is already in terminal state "${task.status.state}".` });
      }
      const canceled = await saveA2ATask({ ...task, status: { state: 'canceled', timestamp: new Date().toISOString() } }, callerId);
      live?.controller.abort(new Error('Cancelled via A2A tasks/cancel.'));
      return answer(id, canceled);
    }

    case 'message/send':
    case 'tasks/send':
    case 'message/stream':
    case 'tasks/sendSubscribe': {
      const parsed = parseSendParams(params, context.agentRef);
      if ('code' in parsed) return refuse(id, parsed);
      const task = await startTask(parsed, callerId);
      if ('code' in task) return refuse(id, task);
      if (method === 'message/stream' || method === 'tasks/sendSubscribe') return eventsOf(id, task, speaksNewer);
      const reported = 'done' in task ? task.done : await (parsed.blocking ? task.finished : task.started);
      return answer(id, lastMessages(reported, parsed.historyLength));
    }

    default:
      return refuse(id, { code: -32601, message: `Unsupported A2A method "${method}".` });
  }
}
