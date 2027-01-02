import type { HeldToolCall } from '@/shared/types/approval';
import OpenAI from 'openai';
import type { FleetErrorText } from '@/shared/fleetModels';
import type { AgentCapability } from '@/shared/agentPermissions';
import { FlujoChatMessage } from '@/shared/types/chat';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import type { McpSkillSelection } from '@/shared/types/mcp';
import type { ModelDispatchOutcome, ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import type { RecordedVariableSource } from '@/utils/shared/edgeConditions';

/** Additive, durable recovery semantics. Existing SharedState.status values stay
 * unchanged so older snapshots and clients remain readable. */
export type RecoveryClassification =
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'interrupted'
  | 'retryable_failure'
  | 'permanent_failure'
  | 'capped';

export type RecoveryFailureCategory =
  | 'user_cancelled'
  | 'ancestor_cancelled'
  | 'transport_failure'
  | 'provider_failure'
  | 'rate_limit'
  | 'context_limit'
  | 'input_limit'
  | 'session_loss'
  | 'model_empty_response'
  | 'model_truncated_response'
  | 'tool_failure'
  | 'unclean_process_interruption'
  | 'interrupted_again_and_again'
  | 'unknown';

export interface RecoveryLaneIdentity {
  laneIndex: number;
  laneCount?: number;
  laneTitle?: string;
  conversationId?: string;
  /** Durable Subflow-node visit that owns this lane. Unlike parentRunId, this
   *  distinguishes two separate visits to the same node in one parent run. */
  invocationId?: string;
  /** Stable lane id inside invocationId. The child keeps this across retries so
   *  a later successful continuation can satisfy the original parent join. */
  laneId?: string;
  /** Parent Subflow node parked at the join. */
  parentNodeId?: string;
  /** The parent's own tool call that started this helper and waits for its result. */
  toolCallId?: string;
  /** Resolved user-facing key for a persisted keyed child session. */
  sessionKey?: string;
  /** Internal stable correlation identity for the reusable child session. */
  sessionIdentity?: string;
  /** 1-based ordinal of the visit currently executing in this child. */
  sessionVisit?: number;
}

export type RecoveryCheckpointPhase =
  | 'node:before'
  | 'node:after'
  | 'tool:before'
  | 'tool:after'
  | 'tool:unknown';

export interface RecoveryToolEffect {
  toolCallId: string;
  name: string;
  readOnly: boolean;
  idempotent: boolean;
  destructive?: boolean;
  startedAt?: number;
  /** The end of what it has said so far. */
  output?: string;
  /** The call answered "still running" and goes on beside the talk. */
  goesOn?: true;
  /** The outside program that asked for the run does this call; FLUJO only waits for its result. */
  byCaller?: true;
}

/** The FLUJO process that works on a run. */
export interface RunOwner {
  pid: number;
  processInstanceId: string;
  processBirthMarkerV2?: string;
}

export interface RecoveryCheckpointRef {
  id: string;
  phase: RecoveryCheckpointPhase;
  nodeId?: string;
  turnEntryNodeId?: string;
  attempt: number;
  safe: boolean;
  effectStatus: 'none' | 'pending' | 'completed' | 'unknown';
  parentRunId?: string;
  lane?: RecoveryLaneIdentity;
  tools?: RecoveryToolEffect[];
  /** After a step: what it does next. */
  action?: string;
  /** Only in an event: what a step holds besides its messages, so that the log alone is enough to go on from here. */
  remembers?: StepMemory;
  createdAt: number;
}

export interface StepMemory {
  variables?: Record<string, string>;
  variableSources?: Record<string, RecordedVariableSource>;
  staticHold?: StaticHold;
  /** What the step before handed to this one. */
  handoffInput?: HandoffInput;
  pendingSubflowReturn?: SubflowReturn;
}

/** Transient, single-shot caller-supplied prompt captured at a handoff
 *  transition (issue #96) when the model passes a `prompt` argument to a
 *  handoff tool targeting an isolated subflow with `allowCallerPrompt`.
 *  Consumed and cleared by the NEXT node's prep (SubflowNode.prep), matched
 *  by `targetNodeId` so a stale value can never apply to the wrong node.
 *  Never persisted meaningfully across nodes. */
export interface HandoffInput {
  targetNodeId: string;
  prompt: string;
  /** Process → Signal (#307): caller-supplied event payload. The
   *  `fromHandoffTool` marker lets SignalNode defensively reject malformed
   *  legacy/parameterless calls without affecting direct traversal. */
  signalBody?: string;
  fromHandoffTool?: boolean;
  /** One entry per handoff tool call the routing model made to this target
   *  in the same assistant turn. Each task becomes one queued execution of
   *  the node's `subflowId`; concurrencyLimit controls only active workers.
   *  Single-shot and node-id-scoped like `prompt`. */
  tasks?: string[];
  /** Per-task session handles aligned by index with `tasks`. `null` means
   *  that call did not provide a handle. Used only by keyed Subflows. */
  sessionKeys?: Array<string | null>;
}

export interface SubflowReturn {
  subflowNodeId: string;
  callerNodeId: string;
}

/** The entry at which a step without an AI goes on. */
export interface StaticHold {
  nodeId: string;
  entryIndex: number;
  toolCallId: string;
  argumentsJson: string;
  /** `ended`: the conversation holds the result of the call, and the step goes on with it. */
  decision?: 'approved' | 'rejected' | 'happened' | 'ended';
  began?: boolean;
}

export interface RecoveryFailureDetails {
  category: RecoveryFailureCategory;
  message: string;
  code?: string;
  status?: number;
  retryable: boolean;
  /** The EMERGENCY automation that ended the work. */
  automation?: AloneAutomation;
  /** Why the AI of another machine does not answer. */
  fleet?: FleetErrorText;
}

/** Version 1 recovery record persisted additively on SharedState. */
export interface RecoveryRecord {
  version: 1;
  runId: string;
  attemptId: string;
  attempt: number;
  classification: RecoveryClassification;
  failure?: RecoveryFailureDetails;
  retryAfterAt?: number;
  parentRunId?: string;
  lane?: RecoveryLaneIdentity;
  currentCheckpoint?: RecoveryCheckpointRef;
  lastSafeCheckpoint?: RecoveryCheckpointRef;
  ownerId?: string;
  /** Tells another FLUJO whether the process behind `ownerId` still runs. Never in an event. */
  owner?: RunOwner;
  ownerHeartbeatAt?: number;
  /** Calls that are not safe to repeat and began without an end written down. */
  startedTools?: RecoveryToolEffect[];
  /** The run was cut off while all it waited for came from the outside program that asked. Its next request starts a run. */
  waitsForProgram?: true;
  /**
   * When FLUJO ended while this run worked, for as long as the run gets no further than the message `after`.
   * `isHeld`: it was taken over and has not begun to work again.
   */
  cutOffs?: { at: number[]; after?: string; isHeld?: true };
  startedAt: number;
  updatedAt: number;
  terminalAt?: number;
  cancellationRequestedAt?: number;
  manualActionRequired?: boolean;
  sideEffectWarning?: string;
}

/**
 * Execution events emitted by the flow engine during a run.
 *
 * These are a *live projection* of what the executor is doing. The persisted
 * SharedState remains the source of truth for resume/reconnect; events carry
 * an authoritative, durable, monotonic `seq` per conversation (allocated by the
 * conversation log, issue #261) so consumers can order, dedupe, and resume from
 * a known position across runs and restarts (see conversationLog.allocateSeq).
 */
export type ExecutionEventType =
  | 'run:held'
  | 'run:begins'
  | 'run:start'
  | 'run:paused'
  | 'run:awaiting_approval'
  | 'run:awaiting_caller_tools'
  | 'run:awaiting_elicitation'
  | 'run:elicitation_cancelled'
  | 'run:elicitation_resolved'
  | 'run:awaiting_question'
  | 'run:question_resolved'
  | 'run:done'
  | 'recovery:checkpoint'
  | 'recovery:transition'
  | 'recovery:retry'
  | 'node:enter'
  | 'node:exit'
  | 'node:snapshot'
  | 'node:changed-files'
  | 'files:changed'
  | 'files:back'
  | 'model:start'
  | 'model:dispatch'
  | 'model:dispatch-result'
  | 'model:status'
  | 'model:delta'
  | 'model:end'
  | 'tool:call'
  | 'tool:progress'
  | 'tool:output'
  | 'tool:result'
  | 'handoff'
  | 'usage'
  | 'message'
  | 'message:removed'
  | 'subflow:start'
  | 'subflow:done'
  | 'resource:read'
  | 'resource:write'
  | 'todo:update'
  | 'workflow:update'
  | 'goal:update'
  | 'team:update'
  | 'opinion:update'
  | 'meeting:update'
  | 'breakpoint:hit'
  | 'error';

export interface NodeRef {
  nodeId: string;
  nodeName?: string;
  nodeType?: string;
}

export interface ExecutionEventBase {
  conversationId: string;
  seq: number;       // authoritative durable monotonic per conversation; the
                     // log allocates it (issue #261), the bus stamps it at emit
  timestamp: number; // ms since epoch, assigned by the bus
  type: ExecutionEventType;
  /** One of the log events that replace a transcript together: they count only when the last one, `left` 0, is there. */
  rewrite?: { id: string; left: number };
  /**
   * Subflow nesting depth of the run that produced this event. Absent/0 for the
   * top-level conversation; a subflow child's events are forwarded onto the
   * PARENT's channel with depth = parent depth + 1 (each SubflowNode wrapper
   * adds one), so the live stream and the persisted conversation log can nest
   * child steps inside the parent conversation.
   */
  depth?: number;
  /**
   * Fan-out lane identity (issue #102). When a SubflowNode runs several child
   * flows CONCURRENTLY, each lane's forwarded events carry its 0-based
   * `laneIndex` and the total `laneCount`, so live-view / log consumers can keep
   * the interleaved lanes separable. Absent for single-child subflows and
   * top-level runs (so existing single-lane behavior is unchanged).
   */
  laneIndex?: number;
  laneCount?: number;
  /**
   * The queue the lane belongs to (#1749): one Subflow-node visit, or one
   * background child. Two background children are each lane 0 of 1, so only
   * this tells their events apart. Set together with `laneIndex`.
   */
  laneRun?: string;
}

/** An automation that works alone and holds everything else back. */
export interface AloneAutomation {
  id: string;
  name: string;
}
/**
 * This chat cannot go on yet. `place`: too much works at the same time; `memory`: this computer has too little free
 * memory; `busy`: its agent with memory works elsewhere right now; else an automation that runs alone holds it back.
 * `over`: it does not wait any more.
 */
export interface RunHeldEvent extends ExecutionEventBase {
  type: 'run:held';
  waitsFor?: 'place' | 'memory' | 'busy';
  automation?: AloneAutomation;
  agent?: string;
  over?: true;
}
/**
 * The work that ended begins again. A `run:start` follows, or a `run:done` when nothing came of it.
 */
export interface RunBeginsEvent extends ExecutionEventBase {
  type: 'run:begins';
  /** The answer of the person that lets it go on. */
  id: string;
}
export interface RunStartEvent extends ExecutionEventBase {
  type: 'run:start';
  flowId: string;
  answeredBy?: import('../chatPage').AnsweredBy;
}
export interface RunPausedEvent extends ExecutionEventBase {
  type: 'run:paused';
  reason: 'debug' | 'breakpoint';
  node?: NodeRef;
  /** Stable runtime boundary at which execution was parked. */
  phase?:
    | 'before-node'
    | 'after-node'
    | 'before-model'
    | 'after-model'
    | 'before-tool'
    | 'after-tool'
    | 'before-handoff'
    | 'after-handoff';
  /** Model-facing tool name when a tool breakpoint caused the pause. */
  toolName?: string;
  held?: import('../chatPage').HeldWork;
}
export interface RunAwaitingApprovalEvent extends ExecutionEventBase {
  type: 'run:awaiting_approval';
  pendingToolCalls: HeldToolCall[];
}
/** The run waits for the results of tools of the app that started it (#1975): these calls went to that app. */
export interface RunAwaitingCallerToolsEvent extends ExecutionEventBase {
  type: 'run:awaiting_caller_tools';
  /** FLUJO's call ids, the app's own tool names, and the arguments as JSON. */
  calls: Array<{ id: string; name: string; arguments: string }>;
}
export interface RunElicitationCancelledEvent extends ExecutionEventBase {
  type: 'run:elicitation_cancelled';
  elicitationId: string;
}
export interface RunElicitationResolvedEvent extends ExecutionEventBase {
  type: 'run:elicitation_resolved';
  elicitationId: string;
  action: 'accept' | 'decline' | 'cancel';
}
export interface RunAwaitingElicitationEvent extends ExecutionEventBase {
  type: 'run:awaiting_elicitation';
  /** Stable ID for correlating the SSE event to the /respond route call. */
  elicitationId: string;
  /** Human-readable prompt from the server. */
  message: string;
  /** Configured name of the MCP server that asks. */
  serverName?: string;
  /** `form` (the default) collects fields; `url` asks the person to open a link. */
  mode?: 'form' | 'url';
  /** JSON Schema object subset describing the fields to collect (form mode). */
  requestedSchema?: Record<string, unknown>;
  /** The checked link to open (URL mode). */
  url?: string;
}
/** One prompt of a model-initiated `question` tool call (issue #258). */
export interface QuestionPrompt {
  /** The question text shown to the user. */
  prompt: string;
  /** The offered options (already including any auto-appended free-text option). */
  options: string[];
  /** Whether more than one option may be selected. */
  multiple?: boolean;
  /** Whether a free-text "Type your own answer" option is offered. */
  custom?: boolean;
  /** FLUJO asks whether the agent may do this on the computer; the options are `PERMISSION_ANSWERS`. */
  permission?: AgentCapability;
  /**
   * FLUJO itself asks whether the agent may use this skill. The chat words the
   * question in the person's language; `options` stay "yes", then "no".
   */
  skill?: {
    name: string;
    description: string;
    /** The exact version the person decides on, so a yes also counts when the run ended meanwhile. */
    version?: McpSkillSelection;
  };
}
/**
 * A model asked the user a structured multiple-choice question mid-run via the
 * synthetic `question` tool and the turn is BLOCKED awaiting the answer
 * (issue #258). The frontend renders a QuestionCard and answers/declines via
 * the `/respond` route; the headless approvals API can answer too.
 */
export interface RunAwaitingQuestionEvent extends ExecutionEventBase {
  type: 'run:awaiting_question';
  node?: NodeRef;
  /** Stable ID for correlating the SSE event to the /respond route call. */
  questionId: string;
  /** The questions to ask, in order. */
  questions: QuestionPrompt[];
}
export interface RunQuestionResolvedEvent extends ExecutionEventBase {
  type: 'run:question_resolved';
  questionId: string;
  action: 'answer' | 'decline' | 'cancel';
}
/** What a chat waits for a person with, saved with the chat or asked by a run that saves none. */
export interface PendingInputSnapshot {
  /** Next sequence observed with the synchronous mailbox snapshot. */
  nextSeq: number;
  questions: Array<{ questionId: string; questions: QuestionPrompt[]; createdAt: number; node?: NodeRef }>;
  elicitations: PendingElicitationPrompt[];
  /**
   * Tool calls a running agent or sub-flow is waiting on a decision for (#1284).
   * Present only while some wait, so the approval card comes back after a reload.
   */
  toolCalls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}
/** A waiting MCP elicitation as a conversation snapshot shows it: a form or a link. */
export type PendingElicitationPrompt = {
  elicitationId: string;
  message: string;
  createdAt: number;
  serverName?: string;
  node?: NodeRef;
} & ({ mode: 'form'; requestedSchema: Record<string, unknown> } | { mode: 'url'; url: string });
export interface RunDoneEvent extends ExecutionEventBase {
  type: 'run:done';
  // 'capped' (issue #253): the run landed gracefully at a Process node's
  // agentic-turn budget with a forced text-only summary — a success-like
  // terminal state, distinct from 'error', so the UI can show it differently.
  status: 'completed' | 'error' | 'capped';
  /** Issue #383: normalized terminal error, set when status === 'error' so a
   *  client that missed the mid-stream `error` event still learns why. */
  error?: NormalizedChatError;
}
export interface RecoveryCheckpointEvent extends ExecutionEventBase {
  type: 'recovery:checkpoint';
  checkpoint: RecoveryCheckpointRef;
}
export interface RecoveryTransitionEvent extends ExecutionEventBase {
  type: 'recovery:transition';
  recovery: RecoveryRecord;
}
/**
 * The provider is temporarily unavailable and the run is waiting before it
 * retries the same call (issue #400). It is not a terminal event: the run stays
 * alive and cancellable, and a later `run:done`/`error` (or simply further
 * progress) supersedes it.
 *
 * Only sanitized timing/classification metadata is carried — never provider
 * bodies, headers beyond the parsed delay, credentials, or prompt content.
 */
export interface RecoveryRetryEvent extends ExecutionEventBase {
  type: 'recovery:retry';
  /** 1-based number of the attempt that will run once the wait elapses. */
  attempt: number;
  /** When the uninterrupted provider wait began, in server epoch milliseconds. */
  waitingSince: number;
  /** Absolute time of the next try, in server epoch milliseconds. */
  retryAt: number;
  failure: RecoveryFailureDetails;
  /** Node that owns the waiting model call, when known. */
  node?: NodeRef;
}
export interface NodeEnterEvent extends ExecutionEventBase {
  type: 'node:enter';
  node: NodeRef;
}
export interface NodeExitEvent extends ExecutionEventBase {
  type: 'node:exit';
  node: NodeRef;
  action: string;
}
/** One changed path in a filesystem snapshot diff (issue #250). */
export interface SnapshotChangedFile {
  /** Repo-relative POSIX path. */
  path: string;
  /** git name-status code: A/M/D/R… */
  status: string;
}
/**
 * A filesystem snapshot of a confinement root was taken before/after a Process
 * node that had a snapshot-capable host-path server armed (issue #250).
 * `snapshotId` is the shadow-repo commit SHA; `root` is the captured root.
 */
export interface NodeSnapshotEvent extends ExecutionEventBase {
  type: 'node:snapshot';
  node?: NodeRef;
  phase: 'before' | 'after';
  root: string;
  snapshotId: string;
}
/**
 * The set of files a Process node changed within a confinement root, computed
 * from the diff between its before/after snapshots (issue #250). Powers the
 * per-node changed-file view and the "Revert to here" action.
 */
export interface NodeChangedFilesEvent extends ExecutionEventBase {
  type: 'node:changed-files';
  node?: NodeRef;
  root: string;
  startSnapshot: string;
  endSnapshot: string;
  changedFiles: SnapshotChangedFile[];
  /** Persisted unified patch for this root, when storage caps allowed it. */
  patchResourceUri?: string;
}
/** A call of a tool changed files. Its first ones are named here; how they were is kept (docs/architecture/earlier-files.md). */
export interface FilesChangedEvent extends ExecutionEventBase {
  type: 'files:changed';
  toolCallId?: string;
  files: ChangedFileInTalk[];
}
/**
 * The person brought files back to how they were before `calls`. Taking that back in turn names `by` in its `calls`.
 * `left`: asked for as well, but they stay as they are, and another try would change nothing about it.
 */
export interface FilesBackEvent extends ExecutionEventBase {
  type: 'files:back';
  files: string[];
  calls: number[];
  by: number;
  left?: { files: string[]; calls: number[] };
}
export interface ModelStartEvent extends ExecutionEventBase {
  type: 'model:start';
  node?: NodeRef;
  /** The name of the AI that is asked. */
  model?: string;
  /** The name of the AI that should answer and cannot now. */
  insteadOf?: string;
}
export interface ModelDispatchEvent extends ExecutionEventBase {
  type: 'model:dispatch';
  turn: ModelTurnIndexEntry;
}
export interface ModelDispatchResultEvent extends ExecutionEventBase {
  type: 'model:dispatch-result';
  dispatchId: string;
  outcome: Exclude<ModelDispatchOutcome, 'running'>;
}
export interface ModelStatusEvent extends ExecutionEventBase {
  type: 'model:status';
  node?: NodeRef;
  kind: string;
  state?: string;
  attempt?: number;
  retryDelayMs?: number;
  terminalReason?: string;
  /** The app or the linked machine a step waits for, as people see its name. */
  app?: string;
  /** Why that machine does not answer. */
  there?: FleetErrorText;
  /** The tool call that waits, when it is not the AI of the chat. */
  toolCallId?: string;
  runtimeVersion?: string;
  accounting?: { scope: 'completion'; costBasis: 'sdk-estimate'; estimatedCostUsd?: number; partial?: boolean;
    usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
}
export interface ModelDeltaEvent extends ExecutionEventBase {
  type: 'model:delta';
  node?: NodeRef;
  /** Stable assistant-message id shared with the final durable message. */
  messageId: string;
  /** Append-only assistant text delta. */
  delta?: string;
  /** Complete provider-neutral media item produced during the stream. */
  mediaPart?: import('@/shared/types/model/media').ModelMediaPart;
  /** Append-only function-call metadata/argument delta. */
  toolCallDelta?: {
    index: number;
    id?: string;
    nameDelta?: string;
    argumentsDelta?: string;
  };
}
export interface ModelEndEvent extends ExecutionEventBase {
  type: 'model:end';
  node?: NodeRef;
  content?: string;
  /** Draft to finalize or discard after an interrupted/failed stream. */
  messageId?: string;
  discard?: boolean;
}
/** The tool as its app calls it, and the app. `name` is what the AI calls it. */
export interface ToolOfApp {
  tool?: string;
  app?: string;
  /** The name the list of apps shows for the app, when that is another one than its key. */
  appShownAs?: string;
}
export interface ToolCallEvent extends ExecutionEventBase, ToolOfApp {
  type: 'tool:call';
  node?: NodeRef;
  toolCallId: string;
  name: string;
  args?: string;
}
/**
 * A server-side progress notification for a running MCP tool call (MCP
 * `notifications/progress`, forwarded by the SDK). Live-only, like model:delta:
 * it keeps the UI's stall detector fed during long tool calls and is never
 * persisted to the conversation log.
 */
export interface ToolProgressEvent extends ExecutionEventBase {
  type: 'tool:progress';
  node?: NodeRef;
  toolCallId: string;
  name: string;
  progress: number;
  total?: number;
  message?: string;
}
/** The end of what a call under way has said so far. Only in the log: a person is shown it when FLUJO was closed before the call ended. */
export interface ToolOutputEvent extends ExecutionEventBase {
  type: 'tool:output';
  toolCallId: string;
  output: string;
}
export interface ToolResultEvent extends ExecutionEventBase, ToolOfApp {
  type: 'tool:result';
  node?: NodeRef;
  toolCallId: string;
  name: string;
  result?: string;
  /** Exact UTF-8 MCP tool-message content after rewriting; transport/protocol failures omit this binding. `result` can be a preview. */
  resultContentBinding?: { serialization: 'utf8-string-v1'; sha256: string; bytes: number };
  isError?: boolean;
}
export interface HandoffEvent extends ExecutionEventBase {
  type: 'handoff';
  from?: NodeRef;
  toNodeId: string;
  edgeId?: string;
}
export interface UsageEvent extends ExecutionEventBase {
  type: 'usage';
  node?: NodeRef;
  model?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd?: number;
  /** Subset of promptTokens re-read cheaply from the provider prompt cache (#87). */
  cacheReadTokens?: number;
  /** Subset of promptTokens written to the provider prompt cache. */
  cacheWriteTokens?: number;
  /** The AI server did not say how many tokens this call used; the counts are 0 placeholders. */
  notReported?: true;
}
/** A new message was appended to the conversation (assistant, tool result, etc.). */
export interface MessageEvent extends ExecutionEventBase {
  type: 'message';
  node?: NodeRef;
  message: FlujoChatMessage;
  /** External admission (including API/agent inbox) vs runtime generation;
   * never a claim of human identity or copied from message input. */
  messageOrigin?: 'input' | 'internal';
}
/**
 * A message was removed from the conversation (the chat client sends the full,
 * possibly pruned, history each turn — see runFlow's turn-start reconcile).
 * Log-only: written straight to the conversation log (with a freshly allocated
 * authoritative seq, issue #261), never emitted on the live bus.
 */
export interface MessageRemovedEvent extends ExecutionEventBase {
  type: 'message:removed';
  messageId: string;
  /** The person took it out of the chat (went back, edited): it is no longer shown either. */
  fromChat?: true;
}
/** A SubflowNode started its child run (child events follow with depth+1). */
export interface SubflowStartEvent extends ExecutionEventBase {
  type: 'subflow:start';
  node?: NodeRef;
  subflowId: string;
  subflowName?: string;
  /** The lane's brief / map item title (falls back to the subflow name for
   *  static fan-out lanes) — labels the lane's live-view row (issue #157).
   *  Carried on subflow:done too so a late-joining client that missed start
   *  still gets label + link. */
  laneTitle?: string;
  /** The lane's persisted sidebar conversation (present only when
   *  saveConversation is on) — lets the live view deep-link into the lane. */
  laneConversationId?: string;
  /** Resolved display key for a keyed child session. */
  sessionKey?: string;
  /** 1-based ordinal of the current session visit. */
  sessionVisit?: number;
}
/** The child run of a SubflowNode reached a terminal state. */
export interface SubflowDoneEvent extends ExecutionEventBase {
  type: 'subflow:done';
  node?: NodeRef;
  subflowId: string;
  status: 'completed' | 'error' | 'capped';
  /** See SubflowStartEvent — duplicated here for late-joining clients. */
  laneTitle?: string;
  laneConversationId?: string;
  /** Resolved display key for a keyed child session. */
  sessionKey?: string;
  /** 1-based ordinal of the visit that reached this terminal state. */
  sessionVisit?: number;
}
/**
 * A resource was read during execution. `source` says through which mechanism:
 * a `${resource:...}` prompt pill, a `${res:NAME}` run-resource reference, a
 * consume-edge resource NODE (in which case `node` is the resource node so the
 * canvas can light it up), or an MCP resources/read served by the internal
 * "flujo" server.
 */
export interface ResourceReadEvent extends ExecutionEventBase {
  type: 'resource:read';
  node?: NodeRef;
  server: string;
  uri: string;
  name?: string;
  mimeType?: string;
  size?: number;
  source: 'pill' | 'res-ref' | 'node' | 'mcp-read' | 'tool-read';
}
/**
 * A resource was written to the run-scoped store: a tool result auto-captured
 * (`tool-result`, carries the producing `toolCallId` — stable across runFlow's
 * tool-message id rewrite), a node's `captureResource` output (`capture`), or
 * an MCP-app write (`mcp-app`, reserved), or oversized tool-call PARAMETERS
 * captured for later dereference (`tool-args`, carries the producing
 * `toolCallId` — issue #168).
 */
export interface ResourceWriteEvent extends ExecutionEventBase {
  type: 'resource:write';
  node?: NodeRef;
  server: string;
  uri: string;
  name?: string;
  mimeType?: string;
  size?: number;
  source: 'tool-result' | 'capture' | 'mcp-app' | 'tool-args';
  toolCallId?: string;
}
export interface BreakpointHitEvent extends ExecutionEventBase {
  type: 'breakpoint:hit';
  node: NodeRef;
  kind?: 'node' | 'tool' | 'attach';
  toolName?: string;
}
/** One task in a `todo:update` event (issue #259) — mirrors SharedState.todos. */
export interface TodoEventItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'done' | 'cancelled';
  createdAt: number;
  updatedAt: number;
  /** #1706: handed down to a child; "2 of 4 done by researcher". */
  delegated?: { childConversationId: string; name?: string; done: number; total: number };
}
/**
 * The run-scoped `todo` list was created/updated by a model via the synthetic
 * `todo` tool (issue #259). Carries the FULL current list (not a delta) so a
 * late-joining / replaying client rebuilds the checklist from the bus ring
 * buffer. Live-view only; the authoritative copy lives on SharedState.todos.
 */
export interface TodoUpdateEvent extends ExecutionEventBase {
  type: 'todo:update';
  node?: NodeRef;
  todos: TodoEventItem[];
}
/**
 * An Ultracode workflow of this chat changed (#1706): it started, entered a
 * phase, a helper changed state (with its time and tokens), it logged a line,
 * or its status changed or it finished. Live-view only; the run log is the
 * authoritative copy (GET /v1/chat/conversations/:id/workflows).
 */
export interface WorkflowUpdateEvent extends ExecutionEventBase {
  type: 'workflow:update';
  runId: string;
  change: import('../workflow').WorkflowUpdateChange;
  name?: string;
  status?: import('../workflow').WorkflowRunStatus;
  phase?: string;
  phases?: import('../workflow').WorkflowPhaseMeta[];
  helper?: import('../workflow').WorkflowHelperView;
  message?: string;
  usage?: import('../workflow').WorkflowUsage;
  helperCount?: number;
  error?: string;
}
/** The goal of this chat changed. Live-view only: whoever shows the goal reads it again. */
export interface GoalUpdateEvent extends ExecutionEventBase {
  type: 'goal:update';
}
/** A team of this chat, its members or its board changed. Live-view only: whoever shows the team reads it again. */
export interface TeamUpdateEvent extends ExecutionEventBase {
  type: 'team:update';
  teamId: string;
}
/** An AI that was asked from this chat what it thinks began, went on or finished. Live-view only. */
export interface OpinionUpdateEvent extends ExecutionEventBase {
  type: 'opinion:update';
}
/** The meeting of this chat changed: who takes part, whom it waits for, how far it is. Live-view only. */
export interface MeetingUpdateEvent extends ExecutionEventBase {
  type: 'meeting:update';
}
export interface ErrorEvent extends ExecutionEventBase {
  type: 'error';
  node?: NodeRef;
  message: string;
  /** Issue #383: normalized error detail (code/status/class/redacted body). */
  error?: NormalizedChatError;
}

export type ExecutionEvent =
  | RunHeldEvent
  | RunStartEvent
  | RunPausedEvent
  | RunAwaitingApprovalEvent
  | RunAwaitingCallerToolsEvent
  | RunAwaitingElicitationEvent
  | RunElicitationCancelledEvent
  | RunElicitationResolvedEvent
  | RunAwaitingQuestionEvent
  | RunQuestionResolvedEvent
  | RunBeginsEvent
  | RunDoneEvent
  | RecoveryCheckpointEvent
  | RecoveryTransitionEvent
  | RecoveryRetryEvent
  | NodeEnterEvent
  | NodeExitEvent
  | NodeSnapshotEvent
  | FilesChangedEvent
  | FilesBackEvent
  | NodeChangedFilesEvent
  | ModelStartEvent
  | ModelDispatchEvent
  | ModelDispatchResultEvent
  | ModelStatusEvent
  | ModelDeltaEvent
  | ModelEndEvent
  | ToolCallEvent
  | ToolProgressEvent
  | ToolOutputEvent
  | ToolResultEvent
  | HandoffEvent
  | UsageEvent
  | MessageEvent
  | MessageRemovedEvent
  | SubflowStartEvent
  | SubflowDoneEvent
  | ResourceReadEvent
  | ResourceWriteEvent
  | TodoUpdateEvent
  | WorkflowUpdateEvent
  | BreakpointHitEvent
  | GoalUpdateEvent
  | OpinionUpdateEvent
  | MeetingUpdateEvent
  | TeamUpdateEvent
  | ErrorEvent;

/** Distributes Omit across a union so the discriminant is preserved. */
type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/**
 * What callers pass to emit(): the bus fills in conversationId, seq and
 * timestamp, so producers only describe *what* happened.
 */
export type RawExecutionEvent = DistributiveOmit<ExecutionEvent, 'conversationId' | 'seq' | 'timestamp'>;

/** Emit callback handed to the engine/nodes; bound to a conversation by the caller. */
export type EmitFn = (event: RawExecutionEvent) => void;

/** Aggregated token/cost accounting kept on SharedState. */
export interface UsageTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  /**
   * Sum of the cache RE-READ tokens across the conversation (subset of
   * promptTokens). Optional: absent on state persisted before #87. Lets the UI
   * show the honest "fresh (+cached)" split.
   */
  cacheReadTokens?: number;
  /** Sum of prompt tokens written to provider caches. */
  cacheWriteTokens?: number;
  /**
   * Model calls whose AI server did not say how many tokens they used. They
   * add nothing to the sums above, so a total of 0 with calls here means
   * "not reported", not "used nothing".
   */
  unreportedCalls?: number;
  byNode: Record<string, {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    unreportedCalls?: number;
  }>;
}
