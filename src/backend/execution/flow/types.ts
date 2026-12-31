import type { ApprovalLevel, HeldToolCall } from '@/shared/types/approval';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import type { DecisionRule, FlowDecision } from '@/utils/shared/decisionRules';
import type { EdgeConditionTarget, RecordedVariableSource } from '@/utils/shared/edgeConditions';
import type { DecisionQuestion } from '@/utils/shared/modelDecision';
import type { HumanField, HumanNoChoice, HumanOutcome, HumanRoute, HumanStepMode, HumanStepProperties } from '@/utils/shared/humanStep';
import type { ModelInputSnapshot } from '@/shared/types/execution/modelInput';
import type { DebuggerStateView } from '@/shared/types/execution/debuggerState';
export type {
  WireStatus,
  ModelInputProvenanceEntry,
  ModelInputSnapshot,
  WirePreviewUnavailableReason,
  WirePreviewWarning,
  WirePreviewResponse,
} from '@/shared/types/execution/modelInput';
import { NodeType, Flow } from '@/shared/types/flow/flow';
import { NodeExecutionTrackerEntry } from '@/shared/types/flow/response';
import { FlujoChatMessage, type McpAppModelContextMap, type OpenFlujoChatMessage } from '@/shared/types/chat';
import { EmitFn, HandoffInput, RecoveryLaneIdentity, RecoveryRecord, RecoveryToolEffect, StaticHold, StepMemory, SubflowReturn, UsageTotals } from '@/shared/types/execution/events';
import { EdgeCondition } from '@/utils/shared/edgeConditions';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
export type { ToolAnnotations };
import type { MCPToolParameterPresets, McpSkillSelection } from '@/shared/types/mcp';
import type { SubflowSessionScope } from '@/shared/utils/subflowSessions';
import OpenAI from 'openai';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { FlujoFunctionToolCall } from '@/shared/types/openai';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import type { MeetingToolAction } from '@/shared/types/meeting';
import type { FlujoSystemPromptSectionId } from '@/shared/utils/flujoSystemPrompt';
import type { ManualCompactionRequest } from './compaction/manualRequest';
import type { ResponsesSessionState } from '@/backend/services/model/adapters/responsesSessionState';
import type { ModelCaller } from '@/backend/services/model/adapters/types';
import type {
  Persona,
  PersonaActivity,
  PersonaAttribution,
  PersonaInstructionContext,
  PersonaNativeAbilityId,
} from '@/shared/types/enduringAgent';
import type { FlowInvocationSource } from '@/shared/types/execution/invocation';
import type { AnswerBeingWritten, ChosenForChat, NextSetup } from './chatSetup/types';

// Retain the backend interface while shared consumers use the contract directly.
export {
  FLOW_INVOCATION_SOURCES,
  isFlowInvocationSource,
  isUnattendedFlowInvocation,
  type FlowInvocationSource,
} from '@/shared/types/execution/invocation';

/**
 * Represents a single step in the execution trace for debugging.
 */
export interface DebugStep {
  stepIndex: number; // Sequential index of the step
  nodeId: string;
  nodeType: NodeType;
  nodeName: string;
  timestamp: string; // ISO timestamp
  actionTaken: string; // The action returned by the node's post method
  // Snapshots of state and results for inspection
  stateBefore: Partial<SharedState>; // Snapshot before node execution
  stateAfter: Partial<SharedState>; // Snapshot after node execution
  prepResultSnapshot: unknown; // Snapshot of the result from prep()
  execResultSnapshot: unknown; // Snapshot of the result from execCore()
  /** Model-input visualization for a Process node's model call (issue #153).
   *  Populated only in debug mode; absent for non-model nodes / older traces. */
  modelInput?: ModelInputSnapshot;
  /** Per-model-call wire snapshots captured across the node's tool loop
   *  (issue #167, Phase 2 of #162). One entry per model call the node made
   *  during this visit, in call order. `modelInput` above remains the FIRST /
   *  representative snapshot for backward compatibility with older traces and
   *  the singular renderer. Populated only in debug mode; absent for non-model
   *  nodes / older traces. The frontend pages through this array. */
  modelInputs?: ModelInputSnapshot[];
}

/** The operation represented by the debugger's current safe boundary. */
export type DebugBoundaryOperation = 'node' | 'model' | 'tool' | 'handoff';

/**
 * A small, durable state view captured immediately before the run is marked
 * `paused_debug`. The live SharedState still carries the complete conversation;
 * this snapshot preserves the execution-relevant values as they were at the
 * boundary so the inspector does not accidentally show a later mutation.
 */
export interface DebugBoundaryStateSnapshot {
  status?: SharedState['status'];
  currentNodeId?: string;
  messageCount: number;
  lastMessage?: {
    id?: string;
    role: string;
    processNodeId?: string;
    toolCallIds?: string[];
  };
  variables?: Record<string, unknown>;
  usage?: UsageTotals;
  lastResponse?: unknown;
  handoffInput?: SharedState['handoffInput'];
  pendingSubflowReturn?: SharedState['pendingSubflowReturn'];
}

/**
 * The debugger cursor at a safe runtime boundary. Unlike DebugStep (which is a
 * completed node visit), this represents what is about to happen or what just
 * happened. Tool arguments and the exact model input are included when they
 * are available, but credentials and provider headers are never captured.
 */
export interface DebugBoundary {
  index: number;
  operation: DebugBoundaryOperation;
  phase: 'before' | 'after';
  timestamp: string;
  nodeId?: string;
  targetNodeId?: string;
  edgeId?: string;
  toolCalls?: OpenAI.ChatCompletionMessageFunctionToolCall[];
  /** MCP canvas node ids advertising the pending/running tools. */
  toolNodeIds?: string[];
  /** Exact wire input for the model turn relevant to this boundary. */
  modelInput?: ModelInputSnapshot;
  /** Adjacent operation sharing the same state (for example after-tool/before-model). */
  previousOperation?: DebugBoundaryOperation;
  nextOperation?: DebugBoundaryOperation;
  stateSnapshot: DebugBoundaryStateSnapshot;
  /** What comes next, in the words of the person. */
  held?: import('@/shared/types/chatPage').HeldWork;
}

// --- Core Flow Types ---

// Base node params interface with generic properties
export interface BaseNodeParams<T = Record<string, unknown>> {
    id: string;
    label: string;
    type: NodeType;
    properties: T;
}

// StartNode specific properties
export interface StartNodeProperties {
    name?: string;
    promptTemplate?: string;
}

// ProcessNode specific properties
/** Status of a single `todo` task (issue #259), mirroring opencode's set. */
export type TodoStatus = 'pending' | 'in_progress' | 'done' | 'cancelled';

/** One run-scoped task tracked by the synthetic `todo` tool (issue #259). */
export interface TodoItem {
    id: string;
    content: string;
    status: TodoStatus;
    createdAt: number;
    updatedAt: number;
    /** #1706: handed down to a child with a checklist; the child's progress on it. */
    delegated?: TodoDelegation;
}

export interface TodoDelegation {
    childConversationId: string;
    name?: string;
    done: number;
    total: number;
}

export interface ProcessNodeProperties {
    /** Explicit engine-owned routing to a sole, unconditioned Finish successor.
     * No model tools are advertised or dispatched. Absent keeps model handoffs. */
    terminalRouting?: 'tool-free';
    /** MCP tool names whose calls in this step always wait for a person, whatever
     *  the run's own approval setting. The run setting can add to this, never remove. */
    requireApprovalFor?: string[];
    /** Same, for every MCP tool in this step that its server does not mark read-only. */
    requireApprovalForWrites?: boolean;
    name?: string;
    /** True once the user edits the node's label by hand; suppresses auto-naming
     *  the node after its bound model on (re)binding (issue #38, Item C). */
    nameIsCustom?: boolean;
    promptTemplate?: string;
    /** Stable contextual updates (default), or fresh authoritative instructions each turn. */
    systemPromptPolicy?: 'stable' | 'per-turn';
    excludeModelPrompt?: boolean;
    excludeStartNodePrompt?: boolean;
    /** When true, leave out all of FLUJO's own `# GENERAL INFORMATION:`
     *  sections. Independent of excludeModelPrompt. Defaults to false. Issue #67. */
    excludeSystemPrompt?: boolean;
    /** FLUJO sections to leave out one by one (`workflow`, `agents`, …).
     *  Each section is only added when the step can use it anyway. */
    excludeSystemPromptSections?: FlujoSystemPromptSectionId[];
    /** How much of the conversation the node's MODEL sees. Mirrors the subflow
     *  node's input modes so a process node can run scoped to the current task
     *  or fully self-contained:
     *    - 'full-history' (default): the node's rendered prompt (system) plus
     *      the whole conversation. Today's behavior; existing flows are unchanged.
     *    - 'latest-message': the node's prompt plus only the most recent user
     *      message (and any in-flight tool exchange for the current turn).
     *    - 'isolated': the node's prompt plus `isolatedPrompt` as a single user
     *      message; the prior conversation is not shown to the model.
     *  Scoping applies to the WIRE view only — the persisted conversation is
     *  never truncated (see scopeMessagesForInput / ModelHandler wireMessages). */
    inputMode?: 'full-history' | 'latest-message' | 'isolated';
    /** The user message sent to the model in 'isolated' inputMode. Wire-only:
     *  it shapes the model's input but is not persisted into the conversation
     *  transcript (analogous to the subflow node's isolated prompt). */
    isolatedPrompt?: string;
    /** Opt-out (issue #96): only meaningful in 'isolated' inputMode. When unset
     *  or true, an upstream routing model MAY pass a `prompt` through the handoff
     *  tool that overrides this node's authored `isolatedPrompt` (so the previous
     *  node can hand a message to this isolated step, like an isolated subflow).
     *  Set false to forbid it — the handoff tool then exposes no `prompt` param
     *  and only the authored `isolatedPrompt` is used. Mirrors the subflow node's
     *  `allowCallerPrompt`. */
    allowCallerPrompt?: boolean;
    /** How much of THIS node's work later model calls see (the output-side
     *  counterpart of inputMode, for context-token control):
     *    - 'full-conversation' (default): everything the node produced — tool
     *      calls, tool results, intermediate turns — stays on the wire for
     *      subsequent nodes/turns. Today's behavior; existing flows unchanged.
     *    - 'latest-message': once the node's tool loop has settled, only its
     *      plain assistant responses stay visible to models; its
     *      assistant(tool_calls) turns and their tool results are collapsed.
     *  Like inputMode, this shapes the WIRE view only — the persisted
     *  conversation/log keeps every message (see collapseNodeOutputs). */
    outputMode?: 'full-conversation' | 'latest-message';
    /** Whether the AI of this step may ask the person with a card (`question`, #258) and go on with the answer.
     *  Without a choice it may wherever a person sits in the chat. `true` also lets a run nobody watches wait for an answer. */
    allowQuestion?: boolean;
    /** Issue #259: opt in to the synthetic `todo` tool so this node's model can
     *  maintain a run-scoped task list (SharedState.todos) across a multi-turn
     *  visit. The list is re-injected into the system prompt each turn and shown
     *  live in the UI. Off by default (undefined/false = off). */
    enableTodoTool?: boolean;
    /** #1706: FLUJO tool sets registered by code that this step offers (src/backend/execution/flow/toolSets.ts). */
    toolSets?: string[];
    /** #1706: offer `run_workflow` (Ultracode). 'off' (default), 'when-asked' or 'always'. */
    ultracode?: import('@/shared/types/workflow').UltracodeSetting;
    /** #1706: a saved workflow ("Save as agent"): the step runs this script with its input as `args`. */
    workflowScript?: string;
    /** #1448: how MCP tool descriptions reach the model. 'auto' (default) sends
     *  names first and loads full descriptions on demand once they would fill
     *  a noticeable share of the context window; 'on-demand' always does;
     *  'up-front' sends every description each turn. */
    toolLoading?: import('@/shared/types/flow/toolLoading').ToolLoadingMode;
    /** #1448: offer `run_tool_script` (code mode). 'auto' (default) offers it
     *  together with on-demand descriptions; 'on' always; 'off' never. */
    codeMode?: import('@/shared/types/flow/toolLoading').CodeModeSetting;
    /** #1226: this step's own tool result size limit; absent = the workspace setting. */
    toolResultLimit?: import('@/shared/toolResultLimit').StepToolResultLimit;
    /** Issue #415: explicit native Persona tools authored for this Process. */
    personaTools?: PersonaNativeAbilityId[];
    boundModel?: string;
    allowedTools?: string[];
    mcpNodes?: MCPNodeReference[];
    /** Tier 3: resource nodes wired to this step (derived from resource edges
     *  by FlowConverter, like mcpNodes). Consumed ones are injected into the
     *  prompt at prep; a produce one sets captureResource to its runName. */
    resourceNodes?: ResourceNodeReference[];
    /**
     * Per-node override of the bound model's Max Turns cap (agentic turns for
     * self-orchestrating adapters). Unset/0 = inherit the model setting, then
     * no limit.
     */
    maxTurns?: number;
    /**
     * Per-node override of the bound model's Max Output Tokens cap (upper bound
     * on tokens the provider may generate for a single completion). Highest
     * precedence: node override → bound-model `maxTokens` → adapter default.
     * Unset/0 = inherit the model setting, then let the adapter decide (no
     * numeric system default). Not enforced by the Claude subscription adapter.
     */
    maxTokens?: number;
    /**
     * Per-node override of the bound model's `reasoningEffort` (#1796).
     * Precedence: conversation override → node override → bound-model default.
     */
    reasoningEffort?: import('@/shared/types/model').ModelReasoningEffort;
    /** The same for the other options an AI has in a chat. An agent made of a chat keeps them. */
    thinkingLevel?: ConversationModelOverrides['thinkingLevel'];
    serviceTier?: ConversationModelOverrides['serviceTier'];
    temperature?: ConversationModelOverrides['temperature'];
    /**
     * Per-node summarizing-compaction control (issue #248). Compaction is on
     * for every node (#1449); `'off'` opts this node OUT, `'auto'` (or unset)
     * keeps it.
     */
    compactionMode?: 'auto' | 'off';
    /**
     * Per-node override of about how many tokens of the newest history stay
     * word for word after a fold into the turn checkpoint (#1877). Unset =
     * inherit the global `compactionKeepTokens`, then the checkpoint's own share.
     */
    compactionKeepTokens?: number;

    /** Tier 2c (named variables): when set, this node writes its final output
     *  (the model's assistant text) into `SharedState.variables[captureVariable]`
     *  in post(). Any later step can inject it with `${var:NAME}` in its prompt /
     *  isolatedPrompt, surviving `latest-message`/`isolated` scoping that would
     *  otherwise drop it from the visible history. Run-scoped, plaintext — NOT a
     *  secret (distinct from `${global:VAR}`). */
    captureVariable?: string;
    /** Tier 3 (resource-tracked data flow): when set, this node's final output is
     *  ALSO stored as a named run-scoped resource (flujo://run/<conv>/…) with
     *  lineage, via the run-resource store. Later steps inject it with
     *  `${res:NAME}`; external MCP clients read it via the internal "flujo"
     *  server. The big/structured sibling of `captureVariable` (which stays the
     *  right tool for short strings). */
    captureResource?: string;
    /** Tier 4 (persistent kv): when set, this node's final output is ALSO saved
     *  to a PERSISTENT key-value entry that survives ACROSS runs, injected
     *  elsewhere with `${kv:NAME}`. The name may carry a scope prefix
     *  (`folder/` default, `flow/`, `global/`). Unlike captureVariable/
     *  captureResource (run-scoped), a scheduled flow uses it to carry state to
     *  its next pulse. Plaintext, never secrets. */
    captureKv?: string;
}

// FinishNode specific properties
export interface FinishNodeProperties {
    name?: string;
}

// SignalNode specific properties (issue #117)
export interface SignalNodeProperties {
    name?: string;
    /** The event topic this node emits when execution traverses it. Matched by a
     *  `flow-event` trigger configured with `source: { topic }`. Free-form name
     *  (no registry), like a webhook id. */
    topic?: string;
    /** The payload template emitted with the signal. `${var:NAME}` (run-scoped
     *  scratchpad) is resolved at emit time via resolveRunVars; the result is the
     *  signal's `payload`.
     *  NOTE (issue #164): this is no longer surfaced in the primary manual
     *  FlowBuilder UI (a signal is authored as just a *named* signal). It stays
     *  in the data model / FlowSpec authoring path and is preserved on existing
     *  nodes, so payload-carrying signals and `flow-event` payload filters keep
     *  working; the modal exposes it behind an "Advanced" disclosure. */
    payloadTemplate?: string;
}

// MCPNode specific properties
export interface MCPNodeProperties {
    name?: string;
    /** True once the user edits the node's label by hand; suppresses auto-naming
     *  the node after its bound server on (re)binding (issue #38, Item C). */
    nameIsCustom?: boolean;
    boundServer?: string;
    enabledTools?: string[];
    /** Per-node overrides for server-wide fixed MCP tool arguments. */
    toolParameterPresets?: MCPToolParameterPresets;
    /** Per-tool-call timeout in seconds for this node's tools. -1 = no timeout;
     *  unset = DEFAULT_TOOL_CALL_TIMEOUT_SECONDS (no timeout). */
    toolTimeout?: number;
    /** Extra workspace folders (MCP roots, issue 46) this node contributes to its bound
     *  server. Additive: the server sees the union of its own roots and these via
     *  roots/list (connections are singletons keyed by server name); when neither is
     *  set, the server's own rootPath is the default root. Advisory scoping, not a
     *  sandbox. Supports `${global:VAR}`. */
    roots?: string[];
    /**
     * Native MCP resource exposure (issue #239). Controls which of the bound
     * server's MCP resources are visible to the model at runtime:
     *   - `undefined` or `'all'` — expose all resources (default).
     *   - `string[]` with entries — expose only resources whose URI is in the list.
     *   - `string[]` empty (`[]`) — disable native resource exposure for this node.
     */
    enabledResources?: string[] | 'all';
}

// SubflowNode specific properties
export interface SubflowNodeProperties {
    name?: string;
    /** The id of the flow this node runs as a subflow (flow-as-callable). */
    subflowId?: string;
    /** The user prompt sent to the subflow in 'isolated' inputMode. When
     *  `inputMode` is unset but this is non-empty, the node is treated as
     *  'isolated' (back-compat: this field used to override the history
     *  unconditionally). (Named-variable templating is a later enhancement.) */
    promptTemplate?: string;
    /** How the parent conversation is mapped into the subflow (issue #74):
     *    - 'full-history' (default): the whole sanitized parent transcript is
     *      passed, so the subflow continues with genuine context. This can make
     *      an orchestrator-driven worker re-anchor on an earlier task, so
     *    - 'latest-message': only the most recent user instruction is passed,
     *      scoping each subflow invocation to the current task.
     *    - 'isolated': the parent conversation is ignored; `promptTemplate` is
     *      sent as the subflow's single user prompt.
     *  Default stays 'full-history' so existing flows are unaffected. */
    inputMode?: 'full-history' | 'latest-message' | 'isolated';
    /** Output visibility: 'steps' (default) folds the child run's events into
     *  the parent conversation's live stream + log, nested by depth;
     *  'final-only' shows only the folded final output message. */
    outputMode?: 'steps' | 'final-only';
    /** Opt-out (issue #96 / #138): only meaningful in 'isolated' inputMode. When
     *  not explicitly `false`, the handoff tool that targets this node exposes an
     *  optional `prompt` string parameter; a caller-supplied value OVERRIDES
     *  `promptTemplate` (which becomes the default/fallback used when the caller
     *  passes none). Canonical default is ON — an ABSENT value is treated as ON
     *  at runtime, matching the properties modal's display (issue #138 fixed the
     *  frontend/backend default mismatch). Set explicitly to `false` to keep an
     *  isolated subflow sending only its static prompt with a parameter-less
     *  handoff tool. Groundwork for running subflows as independent, callable
     *  workers. */
    allowCallerPrompt?: boolean;
    /** Author-defined spawn briefs (issue #156): when this list is non-empty,
     *  every visit to this node spawns ONE PARALLEL INSTANCE of the sub-agent
     *  (`subflowId`) PER BRIEF — the author-defined twin of the agentic
     *  spawn-with-brief above, running through the same lane engine (bounded
     *  pool, ordered join, `errorStrategy`). Each brief resolves `${var:}` /
     *  `${res:}` / `${kv:}` refs like a promptTemplate. Caller-supplied `task`
     *  briefs override this list for that visit. Requires a
     *  single `subflowId`; mutually exclusive with `parallelSubflowIds` and
     *  `mapOverList`. */
    spawnBriefs?: string[];
    /** Fan-out / join (issue #102): when this list has >=1 entry, the node runs
     *  SEVERAL child flows CONCURRENTLY and joins their outputs, instead of the
     *  single-`subflowId` path. Empty/absent => today's single-child behavior
     *  (the default path is completely unchanged). The same resolved input
     *  (per `inputMode`) is fanned out to every lane. */
    parallelSubflowIds?: string[];
    /** Dynamic fan-out target selection (issue #130): the NAME of a run-scoped
     *  variable (${var:NAME}, captured upstream via captureVariable) whose value
     *  lists the fan-out target flow ids to run CONCURRENTLY. This lets a running
     *  model/process node decide WHICH (and how many) flows fan out at RUNTIME.
     *  The value is split with the same itemSplit semantics as map-over-list (a
     *  JSON array of ids — default — or a newline list), trimmed, de-duplicated,
     *  and each id is validated against the
     *  flows store (unknown ids and a self-reference are dropped with a warning).
     *  When it resolves to a NON-EMPTY set it OVERRIDES the static
     *  parallelSubflowIds; an empty/absent resolution falls back to the static
     *  list (today's behavior). Resolved ONLY through the plaintext run-var path
     *  — never resolveGlobalVars (no secret decryption). Mutually exclusive with
     *  mapOverList. The single-outgoing-edge rule is unchanged (this is about
     *  multiple CHILDREN, not successors). */
    parallelSubflowIdsVar?: string;
    /** Maximum child jobs active simultaneously. Additional jobs stay queued;
     *  this never limits the total job count. Set 1 for sequential execution.
     *  Default 4. */
    concurrencyLimit?: number;
    /** String placed between joined lane outputs (child order) in parallel mode.
     *  Default "\n\n". */
    joinSeparator?: string;
    /** Parallel error handling (issue #102):
     *    - 'collect-all' (default): every lane runs to completion; successful
     *      outputs are folded plus a marked failure summary; the node still
     *      hands off to its successor (partial success is surfaced via `partial`).
     *    - 'fail-fast': the first lane error fails the whole node (mirrors the
     *      single-child ERROR_ACTION semantics) and no further lanes are started. */
    errorStrategy?: 'fail-fast' | 'collect-all';
    /** Map-over-list (Tier 2a): run `subflowId` ONCE PER ITEM parsed from the
     *  resolved input, instead of once. Mutually exclusive with
     *  `parallelSubflowIds` (fan-out). Empty/absent => today's behavior. The
     *  per-item runs reuse the parallel worker pool / join / error strategy, so
     *  `concurrencyLimit`, `joinSeparator`, and `errorStrategy` apply unchanged. */
    mapOverList?: boolean;
    /** Map-over-list: how to split the resolved input into items:
     *    - 'json-array' (default): parse the input as a JSON array; each element
     *      becomes one item (objects/arrays are re-stringified for the child).
     *    - 'lines': split on newlines; blank lines are dropped; each line is one item. */
    itemSplit?: 'json-array' | 'lines';
    /** Tier 2c (named variables): when set, this node writes the subflow's final
     *  output (the folded `outputText`) into `SharedState.variables[captureVariable]`
     *  in post(). Capture happens on the PARENT's subflow node in the CURRENT run —
     *  a var set INSIDE an ephemeral child run is discarded, not smuggled up. Any
     *  later step injects it with `${var:NAME}`. Run-scoped, plaintext. */
    captureVariable?: string;
    /** Tier 3: store the subflow's folded output as a named run-scoped resource
     *  (see ProcessNodeProperties.captureResource). Capture happens on the
     *  PARENT's subflow node in the current run, like captureVariable. */
    captureResource?: string;
    /** Tier 4 (persistent kv): store the subflow's folded output to a PERSISTENT
     *  key-value entry surviving ACROSS runs (see ProcessNodeProperties.captureKv).
     *  Capture happens on the PARENT's subflow node, like captureVariable. */
    captureKv?: string;
    /** Debugging (issue #125): when true, this subflow's OWN run is persisted as
     *  its own conversation in the chat sidebar (deep-linkable, linked to the
     *  parent run via parentRunId) instead of running ephemerally. Mirrors the
     *  planned-execution `saveConversations` opt-in and is routed through
     *  runFlow's `mode: 'conversation'` — NOT a persistConversationState call-site
     *  bypass, so the ephemeral-by-default invariant is preserved. Honored on the
     *  single-child path AND on every parallel lane (spawn / fan-out /
     *  map-over-list — issue #156 defect 1): each lane persists as its own
     *  sidebar conversation, titled by its brief/item and linked to the parent
     *  run via parentRunId. Canonical default is ON — an
     *  ABSENT value is treated as persist at runtime, matching the properties
     *  modal's display (issue #138 fixed the frontend/backend default mismatch
     *  where the UI showed ON while the backend ran ephemerally). Only an explicit
     *  `false` opts out; the modal no longer seeds a value into stored data, so an
     *  unrelated save can never silently bake in this key. */
    saveConversation?: boolean;
    /** Issue #363: resumable child conversations. Session scope for this Subflow:
     *    - 'per-visit': every visit spawns a new child.
     *    - 'per-run': all visits within one parent run reuse the same child conversation.
     *    - 'per-key': map session keys to unique children; different keys run in parallel,
     *      same key serialised. Requires `sessionKey` template or caller-supplied key.
     *  Every saved step names its scope: a new one gets `NEW_SUBFLOW_PROPERTIES`,
     *  one saved without a scope is read as 'per-visit' (subflowSessions.ts). */
    sessionScope?: SubflowSessionScope;
    /** Issue #363: template for 'per-key' session identity. e.g. "{{scene_id}}".
     *  Resolved against run vars, lane item, and caller handoff args. Only meaningful
     *  when `sessionScope: 'per-key'`.
     *  For `per-key` without an authored key, the handoff tool exposes an optional
     *  `sessionKey` string parameter so the model can name a session. */
    sessionKey?: string;
    /** Issue #363: how resumed child conversations are re-entered on subsequent visits:
     *    - 'resume' (default when a scope is set): append the new task to the child's
     *      existing transcript; the child retains all prior context.
     *    - 'summary': run summarizingCompaction on the child's transcript before
     *      appending the new task, bounding token growth for long-lived sessions.
     *  Canonical default is absent (treated as 'resume' at runtime when a scope is set).
     *  Ignored if `sessionScope` is absent/per-visit. Do NOT write this into stored
     *  data unless the user explicitly changes it (issue #138). */
    sessionInputMode?: 'resume' | 'summary';
    /** Maximum retained logical child turns for one resolved session. Positive
     *  integers only; absence means unbounded. The incoming task counts as one. */
    sessionTurnCap?: number;
    /** Optional per-node detached-task polling hint and runtime cap (issue #386). */
    detachedPollIntervalMs?: number;
    detachedMaxRuntimeMs?: number;
}

/** One resolved job in a SubflowNode queue. Legacy code and event payloads still
 *  use the word "lane" for wire compatibility. */
export interface SubflowLanePlan {
    subflowId: string;
    subflowName?: string;
    /** Map-over-list: this lane's OWN input, overriding the node's shared
     *  runInput. Absent for fan-out lanes, which all share one input. */
    input?: { prompt: string } | { messages: FlujoChatMessage[] };
    /** This lane's own task, said after the shared messages all lanes start with. */
    task?: FlujoChatMessage;
    /** Map-over-list: 0-based item index, for attribution / live-view labels. */
    itemIndex?: number;
    /** Map-over-list: total item count, paired with `itemIndex`. */
    itemCount?: number;
    /** Sidebar title for this lane's persisted conversation (issue #156):
     *  derived from the lane's brief/item so saved spawn lanes are tellable
     *  apart. Only used when the node persists lane conversations. */
    laneTitle?: string;
    /** Stable durable lane identity when this queue belongs to a recoverable
     *  persisted Subflow invocation. */
    laneId?: string;
    /** Stable child conversation id reused by every recovery attempt. */
    conversationId?: string;
    /** The child waited for a person when its caller ended: it goes on from there and gets no new input. */
    goesOn?: boolean;
    /** Optional handoff value, kept separate so it can override an authored
     *  per-key template after lane-specific resolution. */
    callerSessionKey?: string;
    /** Canonical resolved per-key session handle for this job. Reusing the same
     *  key resumes this lane's child conversation as a serialised new turn. */
    sessionKey?: string;
}

/** The outcome of one queued child job, kept in request order. */
export interface SubflowLaneResult {
    subflowId: string;
    /** Display name of the subflow this lane ran (issue #359). */
    subflowName?: string;
    success: boolean;
    outputText?: string;
    /** Generated media returned by this lane, in child-message order. */
    outputMedia?: ModelMediaPart[];
    error?: string;
    /** Author-defined or caller-supplied lane title for attribution (issue #359). */
    laneTitle?: string;
    laneId?: string;
    conversationId?: string;
    /** Stable caller-visible handle for a resumable keyed child conversation. */
    sessionKey?: string;
    /** The child stopped at a Human step and waits, saved, for a person (#1095). */
    waiting?: SubflowHumanWait[];
    /** Problems the child reported with report_problem (#1701). */
    problemReports?: import('@/shared/types/execution/problemReport').ProblemReport[];
    /** At least one AI answer in this child run reached its public output ceiling. */
    outputLimitReached?: boolean;
}

/** A sub-flow child that waits for a person: its step and the call the parent shows for it. */
export interface SubflowHumanWait {
    requestId: string;
    toolCallId: string;
    conversationId: string;
    call: FlujoFunctionToolCall;
}

export type SubflowInvocationLaneStatus =
    | 'pending'
    | 'running'
    /** The child stopped at a Human step and is saved; `humanTasks` names the steps (#1095). */
    | 'waiting'
    | 'completed'
    | 'error'
    | 'cancelled';

/** One durable child job belonging to a specific visit of a Subflow node. The
 *  resolved input is frozen here because a caller-created task queue is consumed
 *  before the node runs and cannot be reconstructed safely on a later retry. */
export interface SubflowInvocationLane extends SubflowLanePlan {
    id: string;
    index: number;
    count: number;
    conversationId: string;
    status: SubflowInvocationLaneStatus;
    attempt: number;
    outputText?: string;
    outputMedia?: ModelMediaPart[];
    error?: string;
    outputLimitReached?: boolean;
    updatedAt: number;
    /** Issue #363: session registry identity for this lane's reused child. */
    sessionIdentity?: string;
    /** Issue #363: for 'per-key' scopes, the resolved key identifying this lane's session. */
    sessionKey?: string;
    /** Issue #363: true if this lane reused a child conversation from a prior visit. */
    resumedVisit?: boolean;
    /** Issue #390: 1-based ordinal of the visit currently executing. */
    sessionVisit?: number;
    /** While `waiting`: the child's Human steps (its own, or its children's). The parent shows their calls; answers go to the step's owner. */
    humanTasks?: Array<{ requestId: string; toolCallId: string }>;
}

export type SubflowInvocationStatus = 'running' | 'blocked' | 'ready' | 'folded';

/** Durable join record for one visit to a Subflow node. It is stored on the
 *  parent SharedState, making lane reuse and child-to-parent completion work
 *  across HTTP requests and process restarts without preserving a JS call stack. */
export interface SubflowInvocation {
    version: 1;
    id: string;
    parentConversationId: string;
    parentNodeId: string;
    parentRunId?: string;
    status: SubflowInvocationStatus;
    depth: number;
    chainDepth?: number;
    plannedExecutionId?: string;
    showSteps: boolean;
    nodeName?: string;
    subflowName?: string;
    concurrencyLimit: number;
    joinSeparator: string;
    errorStrategy: 'fail-fast' | 'collect-all';
    /** Written with the parent messages; retained until the graph advances. */
    foldReceipt?: { version: 1; id: string; action: string; messageIds: string[]; continuedAt?: number };
    /** A pending KV attempt is deliberately not replayed after an ambiguous failure. */
    captureKvReceipt?: { key: string; fingerprint: string; status: 'pending' | 'done' };
    /** Session configuration frozen with this durable visit so crash recovery
     *  cannot silently fall back to per-visit behavior. */
    sessionScope?: SubflowSessionScope;
    sessionInputMode?: 'resume' | 'summary';
    sessionTurnCap?: number;
    /** Shared node input stored once for fan-out lanes. Per-lane briefs/items
     *  remain on the lane itself, avoiding N copies of a full chat transcript. */
    sharedInput?: { prompt: string } | { messages: FlujoChatMessage[] };
    lanes: SubflowInvocationLane[];
    createdAt: number;
    updatedAt: number;
    foldedAt?: number;
    resumeRequestedAt?: number;
}

// Type-specific node params
export interface StartNodeParams extends BaseNodeParams<StartNodeProperties> {
    /** Routing conditions on this node's outgoing edges, keyed by edge id. */
    edgeConditions?: Record<string, EdgeCondition>;
    /** Outgoing control edges in author order, so the first match is deterministic. */
    orderedOutgoingEdges?: string[];
    type: 'start';
}

export interface ProcessNodeParams extends BaseNodeParams<ProcessNodeProperties> {
    type: 'process';
    /**
     * Tier 2b (deterministic conditions on edges): predicates carried off this
     * node's outgoing control edges, keyed by edge id (the same string used as
     * the routing action / successor key). Populated by FlowConverter from
     * `edge.data.condition`; read by ProcessNode.post to auto-route on the last
     * message. Absent/empty ⇒ the node routes exactly as before (model-decided
     * handoff, terminate on plain text).
     */
    edgeConditions?: Record<string, EdgeCondition>;
    /**
     * Tier 2b: this node's outgoing CONTROL edge ids in author order (MCP edges
     * excluded), so "first matching edge wins" and "the bare fallback edge" are
     * deterministic. Populated alongside `edgeConditions`.
     */
    orderedOutgoingEdges?: string[];
}

export interface FinishNodeParams extends BaseNodeParams<FinishNodeProperties> {
    type: 'finish';
}

export interface MCPNodeParams extends BaseNodeParams<MCPNodeProperties> {
    type: 'mcp';
}

export interface SubflowNodeParams extends BaseNodeParams<SubflowNodeProperties> {
    type: 'subflow';
}

export interface ResourceNodeParams extends BaseNodeParams<ResourceNodeProperties> {
    type: 'resource';
}

export interface SignalNodeParams extends BaseNodeParams<SignalNodeProperties> {
    type: 'signal';
}

export interface StaticNodeParams extends BaseNodeParams<StaticNodeProperties> {
    /** Routing conditions on this node's outgoing edges, keyed by edge id. */
    edgeConditions?: Record<string, EdgeCondition>;
    /** Outgoing control edges in author order, so the first match is deterministic. */
    orderedOutgoingEdges?: string[];
    type: 'static';
}

export interface HumanNodeParams extends BaseNodeParams<HumanStepProperties> {
    /** Routing conditions on this node's outgoing edges, keyed by edge id. */
    edgeConditions?: Record<string, EdgeCondition>;
    /** Outgoing edges drawn for one answer (yes, no, timed out), keyed by edge id. */
    humanRoutes?: Record<string, HumanRoute>;
    /** Outgoing control edges in author order, so the first match is deterministic. */
    orderedOutgoingEdges?: string[];
    type: 'human';
}

/** A person's saved answer to a Human step. */
export interface HumanTaskDecision {
    decisionId: string;
    outcome: HumanOutcome;
    /** The typed answers or the changed text, already checked. */
    value?: unknown;
    /** Digest of `value`, so a changed text is a new version with its own identity. */
    valueDigest?: string;
    decidedAt: string;
    /** What should be different, when the person said no. The step that did the work goes on with it. */
    reason?: string;
    /** Where the answer came from. `expiry` is the deadline, never a person. */
    channel: 'chat' | 'api' | 'approvals' | 'mcp' | 'expiry' | 'evaluation';
    /** The linked machine the answer came from. */
    answeredOn?: string;
    idempotencyKey?: string;
}

/**
 * A Human step that is waiting, frozen when the wait began (#1095). Saved with the
 * conversation, so the wait, its content and its deadline survive a restart. What the
 * person sees is fixed here and covered by `digest`; the node's later edits do not change it.
 */
export interface HumanTaskState {
    requestId: string;
    toolCallId: string;
    nodeId: string;
    logicalRunId?: string;
    mode: HumanStepMode;
    title: string;
    prompt: string;
    candidate?: string;
    format?: 'text' | 'json';
    fields?: HumanField[];
    outputVariable: string;
    onReject: HumanNoChoice;
    /** An AI did work before this question. What the person writes about it goes back to that AI. */
    goesBack?: true;
    /** The agent goes on after a no, with or without words. */
    goesOnAfterNo?: true;
    onTimeout: HumanNoChoice;
    rejectedText?: string;
    timedOutText?: string;
    digest: string;
    createdAt: string;
    /** Absent when the step waits until somebody answers. */
    expiresAt?: string;
    decision?: HumanTaskDecision;
}

export interface StaticAttachment {
    id?: string;
    type: 'document' | 'audio' | 'image' | 'video';
    content: string;
    originalName?: string;
    mimeType?: string;
    transcript?: string;
}

/**
 * Static node entries. A missing executionMode on a tool call is the legacy
 * mock behavior, preserving existing flows byte-for-byte at runtime.
 */
export type StaticEntry =
    | {
        kind: 'message';
        role: 'system' | 'user' | 'assistant';
        content: string;
        attachments?: StaticAttachment[];
      }
    | {
        kind: 'toolCall';
        toolName: string;
        argumentsJson: string;
        result: string;
        executionMode?: 'mock' | 'real';
        serverName?: string;
        /** Save a bounded text/JSON snapshot into a run variable. */
        captureVariable?: string;
        resultFormat?: 'text' | 'json';
        /** Real calls only. Omission preserves context injection and continuation. */
        onError?: 'continue' | 'fail';
        /** Real calls only. A person sees the call and decides before it runs. */
        requireApproval?: boolean;
        /** With requireApproval: what a rejection does. Default 'stop' ends the run. */
        onReject?: 'stop' | 'continue';
        /** With onReject 'stop': the run's final text. Default "Not approved." */
        rejectedText?: string;
      }
    | {
        /** A model answers one typed question, on the side of the conversation. */
        kind: 'modelDecision';
        /** The model that decides, often a small, cheap one. */
        boundModel: string;
        /** Run variable that receives the answer as JSON, marked as coming from a model. */
        captureVariable: string;
        question: DecisionQuestion;
        /** What to judge. Defaults to the last user message. */
        target?: EdgeConditionTarget;
        /** With target 'variable': the run variable to judge. */
        variable?: string;
        /** When the model gives no usable answer: end the run (default) or carry on. */
        onFailure?: 'fail' | 'continue';
        /** With onFailure 'continue': the answer to assume. It is marked as failed. */
        failureValue?: string;
      }
    | {
        /** The run waits here until a person decides, with no tool involved. */
        kind: 'humanGate';
        /** What the person is asked to decide. */
        text: string;
        /** Run variable that receives `approved` or `rejected`, recorded as coming
         *  from a person, so decision rules can require it. */
        captureVariable?: string;
        onReject?: 'stop' | 'continue';
        rejectedText?: string;
      };

export interface StaticNodeProperties {
    name?: string;
    /** Entries injected, in order, onto sharedState.messages. Defaults to []. */
    entries?: StaticEntry[];
    /** Explicit deterministic output, resolved after entries (e.g. ${var:health}). */
    outputTemplate?: string;
    /** Ordered rules, read after the entries. The first that applies is the decision. */
    rules?: DecisionRule[];
    /** Run variable that receives the decision as JSON. Defaults to `decision`. */
    decisionVariable?: string;
    /** Real tool calls of this node that always wait for a person, as on a Process node. */
    requireApprovalFor?: string[];
    /** Same, for every real tool call its server does not mark read-only. */
    requireApprovalForWrites?: boolean;
    /** MCP attachments derived from static↔MCP graph edges at conversion time. */
    mcpNodes?: MCPNodeReference[];
    /**
     * Re-entry semantics. Default (`false`/omitted): append entries on every traversal,
     * so a looping node re-injects each iteration with freshly resolved `${var:…}` values.
     * `true`: inject only on the first traversal of this node **within one logical run**
     * (one user turn). An approval/debug resume of the same run does NOT re-inject; a new
     * user turn on the same conversation DOES, and subflow runs are scoped separately.
     * Tracked in `SharedState.staticInjected`, keyed by `(logicalRunId, nodeId)`.
     * See docs/features/flows/static-node.md#re-entry-semantics.
     */
    injectOnce?: boolean;
}

// Union type for all node params
export type NodeParams = StartNodeParams | ProcessNodeParams | FinishNodeParams | MCPNodeParams | SubflowNodeParams | ResourceNodeParams | SignalNodeParams | StaticNodeParams | HumanNodeParams;

// Resource node (Tier 3) — a config-holder like the MCP node: it represents a
// data artifact in the graph and is never executed. FlowConverter folds its
// binding into the connected Process node's params (`resourceNodes`) exactly
// like mcpNodes; resource edges never become successors.
export interface ResourceNodeProperties {
    name?: string;
    /** 'mcp' = a static resource on an MCP server (boundServer + uri);
     *  'run' = a run-scoped artifact steps produce/consume (runName). */
    scope?: 'mcp' | 'run';
    boundServer?: string;
    /** Resource uri (or uriTemplate) on boundServer, scope 'mcp'. */
    uri?: string;
    mimeType?: string;
    /** Artifact name for scope 'run' — the captureResource / ${res:NAME} name. */
    runName?: string;
}

/** A resource node folded onto a Process node by FlowConverter (Tier 3). */
export interface ResourceNodeReference {
    /** The RESOURCE node's id — resource:read events carry it so the canvas
     *  can light the resource node up, not just the process node. */
    id: string;
    /** 'consume' = resource→process edge (contents injected into the prompt);
     *  'produce' = process→resource edge (output saved under runName). */
    role: 'consume' | 'produce';
    properties: ResourceNodeProperties;
}

// MCP Node Reference (used in ProcessNode)
export interface MCPNodeReference {
    id: string;
    properties: {
        boundServer?: string;
        enabledTools?: string[];
        /** Per-node overrides for server-wide fixed MCP tool arguments. */
        toolParameterPresets?: MCPToolParameterPresets;
        /** Per-tool-call timeout in seconds. -1 or unset = no timeout. */
        toolTimeout?: number;
        /** Extra workspace folders (MCP roots) this node adds to the bound server — see
         *  MCPNodeProperties.roots (issue 46). */
        roots?: string[];
        /**
         * Native MCP resource exposure (issue #239). Mirrors MCPNodeProperties.enabledResources.
         * `undefined` or `'all'` exposes all; `string[]` filters by URI; `[]` disables.
         */
        enabledResources?: string[] | 'all';
    };
}

/** A verified completed native turn and its canonical FLUJO watermark. */
export interface CodexSessionCheckpoint {
    turnId: string;
    historyHash: string;
    seenMessageCount: number;
    totalUsage: NonNullable<CodexSessionMetadata['totalUsage']>;
}

/** Durable Codex SDK thread metadata, scoped to one Process node. */
export interface CodexSessionMetadata {
    checkpoints?: CodexSessionCheckpoint[];
    /** Provider-returned tree identity; ordinary forks may start a new tree. */
    nativeSessionId?: string;
    /** Chat restoration requests a new native branch, never parent mutation. */
    forkRequired?: boolean;
    forkedFrom?: { threadId: string; turnId: string };
    /** Protocol totals permit restart-safe accounting without reading rollout files. */
    totalUsage?: { input_tokens?: number; output_tokens?: number; cached_input_tokens?: number;
        cache_write_input_tokens?: number; reasoning_output_tokens?: number };
    adapter: string;
    provider: string;
    threadId: string;
    configurationHash: string;
    prefixHash: string;
    historyHash: string;
    seenMessageCount: number;
    updatedAt: number;
}

/**
 * Runtime-only authority owned by a higher-level orchestrator (currently the
 * Persona Activity dispatcher). The opaque lease/fencing capability stays in
 * the closure behind `assertCurrent`; it must never be serialized into a
 * conversation, prompt, Flow variable, log, or API response.
 */
export interface FlowExecutionAuthority {
    assertCurrent: () => Promise<void>;
    signal: AbortSignal;
    /**
     * Persona Core-only authorization for runtime-injected MCP nodes. Generic
     * Flow nodes never call this hook, and the capability is never persisted.
     */
    authorizePersonaCoreMcp?: (serverName: string, nodeId?: string) => Promise<void>;
    /** Hold the higher-level lease lock across one authoritative durable write. */
    commitWhileCurrent?: <T>(task: () => Promise<T>) => Promise<T>;
    /**
     * Persona-only mutation capability. The opaque fence stays in the runtime
     * closure; callers receive scoped records plus the one whole-Persona update
     * operation that must share the already-held runtime lock.
     */
    commitPersonaMutation?: <T>(
      task: (context: PersonaActivityMutationContext) => Promise<T>,
    ) => Promise<T>;
    /**
     * One-shot, maintenance-only gateway supplied by the Persona dispatcher.
     * The extractor passes only its output text; identity, evidence, policy and
     * the write fence remain captured in the host-owned closure.
     */
    commitPersonaMemoryMaintenance?: (outputText: string) => Promise<unknown>;
    /**
     * Maintenance-only model-facing proposal gateway. The `remember` tool sends
     * untrusted arguments through this callback; the dispatcher owns evidence
     * validation, limits, idempotency, and the durable candidate write.
     */
    proposePersonaMemoryMaintenance?: (
      proposal: Record<string, unknown>,
    ) => Promise<{ success: boolean; data?: unknown; error?: string }>;
    /** Fetch durable related input only at a transcript-safe runFlow boundary. */
    pollRelatedInputs?: () => Promise<void>;
    /** ACK stable ids only after their messages are durably folded once. */
    acknowledgeRelatedInputs?: (messageIds: readonly string[]) => Promise<void>;
}

export interface PersonaActivityMutationContext {
    persona: Persona;
    /** Absent only for an idle strict-local administrative mutation. */
    activity?: PersonaActivity;
    updatePersona: (next: Persona) => Promise<Persona>;
}

// Shared state (minimized)
/** Where a chat ends: after so many messages, with this one. */
export interface ChatEnd { messages: number; last?: string }

export interface SharedState extends DebuggerStateView {
    executionExtensionOwned?: boolean;
    /** Run-scoped repeated tool-call/result counters. */
    toolRepeatGuard?: import('./toolRepeatGuard').ToolRepeatGuardState;
    /** Consumed by the next Process-node model turn only. */
    temperatureOverrideOnce?: number;
    /**
     * Runtime-only execution fence. `persistConversationState` strips this
     * field and asserts it immediately before every attributed state write.
     */
    executionAuthority?: FlowExecutionAuthority;
    /** Runtime cancellation forwarded to fixed Static MCP calls; never serialized. */
    abortSignal?: AbortSignal;
    /** Runtime-only: what a step does in its own course is written down through it. */
    record?: RunRecord;
    executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
    /**
     * Exact MCP server config names projected from the owning Persona Activity.
     * Runtime-only and installed non-enumerably beside executionAuthority; the
     * compiled-flow cache and FlowConverter use it as an out-of-band allowlist.
     */
    personaCoreAppRefs?: string[];
    /**
     * Present only for a top-level participant conversation driven by the
     * MeetingEngine. The process-node prompt and synthetic meeting controls use
     * this identity; nested subflows deliberately do not receive it.
     */
    meetingParticipant?: {
        protocolVersion: 1;
        meetingId: string;
        participantId: string;
        participantName: string;
        role: 'participant' | 'moderator';
        controlsMode?: 'full' | 'none';
        ultracode?: 'off' | 'on';
        /** The chat this one is shown under: the one of the meeting, or the one that asked for a second opinion. */
        belongsTo?: string;
    };
    /** This is the chat of the meeting with the same id. */
    meetingRoom?: {
        /** Everything up to and with this event of the meeting stands here. */
        heardUpTo: number;
        /** How the meeting is to go, until it begins with the first message. */
        plan?: import('@/shared/types/meeting').MeetingPlan;
        /** Somebody who takes part is an agent with memory, so this chat is only for the person at this machine. */
        withMemory?: true;
        from?: import('@/shared/types/conversationSummary').MeetingOrigin;
    };
    /** Fresh, coordinator-owned action buffer for the current barrier round. */
    meetingTurn?: {
        turnId: string;
        roundId: string;
        actions: MeetingToolAction[];
    };
    /** Stable logical execution id used only for metadata-only statistics. It is
     * preserved while approval/debug is paused, then replaced for a new turn. */
    logicalRunId?: string;
    /** Persisted call-site ordinal cursor for owner-bound Process model steps.
     * The owner still durably deduplicates slots under its private run identity. */
    executionModelStepOrdinals?: {
        logicalRunId: string;
        nextByNode: Record<string, number>;
    };
    /**
     * Additive durable recovery metadata (issue #355). Legacy status values stay
     * authoritative for compatibility; this versioned record supplies the more
     * precise cancellation/interruption/failure classification and safe boundary.
     */
    recovery?: RecoveryRecord;
    /** Recoverable Subflow-node visits owned by this parent conversation. */
    subflowInvocations?: Record<string, SubflowInvocation>;
    /** Unfolded invocation per Subflow node. A completed/folded visit clears its
     *  entry so a later graph loop creates a genuinely new batch. */
    activeSubflowInvocationByNode?: Record<string, string>;
    /** Issue #363: session registry for resumable subflow child conversations.
     *  Maps session identity to tracked child conversationId. Dies with the parent
     *  run; no cross-run leakage. Absent map => old behavior. */
    subflowSessions?: Record<string, {
        version: 1;
        conversationId: string;
        nodeId: string;
        sessionKey?: string;
        visits: number;
        lastUsedAt: number;
        status: 'idle' | 'running' | 'failed';
    }>
    /** On a persisted child conversation, identifies the exact parent lane that
     *  this conversation must satisfy after a retry or continued turn. */
    subflowLane?: RecoveryLaneIdentity;
    /**
     * Static-node injection bookkeeping, keyed by node id; the value is the
     * `logicalRunId` of the run that last injected that node (`'no-run'` when a run
     * has no logical id, e.g. in isolated tests). `injectOnce: true` suppresses a
     * repeat injection only while the stored id equals the current `logicalRunId`,
     * which makes "once" mean *once per logical run* (issue #381): it is persisted
     * with the run state so it survives pause/resume of the same run, while a new
     * user turn gets a fresh id and therefore injects again. Subflow runs have their
     * own SharedState and therefore their own markers.
     * See docs/features/flows/static-node.md#re-entry-semantics.
     */
    staticInjected?: Record<string, string>;
    /** UTC epoch used to measure the logical run across pause/resume boundaries. */
    statisticsRunStartedAt?: number;
    statisticsRunUsageBefore?: UsageTotals;
    /** Prevents a resumed approval/debug request from emitting a second start. */
    statisticsRunStarted?: boolean;
    /** Guards terminal lifecycle emission in reconciliation/error paths. */
    statisticsRunFinished?: boolean;
    /** Display-name snapshots captured once for this logical run. */
    statisticsFlowName?: string;
    statisticsPlannedExecutionName?: string;
    /**
     * Opaque, installation-local fingerprint of the saved flow configuration,
     * resolved once per logical run so before/after revision comparisons are
     * possible without ever persisting the configuration itself.
     */
    statisticsFlowRevisionId?: string;
    // Only tracking info in shared state
    trackingInfo: {
        executionId: string;
        startTime: number;
        nodeExecutionTracker: NodeExecutionTrackerEntry[];
    };
    // Messages are the immutable-under-compaction canonical source of truth.
    messages: FlujoChatMessage[];
    /** The message being streamed right now. Never saved. */
    openMessage?: OpenFlujoChatMessage;
    /** The person's latest "/compact"; honoured by the next model call (#1225). */
    compactionRequest?: ManualCompactionRequest;
    /** Folded history per node and view; what each request sends before its newest messages (#1877). */
    contextCheckpoints?: import('./context/checkpoint').ContextCheckpoints;
    /** Summaries written ahead for the next folds, with the same keys (#1877). */
    preparedFolds?: import('./context/checkpoint').PreparedFolds;
    /** Codex SDK threads persisted with the conversation, keyed by Process node id. */
    codexSessions?: Record<string, CodexSessionMetadata>;
    /** Bounded native Responses windows; never replace canonical messages. */
    responsesSessions?: Record<string, ResponsesSessionState>;
    /** Server-owned anchors for undoing a confirmed per-message restore. */
    revertOperations?: Record<string, {
        messageId: string;
        mode?: 'chat-and-files' | 'files-only' | 'chat-only';
        /** The files went back to how they were at this time. */
        since?: number;
        /** The versions of the chat whose changes went back, when it was not only this one. */
        versions?: string[];
        /** The change that brought the files back, and the one that undid that (`services/earlierFiles`). */
        back?: number;
        undo?: number;
        /** Files another program held, so they did not go back: as the chat names them, and where they are. */
        held?: Record<string, string>;
        /** What the chat still showed afterwards. While that is so, the restore can be undone. */
        chatHead?: ChatEnd;
        /** What was taken out: so many messages, beginning with this one. The log has them. */
        chatTail?: { first: string; messages: number };
        /** The same as every message, in chats of older FLUJO. */
        chatHeadMessageIds?: string[];
        chatTailMessageIds?: string[];
        /** What the steps of the agent had saved before, and its list of tasks, when that was something else. */
        saved?: Pick<SharedState, 'variables' | 'variableSources' | 'todos'>;
        goalBefore?: 'active' | 'achieved';
        teamsBefore?: string[];
        versionBefore?: import('@/shared/types/conversationSummary').VersionOf;
        createdAt: number;
        undoneAt?: number;
    }>;
    /**
     * Latest `ui/update-model-context` payload per MCP App. This is persisted
     * separately from chat messages and injected only into future model wire
     * contexts; an app update overwrites its previous entry.
     */
    mcpAppContexts?: McpAppModelContextMap;
    /** Exact approved remote Skill identities selected for the active user turn. */
    mcpSkillSelections?: McpSkillSelection[];
    // Flow ID needed by some nodes
    flowId: string;
    /**
     * Quick-Chats (issue #61): a self-contained flow definition that travels
     * WITH the conversation state instead of living in the flows store. When
     * present, the engine resolves the flow from this snapshot (bypassing
     * flowService.getFlow); when absent, it falls back to the store lookup by
     * flowId (the unchanged path for every saved flow). Persisted for
     * mode:'conversation' quick chats by the normal persistConversationState
     * path, which is what makes follow-up turns, crash recovery and app
     * restarts work without any temp-flow store or GC. The snapshot is
     * immutable for the life of a Quick Chat. Persona conversations additionally
     * use this field for an Activity-pinned Behavior; a successor Activity may
     * replace it only through runFlow's trusted instruction-context boundary.
     * Removed by the "Save as flow" promotion, after which the conversation
     * behaves like any flow-backed one.
     */
    flowSnapshot?: Flow;
    /** The apps that cannot be used right now, as the talk says it already, and the run that tried them last. */
    missingApps?: Array<import('@/shared/types/mcp/missingApp').MissingApp & { runId?: string }>;
    /** The names of the apps in this chat are those of that time. */
    appNamesAt?: number;
    /** Per-conversation generation overrides (Quick Chat composer controls). */
    modelOverrides?: ConversationModelOverrides;
    /** Generation settings for the outside request whose run is still active. */
    requestModelOverrides?: ConversationModelOverrides;
    /** What a person chose for this chat and the fields above and `requireApproval` cannot say. */
    chosen?: ChosenForChat;
    /** Somebody tries the agent while they build it. */
    isTry?: true;
    /** It is a copy of a chat of another app. */
    broughtIn?: import('@/backend/services/otherChats/types').BroughtInAs;
    branchOf?: import('@/shared/types/conversationSummary').BranchOf;
    versionOf?: import('@/shared/types/conversationSummary').VersionOf;
    /** The person who began this chat, where several people sign in. */
    author?: import('@/shared/types/accounts').Person;
    /** The setup of the next answer. Kept apart while an answer goes on with the one it started with. */
    nextSetup?: NextSetup;
    answer?: AnswerBeingWritten;
    /**
     * The agents with memory that answered in this chat, in that order; an empty text stands for one that was deleted.
     * Messages name them by their place in here. Older messages without a record are of the first one; `null` there
     * says that somebody without memory wrote them.
     */
    memoryAgents?: Array<string | null>;
    /** Active policy is restored from the immutable Flow snapshot at boundaries. */
    behaviorRules?: Flow['behaviorRules'];
    savedBehaviorRules?: Flow['behaviorRules'];
    // Last response from the model
    lastResponse?: string | Record<string, unknown>;
    /** Issue #383: normalized terminal error, kept in sync with `lastResponse`
     *  by `emitErrorOnce()`/the derive fallback so the chat error message +
     *  code survive a page reload. Cleared wherever `lastResponse` is cleared
     *  for a new turn. */
    lastError?: NormalizedChatError;
    /** Issue #383: per-run dedupe guard so the (now several) terminal error
     *  paths cannot double-emit an `error` event for the same run. Cleared
     *  alongside `lastError`/`lastResponse` at the start of a new turn. */
    errorEventEmitted?: boolean;
    /**
     * Tier 2c (named variables): a run-scoped scratchpad of string values a node
     * can CAPTURE (`captureVariable`) and any later step can INJECT via
     * `${var:NAME}` in its prompt / isolatedPrompt / subflow input. Seeded from
     * FlowRunInput.variables at run start. Persists with the conversation for a
     * top-level run (plain serializable field), and dies with an ephemeral child
     * run (never written back to the parent — see SubflowNode capture gotcha).
     * Plaintext and run-scoped: NOT config and NOT secrets (distinct from
     * `${global:VAR}`, which is storage-backed, encrypted, and never on the
     * prompt path). Resolved by resolveRunVars.ts.
     */
    variables?: Record<string, string>;
    /**
     * Issue #259 (`todo` tool): a run-scoped task list a node's model can
     * CREATE/UPDATE via the synthetic `todo` tool when the node opts in
     * (`enableTodoTool`). Plain JSON-serializable, so it persists with the
     * conversation (persistConversationState), survives wire-only compaction
     * (compaction never touches SharedState) and is re-injected into the system
     * prompt each turn by ProcessNode.prep. NOT seeded for child runs, so spawned
     * workers cannot scribble over the parent's plan (non-inheritance AC).
     */
    todos?: TodoItem[];
    /** #1706: this list is shared with the family (a parent handed it down, or an item follows a child), so every step offers `todo` and shows it. */
    familyTodos?: true;
    /** #1706: `/ultracode on` keeps workflows on for this chat (read from the chat's setting at each run). */
    ultracodeChat?: 'on';
    /** #1706: the person typed "ultracode" in this turn's message, so this turn offers workflows. */
    ultracodeTurn?: boolean;
    // MCP context for tool handling
    mcpContext?: MCPContext;
    /** Issue #239: the MCP node references for the currently executing ProcessNode.
     *  Set in ProcessNode.prep() and read by runFlow.ts when calling processToolCalls
     *  so native resource tools (list_mcp_resources, native read_resource) receive
     *  the correct server context. Cleared / overwritten on each node transition. */
    currentMCPNodes?: MCPNodeReference[];
    /**
     * Every tool name the current Process node offered on its latest turn, including
     * handoff and other by-name tools. Rewritten by ProcessNode.prep() and enforced
     * at dispatch. Persisted so an approval resume checks the same offer. Unlike
     * toolNameMap, which keeps earlier steps' tools decodable, this holds one step.
     */
    offeredToolNames?: string[];
    /** The models this run may use: its flow's list narrowed by its parent run's. */
    allowedModels?: string[];
    /**
     * `outside-app` while another app uses this flow as its model through /v1,
     * inherited by the runs it starts. Set on every entry by the pre-run checks.
     */
    modelCaller?: ModelCaller;
    /** The mark of the linked machine that set this run going, set on every entry beside `modelCaller`. */
    linkedMachine?: string;
    /** The person this run is done for, set on every entry. It goes on for the same one. */
    startedBy?: string;
    /** The person who set this chat up on the start page. What they choose in it counts for their next new chat. */
    begunBy?: string;
    /** Who wrote each run variable, for conditions that demand a source. */
    variableSources?: Record<string, RecordedVariableSource>;
    /** The connected tools model steps may use, from the latest decision. */
    allowedToolNames?: string[];
    /** The limit of the run that started this subflow, which it cannot widen. */
    inheritedAllowedToolNames?: string[];
    /** What was decided and why, newest last. */
    decisionLog?: FlowDecision[];
    /** Every model this user turn sent a request to, or tried to, by model id. */
    modelsUsed?: string[];
    /** The model of the latest Process step of this user turn, which a model that only judges a Decision never is. */
    answeringModelId?: string;
    /**
     * A Static node waiting for a person, and where it continues. Saved with the
     * conversation, so the wait survives a restart. The arguments are kept because
     * what runs after an approval must be exactly what the person saw.
     */
    staticHold?: StaticHold;
    /** A Human step that waits for a person, or whose answer the node has not applied yet. */
    humanTask?: HumanTaskState;
    /** The latest Human step answers of this conversation, newest last, for the record. */
    humanTaskLog?: Array<Pick<HumanTaskDecision, 'decisionId' | 'outcome' | 'decidedAt' | 'channel' | 'valueDigest' | 'answeredOn'> & {
      requestId: string;
      nodeId: string;
      candidateDigest: string;
    }>;
    /**
     * Synthetic tools (`read_resource`, `list_mcp_resources`) that have been
     * armed at any point in this conversation.
     *
     * These two tools used to be armed LAZILY — read_resource the first turn a
     * `flujo://run/` URI appeared on the wire, list_mcp_resources whenever a live
     * `resources/list` probe happened to succeed. Both decisions could flip
     * mid-conversation, and because the tool block serializes AHEAD of the
     * messages, a flip invalidates 100% of the provider's prefix cache for that
     * turn (#89). Recording the arming here makes it MONOTONE: once a synthetic
     * tool has been offered on this conversation it keeps being offered, even if
     * the triggering condition transiently disappears (e.g. a server's resource
     * listing fails on a later turn). Combined with the front-loaded arming
     * decision in ProcessNode.prep, the tool block is byte-stable for the life of
     * a run. Plain string[] so it persists with the conversation.
     */
    armedSyntheticTools?: string[];
    /**
     * Deferred MCP tools the model loaded with `search_tools` or ran with
     * `call_tool` (#1448), by model-facing name, sorted. Once loaded a tool
     * keeps its full description for the rest of the conversation, so the tool
     * block only grows (prompt cache). Plain string[] so it persists.
     */
    loadedDeferredTools?: string[];
    /**
     * MCP tools dynamically learned/registered by the model via `register_tools`,
     * stored in sorted order so they persist with the conversation and are
     * advertised directly by their proper tool name with full schemas on
     * subsequent turns.
     */
    learnedTools?: import('./toolLoading/learnedTools').LearnedToolEntry[];
    /**
     * Runtime-only: the current step's deferred-tool and code-mode catalog,
     * set by ProcessNode.prep as a non-enumerable property so it is never
     * persisted or cloned. Missing after a restart; the executors rebuild it.
     */
    stepToolCatalog?: import('./toolLoading/toolLoadingExecutors').StepToolCatalog;
    /**
     * Frozen system-prompt string per process node, captured on first render of
     * a conversation and re-sent byte-identically thereafter (#249). Keyed by
     * nodeId because one run can visit multiple process nodes via handoffs.
     * Persisted with the conversation state (plain serializable field, like
     * armedSyntheticTools). Freezing the system prompt makes it a stable
     * provider cache prefix; drift in `${resource:}` / `${kv:}` pills does not
     * change it (#1333).
     */
    frozenSystemPrompts?: Record<string, string>;
    /**
     * The model and guidance level each step's instructions were built with
     * (#1701). A step without an entry froze its prompt before guidance levels
     * and counts as Full. Cleared together with `frozenSystemPrompts`.
     */
    frozenSystemPromptGuidance?: Record<string, import('./systemPromptFreeze').FrozenPromptGuidance>;
    // Current node ID for stateful execution
    currentNodeId?: string;
    // Flag to indicate if handoff was requested
    handoffRequested?: {
        edgeId: string;
        targetNodeId?: string;
    };
    /**
     * Hand-off calls of the last model turn refused because their required brief
     * was empty, each with the tool error that answers it (#1701). The run answers
     * them like ordinary calls and asks the model again; it never routes through them.
     */
    refusedHandoffs?: Record<string, string>;
    /**
     * Runtime-only call/return marker for a Process -> terminal Subflow handoff.
     * A one-way Subflow with no explicit successor is semantically a sub-agent:
     * after its child flow completes it returns to the Process node that actually
     * invoked it. The marker is caller-specific (so several Process nodes may
     * share one terminal Subflow), survives debug/approval persistence, and is
     * cleared on the next graph transition. Sequential Subflows never set it.
     */
    pendingSubflowReturn?: SubflowReturn;
    handoffInput?: HandoffInput;
    // Conversation ID for tracking multiple conversations
    conversationId?: string;
    // Current status of the conversation execution.
    // 'capped' (issue #253): the run hit a Process node's agentic-turn budget and
    // landed gracefully with a forced text-only summary. It is a SUCCESS-like
    // terminal state (distinct from 'error'), so captureVariable/lastOutput
    // chaining still fires on the summary content.
    status?: 'running' | 'awaiting_tool_approval' | 'paused_debug' | 'completed' | 'error' | 'capped';
    // Graceful-landing bookkeeping (issue #253).
    // `forceSummaryTurn` is a one-shot directive set by runFlow when the turn cap
    // fires: the next ProcessNode.prep strips all tools so the model can only
    // produce a text summary. Cleared once the summary turn completes.
    forceSummaryTurn?: boolean;
    // #1419: the Process node handed off to Finish without an answer. Its next
    // step runs once more with no tools and asks for the answer as text; then
    // the run follows `edgeId` to Finish. Cleared when that step ends, and at
    // the start of every run, so it can never outlive one request.
    finishAnswerTurn?: { nodeId: string; edgeId: string };
    // True once the run landed at the turn cap; carried onto the run result.
    capped?: boolean;
    // Problems a step reported with report_problem in this run (#1701), and how
    // many distinct ones did not fit. Reset at the start of every run.
    problemReports?: import('@/shared/types/execution/problemReport').ProblemReport[];
    problemReportsLeftOut?: number;
    // Set when an unattended step still did not hand off after its reminder and
    // the run ended there (#1701). Reset at the start of every run.
    stalled?: { nodeId: string };
    // Why the run was capped: a step's round budget, or the run limit (#1701).
    cappedReason?: import('@/shared/types/plannedExecution/plannedExecution').RunCappedReason;
    // Per-Process-node effective agentic-turn cap, resolved by ModelHandler and
    // written back in ProcessNode.post, keyed by node id. runFlow reads it to
    // drive the per-node turn counter on the request/response tool loop.
    turnBudgets?: Record<string, number>;
    // Questions, forms and approvals of a run that waits for a person, and the answers it got.
    pendingInputs?: import('./pendingInputs').PendingInput[];
    pendingInputAnswers?: import('./pendingInputs').PendingInputAnswer[];
    // The helper chat behind an open call of this chat, so that the call goes on with that chat after a restart.
    helperCalls?: Record<string, string>;
    // What the current step asked a linked machine and has no whole answer to yet.
    linkedAsk?: import('./linkedAsk').LinkedAsk;
    // Open calls of `fleet_ask` that can be made once more after a restart, by their id.
    linkedCalls?: Record<string, import('./linkedAsk').LinkedCall>;
    // Open calls that a linked machine works on: tools of the one that asked for this run, and `fleet_ask`. After a restart they are made again.
    callsElsewhere?: string[];
    // The agents that hear what this chat came to when it has ended.
    resultFor?: import('./bringResult').ResultReceiver[];
    // How often the AI of the current step gave no answer in a row, and since when.
    unanswered?: { tries: number; since: number };
    // FLUJO was closed in the middle of this run, or the chat was deleted in it. The AI and the person are told when it goes on.
    wasClosed?: true | 'deleted';
    // The words the AI was writing when the chat was deleted. They stand in the chat again when it is back.
    cutOffMessage?: FlujoChatMessage;
    // Calls a person allowed that could not run because FLUJO was restarted. Each passes the approval once.
    allowedCalls?: Array<{ name: string; arguments: string }>;
    // What a person did not allow this chat's agent, with the run they said it in: that run does not ask again.
    declinedPermissions?: Partial<Record<import('@/shared/agentPermissions').AgentCapability, string>>;
    // Tool calls awaiting user approval
    pendingToolCalls?: HeldToolCall[];
    // Flag to indicate if cancellation was requested
    isCancelled?: boolean;
    /** The last answer of a person to the end of the work here. Sent again, it changes nothing. */
    answerToEnd?: string;
    /** Why the work had ended before the person let it begin again, for when they take that back. */
    endBefore?: Pick<SharedState, 'lastError' | 'lastResponse' | 'recovery'>;
    // --- Added fields for UI listing ---
    title: string;
    /**
     * The title FLUJO made: from the first message, or the name of the automation. While it is still the title of a
     * person's chat, the AI that answers may name the chat. Empty once a person named it.
     */
    firstWordsTitle?: string;
    createdAt: number; // Timestamp (Date.now())
    updatedAt: number; // Timestamp (Date.now())
    /** Timestamp of the most recent user-role message. Used by the sidebar to
     *  sort conversations by user activity, not AI response activity. Optional
     *  for backward-compatibility with persisted conversations that lack it. */
    lastUserMessageAt?: number;

    // --- Debugger Fields ---
    /** Indicates if the flow is currently running in debug mode. */
    debugMode?: boolean;
    /** Stores the sequence of steps taken during execution for debugging. */
    executionTrace?: DebugStep[];
    /** Whether this chat asks before a tool runs; `chosen.level` says when it only
     *  asks where it matters. Read and written through approvalSetting.ts. */
    requireApproval?: boolean;
    /** Unattended execution (issue #218/#339), derived for this run solely from
     *  its invocation source. When true, a Process node that ends its turn on
     *  plain text is driven forward along its single non-returning successor
     *  instead of silently completing the run. Runtime-only: persisted flow
     *  definitions cannot override this value. */
    unattended?: boolean;
    /** Node IDs with an active breakpoint (used by the visual debugger). */
    breakpoints?: string[];
    /** The node we most recently paused at for a breakpoint, so a resume from it does not immediately re-break. */
    lastBreakNodeId?: string;
    /**
     * One-shot request made by the live "Attach debugger" control. Unlike the
     * legacy `'*'` breakpoint sentinel, this does not overwrite authored
     * breakpoints and is checked at every safe runtime boundary (after a model
     * turn, after tools, and before the next node).
    */
    debugPauseRequested?: boolean;
    /** One-shot marker for a pause that ended: an approval was given, or the
     * debugger continued. The status already says `running` for other clients,
     * and the next runFlow call goes on with the same logical run. */
    resumesPausedRun?: boolean;
    /** The run of this conversation holds other work back while it works (FlowRunInput.superExclusive). */
    superExclusive?: boolean;
    /**
     * An action already produced by a node but deliberately not applied yet
     * because the debugger paused after the completed model turn. Resuming
     * consumes this action without invoking the model a second time.
     */
    debugPendingAction?: {
        action: string;
        nodeId?: string;
        phase: 'after-model';
    };
    /**
     * Tool calls a Process node's model just produced that are waiting to be
     * executed, captured ONLY while single-stepping in the debugger. It lets a
     * step pause *before* running the tools (so the user can inspect the model's
     * tool calls); the next step executes them at the top of the loop and pauses
     * *after* the results come back. Unset during normal (non-debug) runs.
     */
    debugPendingToolCalls?: OpenAI.ChatCompletionMessageFunctionToolCall[];
    /** Structured before/after cursor rendered by the visual debugger. */
    debugBoundary?: DebugBoundary;
    /** Monotonic sequence for debugBoundary within this conversation. */
    debugBoundaryCounter?: number;

    /**
     * Maps each model-facing MCP tool name (mcp_<slug>_<hash>, see toolNamespace.ts)
     * back to its (server, tool). Populated when tools are bound for a Process node
     * and persisted so a tool-approval resume (a separate request) can still decode
     * the call. Legacy `_-_-_SERVER_-_-_TOOL` names decode without this map.
     * `timeout` is the source MCP node's per-call timeout in seconds (-1 or
     * unset = none).
     */
    toolNameMap?: Record<string, { server: string; tool: string; timeout?: number; nodeId?: string; clientGeneration?: number; schemaHash?: string; annotations?: ToolAnnotations; requiresApproval?: boolean; uiResourceUri?: string; presetArgs?: Record<string, unknown>; context?: ToolReferenceContext }>;

    /**
     * Maps each handoff tool's model-facing name (`handoff_to_<slug>`, see
     * handoffNaming.ts) back to its target node id. Handoff tool names no longer
     * embed the node UUID (issue #38, Item A), so routing in
     * ProcessNode.processHandoffToolCalls decodes the call through this map.
     * Repopulated whenever a Process node generates its handoff tools; a
     * tool-approval resume reads the persisted map. Legacy `handoff_to_<uuid>`
     * names (from conversations paused before this change) still decode by
     * stripping the prefix.
     */
    handoffNameMap?: Record<string, string>;
    /** Target node types keyed by node id, populated alongside handoffNameMap so
     *  transition handling can enforce target-specific runtime contracts. */
    handoffTargetTypes?: Record<string, string>;
    /**
     * Model-facing `call_subflow_<slug>` tool name -> target Subflow node id
     * (issue #385, deferred Part B of #359). Populated alongside
     * handoffNameMap whenever a Process node generates its tool set, but kept
     * in a SEPARATE map: a `call_subflow_*` call is dispatched to
     * subflowToolInvocation.executeSubflowToolCall (runs the target's lanes
     * inline and returns JSON) rather than to processHandoffToolCalls (which
     * only ever matches `handoff_to_*` and transitions the graph).
     */
    subflowToolNameMap?: Record<string, string>;
    /** Persona-authorized call_behavior_* registry, separate from graph Subflows. */
    behaviorToolRegistry?: import('./handlers/behaviorToolInvocation').BehaviorToolRegistry;
    /** Model-facing start_subflow_* tool name -> detached target node id. */
    subflowDetachedToolNameMap?: Record<string, string>;
    /** Durable task handles launched while this conversation was active. */
    launchedTaskIds?: string[];
    /** Process that can handle worker replies after the graph reaches Finish. */
    subflowOrchestratorNodeId?: string;

    // --- Token / cost accounting (aggregated from per-message usage) ---
    /** Running totals of token usage and estimated cost for this conversation. */
    usage?: UsageTotals;

    /**
     * Depth of this run in the subflow-call tree (0 for a top-level run). Set by
     * runFlow from FlowRunInput.depth; a SubflowNode passes runDepth + 1 to the
     * child run. Together with `callerFlowIds` it tells runFlow when flows start
     * each other in an endless circle.
     */
    runDepth?: number;
    /** The agents above this run, from the top one to the one that started it: ids of flows and of agents with memory. */
    callerFlowIds?: string[];

    /**
     * Conversation id of the run that spawned this one (subflow child runs).
     * Cancellation propagates DOWN the run tree through this link: runFlow's
     * loop guard walks the ancestor chain and stops the child once any
     * ancestor's isCancelled flag is set (issue #109). Unset for top-level runs.
     */
    parentRunId?: string;
    /** Parent run generation, preventing late replies from entering a newer run. */
    parentLogicalRunId?: string;

    /**
     * Conversation-level parent link (issue #182): the conversationId of the
     * conversation that spawned this one (subflow child conversations). This is
     * the conversation-record equivalent of `parentRunId` (set on the same
     * subflow-invocation path), surfaced explicitly so the chat sidebar can
     * render Flow->Subflow->... chains without reverse-engineering run internals.
     * Additive/optional: a conversation without it renders as a root, so no
     * migration of existing db/conversations/*.json is needed. `parentRunId`
     * still drives cancellation ancestry; this field is purely for the sidebar.
     */
    parentConversationId?: string;

    /**
     * Top-level conversation of this chain (issue #182): computed eagerly at
     * creation as `parent.rootConversationId ?? parent.conversationId`, so the
     * sidebar can bucket a whole chain by root in O(1) without walking the
     * ancestor chain on every list request. Unset (or equal to its own id) for
     * a top-level conversation.
     */
    rootConversationId?: string;

    /**
     * Where this conversation originated (issue #113/#339). Set by runFlow from
     * the first required FlowRunInput.source and preserved across later resume
     * boundaries; per-invocation behavior uses FlowRunInput.source directly.
     * Surfaced read-only by GET /api/runs/active. Optional only for persisted
     * legacy states created before the invocation-context contract existed.
     */
    source?: FlowInvocationSource;

    /**
     * Safe persisted attribution stamped by the trusted Persona dispatcher.
     * It identifies the leased Activity and immutable Behavior revision but
     * never contains holder ids, lease ids, or fencing capabilities.
     */
    personaAttribution?: PersonaAttribution;

    /**
     * Capability-free Persona identity/mission prefix, frozen for one owning
     * top-level Activity. It is durable for approval/debug/crash recovery but
     * is deliberately not part of SubflowNode prep inputs, so a structural
     * child may retain causal attribution without inheriting Persona identity.
     */
    personaInstructionContext?: PersonaInstructionContext;

    /**
     * Non-authoritative Chat UI target for a fresh Persona conversation. This
     * is deliberately separate from `personaAttribution`: selecting a Persona
     * does not own a conversation or grant runtime authority. The trusted
     * dispatcher replaces this draft intent with the full attribution triple
     * after it claims an Activity and resolves an immutable Behavior revision.
     * Strict-loopback conversation routes are the only writers/readers.
     */
    personaTargetId?: string;

    /**
     * Plain Chat target choice captured before the first Persona turn. `primary`
     * means the Persona's Main role; any other value names one of its specialist
     * Behaviors. This is routing preference only, never execution authority.
     */
    personaBehaviorSlotKey?: string;

    /**
     * Non-identifying tombstone for a retained conversation whose Persona was
     * deleted under the anonymize policy. Archived Persona conversations remain
     * trusted-local evidence and can be renamed or deleted, but never executed,
     * resumed, retargeted, or treated as an ordinary Flow conversation.
     */
    personaArchived?: true;

    /**
     * For scheduler-originated runs (source === 'schedule'): the planned
     * execution id that fired this run (issue #113). Unset otherwise.
     */
    plannedExecutionId?: string;

    /**
     * Event-chain depth of this run (issue #116/#117). 0 for an organic run
     * (chat/API/manual, or any scheduled/webhook/file/poll fire); +1 per
     * flow-event hop. Threaded in from FlowRunInput.chainDepth so a `signal`
     * node mid-run (SignalNode.post) can stamp the emitting run's depth onto the
     * event it publishes, and a subflow child inherits the parent's depth. The
     * downstream `flow-event` trigger increments it and enforces maxChainDepth,
     * breaking runaway A→B→A loops. Distinct from runFlow's subflow `runDepth`.
     */
    chainDepth?: number;

    /**
     * What a call that needs a person does in this run (issue #115): 'auto' and
     * 'pause' wait for the answer, 'fail' ends the run with a structured
     * approval-required error. Threaded in from FlowRunInput.onApprovalRequired and persisted so
     * a resumed 'pause' run keeps re-pausing on later tool calls. Default 'auto'.
     */
    onApprovalRequired?: 'auto' | 'fail' | 'pause';

    /**
     * A sub-flow cannot pause on its own, so it asks for approval live, in this
     * conversation: the one whose chat the person is viewing (#1284).
     * Runtime-only; inherited from the parent run.
     */
    approvalConversationId?: string;

    /**
     * True for a transient run (subflow child, future scheduler runs): this
     * state must NEVER reach the conversations/* store, so it never appears in
     * the chat sidebar. The policy travels ON the state and is enforced inside
     * persistConversationState (the single chokepoint) — call-site guards
     * proved leaky (a Claude-adapter incremental persist wrote a subflow child
     * to disk). Set by runFlow from FlowRunInput.mode; never unset.
     */
    ephemeral?: boolean;

    /**
     * Transient emit callback for execution events, attached for the duration
     * of a single step by the engine. NOT persisted (functions are dropped by
     * JSON serialization and it is deleted after each step).
     */
    emit?: EmitFn;
}


// Handoff tool information
export interface HandoffToolInfo {
    edgeId: string;
    targetNodeId: string;
    targetNodeLabel: string;
}

// Tool definition
export interface ToolDefinition {
    name: string;
    /** The step offering this tool requires a person to approve each call. */
    requiresApproval?: boolean;
    originalName?: string;
    /** Source MCP server, used to decode the model-facing name back to (server, tool). */
    server?: string;
    /** MCP node that advertised this tool, for per-node confinement. */
    nodeId?: string;
    /** Per-call timeout in seconds from the tool's MCP node (-1 = no timeout;
     *  unset = none). Carried into SharedState.toolNameMap. */
    timeout?: number;
    description?: string;
    inputSchema: Record<string, unknown>;
    /** Issue #255 — identity captured at advertise time; copied into
     *  SharedState.toolNameMap so a stale dispatch can be detected. */
    clientGeneration?: number;
    schemaHash?: string;
    /** Server-declared MCP safety hints, preserved for agentic adapters. */
    annotations?: ToolAnnotations;
    /** MCP Apps UI resource declared on this tool definition. */
    uiResourceUri?: string;
    /** Fixed arguments hidden from the model-facing input schema. */
    presetArgs?: Record<string, unknown>;
    context?: ToolReferenceContext;
}

/** Execution context used to resolve dynamic references in fixed tool args. */
export interface ToolReferenceContext {
    conversationId?: string;
    flowId?: string;
    nodeId?: string;
    modelId?: string;
    appId?: string;
}

// MCP Context
export interface MCPContext {
    server: string;
    availableTools: ToolDefinition[];
}

// Tool call information
export interface ToolCallInfo {
    name: string;
    args: Record<string, unknown>;
    id: string;
    result: string;
    /** Normalized tool outcome used by the repeated-call escape hatch. */
    exitCode?: 0 | 1;
}

// Error details
export interface ErrorDetails {
    message: string;
    name?: string;
    type?: string;
    code?: string;
    param?: string;
    status?: number;
    /** Whether it ends without anybody doing something, when the error itself knows. */
    transient?: boolean;
    stack?: string;
    /** Why a model of another machine could not answer, for the person's language (#1967). */
    fleet?: import('@/shared/fleetModels').FleetErrorText;
}

// Base prep result
export interface BasePrepResult {
    nodeId: string;
    nodeType: NodeType;
}

// StartNode prep result
export interface StartNodePrepResult extends BasePrepResult {
    nodeType: 'start';
    systemPrompt: string;
}

// ProcessNode prep result
export interface ProcessNodePrepResult extends BasePrepResult {
    nodeType: 'process';
    /** Identity only; Native admission resolves the plan from the frozen root. */
    flowId?: string;
    /** Non-enumerable preparation field, checked against the immutable plan. */
    nativeFlowSnapshot?: Flow;
    currentPrompt: string;
    systemPromptPolicy?: 'stable' | 'per-turn';
    /** The guidance level of the instructions this turn sends (#1701). */
    guidanceLevel?: import('@/shared/types/model/guidanceChoice').GuidanceLevel;
    boundModel: string;
    /** Detached model and catalog generation admitted before preparation effects. */
    modelCatalogAdmission?: import('@/backend/services/model/catalogAdmission').ModelCatalogAdmission;
    /** MCP bindings admitted during prep; model dispatch must not reread mutable node params. */
    mcpNodesForDispatch?: MCPNodeReference[];
    modelDisplayName?: string;
    availableTools?: ToolDefinition[];
    /** The step's model makes pictures or videos and was offered none of the tools the step has (mediaModelSteps.ts). */
    toolsLeftOut?: true;
    mcpContext?: MCPContext;
    messages: FlujoChatMessage[]; // Use timestamped type
    /** Runtime-only: what stands for the messages of the chat that are not in `messages`, and where they are. */
    history?: import('./context/wireContext').StepHistory;
    /** The scoped view actually sent to the model when `inputMode` is not
     *  'full-history'. `messages` above stays the lossless threaded history (it
     *  is written back to SharedState by post); this narrows only what the
     *  provider sees. Unset ⇒ the model sees `messages` verbatim. */
    wireMessages?: FlujoChatMessage[];
    /** Ephemeral turn-only trailing notices (e.g. current task list) appended
     *  on the provider wire without marking the node as scoped or entering
     *  session-resume watermarks. */
    ephemeralWireMessages?: FlujoChatMessage[];
    toolCalls?: ToolCallInfo[];
    /** Conversation id, forwarded so self-orchestrating adapters can surface
     *  mid-run tool-approval prompts on the conversation's event stream. */
    conversationId?: string;
    /** Metadata-only logical run id for model/tool attribution. */
    runId?: string;
    /** When this run asks before a tool runs. */
    approvalLevel?: ApprovalLevel;
    /** Approval behavior forwarded to adapters which execute their own tool loop. */
    onApprovalRequired?: 'auto' | 'fail' | 'pause';
    /** A sub-flow's approval card shows in this conversation. */
    approvalConversationId?: string;
    /** Unattended run (issue #258): forwarded so the synthetic `question` tool
     *  degrades to a tool-error instead of blocking for an answer. */
    unattended?: boolean;
    /** Graceful landing (issue #253): set from SharedState.forceSummaryTurn when
     *  the turn cap fired. When true, execCore sends NO tools so the model can
     *  only produce a final text summary. */
    forceSummaryTurn?: boolean;
    /** #1419: set from SharedState.finishAnswerTurn. The step sends no tools,
     *  ends with FINISH_ANSWER_INSTRUCTION on the wire and returns
     *  FINAL_RESPONSE_ACTION, so runFlow can go on to Finish. */
    finishAnswerTurn?: boolean;
    /** Debugger model-input visualization (issue #153). Computed in prep (where
    *  the threaded/folded/scoped views are all in scope) and promoted onto the
    *  DebugStep by FlowExecutor. Populated only when the run is in debug mode /
    *  the execution tracker is on; unset otherwise so normal runs pay nothing. */
    modelInput?: ModelInputSnapshot;
    /** Issue #167 (Phase 2 of #162): every per-model-call wire snapshot this
     *  node produced during the visit, in call order (see DebugStep.modelInputs).
     *  `modelInput` above is the first/representative entry. Same debug gate. */
    modelInputs?: ModelInputSnapshot[];
    /** Always-available structural snapshot used by the durable Chat model-turn
     * archive. Kept separate from debugger state so normal runs stay trace-free. */
    modelInputForArchive?: ModelInputSnapshot;
    /** False for ephemeral child runs, whose state must never reach Chat storage. */
    archiveModelTurns?: boolean;
    /** Durable Codex session for this node and a state-owned replacement hook. */
    codexSession?: CodexSessionMetadata;
    onCodexSessionChange?: (session: CodexSessionMetadata | undefined) => void;
    responsesSession?: ResponsesSessionState;
    onResponsesSessionChange?: (session: ResponsesSessionState | undefined) => void;
    /** Immutable Behavior policy restored with the authoritative Flow snapshot. */
    behaviorRules?: Flow['behaviorRules'];
    /** Runtime-only guard checked before provider and tool dispatch. */
    executionAuthority?: FlowExecutionAuthority;
    executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
    /** Runtime-only reservation against SharedState's run-bound ordinal cursor. */
    takeModelStepOrdinal?: () => number;
    /** Records a fallback policy member as it is tried. Not enumerable, like the ordinal. */
    recordModelUsed?: (modelId: string) => void;
    /** Non-enumerable: the step's deferred-tool and code-mode catalog (#1448). */
    toolCatalog?: import('./toolLoading/toolLoadingExecutors').StepToolCatalog;
    /** Non-enumerable: records deferred tools the model loaded (#1448). */
    markToolsLoaded?: (names: readonly string[]) => void;
    /** Non-enumerable: records MCP tools dynamically learned via `register_tools`. */
    registerLearnedTools?: (server: string, tools: readonly string[]) => void;
    record?: RunRecord;
    /** #1226: the step's own tool result size limit and where moved results are kept. */
    toolResults?: import('@/shared/toolResultLimit').StepToolResults;
    /** Runtime-only run cancellation forwarded to the in-flight model call. */
    abortSignal?: AbortSignal;
    /** Safe actor attribution paired with executionAuthority for fail-closed writes. */
    personaAttribution?: PersonaAttribution;
    /** One logical model-turn override armed by the repeated-tool guard. */
    temperatureOverride?: number;
    /** Per-conversation generation overrides (Quick Chat composer controls). */
    modelOverrides?: ConversationModelOverrides;
    /** Public request ceiling, kept separate so a Process-step override cannot replace it. */
    maxTokensCeiling?: number;
}

// FinishNode prep result
export interface FinishNodePrepResult extends BasePrepResult {
    nodeType: 'finish';
    messages: FlujoChatMessage[]; // Use timestamped type
}

// MCPNode prep result
export interface MCPNodePrepResult extends BasePrepResult {
    nodeType: 'mcp';
    mcpServer: string;
    enabledTools?: string[];
    /** Node-level workspace folders (MCP roots) to overlay on the bound server (issue 46). */
    nodeRoots?: string[];
    conversationId?: string;
    signal?: AbortSignal;
}

/** How a step writes down what it does while it still runs, so that a crash never hides it. */
export interface RunRecord {
    /** The messages the step has added so far reach the chat and its log now, not when it ends. */
    messages(): void;
    /**
     * The messages so far, and that these calls begin now, have ended with the results the chat holds, or failed so that
     * nobody knows what they did. It is on disk when this returns. False when the calls only read, so nothing is kept of them.
     */
    toolCalls(
        calls: OpenAI.ChatCompletionMessageFunctionToolCall[],
        phase: 'before' | 'completed' | 'unknown',
        options?: { effects?: RecoveryToolEffect[]; durability?: 'logged' | 'durable'; remembers?: StepMemory },
    ): Promise<boolean>;
}

// SubflowNode prep result
export interface SubflowNodePrepResult extends BasePrepResult {
    /** Parent's verified immutable executable closure; never looked up on replay. */
    parentFlowSnapshot?: Flow;
    nodeType: 'subflow';
    /** Runtime-only cancellation for an independently running child task. */
    abortSignal?: AbortSignal;
    /** The caller's own tool call that waits for this sub-flow. */
    toolCallId?: string;
    subflowId?: string;
    /** Explicit prompt passed into the subflow (set only when the node has a
     *  promptTemplate override). Mutually exclusive with `messages`. */
    inputText?: string;
    /** Sanitized parent conversation passed into the subflow (the default when
     *  there is no promptTemplate override). FLUJO plumbing — system prompt and
     *  tool calls/results — is stripped so the child runs with genuine context
     *  and injects its own system prompt. In 'latest-message' inputMode this is
     *  narrowed to just the most recent user instruction (issue #74). */
    messages?: FlujoChatMessage[];
    /** This run's depth in the subflow-call tree (parent depth + 1). */
    depth: number;
    /** The parent run's event-chain depth (issue #117), passed unchanged to the
     *  child so a `signal` node inside the subflow emits at the parent chain's
     *  depth (a subflow call is not an event hop). Keeps maxChainDepth effective
     *  for signals nested in subflows. */
    chainDepth?: number;
    /** Parent conversation id, for nesting provenance. */
    parentRunId?: string;
    parentLogicalRunId?: string;
    parentCancelled?: () => boolean;
    /** The level of the parent run; a child asks through the same gate (#1284). */
    requireApproval?: ApprovalLevel;
    /** Where the child asks for approval live: the conversation the person views. */
    approvalConversationId?: string;
    /** The parent run's no-approver outcome, passed unchanged to the child. */
    onApprovalRequired?: 'auto' | 'fail' | 'pause';
    /** The parent run's planned-execution id (issue #220), passed unchanged to
     *  each child run so a persisted sub-flow conversation inherits the parent's
     *  wave membership instead of falling into the "Ad-hoc" bucket. Undefined for
     *  ad-hoc parent runs (no wave), which keeps the child ad-hoc too. */
    plannedExecutionId?: string;
    /** Safe actor attribution inherited by a structural child run. */
    personaAttribution?: PersonaAttribution;
    /** Runtime-only Persona lease authority inherited by a structural child. */
    executionAuthority?: FlowExecutionAuthority;
    executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
    /** Public generation settings for this request, inherited by every structural child. */
    requestModelOverrides?: ConversationModelOverrides;
    /** Whether the child run's events are folded into the parent conversation
     *  (outputMode 'steps', the default) or hidden ('final-only'). */
    showSteps: boolean;
    /** Debugging (issue #125): when true, the single-child run is executed in
     *  runFlow `mode: 'conversation'` so it persists as its own sidebar
     *  conversation; otherwise it runs ephemerally. Applied per parallel lane
     *  too (issue #156 defect 1) — each spawn/fan-out/map lane persists as its
     *  own sidebar conversation when enabled. */
    persistConversation?: boolean;
    /** The parent run's emit (captured from sharedState during prep): child
     *  events are forwarded through it onto the PARENT's channel/log with
     *  depth + 1. Transient — stripped from debug snapshots, never persisted. */
    emit?: EmitFn;
    /** Display name of the child flow (for subflow:start events / attribution). */
    subflowName?: string;
    /** Display name of this node (for subflow event attribution). */
    nodeName?: string;
    /** Resolved child-job queue. Present for ordinary one-child execution and
     *  repeated model handoffs alike. Deprecated fan-out/map configurations are
     *  normalized here for saved-flow compatibility. */
    lanes?: SubflowLanePlan[];
    /** True when prep resolved this node in map-over-list mode (Tier 2a). Lets
     *  execCore treat an EMPTY `lanes` as a clean "nothing to map" result rather
     *  than falling through to the single-child path. */
    mapOverList?: boolean;
    /** True when prep resolved this node as a DYNAMIC fan-out (issue #130,
     *  `parallelSubflowIdsVar`) that, after validating ids against the flows
     *  store, produced ZERO runnable lanes. Like `mapOverList`, it lets execCore
     *  fold a clean empty result instead of falling through to the single-child
     *  path. */
    fanOutResolvedEmpty?: boolean;
    /** Maximum simultaneous workers; never a total-job limit (default 4). */
    concurrencyLimit?: number;
    /** Separator used to join lane outputs in child order (default "\n\n"). */
    joinSeparator?: string;
    /** Error handling strategy for parallel mode (default 'collect-all'). */
    errorStrategy?: 'fail-fast' | 'collect-all';
    /** Durable parent join record backing this execution, when recoverable. */
    invocationId?: string;
    /** Issue #363: session scope for resumable child conversations.
     *  'per-visit' | 'per-run' | 'per-key'. */
    sessionScope?: SubflowSessionScope;
    /** Issue #363: template for 'per-key' session identity. Resolved per-lane. */
    sessionKeyTemplate?: string;
    /** Issue #363: how resumed children are re-entered.
     *  'resume' (default) | 'summary'. */
    sessionInputMode?: 'resume' | 'summary';
    /** Normalized positive-integer logical-turn retention bound. */
    sessionTurnCap?: number;
}

// Union type for all prep results
export type PrepResult = StartNodePrepResult | ProcessNodePrepResult | FinishNodePrepResult | MCPNodePrepResult | SubflowNodePrepResult;

// Base exec result
export interface BaseExecResult {
    success: boolean;
}

// StartNode exec result
// StartNode typically just passes through the base result.
export type StartNodeExecResult = BaseExecResult;

// ProcessNode exec result
export interface ProcessNodeExecResult extends BaseExecResult {
    content?: string;
    error?: string;
    errorDetails?: ErrorDetails;
    fullResponse?: OpenAI.ChatCompletion;
    toolCalls?: ToolCallInfo[];
    messages?: FlujoChatMessage[]; // Use timestamped type
    /** The effective agentic-turn cap ModelHandler resolved for this call
     *  (issue #253). post() writes it onto SharedState.turnBudgets so runFlow
     *  can enforce the cap on the request/response tool loop. */
    effectiveMaxTurns?: number;
    /**
     * The provider rejected tool use, so execCore safely retried this node
     * without its handoff-only tool block. post() uses this marker to traverse
     * a sole unconditional control edge without requiring a handoff call.
     * Conditioned edges continue through their normal deterministic router.
     */
    usedToolFreeFallback?: boolean;
}

// FinishNode exec result
// FinishNode typically just passes through the base result.
export type FinishNodeExecResult = BaseExecResult;

// MCPNode exec result
export interface MCPNodeExecResult extends BaseExecResult {
    server?: string;
    tools?: ToolDefinition[];
    enabledTools?: string[];
    error?: string;
}

// SubflowNode exec result
export interface SubflowNodeExecResult extends BaseExecResult {
    /** Final assistant text produced by the subflow run. */
    outputText?: string;
    /** Generated media produced by the subflow run. */
    outputMedia?: ModelMediaPart[];
    error?: string;
    errorDetails?: ErrorDetails;
    /** The subflow run's terminal status (completed/error). */
    subStatus?: string;
    /** True when at least one AI answer in the child run reached the public output ceiling. */
    outputLimitReached?: boolean;
    /** Per-lane results in parallel mode (issue #102), in child order. */
    lanes?: SubflowLaneResult[];
    /** True when SOME (but not all) lanes succeeded under 'collect-all'. */
    partial?: boolean;
    /** Children that stopped at a Human step; the parent waits for them before it joins (#1095). */
    waiting?: SubflowHumanWait[];
}

// Union type for all exec results
export type ExecResult = StartNodeExecResult | ProcessNodeExecResult | FinishNodeExecResult | MCPNodeExecResult | SubflowNodeExecResult;

// Action constants for flow control
export const TOOL_CALL_ACTION = 'TOOL_CALL';
export const FINAL_RESPONSE_ACTION = 'FINAL_RESPONSE';
/** A Static node stopped for a person's decision; `pendingToolCalls` holds what is asked. */
export const HUMAN_APPROVAL_ACTION = 'HUMAN_APPROVAL';
export const ERROR_ACTION = 'ERROR';
export const STAY_ON_NODE_ACTION = "STAY_ON_NODE";
/** Internal handoff emitted by a terminal one-way Subflow to resume its caller. */
export const IMPLICIT_SUBFLOW_RETURN_ACTION = 'IMPLICIT_SUBFLOW_RETURN';
/** A person wants the work of the step before to be different, and no connection is drawn for that. */
export const BACK_TO_WORK_ACTION = 'BACK_TO_WORK';
// Handoff action is the edgeId string itself
