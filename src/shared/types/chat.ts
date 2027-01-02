/**
 * Defines the structure for the metadata object sent with chat completion requests,
 * particularly when using Flujo features.
 */
export interface ChatCompletionMetadata {
  /**
   * Indicates if the request is part of a Flujo execution.
   * Expected value: "true"
   */
  flujo?: "true";

  /**
   * The ID of the conversation this request belongs to, allowing state resumption.
   */
  conversationId?: string;

  /**
   * Whether this run and the ones after it ask a person before a tool runs: "true"
   * asks before every tool, "false" never. Left out, the chat keeps its own level
   * (a new one never asks). A program on another computer cannot make a chat ask less.
   */
  requireApproval?: "true" | "false";
  /** With `requireApproval` "true": ask only when it matters. */
  approvalLevel?: "matters";

  /**
   * Indicates if the request should be executed in debug mode (step-by-step).
   * Expected value: "true"
   */
  flujodebug?: "true";

  /**
   * The ID of the process node to start execution from.
   * Used when editing messages to resume execution from a specific node.
   */
  processNodeId?: string;

  /**
   * MCP Apps `ui/update-model-context` state, serialized as JSON. The frontend
   * keeps one entry per live app identity and overwrites it on every update;
   * the backend validates and stores the map, then adds it only to future model
   * wire contexts (never as a visible chat message).
   */
  mcpAppContexts?: string;

  /** Explicitly approved MCP Skill references for this conversation turn. */
  mcpSkills?: string;

  /**
   * "true": a linked machine uses this `model-` id as a Fleet model (#1954). This machine runs it as its own agent,
   * with its own tools, in a conversation kept here. Only a call through a fleet link may ask for it; from anyone
   * else it is ignored.
   */
  fleetAgent?: "true";

  /** FLUJO UI extension: return large tool bodies as expansion-time references. */
  compactToolPayloads?: "true";

  /**
   * FLUJO stateful-chat extension: `messages` contains only the new turn and
   * must be appended to the conversation's authoritative server transcript.
   * This keeps normal sends O(new turn) instead of uploading all history.
   */
  appendMessages?: "true";

  /**
   * Local trusted-control-plane extension: route this request to a durable
   * Persona instead of invoking a Flow directly. External OpenAI-compatible
   * clients cannot use this field; the route applies the local-request guard
   * whenever it is present.
   */
  personaId?: string;

  /** Optional Persona-owned Behavior slot. Defaults to the runtime's slot for the Activity kind. */
  behaviorSlotKey?: string;

  /** Optional caller retry key for durable Persona mailbox idempotency. */
  idempotencyKey?: string;
}

import OpenAI from 'openai';
import type { TurnPart } from './chatPage';
import type { ChangedFileInTalk } from './earlierFiles';
import type { ModelMediaPart, ModelMediaType } from './model/media';
import type { FlujoFunctionToolCall } from './openai';

/** A file that did not go along with a message, by its name where it has one. */
export interface FileLeftOut {
  type: ModelMediaType;
  name?: string;
}

/** One app's latest `ui/update-model-context` payload. */
export interface McpAppModelContext {
  content?: unknown[];
  structuredContent?: Record<string, unknown>;
}

/** Context keyed by the host-owned app identity (`serverName::ui://…`). */
export type McpAppModelContextMap = Record<string, McpAppModelContext>;

/**
 * Browser-facing reference to a large tool payload kept in the run-resource
 * store. The conversation API returns a short inline preview plus this
 * display-only reference; the chat fetches the exact body only when its tool
 * panel is expanded.
 */
export interface LazyToolPayloadRef {
  uri: string;
  href: string;
  size: number;
  mimeType?: string;
}

export interface LazyToolCallPayloads {
  arguments?: LazyToolPayloadRef;
  result?: LazyToolPayloadRef;
}

type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends Array<infer Item>
    ? Array<DeepReadonly<Item>>
    : T extends ReadonlyArray<infer Item>
      ? ReadonlyArray<DeepReadonly<Item>>
      : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

/**
 * The one message a stream is still assembling. Finished messages use
 * FlujoChatMessage and cannot be changed in place.
 */
export type OpenFlujoChatMessage = OpenAI.ChatCompletionMessageParam & {
  providerMetadata?: import('./openai').ModelProviderMetadata;
  /** FLUJO executes function tools only; SDK custom tools are rejected at ingress. */
  tool_calls?: FlujoFunctionToolCall[];

  /** Unique identifier for the message */
  id: string;

  /** Read-only durable-log projection; caller-supplied values are discarded. */
  executionOrigin?: 'input' | 'internal';

  /** On the first message of an answer: who and what gave it. Only the server writes it; the AI is never given it. */
  answeredBy?: import('./chatPage').AnsweredBy;

  /** What its step is called today, where no record says what it was called then. Only for the page; it is never saved. */
  stepName?: string;

  /** The person who wrote this, where several people sign in. Only the server writes it; the AI is never given it. */
  writtenBy?: import('./accounts').Person;

  /** The skills chosen with this message, by their keys. Never sent to a model. */
  skills?: string[];

  /** This AI answered because the other one could not. Only the server writes it; the AI is never given it. */
  standIn?: { name: string; insteadOf: string };
  
  /** Timestamp in milliseconds since epoch when the message was created/added */
  timestamp: number;
  
  /** Flag to indicate if the message should be excluded from processing */
  disabled?: boolean;
  
  /** The ID of the process node that generated or handled this message */
  processNodeId?: string;

  /** Shown only: the files the steps of this message changed. */
  changedFiles?: ChangedFileInTalk[];

  /** Display-only: files that the earlier answer changed before the person asked for another answer. */
  answerAgainFiles?: ChangedFileInTalk[];

  /** Saved chats only: the chat still shows this message, but the AI is no longer given it. */
  outOfContext?: true;

  /** The place where earlier messages first became a summary for the AI. */
  contextSummary?: { boundaryId: string };

  /** Display-only destination metadata for MCP calls, keyed by tool-call id. */
  mcpToolCalls?: Record<string, {
    serverName: string;
    toolName: string;
    /** The name the app was listed by then, when that is another one than its key. */
    shownAs?: string;
    /** The linked machine a Fleet model ran this tool on (#1954): its tool server is not one of this FLUJO's. */
    machine?: string;
  }>;

  /** Display/transport metadata; stripped and hydrated before model execution. */
  toolPayloads?: Record<string, LazyToolCallPayloads>;

  /**
   * Subflow nesting depth for display. Absent/0 = a top-level message of this
   * conversation; >0 = a step of a nested subflow run, folded into the parent
   * conversation's log/projection. Depth>0 messages are display-only: they are
   * never part of the parent's model context and chat clients must exclude
   * them when sending history back.
   */
  depth?: number;

  /**
   * On a `role: 'tool'` message: the tool did not do its work. Taken from the tool's own error flag or from a call
   * that failed, was refused or never ran, never from the words of the answer. Display-only: stripped from provider
   * wire messages.
   */
  toolFailed?: true;

  /**
   * MCP Apps (SEP-1865, #97): a `role: 'tool'` result may carry a link to an
   * interactive `ui://` UI resource the originating server wants rendered for
   * this tool call. Present only when the server has MCP Apps opt-in enabled
   * (`enableMcpApps`); the chat renders it in an isolated sandbox and brokers
   * the standard MCP Apps host bridge. Display-only: never part of model context.
   */
  ui?: {
    /** The `ui://…` resource URI to read and render. */
    uri: string;
    /** Server that owns the resource, used to read it back for rendering. */
    serverName: string;
    /** Original server-side tool name that instantiated the View. */
    toolName?: string;
    /**
     * JSON arguments for the actual App-owning tool when the visible tool call
     * was a forwarding wrapper such as FLUJO's call_mcp_tool.
     */
    toolArgs?: string;
    /** Host-derived owner of the originating tool call, independent of later runs. */
    toolOwnerScope?: string;
    /**
     * Present when this invocation ended through MCP cancellation. The host
     * sends tool-input followed by tool-cancelled instead of tool-result.
     */
    cancelledReason?: string;
    /**
     * True when the underlying invocation completed with an MCP/tool error.
     * The View receives a `tool-result` with `isError: true` unless the
     * invocation was cancelled, in which case `tool-cancelled` takes priority.
     */
    isError?: boolean;
  };

  /**
   * Mid-run steering: this user message was injected into a run that was
   * ALREADY in flight (POST /v1/chat/conversations/:id/inject) rather than
   * starting a turn of its own. It is ordinary conversation content — persisted,
   * displayed and sent to the model like any user turn — but the flag makes it
   * survive a node's `inputMode` narrowing: the whole point of a correction is
   * that the node currently working sees it, even when that node is `isolated`
   * or `latest-message` scoped. See buildNodeContext.scopeMessagesForInput.
   */
  injected?: boolean;

  /**
   * FLUJO wrote this message to steer the running step (a repeat hint, the
   * unattended nudge, the turn-limit landing). It is also `injected`, so it
   * reaches isolated and latest-message steps, but it is not the person's
   * correction. Shown as a FLUJO note; stripped from provider wire messages.
   */
  flujoNotice?: import('./flujoNotice').FlujoNoticeKind;

  /** With the notice `missing_app`: the apps the agent goes on without. */
  missingApps?: import('./mcp/missingApp').MissingApp[];

  /**
   * What the person wrote, on a message sent with files: `content` then also holds what the AI gets of them. Pages and
   * outside programs get the person's words as `content` and the files as `media`.
   */
  written?: string;

  /** Latest model request's context. null explicitly means unavailable. */
  contextUsage?: import('./model/contextUsage').ModelContextUsage | null;

  /**
   * When this message arrived, as one line FLUJO wrote then (`[FLUJO] Sent Thu
   * 2026-12-11 14:03 (UTC-06:00)`). Sent after the content on every request, the
   * same bytes each time, so the prompt cache holds; never on tool results. See
   * backend/execution/flow/messageClock.ts.
   */
  clock?: string;

  /** The time zone of the person who wrote it. */
  timeZone?: string;

  /**
   * The chat's working folder when this message was sent, '' once it had lost one.
   * Sent as a line after the content, like `clock`.
   */
  workingFolder?: string;

  /** The line that says where the chat works for an AI on another machine than the chat. Sent like `clock`. */
  folderThere?: string;

  /**
   * The reply before this message stopped at its output limit. The model is told
   * so with this message, since a tool call that reply was writing never ran.
   */
  afterCutOff?: true;

  /**
   * This tool result refused a hand-off whose required brief was empty (#1701).
   * Hand-off calls are routing, not tool work, and are left out of what the model
   * sees; a refused one stays, so the model can read why and call again.
   */
  refusedHandoff?: true;

  /**
   * Display-only: this reply is complete as far as it goes, but stopped early
   * because it reached the model's output length limit. The chat shows a soft
   * notice instead of an error; never sent to a model.
   */
  cutOff?: 'length';

  /**
   * Display-only: the model handed off to Finish and, asked once more, still
   * wrote no answer (#1419). The chat shows a soft notice and the reply says
   * so in words; never sent to a model.
   */
  noAnswer?: true;

  /**
   * Display-only: this step's model makes pictures or videos and cannot use
   * tools, so the step ran without the tools it has (#1975). The chat shows a
   * soft notice; never sent to a model.
   */
  toolsLeftOut?: 'media-model';

  /**
   * Display-only: files of the question that the outside agent which wrote this answer does not take. The chat names
   * them; never sent to a model.
   */
  filesLeftOut?: FileLeftOut[];

  /**
   * Display-only: this answer came from a model of another machine of the fleet (#1954), which ran it with its own
   * tools. The chat names the machine, says why tools did not run there when they did not, and opens the
   * conversation on that machine. Never sent to a model.
   */
  fleetRun?: import('@/shared/fleetModels').FleetRunInfo;

  /**
   * Display-only: this tool result stayed on another machine of the fleet, or came here shortened (#1967). The chat
   * says so in the person's language; the content says it in English for the AI. Never sent to a model.
   */
  fleetText?: import('@/shared/fleetModels').FleetResultText;

  /**
   * Trusted provenance for an inter-agent delivery. Its user role is a provider
   * transport detail, not a human sender. Persist this metadata for transcript
   * display; strip it from provider wire messages while retaining the textual
   * sender header in content.
   */
  agentMessage?: {
    senderConversationId: string;
    senderName?: string;
    recipientConversationId: string;
    /**
     * `voice`: somebody who takes part in the meeting this chat belongs to spoke. `asked`: the person asked others for
     * their opinion about this chat. `opinion`: what one of them said.
     */
    kind: 'message' | 'completion' | 'voice' | 'asked' | 'opinion';
    /** The names of those who were `asked`. */
    asked?: string[];
    /** What the person sees when the AI needs more words than the talk does. */
    shown?: string;
    /** It went to every agent of the family. */
    toFamily?: boolean;
    /** It names the agent that gets it here. */
    mentioned?: boolean;
  };

  /**
   * Trusted provenance for an event an automation steered into this running
   * conversation (#1401). The user role is a transport detail: the content is
   * the automation's prompt plus the event as labelled, untrusted data. Shown
   * in the transcript; stripped from provider wire messages like agentMessage.
   */
  triggerEvent?: {
    executionId: string;
    executionName?: string;
    serverName: string;
    source: 'events' | 'claude-channel';
  };

  /**
   * FLUJO wrote this message to keep the agent working on the chat's goal
   * (#1225). The user role is a transport detail, not the person. Shown in the
   * transcript; stripped from provider wire messages like agentMessage.
   */
  goalTurn?: {
    goalId: string;
    round: number;
  };

  /** A line of the talk that says what the person changed in the setup of the chat. Never sent to a model. */
  setupChange?: import('./chatPage').SetupChange;

  /** What happened in the meeting this chat belongs to, when nobody said it. Never sent to a model. */
  meetingEvent?: import('./meeting').MeetingNews;
  /** The one participant of the meeting who is to answer this. */
  meetingTo?: { id: string; name: string };
  /** Only some of the meeting heard this, or nobody but the person. An AI that gets the talk later does not get it. */
  notForAll?: true;

  /** Token usage for the call/run that produced this message; may cover multiple model requests. */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    /**
     * Subset of `promptTokens` that was cheaply RE-READ from the provider's
     * prompt cache (Anthropic cache_read / OpenAI cached_tokens). Surfaced so
     * the UI can present a "fresh (+cached)" split instead of counting warmed
     * cache reads as fresh input on every turn (#87). Absent when unknown.
     */
    cacheReadTokens?: number;
    /** Subset of `promptTokens` written to the provider prompt cache. */
    cacheWriteTokens?: number;
    /** What the call cost, where the service tells it. */
    costUsd?: number;
  };

  /**
   * Display-only: the AI server answered this model call without saying how
   * many tokens it used, so the chat says "not reported" instead of counting 0.
   * Never sent to a model.
   */
  usageNotReported?: true;

  /**
   * Tokens spent on attempts of this model call whose reply was discarded and
   * retried (an empty reply). They count in the run's processed total, never in
   * the context meter, which shows the size of the call that was kept.
   */
  discardedUsage?: {
    attempts: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    costUsd?: number;
  };

  /**
   * Provider-neutral media attached to or generated with this message.
   * Generated payloads are normally persisted as run resources, leaving only
   * a lightweight URL/resourceUri here rather than base64 in conversation JSON.
   */
  media?: ModelMediaPart[];

  /**
   * Structured metadata about a parallel subflow result (issue #359).
   * Only present on the messages of a step whose helpers did several jobs.
   * Contains lane identity, index, status, and child conversation id.
   */
  subflowResult?: {
    subflowId: string;
    subflowName?: string;
    laneTitle?: string;
    laneIndex: number;
    laneCount: number;
    status: 'completed' | 'error';
    conversationId?: string;
    /** Stable handle the parent can reuse for a follow-up handoff. */
    sessionKey?: string;
  };
};

export type FlujoChatMessage = DeepReadonly<OpenFlujoChatMessage>;

/** One file of a saved chat's messages. */
export interface ConversationMessageSegment {
  file: string;
  count: number;
  firstId: string;
  lastId: string;
  firstAt: number;
  lastAt: number;
  bytes: number;
  /** Two bytes for each message id, in order: finds the file that holds a message without reading them all. */
  idMarks: string;
  /** One of the messages says how full the memory of the AI was. */
  tellsContextUsage?: true;
  /** One of the messages says on which machine it was made. */
  tellsMachine?: true;
  turn?: TurnPart;
}
