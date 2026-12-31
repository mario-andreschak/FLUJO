import type { RequestedApproval } from '@/shared/types/approval';
import { chatAdmissionWaitMs, claimChatIngress, type ChatIngressPermit } from '@/utils/http/chatIngress';
import type { CapacityWaitOptions } from '@/utils/capacityWaitQueue';
import { NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { ChatCompletionRequest } from './requestParser';
import { streamDirectModelCompletion, type DirectModelStreamHooks } from './directModelStream';
import OpenAI from 'openai';
import { TOOL_CALL_ACTION, FINAL_RESPONSE_ACTION, STAY_ON_NODE_ACTION, type ErrorDetails, type SharedState } from '@/backend/execution/flow/types';
import { FlujoChatMessage } from '@/shared/types/chat'; // Import FlujoChatMessage from shared types
import { runFlow } from '@/backend/execution/flow/runFlow';
import { reserveRunPlace, withFlowRunAdmission, isFlowRunPressureError,
  type FlowRunAdmissionPermit, type FlowRunPressureError } from '@/backend/execution/flow/runAdmission';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { prepareConversationSequence, warmConversationSequence } from '@/backend/execution/flow/conversationLog';
import type { ConversationSequenceSafetyError } from '@/backend/execution/flow/conversationLogSequence';
import { isConversationDurabilityError, type ConversationPublicationError } from '@/backend/execution/flow/conversationPublicationError';
import type { ExecutionEvent, RunAwaitingCallerToolsEvent } from '@/shared/types/execution/events';
import { executionStreamAdmission } from '@/backend/execution/flow/engine/executionStream';
import { listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import { isCallerToolOffered } from '@/backend/execution/flow/callerToolOffers';
import { modelService, type DirectCompletionResult } from '@/backend/services/model';
import { DIRECT_MODEL_CALLS_DISABLED_CODE, DIRECT_MODEL_CALLS_DISABLED_MESSAGE, isDirectModelCallsEnabled } from '@/backend/services/workspace/modelAccess';
import type { ModelMediaPart } from '@/shared/types/model/media';
import { latestAssistantMedia } from '@/backend/execution/flow/conversationMessages';
import { requireFunctionToolCalls } from '@/shared/types/openai';
import { projectLazyToolPayloads } from '@/backend/execution/flow/lazyToolPayloads';
import { latestTurnHasNoAnswer, NO_ANSWER_TEXT } from '@/backend/execution/flow/finishAnswer';
import { normalizeChatError, deriveLastErrorFromLastResponse } from '@/backend/execution/flow/normalizeError';
import { reasonOf } from '@/shared/types/execution/errors';
import { recordFailedRun } from '@/backend/execution/flow/recordFailedRun';
import { planAutomaticRetry } from '@/backend/execution/flow/retryAfter';
import { describeRunError } from '@/backend/execution/flow/runFlowResult';
import { ASKS_ITSELF, runAskedFor } from '@/backend/services/model/ownRequests';
import { createHash } from 'crypto';
import {
  getPersonaFlowDispatch,
  PersonaFlowDispatchTimeoutError,
  submitPersonaFlowDispatch,
  waitForPersonaFlowDispatch,
  type PersonaFlowDispatchRecord,
  type PersonaFlowDispatchSubmission,
} from '@/backend/services/enduringAgents/personaDispatcher';
import type { PersonaChatCompletionTarget } from './requestParser';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import type { ExternalChatTurn } from './externalChatContinuity';
import { fleetAgentMark, fleetAgentStatus, fleetAgentStep, fleetApprovalCalls, type FleetAgentRun } from '@/app/v1/agentRuns/fleetRun';
import { holdTurnTrace, traceSpan } from '@/backend/execution/flow/turnTrace';
import { holdRunStop, stopWaitingRun } from '@/app/v1/agentRuns/runStops';
import { answerAtCallerTools, chatUsageOf, latestCallOf, offerToRun, textStreamedBefore, waitingRunFor } from '@/app/v1/agentRuns/callerToolRuns';
import { approvalsOf, endsWithAnswer, standOf, turnOf } from '@/app/v1/agentRuns/askedRuns';
import { callsWaitingForCaller } from '@/backend/execution/flow/callerToolWait';
import { asksWhetherItHappened } from '@/backend/execution/flow/pendingInputs';
import { isAskersTool, type KeptAsk } from '@/app/v1/responses/waitingResponses';
import type { HeldToolCall } from '@/shared/types/approval';
import { openAiApiError } from '@/app/v1/_errors';
import { StopSequences } from '@/shared/anthropicMessages/stopSequences';
import { leftOutHeaders } from '@/shared/leftOutTools';
import {
  mustCallTool,
  withWordsForModel,
  type RequestedResponseFormat,
  type RequestedThinking,
} from '@/shared/requestSettings';
import { waitingHandoff } from '@/backend/services/mcp/flowToolContinuations';

const log = createLogger('app/v1/chat/completions/chatCompletionService');

const PERSONA_COMPLETION_WAIT_MS = 30_000;

export const CONVERSATION_ID_HEADER = 'X-Flujo-Conversation-Id';

/**
 * Names the conversation that answers, so a client that let FLUJO choose the id
 * learns it before the first word. An id the client chose that cannot travel
 * in a header is left out: that client already knows it.
 */
function conversationIdHeaders(conversationId: string): Record<string, string> {
  return /^[\x21-\x7E]+$/.test(conversationId) ? { [CONVERSATION_ID_HEADER]: conversationId } : {};
}

export interface CompletionStreamAdmission {
  releasePin(): void;
  release(): void;
}

export function completionStreamCapacityResponse() {
  return NextResponse.json({ error: { message: 'Execution stream capacity exhausted', type: 'api_error' } }, {
    status: 503, headers: { 'Retry-After': '3' },
  });
}

export function flowRunPressureResponse(error: FlowRunPressureError) {
  return NextResponse.json({ error: { message: error.message, type: 'api_error', code: error.code,
    ...(error.status === 400 ? {} : { retry_after: error.retryAfterSeconds }) } }, {
    status: error.status, headers: error.status === 400 ? {} : { 'Retry-After': String(error.retryAfterSeconds) },
  });
}

/** A run that ended with an error, as an app reads it: in one answer and in one that comes in pieces. */
function runFailure(state: SharedState | undefined, message: string, details: ErrorDetails, statusCode: number) {
  const normalized = state?.lastError ?? deriveLastErrorFromLastResponse(state?.lastResponse) ?? normalizeChatError(message);
  const status = normalized.httpStatus ?? details.status ?? statusCode;
  return {
    message: reasonOf(normalized.message || message, status),
    type: normalized.providerType || details.type || 'api_error',
    code: normalized.code || details.code || 'internal_error',
    param: details.param,
    status,
    error_class: normalized.errorClass,
    retry_after: normalized.retryAfter,
    /** Whether asking again can help. */
    transient: planAutomaticRetry({ message, details }) !== undefined,
  };
}

/** A run that ended before it began, for an app that already reads the answer in pieces. */
class RunNotBegun extends Error {
  constructor(readonly body: unknown) { super('The run did not begin.'); }
}

function conversationDurabilityResponse(error: ConversationSequenceSafetyError | ConversationPublicationError) {
  return NextResponse.json({ error: { message: error.message, type: error.details.type, code: error.code } }, { status: error.status });
}

/** Reserve observation only; neither submit nor cancel an execution. */
function reserveCompletionStream(conversationId: string): CompletionStreamAdmission | undefined {
  const releaseReader = executionStreamAdmission.reserve(conversationId);
  return releaseReader ? pinCompletionStream(conversationId, releaseReader) : undefined;
}

/** Like reserveCompletionStream, but waits in arrival order while every stream is in use. */
export async function reserveCompletionStreamWhenAvailable(conversationId: string, wait: CapacityWaitOptions): Promise<CompletionStreamAdmission | undefined> {
  const releaseReader = await executionStreamAdmission.reserveWhenAvailable(conversationId, wait);
  return releaseReader ? pinCompletionStream(conversationId, releaseReader) : undefined;
}

function pinCompletionStream(conversationId: string, releaseReader: () => void): CompletionStreamAdmission | undefined {
  let unsubscribePin: (() => void) | undefined;
  let released = false;
  const releasePin = () => {
    const unsubscribe = unsubscribePin;
    unsubscribePin = undefined;
    unsubscribe?.();
  };
  const release = () => {
    if (released) return;
    released = true;
    try { releasePin(); } finally { releaseReader(); }
  };
  try {
    // A listener pins the projection through an awaited Persona submission.
    // It must not emit into a response before that submission has settled.
    unsubscribePin = executionEventBus.subscribe(conversationId, () => {});
    return { releasePin, release };
  } catch (error) {
    release();
    throw error;
  }
}

function stopSequencesOf(stop: ChatCompletionRequest['stop']): string[] | Response {
  if (stop === undefined || stop === null) return [];
  if (typeof stop === 'string') return stop.length > 0 ? [stop] : [];
  if (Array.isArray(stop) && stop.every((entry): entry is string => typeof entry === 'string')) {
    return stop.filter(entry => entry.length > 0);
  }
  return openAiApiError(400, 'stop must be a string or an array of strings.', 'invalid_request', 'stop');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function withIgnoredSettings(response: Response, ignoredSettings: readonly string[]): Response {
  if (ignoredSettings.length > 0 && response.status < 400) {
    for (const [header, value] of Object.entries(leftOutHeaders({ tools: [], settings: ignoredSettings }))) {
      response.headers.set(header, value);
    }
  }
  return response;
}

function responseFormatOf(raw: unknown): RequestedResponseFormat | undefined | Response {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    return openAiApiError(400, 'response_format must be an object.', 'invalid_request', 'response_format');
  }
  if (raw.type === 'text') return undefined;
  if (raw.type === 'json_object') return { type: 'json_object' };
  if (raw.type !== 'json_schema') {
    return openAiApiError(400, 'response_format.type must be text, json_object or json_schema.', 'invalid_request', 'response_format.type');
  }
  if (!isPlainObject(raw.json_schema)) {
    return openAiApiError(400, 'response_format.json_schema must be an object.', 'invalid_request', 'response_format.json_schema');
  }
  const spec = raw.json_schema;
  const name = typeof spec.name === 'string' ? spec.name.trim() : '';
  if (!name) {
    return openAiApiError(400, 'response_format.json_schema.name must be a non-empty string.', 'invalid_request', 'response_format.json_schema.name');
  }
  if (!isPlainObject(spec.schema)) {
    return openAiApiError(400, 'response_format.json_schema.schema must be a JSON Schema object.', 'invalid_request', 'response_format.json_schema.schema');
  }
  if (spec.strict !== undefined && spec.strict !== null && typeof spec.strict !== 'boolean') {
    return openAiApiError(400, 'response_format.json_schema.strict must be true or false.', 'invalid_request', 'response_format.json_schema.strict');
  }
  if (spec.description !== undefined && spec.description !== null && typeof spec.description !== 'string') {
    return openAiApiError(400, 'response_format.json_schema.description must be a string.', 'invalid_request', 'response_format.json_schema.description');
  }
  return {
    type: 'json_schema',
    json_schema: {
      name,
      ...(typeof spec.description === 'string' ? { description: spec.description } : {}),
      ...(typeof spec.strict === 'boolean' ? { strict: spec.strict } : {}),
      schema: spec.schema,
    },
  };
}

function thinkingOf(
  data: ChatCompletionRequest,
  isDirect: boolean,
  ignoredSettings: string[],
): RequestedThinking | undefined | Response {
  if (data.requestedThinking) return isDirect ? data.requestedThinking : undefined;
  if (data.reasoning_effort !== undefined && data.reasoning_effort !== null) {
    const effort = typeof data.reasoning_effort === 'string' ? data.reasoning_effort.trim() : '';
    if (!effort) {
      return openAiApiError(400, 'reasoning_effort must be a non-empty string.', 'invalid_request', 'reasoning_effort');
    }
    if (!isDirect) {
      ignoredSettings.push('reasoning_effort');
      return undefined;
    }
    return { kind: 'effort', effort, param: 'reasoning_effort' };
  }
  if (data.reasoning !== undefined && data.reasoning !== null) {
    if (isPlainObject(data.reasoning) && typeof data.reasoning.effort === 'string' && data.reasoning.effort.trim()) {
      if (isDirect) return { kind: 'effort', effort: data.reasoning.effort.trim(), param: 'reasoning.effort' };
    }
    ignoredSettings.push('reasoning');
    return undefined;
  }
  if (data.thinking !== undefined && data.thinking !== null) {
    if (isPlainObject(data.thinking)) {
      if (data.thinking.type === 'enabled'
        && typeof data.thinking.budget_tokens === 'number'
        && Number.isInteger(data.thinking.budget_tokens)
        && data.thinking.budget_tokens > 0) {
        if (isDirect) {
          return {
            kind: 'anthropic',
            thinking: { type: 'enabled', budget_tokens: data.thinking.budget_tokens },
            thinkingParam: 'thinking',
          };
        }
      } else if (data.thinking.type === 'adaptive' || data.thinking.type === 'disabled') {
        if (isDirect) {
          return {
            kind: 'anthropic',
            thinking: { type: data.thinking.type },
            thinkingParam: 'thinking',
          };
        }
      }
    }
    ignoredSettings.push('thinking');
  }
  return undefined;
}

function resolveChatRequestSettings(
  data: ChatCompletionRequest,
  isDirect: boolean,
): {
  messages: OpenAI.ChatCompletionMessageParam[];
  tools?: OpenAI.ChatCompletionFunctionTool[];
  maxTokens?: number;
  stopSequences: string[];
  responseFormat?: RequestedResponseFormat;
  thinking?: RequestedThinking;
  ignoredSettings: string[];
} | Response {
  const stopSequences = stopSequencesOf(data.stop);
  if (stopSequences instanceof Response) return stopSequences;
  const ignoredSettings: string[] = [];
  let responseFormat: RequestedResponseFormat | undefined;
  if (data.requestedResponseFormat) {
    if (isDirect) responseFormat = data.requestedResponseFormat;
  } else if (data.response_format !== undefined && data.response_format !== null) {
    if (isDirect) {
      const parsed = responseFormatOf(data.response_format);
      if (parsed instanceof Response) return parsed;
      responseFormat = parsed;
    } else if (!isPlainObject(data.response_format) || data.response_format.type !== 'text') {
      ignoredSettings.push('response_format');
    }
  }
  const thinking = thinkingOf(data, isDirect, ignoredSettings);
  if (thinking instanceof Response) return thinking;
  const maxTokens = data.max_completion_tokens ?? data.max_tokens ?? undefined;
  let tools = data.tools;
  const words: string[] = [];
  const choice = data.tool_choice;
  if (choice === 'none') {
    tools = undefined;
  } else if (choice === 'required') {
    if (!tools?.length) {
      return openAiApiError(400, 'tool_choice "required" requires tools to be provided.', 'invalid_request', 'tool_choice');
    }
    if (isDirect) words.push(mustCallTool());
    else ignoredSettings.push('tool_choice');
  } else if (choice && typeof choice === 'object') {
    if (choice.type === 'function') {
      const name = choice.function?.name;
      const demanded = typeof name === 'string' ? (tools ?? []).find(tool => tool.type === 'function' && tool.function.name === name) : undefined;
      if (!demanded) {
        return openAiApiError(400, 'tool_choice names a tool the request does not offer.', 'invalid_request', 'tool_choice');
      }
      if (isDirect) words.push(mustCallTool(demanded.function.name));
      else ignoredSettings.push('tool_choice');
    } else if (choice.type === 'allowed_tools') {
      const allowed = (choice as { allowed_tools?: { mode?: string; tools?: Array<{ function?: { name?: string } }> } }).allowed_tools;
      if (Array.isArray(allowed?.tools)) {
        const names = new Set(allowed.tools.map(entry => entry?.function?.name).filter((name): name is string => Boolean(name)));
        tools = (tools ?? []).filter(tool => tool.type === 'function' && names.has(tool.function.name));
        if (allowed.mode === 'required' && tools.length === 0) {
          return openAiApiError(400, 'tool_choice names a tool the request does not offer.', 'invalid_request', 'tool_choice');
        }
        if (allowed.mode === 'required' && tools.length > 0) {
          if (isDirect) words.push(mustCallTool());
          else ignoredSettings.push('tool_choice');
        }
      }
    } else if (choice.type === 'custom') {
      return openAiApiError(400, 'tool_choice names a tool the request does not offer.', 'invalid_request', 'tool_choice');
    }
  }
  const messages = words.length > 0 ? withWordsForModel(data.messages, words) : data.messages;
  return {
    messages,
    tools,
    maxTokens,
    stopSequences,
    ...(responseFormat ? { responseFormat } : {}),
    ...(thinking ? { thinking } : {}),
    ignoredSettings,
  };
}

// Simple token counter (approximation) - Keep as is
export function countTokens(text: string): number {
  const tokenCount = Math.ceil((text || '').length / 4);
  return tokenCount;
}

// Using OpenAI's type for token usage - Keep as is
export type TokenUsage = OpenAI.CompletionUsage;

// Internal function: now a thin OpenAI adapter on top of the flow-as-callable
// keystone (runFlow). It maps the OpenAI request → FlowRunInput, runs the flow,
// and maps the typed FlowRunResult back to the exact OpenAI-compatible response
// shapes the chat UI and external API clients expect. All execution, state
// persistence, and live-event emission happen inside runFlow.
async function processChatCompletionInternal(
  data: ChatCompletionRequest,
  flujo: boolean,
  requireApproval: RequestedApproval | undefined,
  flujodebug: boolean,
  conversationId?: string,
  // When true, bypass debugger single-stepping and run until a natural stop.
  // The Continue route now clears debugMode/breakpoints before using this so
  // Continue is a real detach; legacy/internal callers can still use the flag
  // to prevent an already-debug-marked state from single-stepping.
  continueDebug: boolean = false,
  // True only for a fresh user-initiated turn (the public completions route).
  // Such a turn re-syncs debugMode to the request's flujodebug flag so toggling
  // the "Execute in Debugger" checkbox takes effect on an existing conversation.
  // Internal resumes (step/continue/respond) leave this false to preserve the
  // session's debugMode.
  userTurn: boolean = false,
  // Set for a non-streamed turn from an outside chat app; see externalChatContinuity.
  externalTurn?: ExternalChatTurn,
  fleet?: FleetAgentRun,
  // Stops the run: a linked machine that asked for it stopped listening (#1954).
  abortSignal?: AbortSignal,
  { first, ...options }: ChatRunOptions = {},
): Promise<Response> {
  if (first && conversationId) {
    return withConversationExecutionLock(conversationId, async () => await first() ?? processChatCompletionInternal(
      data, flujo, requireApproval, flujodebug, conversationId, continueDebug, userTurn, externalTurn, fleet, abortSignal, options));
  }
  const startTime = Date.now();
  log.info('Processing chat completion request', {
    modelCharacters: data.model.length,
    messageCount: data.messages?.length || 0,
    stream: data.stream === true,
    flujo,
    requireApproval,
    flujodebug,
    hasConversationId: Boolean(conversationId),
  });

  const maxTokens = data.max_completion_tokens ?? data.max_tokens ?? undefined;
  const requestModelOverrides = {
    ...(data.temperature !== undefined && data.temperature !== null ? { temperature: data.temperature } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
  const result = await runFlow({
    ...(fleet?.kind === 'agent' && fleet.flowDefinition ? { flowDefinition: fleet.flowDefinition } : { modelName: data.model }),
    messages: data.messages,
    mcpAppContexts: data.mcpAppContexts,
    mcpSkillSelections: data.mcpSkillSelections,
    processNodeId: data.processNodeId,
    mode: 'conversation',
    conversationId,
    flujo,
    requireApproval,
    debug: flujodebug,
    continueDebug,
    userTurn,
    ...(Object.keys(requestModelOverrides).length > 0
      ? { requestModelOverrides }
      : userTurn ? { requestModelOverrides: null } : {}),
    ...(data.appendMessages === true ? { resumeAsNewTurn: true } : {}),
    ...(abortSignal ? { abortSignal } : {}),
    // The same HTTP adapter serves interactive chat and an unattended worker.
    // Worker runs must drive forward and never wait for an absent chat user.
    source: isWorkerMode() ? 'internal' : flujo || fleet ? 'chat' : 'api',
  });

  // --- Flow not found → 400 (OpenAI invalid_request) ---
  if (result.flowNotFound) {
    return NextResponse.json({
      error: { message: result.error?.message ?? `Flow not found: ${result.flowNotFound.name}`, type: 'invalid_request_error', code: 'flow_not_found' },
    }, { status: 400 });
  }

  // --- Paused debug → custom structure with the full debug state ---
  if (result.status === 'paused_debug') {
    log.info(`Returning paused debug state for conv ${result.conversationId}`);
    const debugState = data.compactToolPayloads
      ? {
          ...result.sharedState,
          messages: await projectLazyToolPayloads(result.sharedState.messages, result.conversationId),
        }
      : result.sharedState;
    return NextResponse.json({
      status: 'paused_debug',
      conversation_id: result.conversationId,
      debugState,
    }, { headers: conversationIdHeaders(result.conversationId) });
  }

  // --- Error → OpenAI-compatible error envelope ---
  if (result.status === 'error') {
    const errorMessage = result.error?.message ?? 'Unknown error during execution';
    const errorDetails = result.error?.details ?? { message: errorMessage };
    const statusCode = result.error?.statusCode ?? 500;
    const failure = runFailure(result.sharedState, errorMessage, errorDetails, statusCode);
    log.error(`Returning error response for conv ${result.conversationId}`, { errorMessage, errorDetails, statusCode });
    return NextResponse.json({
      error: { ...failure, details: errorDetails },
    }, { status: statusCode, headers: { 'x-should-retry': String(failure.transient) } });
  }

  // --- Success (Final, Tool Call, Stay, or Awaiting Approval) ---
  // An app whose tools the run offers gets only its own calls (callerToolRuns.ts), never FLUJO's (#1975).
  const waitingOutside = result.sharedState.status === 'awaiting_tool_approval' && !flujo && !fleet;
  const priorOutputText = result.outputText === 'Processing complete.' ? '' : result.outputText;
  const waitingNote = waitingOutside ? waitingHandoff(result.conversationId, result.sharedState).text : '';
  const rawOutputText = waitingOutside
    ? (priorOutputText ? `${priorOutputText}\n\n${waitingNote}` : waitingNote)
    : result.outputText;
  const stopFilter = options.stopSequences?.length ? new StopSequences(options.stopSequences) : undefined;
  const outputText = stopFilter ? stopFilter.push(rawOutputText) + stopFilter.rest() : rawOutputText;
  const stoppedAtSequence = Boolean(stopFilter?.reached);
  const responseMessage: OpenAI.ChatCompletionAssistantMessageParam & { media?: ModelMediaPart[] } = {
    role: 'assistant',
    content: outputText,
    tool_calls: options.callerTools || stoppedAtSequence || waitingOutside ? undefined : result.toolCalls,
  };
  const latestModelUsage = latestCallOf(result.messages)?.usage;
  const reachedOutputLimit = !stoppedAtSequence && Boolean(result.outputLimitReached);
  const media = stoppedAtSequence ? undefined : latestAssistantMedia(result.messages);
  if (media) responseMessage.media = media;

  // Determine finish reason. Order matters: awaiting_tool_approval reports as a
  // plain stop (the frontend keys off status, not this reason).
  let finish_reason: OpenAI.ChatCompletion.Choice['finish_reason'] = 'stop';
  if (result.sharedState.status === 'awaiting_tool_approval') {
    finish_reason = 'stop';
  } else if (reachedOutputLimit) {
    finish_reason = 'length';
  } else if (result.finalAction === TOOL_CALL_ACTION && responseMessage.tool_calls && responseMessage.tool_calls.length > 0) {
    finish_reason = 'tool_calls';
  } else if (result.finalAction === STAY_ON_NODE_ACTION) {
    finish_reason = 'length';
  }

  // Prefer the provider-reported latest call. In append-only Chat mode, joining
  // and recounting the entire saved transcript would put O(history) work back
  // on the response path we just made incremental.
  const promptTokens = latestModelUsage?.promptTokens
    ?? countTokens((data.appendMessages ? data.messages : result.messages).map(m => m.content || '').join('\n'));
  const completionTokens = latestModelUsage?.completionTokens ?? countTokens(result.outputText);
  const usage: TokenUsage = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };

  // The stateful Chat UI already receives transcript deltas over SSE and does
  // one authoritative snapshot fetch at the terminal boundary. Echoing the
  // entire transcript here makes every send response grow forever and forces
  // React to reconcile the same history again. `appendMessages` therefore
  // returns only completion metadata; classic OpenAI-compatible requests keep
  // the historical full-message extension unchanged.
  const responseMessages = data.appendMessages
    ? undefined
    : data.compactToolPayloads
      ? await projectLazyToolPayloads(result.messages, result.conversationId)
      : result.messages;
  const responseData = {
    id: `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(startTime / 1000),
    model: data.model,
    choices: [{
      index: 0,
      message: responseMessage,
      finish_reason,
    }],
    usage,
    ...(responseMessages ? { messages: responseMessages as FlujoChatMessage[] } : {}),
    conversation_id: result.conversationId,
    status: result.sharedState.status || (result.finalAction === FINAL_RESPONSE_ACTION ? 'completed' : 'running'),
    pendingToolCalls: result.sharedState.pendingToolCalls,
    // The caller named a flow, so `model` above cannot say which models answered.
    ...(result.modelsUsed?.length ? { flujo_models: result.modelsUsed } : {}),
    ...(result.decisions?.length ? { flujo_decisions: result.decisions } : {}),
    // The model ended without an answer; `content` says so in words (#1419).
    ...(latestTurnHasNoAnswer(result.messages) ? { flujo_no_answer: true } : {}),
    ...(fleet ? fleetAgentMark(fleet, result.conversationId) : {}),
  };

  log.info(`Returning success response for conv ${result.conversationId}`, { action: result.finalAction, status: responseData.status, flujo, requireApproval, flujodebug, finish_reason });
  log.verbose(`Final response data for conv ${result.conversationId}`, responseData);

  if (responseData.status === 'completed') {
    await externalTurn?.remember(outputText, result.conversationId, result.sharedState.messages.at(-1)?.id);
  }

  return NextResponse.json(responseData, { headers: conversationIdHeaders(result.conversationId) });
}

function personaIdempotencyKey(
  target: PersonaChatCompletionTarget,
  data: ChatCompletionRequest,
  conversationId: string,
  flags: {
    flujo: boolean;
    requireApproval: RequestedApproval | undefined;
    flujodebug: boolean;
    continueDebug: boolean;
    userTurn: boolean;
  },
): string {
  if (target.idempotencyKey) return target.idempotencyKey;
  const requestDigest = createHash('sha256')
    .update(JSON.stringify({
      personaId: target.personaId,
      behaviorSlotKey: target.behaviorSlotKey,
      model: data.model,
      messages: data.messages,
      mcpAppContexts: data.mcpAppContexts,
      mcpSkillSelections: data.mcpSkillSelections,
      processNodeId: data.processNodeId,
      conversationId,
      ...flags,
      requireApproval: flags.requireApproval === true,
    }))
    .digest('hex');
  return `chat:${conversationId}:${requestDigest}`;
}

function personaAcceptedResponse(
  data: ChatCompletionRequest,
  target: PersonaChatCompletionTarget,
  submission: PersonaFlowDispatchSubmission,
  conversationId: string,
) {
  const durableConversationId = submission.dispatch.outcome?.conversationId ?? conversationId;
  return NextResponse.json({
    id: `dispatch-${submission.dispatch.id}`,
    object: 'chat.completion.accepted',
    created: Math.floor(Date.now() / 1000),
    model: data.model,
    accepted: true,
    status: submission.dispatch.state,
    dispatch_id: submission.dispatch.id,
    conversation_id: durableConversationId,
    persona_id: target.personaId,
    routing_decision: submission.decision,
  }, { status: 202, headers: conversationIdHeaders(durableConversationId) });
}

function personaErrorResponse(record: PersonaFlowDispatchRecord) {
  const cancelled = record.state === 'cancelled';
  return NextResponse.json({
    error: {
      message: record.error?.message ?? (cancelled
        ? 'Persona execution was cancelled.'
        : 'Persona execution failed.'),
      type: cancelled ? 'conflict_error' : 'api_error',
      code: record.error?.code ?? (cancelled
        ? 'persona_dispatch_cancelled'
        : 'persona_dispatch_error'),
      param: null,
    },
    dispatch_id: record.id,
  }, { status: cancelled ? 409 : 500 });
}

function personaCompletionResponse(
  data: ChatCompletionRequest,
  target: PersonaChatCompletionTarget,
  record: PersonaFlowDispatchRecord,
  conversationId: string,
  startedAt: number,
) {
  const outputText = record.outcome?.outputText ?? '';
  const promptTokens = countTokens(JSON.stringify(data.messages));
  const completionTokens = countTokens(outputText);
  const finishReason: OpenAI.ChatCompletion.Choice['finish_reason'] =
    record.outcome?.finalAction === STAY_ON_NODE_ACTION ? 'length' : 'stop';
  const responseMessage: OpenAI.ChatCompletionAssistantMessageParam = {
    role: 'assistant',
    content: outputText,
  };
  const durableConversationId = record.outcome?.conversationId ?? conversationId;

  return NextResponse.json({
    id: `chatcmpl-${record.id}`,
    object: 'chat.completion',
    created: Math.floor(startedAt / 1000),
    model: data.model,
    choices: [{
      index: 0,
      message: responseMessage,
      finish_reason: finishReason,
    }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
    messages: [...data.messages, responseMessage],
    conversation_id: durableConversationId,
    status: record.outcome?.status ?? 'completed',
    dispatch_id: record.id,
    persona_id: target.personaId,
  }, { headers: conversationIdHeaders(durableConversationId) });
}

/**
 * Replays a terminal Persona dispatch without depending on the process-local
 * execution-event buffer. An idempotent retry can arrive after a restart, when
 * the durable dispatch still exists but the original SSE events and live
 * conversation projection do not.
 */
function personaTerminalStreamingResponse(
  data: ChatCompletionRequest,
  target: PersonaChatCompletionTarget,
  record: PersonaFlowDispatchRecord,
  conversationId: string,
  startedAt: number,
) {
  const encoder = new TextEncoder();
  const outputText = record.outcome?.outputText ?? '';
  const finishReason = record.outcome?.finalAction === STAY_ON_NODE_ACTION ? 'length' : 'stop';
  const durableConversationId = record.outcome?.conversationId ?? conversationId;
  const baseChunk = (delta: unknown, finish_reason: string | null) => ({
    id: `chatcmpl-${record.id}`,
    object: 'chat.completion.chunk',
    created: Math.floor(startedAt / 1000),
    model: data.model,
    choices: [{ index: 0, delta, finish_reason }],
    conversation_id: durableConversationId,
    dispatch_id: record.id,
    persona_id: target.personaId,
  });
  const chunks = [
    baseChunk({ role: 'assistant', content: '' }, null),
    ...(outputText ? [baseChunk({ content: outputText }, null)] : []),
    baseChunk({}, finishReason),
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`;

  return new Response(encoder.encode(body), {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      ...conversationIdHeaders(durableConversationId),
    },
  });
}

async function processPersonaChatCompletion(
  data: ChatCompletionRequest,
  target: PersonaChatCompletionTarget,
  flujo: boolean,
  requireApproval: RequestedApproval | undefined,
  flujodebug: boolean,
  conversationId: string | undefined,
  continueDebug: boolean,
  userTurn: boolean,
) {
  const startedAt = Date.now();
  const effectiveConvId = conversationId || crypto.randomUUID();
  const snapshotReplayFrom = data.appendMessages || !userTurn
    ? FlowExecutor.conversationStates.get(effectiveConvId)?.messages.length : undefined;
  const streamFromSeq = executionEventBus.currentSeq(effectiveConvId);
  const admission = data.stream === true ? reserveCompletionStream(effectiveConvId) : undefined;
  if (data.stream === true && !admission) return completionStreamCapacityResponse();
  let transferred = false;
  try {
    const submission = await submitPersonaFlowDispatch({
      personaId: target.personaId,
      idempotencyKey: personaIdempotencyKey(target, data, effectiveConvId, {
        flujo,
        requireApproval,
        flujodebug,
        continueDebug,
        userTurn,
      }),
      kind: 'interactive_chat',
      source: { kind: 'chat', sourceId: effectiveConvId },
      ...(target.behaviorSlotKey ? { behaviorSlotKey: target.behaviorSlotKey } : {}),
      relationKey: effectiveConvId,
      relatedAction: 'steer',
      summary: 'Interactive chat completion',
      flowInput: {
        messages: data.messages,
        mcpAppContexts: data.mcpAppContexts,
        mcpSkillSelections: data.mcpSkillSelections,
        processNodeId: data.processNodeId,
        mode: 'conversation',
        conversationId: effectiveConvId,
        flujo,
        requireApproval,
        debug: flujodebug,
        continueDebug,
        userTurn,
        ...(data.appendMessages === true ? { resumeAsNewTurn: true } : {}),
        source: isWorkerMode() ? 'internal' : 'chat',
      },
    }, { waitForCompletion: false });

    // A steer/coalesce admission has been durably delivered into an existing
    // Activity. It is intentionally non-terminal from this request's point of
    // view, so return its safe durable handle rather than waiting indefinitely.
    if (submission.dispatch.state === 'waiting') {
      return personaAcceptedResponse(data, target, submission, effectiveConvId);
    }

    if (data.stream === true) {
      if (submission.dispatch.state === 'error' || submission.dispatch.state === 'cancelled') {
        return personaErrorResponse(submission.dispatch);
      }
      if (submission.dispatch.state === 'completed') {
        if (!submission.dispatch.outcome) {
          return personaAcceptedResponse(data, target, submission, effectiveConvId);
        }
        if (
          submission.dispatch.outcome.status === 'steered'
          || submission.dispatch.outcome.status === 'coalesced'
        ) {
          return personaAcceptedResponse(data, target, submission, effectiveConvId);
        }
        return personaTerminalStreamingResponse(
          data,
          target,
          submission.dispatch,
          effectiveConvId,
          startedAt,
        );
      }
      // Persona execution emits through runFlow's existing conversation event
      // bus. Its replay buffer closes the race between durable submit and SSE
      // subscription, without starting a second fire-and-forget run here.
      const response = createStreamingResponse(data.model, effectiveConvId, snapshotReplayFrom, streamFromSeq, admission);
      transferred = true;
      return response;
    }

    let record = submission.dispatch;
    if (record.state !== 'completed' && record.state !== 'error' && record.state !== 'cancelled') {
      try {
        record = await waitForPersonaFlowDispatch(record.id, {
          timeoutMs: PERSONA_COMPLETION_WAIT_MS,
        });
      } catch (error) {
        if (!(error instanceof PersonaFlowDispatchTimeoutError)) throw error;
        record = await getPersonaFlowDispatch(record.id) ?? record;
        return personaAcceptedResponse(
          data,
          target,
          { ...submission, dispatch: record },
          effectiveConvId,
        );
      }
    }

    if (record.state === 'error' || record.state === 'cancelled') {
      return personaErrorResponse(record);
    }
    if (record.state !== 'completed' || !record.outcome) {
      return personaAcceptedResponse(
        data,
        target,
        { ...submission, dispatch: record },
        effectiveConvId,
      );
    }
    // Delivery-only dispatches finish once their message has been durably
    // steered/coalesced into the active Activity. They do not own a completion
    // payload, so keep the request at the accepted boundary instead of
    // fabricating an empty assistant response.
    if (record.outcome.status === 'steered' || record.outcome.status === 'coalesced') {
      return personaAcceptedResponse(
        data,
        target,
        { ...submission, dispatch: record },
        effectiveConvId,
      );
    }

    return personaCompletionResponse(data, target, record, effectiveConvId, startedAt);
  } finally {
    if (!transferred) admission?.release();
  }
}

/** What an outside request asks of the run it starts, beyond the chat request itself. */
export interface ChatRunOptions {
  /**
   * Offer the request's `tools` on every Process step of the run, next to the
   * step's own tools. The model's calls of them come back to the caller and its
   * results continue the run (docs/features/caller-tools.md).
   */
  callerTools?: boolean;
  /**
   * A request that continues a run: where the answer before it stopped. Its
   * stream starts right after that, so nothing the run did in between is lost.
   */
  fromSeq?: number;
  /** Hears where this answer stopped, so the request that continues the run can start right there. */
  onAnswerEnd?: (nextSeq: number) => void;
  /** The caller can ask later what became of the run, so the run goes on when nobody listens. */
  isKept?: boolean;
  /** The caller asks that: the answer starts with everything the run did for this request. */
  since?: KeptAsk;
  /** Happens when it is the turn of this chat, so nothing else begins in it before the run. An answer of it takes the place of the run. */
  first?: () => Promise<Response | undefined>;
  stopSequences?: readonly string[];
  outsideCaller?: boolean;
}

// Main entry point for chat completion processing
export async function processChatCompletion(
  data: ChatCompletionRequest,
  flujo: boolean,
  requireApproval: RequestedApproval | undefined,
  flujodebug: boolean,
  conversationId?: string,
  continueDebug: boolean = false,
  userTurn: boolean = false,
  personaTarget?: PersonaChatCompletionTarget,
  ingress?: ChatIngressPermit,
  externalTurn?: ExternalChatTurn,
  fleet?: FleetAgentRun,
  options: ChatRunOptions = {},
) {
  const owner = ingress ? claimChatIngress(ingress) : undefined;
  try {
    return await runAskedFor(personaTarget?.personaId ?? data.model, () => processAdmittedChatCompletion(data, flujo, requireApproval, flujodebug,
      conversationId, continueDebug, userTurn, personaTarget, owner, externalTurn, ingress?.signal, fleet, options))
      ?? NextResponse.json({ error: { ...ASKS_ITSELF, type: 'invalid_request_error', param: 'model' } }, { status: 400 });
  } finally { owner?.release(); }
}

async function processAdmittedChatCompletion(
  data: ChatCompletionRequest,
  flujo: boolean,
  requireApproval: RequestedApproval | undefined,
  flujodebug: boolean,
  conversationId?: string,
  continueDebug: boolean = false,
  userTurn: boolean = false,
  personaTarget?: PersonaChatCompletionTarget,
  ingressOwner?: ReturnType<typeof claimChatIngress>,
  externalTurn?: ExternalChatTurn,
  callerSignal?: AbortSignal,
  fleet?: FleetAgentRun,
  options: ChatRunOptions = {},
) {
  if (personaTarget && typeof data.model === 'string' && (data.model.startsWith('model-') || data.model.startsWith('policy/'))) {
    return NextResponse.json({
      error: {
        message: 'Persona targeting is only supported for Flow completions.',
        type: 'invalid_request_error',
        code: 'persona_model_not_supported',
        param: 'model',
      },
    }, { status: 400 });
  }

  if (personaTarget) {
    return processPersonaChatCompletion(
      data,
      personaTarget,
      flujo,
      requireApproval,
      flujodebug,
      conversationId,
      continueDebug,
      userTurn,
    );
  }

  // --- Direct model completions (`model-<identifier>`) ---
  // Issue #53: `/v1/chat/completions` differentiates `flow-` vs `model-`
  // requests. `model-` routes to a single-turn ModelService completion (no
  // flow, no conversation persistence, no MCP tool loop). Everything else
  // (`flow-` or legacy/unprefixed ids) keeps the existing flow path unchanged.
  if (typeof data.model === 'string' && (data.model.startsWith('model-') || data.model.startsWith('policy/')) && fleet?.kind !== 'agent') {
    // Flow-only flags are meaningless here; ignore them (but note it).
    if (flujo || requireApproval || flujodebug || conversationId) {
      log.debug('Ignoring flow-only flags on a direct model completion', {
        flujo,
        requireApproval,
        flujodebug,
        hasConversationId: Boolean(conversationId),
      });
    }

    if (!(await isDirectModelCallsEnabled())) {
      return NextResponse.json({
        error: {
          message: DIRECT_MODEL_CALLS_DISABLED_MESSAGE,
          type: 'invalid_request_error',
          code: DIRECT_MODEL_CALLS_DISABLED_CODE,
          param: 'model',
        },
      }, { status: 403 });
    }
    return processDirectModelCompletion(data, callerSignal, fleet ? fleetAgentMark(fleet) : undefined);
  }

  const flowSettings = resolveChatRequestSettings(data, false);
  if (flowSettings instanceof Response) return flowSettings;
  if (flowSettings.tools !== data.tools || flowSettings.maxTokens !== data.max_tokens) {
    data = { ...data, tools: flowSettings.tools, ...(flowSettings.maxTokens !== undefined ? { max_tokens: flowSettings.maxTokens } : {}) };
  }
  if (flowSettings.stopSequences.length > 0) {
    options = { ...options, stopSequences: flowSettings.stopSequences };
  }
  const streamOptions = !flujo && !fleet ? { ...options, outsideCaller: true } : options;

  // A burst of requests waits for a free run and stream instead of being
  // refused at once; the wait ends with the usual retryable refusal.
  const wait = { deadline: Date.now() + chatAdmissionWaitMs(), signal: callerSignal };

  // The app's results for calls a run here waits for: that run goes on (#1975). Its stream place is taken first,
  // so a refusal leaves the results unused and the app's retry still continues the same run. The answer starts
  // where the one that handed the calls out stopped, when the caller knows it (#1954).
  const waiting = options.callerTools ? waitingRunFor(data.messages) : undefined;
  if (waiting) {
    const streamAdmission = data.stream === true ? await reserveCompletionStreamWhenAvailable(waiting.conversationId, wait) : undefined;
    if (data.stream === true && !streamAdmission) return completionStreamCapacityResponse();
    const fromSeq = waiting.deliver(options.fromSeq);
    if (fromSeq === undefined) {
      streamAdmission?.release();
    } else {
      return withIgnoredSettings(
        streamAdmission
          ? createStreamingResponse(data.model, waiting.conversationId, undefined, fromSeq, streamAdmission, undefined, externalTurn, fleet,
            () => { void stopWaitingRun(waiting.conversationId); }, { ...streamOptions, callerTools: true })
          : await answerAtCallerTools({ conversationId: waiting.conversationId, model: data.model, fromSeq, fleet, onAnswerEnd: options.onAnswerEnd, callerSignal }),
        flowSettings.ignoredSettings,
      );
    }
  }
  const admissionInput = (id: string | undefined) => ({ modelName: data.model, messages: data.messages,
    mcpAppContexts: data.mcpAppContexts, mcpSkillSelections: data.mcpSkillSelections,
    processNodeId: data.processNodeId, conversationId: id });

  // Handle streaming requests differently
  if (data.stream === true) {
    // Generate a conversation ID if not provided
    const effectiveConvId = conversationId || crypto.randomUUID();
    await traceSpan('service.warmSequence', () => warmConversationSequence(effectiveConvId));
    let runAdmission: FlowRunAdmissionPermit | undefined;
    try {
      prepareConversationSequence(effectiveConvId);
      runAdmission = await traceSpan('service.runAdmission',
        () => reserveRunPlace(admissionInput(effectiveConvId), wait));
    } catch (error) {
      if (isConversationDurabilityError(error)) return conversationDurabilityResponse(error);
      if (isFlowRunPressureError(error)) return flowRunPressureResponse(error);
      throw error;
    }
    let admission: CompletionStreamAdmission | undefined;
    const submissionFailure = new AbortController();
    let primarySubmissionFailure: unknown;
    let submitted = false;
    try {
      admission = await traceSpan('service.streamAdmission', () => reserveCompletionStreamWhenAvailable(effectiveConvId, wait));
      if (!admission) {
        runAdmission?.release();
        return completionStreamCapacityResponse();
      }
      // Read where the reply starts only once this request may run: another
      // turn of the same conversation can have finished while it waited.
      const snapshotReplayFrom = data.appendMessages || !userTurn
        ? FlowExecutor.conversationStates.get(effectiveConvId)?.messages.length : undefined;
      const streamFromSeq = executionEventBus.currentSeq(effectiveConvId);
      log.info(`Streaming requested for conversation ${effectiveConvId}. Starting async processing.`);
      // Start processing asynchronously (don't await)
      // The reference in FlowExecutor.conversationStates will prevent garbage collection
      const releaseProducer = ingressOwner?.retain();
      const releaseTrace = holdTurnTrace();
      // A linked machine's Fleet model runs here for the chat there, and a run offering its caller's tools works
      // for that caller. When the caller stops listening (Stop, closed, or the link broke) before the run ended,
      // nobody waits for the run any more: it stops, and its conversation keeps what it did. A caller that can ask
      // after its run (isKept) says itself when it stops. A later request can stop it too while it waits for that
      // caller (stopWaitingRun).
      const held = !flujo || fleet?.kind === 'agent' || options.callerTools ? holdRunStop(effectiveConvId) : undefined;
      const stopOnDisconnect = held && !options.isKept
        ? () => held.stop(new Error('The app that asked for this run stopped listening.'))
        : undefined;
      if (stopOnDisconnect) {
        callerSignal?.addEventListener('abort', stopOnDisconnect, { once: true });
        if (callerSignal?.aborted) stopOnDisconnect();
      }
      const offered = options.callerTools ? offerToRun(effectiveConvId, data.tools, options.isKept) : undefined;
      submitted = true;
      const run = withFlowRunAdmission(runAdmission, () =>
        processChatCompletionInternal(data, flujo, requireApproval, flujodebug, effectiveConvId, continueDebug, userTurn, undefined, fleet, held?.signal, options));
      void (offered?.follow(run) ?? run)
        .then(async (answer) => {
          if (answer.status < 400) return;
          const { error } = await answer.json() as { error: object };
          submissionFailure.abort(new RunNotBegun({ status: answer.status, ...error }));
        })
        .catch(async error => {
          primarySubmissionFailure = error;
          // Admission owns no execution state. A refused successor must not end
          // the currently running, paused or recovery-owned conversation.
          if (isFlowRunPressureError(error) || isConversationDurabilityError(error)) {
            log.warn('Flow submission refused after preflight', { code: error.code });
            submissionFailure.abort(error);
            return;
          }
          // Log any errors that occur during processing
          log.error(`Error in background processing for conversation ${effectiveConvId}:`, error);

          // Any open stream of this conversation has to end too, also when the run threw before it could say so.
          try {
            await recordFailedRun(effectiveConvId, error);
          } catch (cleanupError) {
            // A refused terminal marker cannot replace the original failure or
            // leave the consumer waiting for an event that cannot be published.
            log.warn('Failed to publish background terminal event', { cleanupError });
            submissionFailure.abort(error);
          }
        }).finally(() => {
          if (stopOnDisconnect) callerSignal?.removeEventListener('abort', stopOnDisconnect);
          held?.release();
          releaseTrace();
          releaseProducer?.();
        }).catch(error => {
          // Observe the complete detached chain, including cleanup/release.
          // The producer reservation lasts through that cleanup even if the
          // HTTP consumer disconnected or response construction failed.
          log.error('Background completion cleanup failed', { error });
          submissionFailure.abort(primarySubmissionFailure ?? error);
        });

      // Return streaming response immediately
      return withIgnoredSettings(
        createStreamingResponse(data.model, effectiveConvId, snapshotReplayFrom, streamFromSeq, admission, submissionFailure.signal, externalTurn, fleet,
          stopOnDisconnect, streamOptions),
        flowSettings.ignoredSettings,
      );
    } catch (error) {
      // Response construction may fail after execution starts. The submitted
      // scope owns the reservation until that execution actually settles.
      if (!submitted) runAdmission?.release();
      admission?.release();
      if (isConversationDurabilityError(error)) return conversationDurabilityResponse(error);
      if (isFlowRunPressureError(error)) return flowRunPressureResponse(error);
      throw error;
    }
  } else {
    // Non-streaming path - use the internal function directly
    try {
      const effectiveConvId = conversationId || (options.callerTools ? crypto.randomUUID() : undefined);
      const runAdmission = await traceSpan('service.runAdmission',
        () => reserveRunPlace(admissionInput(effectiveConvId), wait));
      const held = effectiveConvId && (fleet?.kind === 'agent' || options.callerTools) ? holdRunStop(effectiveConvId) : undefined;
      const fromSeq = effectiveConvId ? executionEventBus.currentSeq(effectiveConvId) : 0;
      const offered = effectiveConvId && options.callerTools ? offerToRun(effectiveConvId, data.tools) : undefined;
      const runSignal = held?.signal ?? (!flujo && !options.isKept ? callerSignal : undefined);
      const run = withFlowRunAdmission(runAdmission, () =>
        processChatCompletionInternal(data, flujo, requireApproval, flujodebug, effectiveConvId, continueDebug, userTurn, externalTurn, fleet,
          runSignal, options)).finally(() => held?.release());
      // A run that offers its app's tools answers when it hands that app a call, and goes on (#1975).
      if (!offered || !effectiveConvId) return withIgnoredSettings(await run, flowSettings.ignoredSettings);
      return withIgnoredSettings(
        await answerAtCallerTools({ conversationId: effectiveConvId, model: data.model, fromSeq, run: offered.follow(run), fleet,
          onAnswerEnd: options.onAnswerEnd, callerSignal }),
        flowSettings.ignoredSettings,
      );
    } catch (error) {
      if (isConversationDurabilityError(error)) return conversationDurabilityResponse(error);
      if (isFlowRunPressureError(error)) return flowRunPressureResponse(error);
      throw error;
    }
  }
}

// --- Direct model completions (Issue #53) ---
//
// Single-turn pass-through to a configured FLUJO model via
// ModelService.generateChatCompletion. No flow, no conversation persistence,
// no MCP tool loop: one request → one provider call → one OpenAI-shaped
// response. Tools supplied by the client are forwarded per standard OpenAI
// semantics (the client executes its own tools).
async function processDirectModelCompletion(data: ChatCompletionRequest, callerSignal?: AbortSignal, mark?: Record<string, unknown>) {
  const settings = resolveChatRequestSettings(data, true);
  if (settings instanceof Response) return settings;
  const identifier = data.model.startsWith('policy/') ? data.model : data.model.slice('model-'.length);
  log.info('Processing direct model completion', {
    modelCharacters: data.model.length,
    messageCount: settings.messages?.length || 0,
    stream: data.stream === true,
    hasTools: Boolean(settings.tools && settings.tools.length > 0),
  });

  const generate = (hooks: Partial<DirectModelStreamHooks>) => modelService.generateChatCompletion({
    caller: 'outside-app',
    modelIdentifier: identifier,
    messages: settings.messages,
    temperature: data.temperature,
    maxTokens: settings.maxTokens,
    tools: settings.tools,
    responseFormat: settings.responseFormat,
    thinking: settings.thinking,
    ...hooks,
  });

  if (data.stream === true) {
    return streamDirectModelCompletion(
      data.model,
      generate,
      result => directModelResultResponse(data, result, mark, settings.stopSequences, settings.ignoredSettings),
      callerSignal,
      mark,
      settings.stopSequences,
      settings.ignoredSettings,
    );
  }
  return directModelResultResponse(data, await generate({ signal: callerSignal }), mark, settings.stopSequences, settings.ignoredSettings);
}

function directModelResultResponse(
  data: ChatCompletionRequest,
  result: DirectCompletionResult,
  mark?: Record<string, unknown>,
  stopSequences: readonly string[] = [],
  baseIgnoredSettings: readonly string[] = [],
): Response {
  if (!result.success) {
    log.warn('Direct model completion failed', {
      modelCharacters: data.model.length,
      code: result.error.code,
      statusCode: result.statusCode,
    });
    return NextResponse.json(
      {
        error: {
          message: reasonOf(result.error.message, result.statusCode),
          type: result.error.type,
          code: result.error.code,
          param: result.error.param ?? null,
          ...(result.error.flujo_routing ? { flujo_routing: result.error.flujo_routing } : {}),
        },
      },
      { status: result.statusCode }
    );
  }

  let completion = result.completion;
  let media = result.media;
  if (stopSequences.length > 0 && completion.choices?.[0]?.message) {
    const choice = completion.choices[0];
    const stop = new StopSequences(stopSequences);
    const raw = typeof choice.message.content === 'string' ? choice.message.content : '';
    const cut = stop.push(raw) + stop.rest();
    if (stop.reached !== null) {
      const { tool_calls: _ignoredCalls, ...restMessage } = choice.message;
      completion = {
        ...completion,
        choices: [{ ...choice, finish_reason: 'stop', message: { ...restMessage, content: cut } }, ...completion.choices.slice(1)],
      };
      media = undefined;
    }
  }

  const extraHeaders = leftOutHeaders({
    tools: [],
    settings: [...new Set([...baseIgnoredSettings, ...(result.ignoredSettings ?? [])])],
  });

  if (data.stream === true) {
    return createDirectModelStreamingResponse(completion.flujo_routing ? completion.model : data.model, completion, media, mark, extraHeaders);
  }

  return NextResponse.json({
    ...completion,
    ...(media?.length ? { media } : {}),
    ...mark,
  }, Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : undefined);
}

// Emulate SSE streaming for a completion that already arrived in full — the
// same emulation the flow path uses for complete assistant messages: role
// chunk → one content chunk (+ tool_calls deltas if present) → empty-delta
// finish chunk → [DONE]. Deliberately NOT createStreamingResponse: that helper
// is coupled to FlowExecutor.conversationStates / the execution event bus,
// which this path bypasses entirely.
function createDirectModelStreamingResponse(
  model: string,
  completion: OpenAI.Chat.Completions.ChatCompletion & { flujo_routing?: import('@/shared/types/model/fallbackPolicy').ModelRouteReceipt },
  media?: ModelMediaPart[],
  mark?: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
) {
  const encoder = new TextEncoder();
  const chunkId = completion.id || `chatcmpl-${Date.now()}`;
  const createdTimestamp = completion.created || Math.floor(Date.now() / 1000);
  const choice = completion.choices?.[0];
  const finishReason = choice?.finish_reason ?? 'stop';

  const stream = new ReadableStream({
    start(controller) {
      const send = (obj: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };
      const baseChunk = (delta: unknown, finish_reason: string | null) => ({
        id: chunkId,
        object: 'chat.completion.chunk',
        created: createdTimestamp,
        model,
        choices: [{ index: 0, delta, finish_reason }],
        ...(completion.flujo_routing ? { flujo_routing: completion.flujo_routing } : {}),
      });

      // Initial chunk announcing the assistant role (OpenAI convention).
      send({ ...baseChunk({ role: 'assistant', content: '' }, null), ...mark });

      const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
      if (content.length > 0) {
        send(baseChunk({ content }, null));
      }
      if (media && media.length > 0) {
        send(baseChunk({ media }, null));
      }

      const toolCalls = choice?.message?.tool_calls;
      if (toolCalls && toolCalls.length > 0) {
        // Delta-shaped tool calls: each carries its index within the array.
        send(
          baseChunk(
            { tool_calls: toolCalls.map((tc, index) => ({ index, ...tc })) },
            null
          )
        );
      }

      // Standard OpenAI empty-delta terminator chunk, then [DONE].
      send({ ...baseChunk({}, finishReason), ...(completion.usage ? { usage: completion.usage } : {}) });
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      ...extraHeaders,
    },
  });
}

// Create a streaming response using Server-Sent Events (SSE).
//
/** The calls of an earlier approval request that still wait for an answer: live waits, or a run paused for them. */
function stillAwaitingApproval<T extends { id: string }>(conversationId: string, calls: readonly T[]): T[] {
  const state = FlowExecutor.conversationStates.get(conversationId);
  const waiting = new Set([
    ...listPendingToolCalls(conversationId).map(call => call.id),
    ...(state?.status === 'awaiting_tool_approval' ? state.pendingToolCalls ?? [] : []).map(call => call.id),
  ]);
  return calls.filter(call => waiting.has(call.id));
}

// This subscribes to the in-process ExecutionEventBus (the same stream the live
// chat view uses) rather than polling the conversation over HTTP. The previous
// implementation fetched `http://localhost:4200/v1/chat/conversations/{id}`
// once per second and diffed assistant content. Native `model:delta` events are
// forwarded immediately; adapters without a delta still fall back to the final
// assistant `message` event. The non-standard `conversation` field is read from
// the in-memory conversationStates map.
export function createStreamingResponse(
  model: string,
  conversationId: string,
  snapshotReplayFrom?: number,
  requestFromSeq?: number,
  ownedAdmission?: CompletionStreamAdmission,
  submissionFailure?: AbortSignal,
  externalTurn?: ExternalChatTurn,
  fleet?: FleetAgentRun,
  /** Called when the reader goes away before the run ended. */
  onAbandoned?: () => void,
  options: ChatRunOptions = {},
) {
  // A run offering its app's tools shows that app only the calls meant for it, never FLUJO's own steps (#1975).
  const hidesOwnToolCalls = Boolean(fleet) || options.callerTools === true || options.outsideCaller === true;
  const admission = ownedAdmission ?? reserveCompletionStream(conversationId);
  if (!admission) return completionStreamCapacityResponse();
  let closed = false;
  let unsubscribe: (() => void) | null = null;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let onSubmissionFailure: (() => void) | undefined;
  const cleanup = () => {
    closed = true;
    if (onSubmissionFailure) submissionFailure?.removeEventListener('abort', onSubmissionFailure);
    const stop = unsubscribe;
    unsubscribe = null;
    try { stop?.(); } finally { admission.release(); }
  };
  const fail = (error: unknown) => {
    try { cleanup(); } finally {
      try { streamController?.error(error); } catch { /* already closed */ }
    }
  };
  try {
    const encoder = new TextEncoder();
    const chunkId = `chatcmpl-${Date.now()}`; // Use the same ID for all chunks in this stream
    const createdTimestamp = Math.floor(Date.now() / 1000);
    log.debug('create streaming response (event-bus driven)', { conversationId });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        try {
          onSubmissionFailure = () => {
            if (closed) return;
            try {
              void externalTurn?.release();
              const error = submissionFailure?.reason;
              const body = isFlowRunPressureError(error)
                ? { message: error.message, type: 'api_error', code: error.code,
                  ...(error.status === 400 ? {} : { retry_after: error.retryAfterSeconds }) }
                : isConversationDurabilityError(error)
                  ? { message: error.message, type: error.details.type, code: error.code }
                  : error instanceof RunNotBegun ? error.body
                  : { message: 'Flow submission could not start.', type: 'api_error', code: 'FLOW_RUN_SUBMISSION_FAILED' };
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: body })}\n\ndata: [DONE]\n\n`));
              controller.close();
            } finally { cleanup(); }
          };
          submissionFailure?.addEventListener('abort', onSubmissionFailure, { once: true });
          if (submissionFailure?.aborted) { onSubmissionFailure(); return; }
          // Replay + live can both deliver an event; de-dupe on monotonic seq.
          const fromSeq = requestFromSeq ?? 0;
          let lastSeq = fromSeq - 1;
          // A bounded suffix may start mid-message. In that case forward full final
          // messages instead of a partial delta suffix; recover terminal messages
          // from the canonical current turn without changing the OpenAI protocol.
          const initialWindow = executionEventBus.replayWindow(conversationId);
          const initialState = FlowExecutor.conversationStates.get(conversationId);
          const recoveringReplay = initialWindow.firstSeq > fromSeq || (requestFromSeq === undefined && initialWindow.nextSeq === 0
            && (initialState?.status === 'completed' || initialState?.status === 'error'));
          const sentFinalMessages = new Set<string>();
          // Final durable messages reuse their draft id. Avoid replaying the full
          // content after already forwarding its native token deltas, also when an
          // earlier answer of the same run streamed them to the app (#1975), or to
          // the machine that asked before a tool approval (#1954).
          const { since } = options;
          const streamedTextMessageIds = options.callerTools || fleet
            ? textStreamedBefore(conversationId, since ? since.fromSeq ?? 0 : fromSeq) : new Set<string>();
          // Events that happened before this stream started. A tool approval among
          // them that was answered since is over, and must not be asked again.
          const replayedBefore = executionEventBus.currentSeq(conversationId);
          const streamedToolParts = new Map<
            string,
            Map<number, { id: boolean; name: boolean; arguments: boolean }>
          >();

          const send = (obj: unknown) => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          };

          // The client stores exactly the text it was streamed, across every
          // assistant message in the turn, and resends that as history.
          let streamedText = '';
          const tracksStreamedText = Boolean(externalTurn) || options.outsideCaller === true;
          const streamStop = options.stopSequences?.length ? new StopSequences(options.stopSequences) : undefined;
          const cutStreamText = (raw: string): string => (streamStop ? streamStop.push(raw) : raw);

          const baseChunk = (delta: unknown, finish_reason: string | null) => ({
            id: chunkId,
            object: 'chat.completion.chunk',
            created: createdTimestamp,
            model,
            choices: [{ index: 0, delta, finish_reason }],
          });

          let endedTurn: FlujoChatMessage[] | undefined;
          let answerReachedOutputLimit = false;
          let latestUsage: ReturnType<typeof chatUsageOf>;
          const isCallersTool = (name: string) => isCallerToolOffered(name, conversationId)
            || Boolean(since && isAskersTool(name, since, initialState?.toolNameMap));
          const sendAssistant = (msg: FlujoChatMessage) => {
            if (fleet && msg?.role === 'tool') {
              const step = fleetAgentStep(msg, undefined, conversationId);
              if (step) send({ ...baseChunk({}, null), flujo_step: step });
              return;
            }
            if (msg && msg.role === 'assistant') {
              if (sentFinalMessages.has(msg.id)) return;
              sentFinalMessages.add(msg.id);
              latestUsage = chatUsageOf(msg) ?? latestUsage;
              answerReachedOutputLimit = answerReachedOutputLimit || msg.cutOff === 'length';
              // Content chunks carry ONLY the delta. The full conversation state
              // (the non-standard `conversation` field) is attached once, on the
              // final chunk in finish() — embedding it per chunk serialized the
              // entire growing conversation O(chunks) times per run.
              if (
                !streamedTextMessageIds.has(msg.id) &&
                typeof msg.content === 'string' &&
                msg.content.length > 0
              ) {
                const cut = cutStreamText(msg.content);
                if (cut.length > 0) {
                  if (tracksStreamedText) streamedText += cut;
                  send(baseChunk({ content: cut }, null));
                }
              }
              if (!streamStop?.reached && msg.media && msg.media.length > 0) {
                send(baseChunk({ media: msg.media }, null));
              }
              if (fleet) {
                const step = fleetAgentStep(msg, isCallersTool, conversationId);
                if (step) send({ ...baseChunk({}, null), flujo_step: step });
                return;
              }
              if (hidesOwnToolCalls || streamStop?.reached) return;
              const seenToolParts = streamedToolParts.get(msg.id);
              const missingToolCalls = requireFunctionToolCalls(msg.tool_calls).flatMap((toolCall, index) => {
                const seen = seenToolParts?.get(index);
                const missingFunction = {
                  ...(!seen?.name ? { name: toolCall.function.name } : {}),
                  ...(!seen?.arguments ? { arguments: toolCall.function.arguments } : {}),
                };
                if (seen?.id && seen.name && seen.arguments) return [];
                return [{
                  index,
                  ...(!seen?.id ? { id: toolCall.id, type: 'function' as const } : {}),
                  function: missingFunction,
                }];
              });
              if (missingToolCalls.length > 0) {
                send(baseChunk({ tool_calls: missingToolCalls }, null));
              }
            }
          };

          const finish = (status: 'completed' | 'error' | 'stop', pausedFor?: 'awaiting_tool_approval' | 'awaiting_caller_tools' | 'paused') => {
            if (closed) return;
            closed = true;
            try {
              options.onAnswerEnd?.(lastSeq + 1);
              const currentState = FlowExecutor.conversationStates.get(conversationId);
              if (recoveringReplay && currentState) {
                let start = snapshotReplayFrom;
                if (start === undefined || start < 0 || start > currentState.messages.length) {
                  start = 0;
                  for (let index = currentState.messages.length - 1; index >= 0; index--) {
                    const message = currentState.messages[index];
                    if (message.role === 'user' && !message.depth) { start = index + 1; break; }
                  }
                }
                for (let index = start; index < currentState.messages.length; index++) sendAssistant(currentState.messages[index]);
              }
              if (streamStop) {
                const tail = streamStop.rest();
                if (tail.length > 0) {
                  if (tracksStreamedText) streamedText += tail;
                  send(baseChunk({ content: tail }, null));
                }
              }
              const reachedOutputLimit = !streamStop?.reached && (answerReachedOutputLimit || Boolean(endedTurn?.some(
                message => message.role === 'assistant' && message.cutOff === 'length',
              )));
              const finishReason = pausedFor === 'awaiting_caller_tools' ? 'tool_calls'
                : status === 'error' ? 'error' : reachedOutputLimit ? 'length' : 'stop';
              // The model ended without an answer: say so, as the JSON reply does (#1419).
              if (!streamStop?.reached && status === 'completed' && latestTurnHasNoAnswer(endedTurn ?? currentState?.messages ?? [])) {
                if (tracksStreamedText) streamedText += NO_ANSWER_TEXT;
                send(baseChunk({ content: NO_ANSWER_TEXT, flujo_no_answer: true }, null));
              }
              if (status === 'completed') {
                const lastCall = latestCallOf(endedTurn ?? currentState?.messages ?? []);
                if (lastCall) latestUsage = chatUsageOf(lastCall);
                void externalTurn?.remember(streamedText, conversationId, currentState?.messages.at(-1)?.id);
              }
              if (fleet) {
                const ending = endedTurn ? undefined : currentState;
                const fleetStatus = pausedFor ?? fleetAgentStatus(status, ending);
                const lastError = fleetStatus === 'error' ? ending?.lastError : undefined;
                send({
                  ...baseChunk({ content: '' }, finishReason),
                  flujo_status: fleetStatus,
                  ...(lastError ? { error: { message: lastError.message, code: lastError.code, type: 'api_error' } } : {}),
                });
              } else {
                // Final unified chunk: empty content delta + the final conversation state.
                const failed = status === 'error' && currentState ? describeRunError(currentState) : undefined;
                send({
                  ...baseChunk({ content: '', conversation: currentState }, finishReason),
                  ...(latestUsage ? { usage: latestUsage } : {}),
                  ...(failed ? { error: runFailure(currentState, failed.errorMessage, failed.errorDetails, failed.statusCode) } : {}),
                });
              }
              // Standard OpenAI empty-delta terminator chunk.
              send(baseChunk({}, finishReason));
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              try {
                controller.close();
              } catch {
                /* already closed */
              }
            } finally {
              cleanup();
            }
          };

          const handOut = (calls: RunAwaitingCallerToolsEvent['calls']) => {
            send(baseChunk({ tool_calls: calls.map((call, index) => ({
              index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments },
            })) }, null));
            finish('stop', 'awaiting_caller_tools');
          };

          const askApproval = (calls: readonly HeldToolCall[]) => {
            const currentState = FlowExecutor.conversationStates.get(conversationId);
            if (fleet) {
              send({ ...baseChunk({}, null), flujo_approval: { calls: fleetApprovalCalls(calls,
                currentState?.toolNameMap) } });
            } else if (options.outsideCaller) {
              const note = waitingHandoff(conversationId, currentState).text;
              const text = cutStreamText(streamedText ? `\n\n${note}` : note);
              if (text.length > 0) {
                if (tracksStreamedText) streamedText += text;
                send(baseChunk({ content: text }, null));
              }
            }
            finish('stop', 'awaiting_tool_approval');
          };

          /** What the run did for the request so far. The run goes on to tell the rest, unless it is over or waits. */
          const sendTurnSoFar = (state: SharedState, ask: KeptAsk) => {
            const { messages, isOver } = turnOf(state.messages, ask)!;
            for (const message of messages) sendAssistant(message);
            if (isOver) {
              endedTurn = messages;
              finish(endsWithAnswer(messages) ? 'completed' : 'error');
              return;
            }
            const { openMessage } = state;
            const stands = standOf(state);
            if (stands === 'at-work') {
              if (openMessage && !sentFinalMessages.has(openMessage.id) && typeof openMessage.content === 'string') {
                if (!streamedTextMessageIds.has(openMessage.id)) send(baseChunk({ content: openMessage.content }, null));
                streamedTextMessageIds.add(openMessage.id);
              }
            } else if (stands === 'awaiting_caller_tools') handOut(callsWaitingForCaller(conversationId));
            else if (stands === 'awaiting_tool_approval') askApproval(asksWhetherItHappened(state) ? [] : approvalsOf(state));
            else if (stands === 'paused') finish('stop', 'paused');
            else finish(stands);
          };

          const dispatchEvent = (event: ExecutionEvent) => {
            if (closed) return;
            if (event.seq <= lastSeq) return; // de-dupe replay vs live
            lastSeq = event.seq;

            if (event.type === 'model:delta') {
              if (recoveringReplay) return;
              const delta: Record<string, unknown> = {};
              if (event.delta) {
                streamedTextMessageIds.add(event.messageId);
                const cut = cutStreamText(event.delta);
                if (cut.length > 0) {
                  if (tracksStreamedText) streamedText += cut;
                  delta.content = cut;
                }
              }
              if (event.mediaPart && !streamStop?.reached) {
                delta.media = [event.mediaPart];
              }
              if (event.toolCallDelta && !hidesOwnToolCalls && !streamStop?.reached) {
                const part = event.toolCallDelta;
                const calls = streamedToolParts.get(event.messageId) ?? new Map();
                const seen = calls.get(part.index) ?? { id: false, name: false, arguments: false };
                seen.id ||= Boolean(part.id);
                seen.name ||= Boolean(part.nameDelta);
                seen.arguments ||= Boolean(part.argumentsDelta);
                calls.set(part.index, seen);
                streamedToolParts.set(event.messageId, calls);
                delta.tool_calls = [{
                  index: part.index,
                  ...(part.id ? { id: part.id, type: 'function' } : {}),
                  function: {
                    ...(part.nameDelta ? { name: part.nameDelta } : {}),
                    ...(part.argumentsDelta ? { arguments: part.argumentsDelta } : {}),
                  },
                }];
              }
              if (Object.keys(delta).length > 0) send(baseChunk(delta, null));
            } else if (event.type === 'message') {
              sendAssistant(event.message);
            } else if (event.type === 'run:done') {
              if (event.seq + 1 >= executionEventBus.currentSeq(conversationId)) finish(event.status === 'error' ? 'error' : 'completed');
            } else if (event.type === 'run:awaiting_caller_tools') {
              // The run hands these calls to the app and waits; the app's results come with its next request.
              handOut(event.calls);
            } else if (event.type === 'run:awaiting_approval' || event.type === 'run:paused') {
              // A streaming run that pauses (tool approval / debug) produces no more
              // content on this request; close the stream cleanly instead of hanging
              // (the old poller would have spun until the client disconnected).
              if (event.type === 'run:paused') {
                finish('stop', 'paused');
                return;
              }
              const replayed = event.seq < replayedBefore;
              const pending = replayed ? stillAwaitingApproval(conversationId, event.pendingToolCalls) : event.pendingToolCalls;
              if (replayed && pending.length === 0) return;
              askApproval(pending);
            }
          };

          const handleEvent = (event: ExecutionEvent) => {
            try { dispatchEvent(event); } catch (error) { fail(error); }
          };

          // Initial chunk announcing the assistant role (OpenAI convention).
          send({ ...baseChunk({ role: 'assistant', content: '' }, null), conversation_id: conversationId,
            ...(fleet ? fleetAgentMark(fleet, conversationId) : {}) });
          if (since && initialState) sendTurnSoFar(initialState, since);
          if (closed) return;

          // Subscribe for live events, then replay anything already buffered (the run
          // is fired just before this, so the buffer is normally empty; replay covers
          // a run that completed unusually fast). seq de-dup keeps ordering correct.
          const subscription = executionEventBus.subscribe(conversationId, handleEvent);
          if (closed) subscription(); else unsubscribe = subscription;
          admission.releasePin();
          if (closed) return;
          const bufferedEvents = executionEventBus.getBufferedSince(conversationId, fromSeq);
          let replayFrom = fromSeq;
          for (const event of bufferedEvents) if (event.type === 'run:start') replayFrom = event.seq;
          for (const buffered of bufferedEvents) {
            if (buffered.seq >= replayFrom) handleEvent(buffered);
          }

          // If the conversation is already terminal (e.g. resumed and complete),
          // close immediately so the client isn't left waiting for an event that
          // will never come.
          if (!closed) {
            const existing = FlowExecutor.conversationStates.get(conversationId);
            if (existing && (existing.status === 'completed' || existing.status === 'error')
              && (requestFromSeq === undefined || executionEventBus.currentSeq(conversationId) > requestFromSeq)) {
              finish(existing.status === 'error' ? 'error' : 'completed');
            }
          }
        } catch (error) {
          fail(error);
        }
      },
      cancel() {
        const runGoesOn = !closed;
        cleanup();
        if (runGoesOn && !options.isKept) onAbandoned?.();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        ...conversationIdHeaders(conversationId),
      },
    });
  } catch (error) {
    cleanup();
    throw error;
  }
}
