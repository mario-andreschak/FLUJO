import type { ApprovalLevel, AskedCall, ToolDecision } from '@/shared/types/approval';
import type { RequestedAnthropicThinking, RequestedResponseFormat, RequestedThinking } from '@/shared/requestSettings';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import { isConversationDurabilityError } from '@/backend/execution/flow/conversationPublicationError';
import OpenAI from 'openai';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { Model } from '@/shared/types/model';
import { supportsMcpModelRiskAssessment } from '@/shared/mcpModelRiskAssessment';
import { FlujoChatMessage } from '@/shared/types/chat';
import { RunResourceEntry } from '@/shared/types/runResources';
import type { FleetErrorText } from '@/shared/fleetModels';
import type { CodexSessionMetadata, ToolReferenceContext } from '@/backend/execution/flow/types';
import type { CallOnMachine } from '@/backend/execution/flow/pendingInputs';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { ResponsesSessionState } from './responsesSessionState';
import { rethrowFlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';

/**
 * Captured run resources for oversized PRIOR tool results/args, keyed by the
 * producing `tool_call_id` (issue #168). A single call id can have both an
 * oversized RESULT and oversized ARGS captured, so each slot carries them
 * separately.
 */
export interface ToolResourceMarker {
  /** Captured oversized tool RESULT for this tool_call_id. */
  result?: RunResourceEntry;
  /** Captured oversized tool-call ARGS for this tool_call_id. */
  args?: RunResourceEntry;
}

/**
 * Provider-neutral live update for one assistant message. Text and function
 * arguments are append-only deltas; `messageId` remains stable until the
 * adapter returns its final CompletionResult, allowing the UI to replace the
 * transient draft with the durable message instead of rendering a duplicate.
 */
export interface ModelStreamDelta {
  messageId: string;
  contentDelta?: string;
  /** A complete media item discovered during a native provider stream. */
  mediaPart?: ModelMediaPart;
  toolCallDelta?: {
    index: number;
    id?: string;
    nameDelta?: string;
    argumentsDelta?: string;
  };
}

/**
 * Live progress from an MCP tool executed inside a self-orchestrating adapter.
 * These adapters own their tool loop, so the normal ModelHandler tool-call
 * path cannot observe the MCP SDK's progress callback directly.
 */
export interface ModelToolProgress {
  toolCallId: string;
  name: string;
  progress: number;
  total?: number;
  message?: string;
}

export interface SdkRequestSnapshot {
  /** Stable adapter id used by the inspector (openai, anthropic, gemini, ...). */
  adapter: string;
  /** SDK/CLI method being invoked, e.g. chat.completions.create. */
  operation: string;
  /** Exact request object after provider-native translation, without credentials. */
  request: unknown;
  /**
   * Provider-neutral messages for this specific SDK dispatch. Self-orchestrating
   * adapters may issue multiple native turns inside one FLUJO model call (for
   * example after mid-run steering), so the caller's initial wire array is not
   * necessarily the wire view for every observed request.
   */
  wireMessages?: OpenAI.ChatCompletionMessageParam[];
}

/**
 * Everything an adapter needs to perform a single chat completion. The caller
 * (ModelHandler) is responsible for resolving/decrypting the API key and
 * stripping FLUJO-internal fields (timestamps) from the messages first.
 */
export interface SteeringDelivery {
  messages: FlujoChatMessage[];
  /** After recording the messages, flush their transcript and check the run fence. */
  beforeSend(): Promise<void>;
  /** The SDK accepted the input; complete its durable mailbox acknowledgement. */
  acknowledge(): Promise<void>;
  /** Return an unaccepted batch to the head of the inbox. Safe to call repeatedly. */
  requeue(): void;
}

export interface ModelSteering {
  take(): Promise<SteeringDelivery | undefined>;
  subscribe(listener: () => void): () => void;
}

/**
 * Who asks for a completion. `outside-app` is another program that reaches a
 * saved model through FLUJO: `/v1/chat/completions` with `model-<name>`,
 * `policy/<name>` or a `flow-<name>` it uses as its model (every model call
 * of that run and the runs it starts), or an MCP server asking for sampling.
 * `flujo` is FLUJO itself: flows, chats, Test model and FLUJO's own features.
 */
export type ModelCaller = 'flujo' | 'outside-app';

/** The model's own call that runs a tool: what the tool asks a person belongs to it. The signal aborts when the AI program lets go of the call. */
export interface LocalToolCall { toolCallId: string; signal?: AbortSignal }
export type LocalToolExecutors = Record<string, (args: Record<string, unknown>, call: LocalToolCall) => Promise<unknown>>;

export interface CompletionInput {
  /**
   * Omitted means the caller of the flow run this call belongs to, else FLUJO
   * itself (`modelCallerOf`). Outside apps never run on the computer's
   * Antigravity sign-in.
   */
  caller?: ModelCaller;
  /** Internal restrictive request policy: one non-streaming, tool-free text attempt.
   * Callers own the deadline controller and final response byte/schema limits. */
  readOnlyAssessment?: boolean;
  directCompletion?: boolean;
  temperatureOverride?: number;
  /** Per-conversation generation overrides (Quick Chat composer controls). */
  modelOverrides?: ConversationModelOverrides;
  /** The members of a fallback policy as the running step was admitted with them; read from the saved models when absent. */
  policyMembers?: readonly Model[];
  /** OpenRouter recovery after a reasoning-only length stop. Request visible
   * output within the same cap; never changes the model or saved settings. */
  disableReasoningForRecovery?: boolean;
  /** Anthropic recovery after a thinking-only length stop: a lower thinking level
   * for this request only, so the answer fits in the cap. Saved settings stay. */
  reasoningEffortForRecovery?: string;
  /** False when another model takes over from one that cannot be reached; otherwise it is tried until Stop. */
  keepTrying?: boolean;
  /** Re-check execution authority immediately before every policy member. */
  beforeModelDispatch?: () => Promise<void>;
  /** Metadata only, used to attribute native dispatches and usage correctly. */
  onRoutingModel?: (model: Model) => Promise<void>;
  /** The model record (used for name, baseUrl, provider, adapter, ...). */
  model: Model;
  /** The decrypted API key / OAuth token. Never log this. */
  apiKey: string;
  /** Observes each real provider request, including transport retries. The
   * callback is metadata-only and must never receive request payloads. */
  onProviderAttempt?: (observation: {
    attempt: number;
    durationMs: number;
    outcome: 'completed' | 'error' | 'cancelled';
    result?: unknown;
    error?: unknown;
  }) => void;
  /** Durable Chat model-turn capture at the final SDK request boundary. */
  onSdkRequest?: (snapshot: SdkRequestSnapshot) => Promise<string | undefined>;
  /** Completes the durable dispatch record created by onSdkRequest. */
  onSdkRequestResult?: (observation: {
    dispatchId: string;
    outcome: 'completed' | 'error' | 'cancelled';
  }) => Promise<void>;
  /** Strict native-only: first event actually observed from the original SDK
   * stream. It does not prove a host handle survives a process restart. */
  onNativeSdkLive?: () => Promise<void>;
  /** Strict native-only: original SDK stream has ended, before durable outcome acknowledgement. */
  onNativeSdkFinished?: () => void;
  /** Runtime-only, origin-owned policy port. A JSON value cannot satisfy its
   *  module-private capability check in either native adapter. */
  nativeToolPort?: NativeToolPort;
  nativeOriginalProcessHost?: import('@/backend/execution/flow/handlers/nativeOriginalHost').NativeOriginalProcessHost;
  /** Conversation messages in OpenAI wire format. */
  messages: OpenAI.ChatCompletionMessageParam[];
  /** Canonical durable wire messages before provider adaptation, refitting or media hydration. */
  sessionHistoryMessages?: OpenAI.ChatCompletionMessageParam[];
  /** Count of trailing entries in `messages` that are ephemeral turn-only wire
   *  notices (e.g. current task list) and must stay outside session-resume watermarks. */
  ephemeralTailCount?: number;
  /**
   * Optional identity of the conversation + process node this call belongs to.
   * Self-orchestrating adapters (Claude subscription and Codex) use the pair to
   * key a reusable agent session per `(conversationId, nodeId)`, so
   * turns of the same single-node Flow can resume one session instead of
   * re-sending the whole flattened history each turn. Request/response adapters
   * ignore these (matching the existing pattern for `maxTurns` /
   * `localToolExecutors`). Omitted means session reuse is disabled for the call.
   */
  conversationId?: string;
  /** Metadata-only logical run id for in-adapter tool attribution. */
  runId?: string;
  nodeId?: string;
  /**
   * Opt-in to native session reuse for self-orchestrating adapters (Claude
   * subscription and Codex). When true (and `conversationId`+`nodeId` are
   * present and a reusable session exists for this node), the adapter resumes
   * the persisted SDK session and sends only the per-turn delta instead of
   * re-flattening the whole history. When false/omitted the adapter always
   * re-flattens (the always-correct fallback). ModelHandler sets it for Claude
   * subscription, Codex and Antigravity, only on full-history nodes (a
   * wire-scoped view can't be reconciled against the session's watermark).
   * Request/response adapters ignore it.
   */
  sessionResume?: boolean;
  /** Only per-turn permits changed system text across a compatible Claude resume. */
  systemPromptPolicy?: 'stable' | 'per-turn';
  /** Provider lifecycle metadata, excluding prompts, credentials and raw errors. */
  onSessionEvent?: (event: { kind: string; state?: string; app?: string; there?: FleetErrorText; attempt?: number; retryDelayMs?: number; terminalReason?: string;
    runtimeVersion?: string; accounting?: { scope: 'completion'; costBasis: 'sdk-estimate'; estimatedCostUsd?: number;
      partial?: boolean; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } } }) => void;
  /** Persisted Codex thread metadata supplied by the conversation owner. */
  codexSession?: CodexSessionMetadata;
  /** Structured-output constraint for capable Codex/OpenAI-compatible routes. */
  outputSchema?: Record<string, unknown>;
  responseFormat?: RequestedResponseFormat;
  requestedThinking?: RequestedThinking;
  anthropicThinking?: RequestedAnthropicThinking;
  onIgnoredSettings?: (settings: readonly string[]) => void;
  /** Replace or invalidate the durable Codex metadata after an adapter turn. */
  onCodexSessionChange?: (session: CodexSessionMetadata | undefined) => void;
  /** Conversation-owned native output; canonical history remains authoritative. */
  responsesSession?: ResponsesSessionState;
  onResponsesSessionChange?: (session: ResponsesSessionState | undefined) => void;
  /** Optional tool definitions in OpenAI format. */
  tools?: OpenAI.ChatCompletionFunctionTool[];
  /** Sampling temperature. Omitted when an invalid persisted value is ignored. */
  temperature?: number;
  /**
   * Upper bound on tokens the provider may generate for this single completion.
   * Already resolved by the caller with precedence: explicit request
   * `max_tokens` > per-model `Model.maxTokens` > adapter default. `undefined`
   * means "no cap requested" — each request/response adapter then omits the
   * cap (OpenAI/Gemini) or applies its own documented default (Anthropic).
   * Self-orchestrating adapters (Claude subscription) ignore it, like `maxTurns`.
   */
  maxTokens?: number;
  /**
   * Maps model-facing MCP tool names back to (server, tool). Needed by adapters
   * that execute tools themselves (e.g. the Claude subscription adapter runs the
   * agentic loop in-process and must dispatch tool calls to `mcpService`).
   * `timeout` is the tool's per-call timeout in seconds (-1 = none; unset = the
   * 5-minute default).
   */
  toolNameMap?: Record<string, {
    server: string;
    tool: string;
    timeout?: number;
    nodeId?: string;
    clientGeneration?: number;
    schemaHash?: string;
    annotations?: ToolAnnotations;
    uiResourceUri?: string;
    presetArgs?: Record<string, unknown>;
    context?: ToolReferenceContext;
  }>;
  /**
   * Executors for caller-defined "virtual" tools (entries in `tools` that are
   * neither handoffs nor MCP tools), keyed by function name — e.g. the flow
   * generator's marketplace search/install tools. Request/response adapters
   * ignore this (the caller reads `tool_calls` and runs its own loop);
   * self-orchestrating adapters (Claude subscription, Codex, Antigravity)
   * execute these in-loop via the provided executor. An offered tool with no
   * executor, no `toolNameMap` entry and no handoff name belongs to whoever
   * offered it and runs through `clientToolRelay`; without a relay the adapter
   * throws before it starts. No offered tool is ever left out.
   */
  localToolExecutors?: LocalToolExecutors;
  /**
   * The way back to whoever offered a tool FLUJO cannot run itself (an outside
   * app on /v1/responses, /v1/messages or /v1/chat/completions, or the machine
   * that uses a Fleet model). Self-orchestrating adapters hand each call of such
   * a tool to it and wait for the result inside their own tool loop.
   */
  clientToolRelay?: ClientToolRelay;
  /**
   * Cooperative successful-stop predicate for adapters that own an internal
   * model/tool loop. Once true, no further tools may be dispatched and the
   * adapter exits at its next safe event boundary. Meeting silence uses this to
   * terminate one participant turn without reporting a user cancellation.
   */
  shouldEndAgenticTurn?: () => boolean;
  /**
   * Upper bound on agentic turns for adapters that orchestrate their own tool
   * loop (Claude subscription). Ignored by the request/response adapters, where
   * FLUJO drives the loop. Falls back to a sane default when unset.
   */
  maxTurns?: number;
  /** The level the run started with; what `requestToolApproval` goes by. */
  approvalLevel?: ApprovalLevel;
  /**
   * Optional human-in-the-loop gate for self-orchestrating adapters. When
   * provided, the adapter calls it before each tool runs and awaits what the
   * person decided. Built by the execution layer to bridge to
   * FLUJO's tool-approval UI; omitted means auto-approve.
   */
  requestToolApproval?: (call: {
    id: string;
    name: string;
    /** The name FLUJO offered the tool under: it says which app the tool belongs to. */
    offeredAs: string;
    args: Record<string, unknown>;
    /** SDK explanation for why this call requires a decision; never an authorization. */
    decisionReason?: string;
    /** What another machine asks: only a person answers it, whatever the level of this chat (#1954). */
    asks?: AskedCall;
    /** The call on that machine, so that it does not stand a second time in the list of what waits for the person. */
    standsFor?: CallOnMachine;
    /** Aborts when the AI program lets go of this call: the chat is then parked with what it asked. */
    programSignal?: AbortSignal;
  }) => Promise<ToolDecision>;
  /**
   * Cancellation signal for the in-flight provider call. Wired by ModelHandler
   * to the conversation's isCancelled flag (own or ancestor), so pressing Stop
   * interrupts the call mid-stream instead of waiting for the current model
   * turn to finish. Request/response adapters pass it to their SDK's per-request
   * abort option; the self-orchestrating adapter (Claude subscription) chains it
   * onto the AbortController that owns its whole agentic loop.
   */
  signal?: AbortSignal;
  /** Runtime-only lease/fence assertion before a tool side effect. The very next thing is the call with this id. */
  beforeToolDispatch?: (toolCallId?: string) => Promise<void>;
  executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
  /** Call-time authorization for Persona Core-injected MCP handles. */
  authorizePersonaCoreMcp?: (serverName: string, nodeId?: string) => Promise<void>;
  /** Runtime-only lease/generation assertion immediately after a long tool call. */
  afterToolDispatch?: () => Promise<void>;
  /** Hold the current execution fence across one durable resource mutation. */
  commitDurableMutation?: <T>(task: () => Promise<T>) => Promise<T>;
  /**
   * Optional live sink for self-orchestrating adapters (Claude subscription)
   * that run their own agentic loop inside a single createCompletion call. It is
   * called as each assistant/tool message is produced, so the execution layer
   * can surface it on the conversation's live event stream immediately — instead
   * of only after the whole (possibly very long) call returns. Without it a long
   * agentic run shows nothing in the UI until it finishes, the "no activity"
   * hint fires, and a timeout would discard every interim tool call/result.
   *
   * Each streamed message carries a stable `id`; the SAME message (same id) is
   * also present in the returned `transcript`, so the live copy and the final
   * persisted copy dedupe in the UI rather than duplicating.
   */
  onTranscriptMessage?: (message: FlujoChatMessage) => void;
  /**
   * Drain user interventions accepted while a self-orchestrating adapter is
   * still inside one long provider call. Request/response adapters return to
   * runFlow after every model turn and do not need this hook; Claude and Codex
   * poll it at their own safe turn boundaries.
   *
   * A consumed message must be added to the adapter transcript and passed to
   * `onTranscriptMessage` before it is sent to the provider. That makes the
   * accepted intervention durable and reconciles the optimistic UI bubble by id.
   */
  consumeSteeringMessages?: () => FlujoChatMessage[];
  /** Live delivery with explicit ownership; an unaccepted batch must be requeued. */
  steering?: ModelSteering;
  /**
   * Live token/tool-argument sink. Request/response adapters use it while
   * consuming their native SDK stream; self-orchestrating adapters use it for
   * partial assistant events. The callback is live-only and is never persisted.
   */
  onModelDelta?: (delta: ModelStreamDelta) => void;
  /**
   * Live MCP progress sink for self-orchestrating adapters. Request/response
   * adapters execute tools in ModelHandler and therefore do not use this hook.
   */
  onToolProgress?: (progress: ModelToolProgress) => void;
  /**
   * Captured run resources for oversized PRIOR tool results/args, keyed by the
   * producing `tool_call_id` (issue #168). Self-orchestrating adapters (Claude
   * subscription) use this to replace inline `…[truncated]` with a head excerpt
   * + `flujo://run/...` marker a model can dereference via the `read_resource`
   * tool. Request/response adapters ignore it. Omitted ⇒ plain truncation.
   */
  runResourceMarkers?: Map<string, ToolResourceMarker>;
  /**
   * The AI step's own tool result size limit and the conversation whose run
   * resources keep moved results (#1226). Adapters that call FLUJO's tools
   * themselves size each result with these; `store` falls back to
   * `conversationId`.
   */
  toolResults?: import('@/shared/toolResultLimit').StepToolResults;
  /**
   * Cache-routing hint for providers with a sharded automatic prompt cache
   * (OpenAI's `prompt_cache_key`). Requests carrying the same key AND the same
   * prefix are routed to the same machine, so a warm cache is actually found
   * instead of missed on a cold shard. Derived from a hash of the tool block
   * (see derivePromptCacheKey), so every request sharing that prefix shares the
   * key. Adapters that don't support the parameter ignore it — the OpenAI
   * adapter also drops it permanently for a provider that rejects it.
   */
  promptCacheKey?: string;
  /**
   * Request-level OpenAI prompt-cache policy. Present only after the execution
   * layer has added compatible explicit breakpoints to the message content.
   * The OpenAI adapter negotiates this option independently from
   * `prompt_cache_key` and retries without it if an endpoint rejects it.
   */
  promptCacheMode?: 'explicit';
}

/** One call of a tool FLUJO cannot run itself, on its way to whoever offered the tool. */
export interface ClientToolCall {
  /** The model-facing function name, exactly as offered in `tools`. */
  name: string;
  /** The model's arguments as a JSON string. */
  arguments: string;
  /** The adapter's own id for this call (Claude tool_use id, Codex item id, ACP tool call id), when it has one. */
  providerCallId?: string;
}

export interface ClientToolRelay {
  /**
   * Hands one call of a tool FLUJO cannot run itself to whoever offered it and waits for the result.
   * Rejects (AbortError) when the run is stopped or the wait is released; never invents a result.
   */
  call(call: ClientToolCall, signal: AbortSignal): Promise<import('@modelcontextprotocol/sdk/types.js').CallToolResult>;
  /** Optional: every caller-tool call of one model step, announced before the first one runs, so they leave together. */
  announce?(calls: readonly ClientToolCall[]): void;
  /** Optional: the model already has an answer for this announced call, so nobody needs to run it. */
  withdraw?(providerCallId: string): void;
}

/** Thrown before an adapter starts when an offered tool has no way to run. */
export function offeredToolWithoutWayToRun(name: string): Error {
  return new Error(`The tool "${name}" was offered without a way to run it.`);
}

export interface NativeToolPortResult {
  result: import('@modelcontextprotocol/sdk/types.js').CallToolResult;
  transcriptText: string;
  kind: 'mcp' | 'synthetic' | 'handoff';
  ui?: NonNullable<FlujoChatMessage['ui']>;
}

export interface NativeToolPort {
  readonly invocationId: string;
  readonly inventoryDigest: string;
  /** Confirm deferred handoff receipts only after the owned SDK process closes. */
  confirmHandoffTermination?(toolInvocationIds: readonly string[]): Promise<void>;
  readonly advertised: ReadonlyArray<{
    name: string;
    description: string;
    inputSchema?: Record<string, unknown>;
    annotations?: ToolAnnotations;
  }>;
  dispatch(input: {
    toolInvocationId: string;
    name: string;
    args: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<NativeToolPortResult>;
  cancel(): void;
}

/**
 * What an adapter returns. The OpenAI-shaped `completion` carries the final
 * answer + usage + any routing tool_calls (so downstream consumers work
 * unchanged). `transcript` is for self-orchestrating adapters (Claude
 * subscription) that run an internal agentic loop: it's the ordered
 * assistant/tool messages produced during that loop, so the caller can record
 * them in the conversation. Request/response adapters omit it.
 */
export interface CompletionResult {
  providerMetadata?: import('@/shared/types/openai').ModelProviderMetadata;
  /** True only after the original native SDK emitted its terminal turn/result. */
  nativeSdkTerminal?: boolean;
  routing?: import('@/shared/types/model/fallbackPolicy').ModelRouteReceipt;
  completion: OpenAI.Chat.Completions.ChatCompletion;
  /** null means the adapter cannot report current context; usage is not a substitute. */
  contextUsage?: import('@/shared/types/model/contextUsage').ModelContextUsage | null;
  /** Direct model media normalized from the provider-native response. */
  media?: ModelMediaPart[];
  /** Stable id used by `onModelDelta` for the final assistant response. */
  liveMessageId?: string;
  /**
   * Ordered assistant/tool messages produced by a self-orchestrating adapter's
   * internal agentic loop. Each carries a stable `id` (and timestamp) so it
   * matches the live-streamed copy emitted via `onTranscriptMessage`. The caller
   * preserves these ids when materializing the messages into the conversation.
   */
  transcript?: FlujoChatMessage[];
}

/**
 * A completion adapter turns FLUJO's OpenAI-shaped request into a call against a
 * specific provider/SDK and returns an OpenAI-shaped result, so every downstream
 * consumer (ModelHandler, token-usage parsing, tool-call handling) keeps working
 * unchanged regardless of the underlying provider or transport.
 */
export interface CompletionAdapter {
  createCompletion(input: CompletionInput): Promise<CompletionResult>;
  /**
   * Optional native streaming variant. ModelHandler selects it whenever a live
   * delta sink is available and falls back to createCompletion otherwise.
   */
  createStreamCompletion?(input: CompletionInput): Promise<CompletionResult>;
}

/** Reject authority-bearing inputs before any client, lookup, or remote request. */
export function assertReadOnlyAssessmentInput(input: CompletionInput): void {
  if (!input.readOnlyAssessment) return;
  if (!supportsMcpModelRiskAssessment(input.model) || !input.signal
    || !Number.isSafeInteger(input.maxTokens) || input.maxTokens! < 1 || input.maxTokens! > 4096
    || input.tools !== undefined || input.toolNameMap !== undefined || input.localToolExecutors !== undefined || input.clientToolRelay
    || input.nativeToolPort || input.nativeOriginalProcessHost || input.executionExtensionContext
    || input.beforeToolDispatch || input.afterToolDispatch || input.requestToolApproval || input.authorizePersonaCoreMcp
    || input.conversationId || input.nodeId || input.sessionResume || input.codexSession || input.steering
    || input.responsesSession || input.onResponsesSessionChange
    || input.consumeSteeringMessages || input.runResourceMarkers
    || input.messages.some(message => !['system', 'developer', 'user'].includes(message.role)
      || typeof message.content !== 'string')) {
    throw new Error('Read-only assessment requires a bounded, cancellable, tool-free text request.');
  }
  input.signal.throwIfAborted();
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    && Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === 'function';
}

/**
 * Wrap one concrete SDK/CLI invocation with durable request observation. Archive
 * failures remain best-effort except required conversation durability and
 * execution authority failures. None may acknowledge a missing
 * dispatch marker or allow an obsolete worker to start a provider request.
 */
export async function observeSdkRequest<T>(
  input: Pick<CompletionInput, 'onSdkRequest' | 'onSdkRequestResult' | 'signal'>,
  snapshot: SdkRequestSnapshot,
  task: () => Promise<T>,
): Promise<T> {
  let dispatchId: string | undefined;
  let finalized = false;
  try {
    dispatchId = await input.onSdkRequest?.(snapshot);
  } catch (error) {
    if (isConversationDurabilityError(error)) throw error;
    rethrowFlowExecutionAuthorityError(error);
    dispatchId = undefined;
  }
  const finalize = async (outcome: 'completed' | 'error' | 'cancelled'): Promise<void> => {
    if (!dispatchId || finalized) return;
    finalized = true;
    await input.onSdkRequestResult?.({ dispatchId, outcome }).catch(error => { if (isConversationDurabilityError(error)) throw error; rethrowFlowExecutionAuthorityError(error); });
  };
  const finalizeAfterFailure = async () => {
    try { await finalize(input.signal?.aborted ? 'cancelled' : 'error'); }
    catch (error) { if (!isConversationDurabilityError(error)) throw error; }
  };
  try {
    const result = await task();
    if (isAsyncIterable(result)) {
      const asyncIterable = result;
      async function* observedIterator(): AsyncGenerator<unknown> {
        try {
          for await (const item of asyncIterable) yield item;
        } catch (error) {
          await finalizeAfterFailure();
          throw error;
        } finally {
          await finalize(input.signal?.aborted ? 'cancelled' : 'completed');
        }
      }
      return new Proxy(result as object, {
        get(target, property) {
          if (property === Symbol.asyncIterator) return observedIterator;
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as T;
    }
    await finalize('completed');
    return result;
  } catch (error) {
    await finalizeAfterFailure();
    throw error;
  }
}
