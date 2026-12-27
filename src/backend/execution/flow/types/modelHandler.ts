import type { ApprovalLevel } from '@/shared/types/approval';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import OpenAI from 'openai';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import {
  ToolDefinition,
  ToolCallInfo,
  MCPNodeReference,
  CodexSessionMetadata,
  ToolReferenceContext,
  type FlowExecutionAuthority,
} from '../types';
import { FlujoChatMessage } from '@/shared/types/chat'; // Correct import path
import { EmitFn, NodeRef } from '@/shared/types/execution/events';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { PersonaAttribution } from '@/shared/types/enduringAgent';
import type { ModelInputSnapshot } from '../types';
import type { ResponsesSessionState } from '@/backend/services/model/adapters/responsesSessionState';

// Input for model call
export interface ModelCallInput {
  modelId: string;
  /** Process preparation's detached model, held to dispatch by a catalog fence. */
  modelCatalogAdmission?: import('@/backend/services/model/catalogAdmission').ModelCatalogAdmission;
  prompt: string;
  systemPromptPolicy?: 'stable' | 'per-turn';
  /** The guidance level of `prompt`, recorded on each model attempt (#1701). */
  guidanceLevel?: import('@/shared/types/model/guidanceChoice').GuidanceLevel;
  messages: FlujoChatMessage[]; // Use FlujoChatMessage
  /** Given when `messages` and `wireMessages` may be only a part of the chat: what stands for the rest, and where it is. */
  history?: import('../context/wireContext').StepHistory;
  /**
   * Optional scoped view to send to the provider instead of `messages`. Lets a
   * node (ProcessNode's latest-message / isolated inputMode) narrow what the
   * MODEL sees while `messages` remains the lossless history used to build the
   * returned/persisted transcript. Unset ⇒ the provider sees `messages`.
   */
  wireMessages?: FlujoChatMessage[];
  /** Ephemeral turn-only trailing wire notices (task list, finish-answer prompt)
   *  appended on the provider wire without disabling full-history session resume. */
  ephemeralWireMessages?: FlujoChatMessage[];
  tools?: OpenAI.ChatCompletionFunctionTool[];
  /**
   * Optional per-node override of the agentic-turn cap for self-orchestrating
   * adapters (Claude subscription). When set (> 0) it wins; otherwise callModel
   * resolves the bound model's `maxTurns`; with neither there is no limit.
   */
  maxTurns?: number;
  /**
   * Optional per-node override of the per-completion output-token cap. When set
   * (> 0) it wins; otherwise callModel resolves the bound model's `maxTokens`,
   * then lets the adapter apply its own default (no numeric system default).
   */
  maxTokens?: number;
  /** Public request ceiling, which no Process step or saved model setting may exceed. */
  maxTokensCeiling?: number;
  /** Optional override for this logical model turn only. */
  temperatureOverride?: number;
  /** Per-conversation generation overrides (Quick Chat composer controls). */
  modelOverrides?: ConversationModelOverrides;
  /** Existing Process-node summarizing-compaction overrides (#248). */
  compactionMode?: 'auto' | 'off';
  compactionKeepTokens?: number;
  /** Debug-only observer for the final generic provider wire. */
  onFinalWire?: (
    messages: OpenAI.ChatCompletionMessageParam[],
    modelInput?: ModelInputSnapshot,
  ) => void;
  /** Persist actual provider dispatches for ordinary, durable Chat conversations. */
  archiveModelTurns?: boolean;
  /** Structural fold/scope/handoff provenance paired with the final dispatch. */
  modelInputForArchive?: ModelInputSnapshot;
  nodeName: string; // Name of the process node for display purposes
  nodeId: string; // ID of the process node
  /** Runtime-only Process execution counter. Only owner-bound calls consume it. */
  takeModelStepOrdinal?: () => number;
  /**
   * Maps model-facing MCP tool names back to (server, tool). Forwarded to
   * adapters that run their own agentic tool loop (Claude subscription) so they
   * can dispatch tool calls to mcpService. Built from SharedState.toolNameMap.
   * `timeout` is the source MCP node's per-call timeout in seconds.
   */
  toolNameMap?: Record<string, { server: string; tool: string; timeout?: number; nodeId?: string; clientGeneration?: number; schemaHash?: string; annotations?: ToolAnnotations; requiresApproval?: boolean; uiResourceUri?: string; presetArgs?: Record<string, unknown>; context?: ToolReferenceContext }>;
  /** Conversation id — lets self-orchestrating adapters surface mid-run tool
   *  approval prompts on the conversation's event stream. */
  conversationId?: string;
  /** Metadata-only logical run id for provider/tool attribution. */
  runId?: string;
  codexSession?: CodexSessionMetadata;
  onCodexSessionChange?: (session: CodexSessionMetadata | undefined) => void;
  responsesSession?: ResponsesSessionState;
  onResponsesSessionChange?: (session: ResponsesSessionState | undefined) => void;
  /** When this run asks before a tool runs. */
  approvalLevel?: ApprovalLevel;
  /** Headless approval behavior for self-orchestrating adapters. */
  onApprovalRequired?: 'auto' | 'fail' | 'pause';
  /** A sub-flow's approval card shows in this conversation (the one the person views). */
  approvalConversationId?: string;
  /** #1448: the step's deferred-tool and code-mode catalog, for in-loop executors. */
  toolCatalog?: import('../toolLoading/toolLoadingExecutors').StepToolCatalog;
  /** #1448: records deferred tools the model loaded, for the next turn. */
  markToolsLoaded?: (names: readonly string[]) => void;
  /** Records MCP tools dynamically learned via `register_tools`, for the next turn. */
  registerLearnedTools?: (server: string, tools: readonly string[]) => void;
  /** #1226: the step's own tool result size limit and where moved results are kept. */
  toolResults?: import('@/shared/toolResultLimit').StepToolResults;
  /** Issue #239: bound MCP node references for native resource tools. Forwarded to
   *  localToolExecutors so self-orchestrating adapters can execute list_mcp_resources
   *  and native-URI read_resource in-loop. */
  mcpNodes?: MCPNodeReference[];
  /** Unattended run (issue #218/#258): forwarded to the synthetic `question`
   *  localToolExecutor so a self-orchestrating adapter degrades it to a
   *  tool-error instead of blocking for an answer that will never come. */
  unattended?: boolean;
  /** Abort signal for provider and adapter work. */
  signal?: AbortSignal;
  /** Runtime-only fencing authority. It is never copied into provider input. */
  executionAuthority?: FlowExecutionAuthority;
  /** Trusted in-process opt-in; never populated from HTTP JSON or a saved Flow. */
  nativeBrokerAuthority?: import('../handlers/nativeToolBroker').NativeBrokerAuthority;
  /** Trusted opt-in to publish the original native SDK session in-process. */
  nativeInvocationSessionHook?: import('../handlers/nativeInvocationSession').NativeInvocationSessionHook;
  nativeOriginalHost?: Awaited<ReturnType<typeof import('../handlers/nativeOriginalHost').createPersonaNativeOriginalHost>>;
    executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
  personaAttribution?: PersonaAttribution;
  /** Final authority checks immediately before external side effects. */
  beforeModelDispatch?: () => Promise<void>;
  /** Called with each fallback policy member as it is tried. */
  onModelRouted?: (modelId: string) => void;
  /** The caller prepares the step again for the stand-in instead of waiting for this AI. */
  leaveToStandIn?: boolean;
  beforeToolDispatch?: () => Promise<void>;
  record?: import('../types').RunRecord;
}

// Result of model call
export interface ModelCallResult {
  providerMetadata?: import('@/shared/types/openai').ModelProviderMetadata;
  contextUsage?: import('@/shared/types/model/contextUsage').ModelContextUsage | null;
  content?: string;
  /** Direct model media normalized by the selected adapter. */
  media?: ModelMediaPart[];
  messages: FlujoChatMessage[]; // Use FlujoChatMessage
  toolCalls?: ToolCallInfo[];
  fullResponse?: OpenAI.ChatCompletion;
  /** Stable id of the live-streamed assistant draft, when one was emitted. */
  liveMessageId?: string;
  /** Usage of discarded attempts that came before this reply (see FlujoChatMessage.discardedUsage). */
  discardedUsage?: FlujoChatMessage['discardedUsage'];
  /**
   * The effective agentic-turn cap resolved for this call (per-node override →
   * bound-model setting → system default). Surfaced so the request/response tool
   * loop in runFlow can enforce the cap and land gracefully at it (issue #253).
   */
  effectiveMaxTurns?: number;
  /**
   * For self-orchestrating adapters (Claude subscription): the ordered
   * assistant/tool messages produced during the internal agentic loop, in OpenAI
   * wire format. callModel materializes these into the conversation so the tool
   * calls + results are visible, instead of the single assistant message it
   * builds for request/response adapters.
   */
  transcript?: FlujoChatMessage[];
}

// Tool call processing input
export interface ToolCallProcessingInput {
  toolCalls: OpenAI.ChatCompletionMessageFunctionToolCall[];
  /** These calls answered "still running" before and are waited for to their end. */
  isHandedBack?: boolean;
  /** Hand-off calls refused for an empty required brief, by call id, with their error (#1701). */
  refusedHandoffs?: Readonly<Record<string, string>>;
  content?: string;
  /**
   * Maps model-facing MCP tool names back to (server, tool). Built from the
   * conversation's bound tools (SharedState.toolNameMap). When omitted, decoding
   * falls back to the legacy `_-_-_SERVER_-_-_TOOL` scheme. `timeout` is the
   * source MCP node's per-call timeout in seconds (-1 = none; unset = default).
   */
  toolNameMap?: Record<string, { server: string; tool: string; timeout?: number; nodeId?: string; clientGeneration?: number; schemaHash?: string; annotations?: ToolAnnotations; requiresApproval?: boolean; uiResourceUri?: string; presetArgs?: Record<string, unknown>; context?: ToolReferenceContext }>;
  /**
   * The tools the current step offered (SharedState.offeredToolNames). A call to
   * anything else is answered with a tool error and is not dispatched. When
   * omitted, every decodable name is accepted (direct, non-step callers).
   */
  offeredToolNames?: readonly string[];
  /**
   * Live-event emitter for the run. When present, each MCP call is bracketed by
   * tool:call / tool:result events and server progress notifications become
   * tool:progress events — which keeps the chat UI's stall detector fed during
   * long-running tools.
   */
  emit?: EmitFn;
  /**
   * Conversation that owns this run's run-scoped resources. When present (and
   * auto-capture is enabled), binary/large tool results are stored as
   * flujo://run/<conversationId>/… resources with lineage. Absent ⇒ no capture
   * (e.g. ephemeral subflow-child runs, or legacy call sites).
   */
  conversationId?: string;
  /**
   * Context window (tokens) of the model that will read these results. Sizes
   * the tool result size limit's 'auto' value and its safety ceiling (#1226);
   * unknown ⇒ a 128K-token window is assumed.
   */
  modelContextWindow?: number;
  /**
   * The step's own tool result size limit and the conversation whose run
   * resources keep moved results (#1226). A run that saves nothing has no
   * `conversationId` here but still a store (see stepToolResults.ts).
   */
  toolResults?: import('@/shared/toolResultLimit').StepToolResults;
  /** Metadata-only logical run id for tool attribution. */
  runId?: string;
  /** Process node driving these calls — recorded as resource lineage producer. */
  node?: NodeRef;
  /**
   * Cancellation probe, checked before EACH tool call in the batch: once it
   * returns true, no further tool is started (remaining calls get synthetic
   * "cancelled" results so the transcript stays well-formed). Wired by runFlow
   * to the run's cancellation guard so Stop takes effect between tool calls,
   * not only between loop iterations (issue #109).
   */
  shouldAbort?: () => boolean;
  /**
   * AbortSignal threaded into MCP tool calls. When provided, it is forwarded to
   * `MCPService.callTool` so that long-running Tasks-extension poll loops can be
   * cancelled mid-flight (via `tasks/cancel`) when the user presses Stop.
   * Optional: callers that only need between-call cancellation (via shouldAbort)
   * need not provide this.
   */
  signal?: AbortSignal;
  /** Issue #239: bound MCP node references for native resource tools (list_mcp_resources,
   *  native-URI read_resource). When present, synthetic resource tool calls are dispatched
   *  via executeMCPResourceTool / executeNativeReadResource. */
  mcpNodes?: MCPNodeReference[];
  /**
   * Unattended run (issue #218/#258). When true, the synthetic `question` tool
   * degrades to a clear tool-error instead of blocking the turn for a user
   * answer that will never come.
   */
  unattended?: boolean;
  executionAuthority?: FlowExecutionAuthority;
    executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
  personaAttribution?: PersonaAttribution;
  beforeToolDispatch?: () => Promise<void>;
  /** A call has ended: with its result while others of the round still run, or without one when it had answered "still running". */
  onToolEnd?: (toolCallId: string, result?: FlujoChatMessage) => Promise<void>;
  /** #1448: the step's deferred-tool and code-mode catalog (rebuilt when missing). */
  toolCatalog?: import('../toolLoading/toolLoadingExecutors').StepToolCatalog;
  /** #1448: records deferred tools the model loaded, for the next turn. */
  markToolsLoaded?: (names: readonly string[]) => void;
  /** Records MCP tools dynamically learned via `register_tools`, for the next turn. */
  registerLearnedTools?: (server: string, tools: readonly string[]) => void;
  /**
   * #1448: when this run asks, and its headless policy. Tools that a program or
   * `call_tool` runs ask the one approval gate live with these, since such a
   * call cannot pause the run.
   */
  approvalLevel?: ApprovalLevel;
  onApprovalRequired?: 'auto' | 'fail' | 'pause';
  approvalConversationId?: string;
}

// Tool call processing result
export interface ToolCallProcessingResult {
  toolCallMessages: FlujoChatMessage[]; // Use FlujoChatMessage
  processedToolCalls: ToolCallInfo[];
  /** The calls that answered "still running" and go on beside the talk. */
  stillRunning?: string[];
}

// Ensure the file is treated as a module
export {};
