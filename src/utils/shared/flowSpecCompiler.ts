/**
 * FlowSpec → Flow compiler (issue #14, flow generation; issue #94, multi-level nesting).
 *
 * The flow generator does NOT ask the LLM to emit raw ReactFlow JSON — that format is
 * full of load-bearing trivia a model will fumble (edges without sourceHandle/targetHandle
 * are silently dropped by the FlowBuilder on load; edge ids must follow
 * `source:handle->target:handle`; handle ids are a fixed per-node-type vocabulary;
 * `properties.mcpNodes` is derived from MCP edges by the FlowConverter and must never be
 * hand-authored). Instead the model emits a compact semantic {@link FlowSpec} and this
 * pure, deterministic compiler produces the ReactFlow JSON: uuids, layered layout,
 * handle ids, edge ids, MCP nodes + mcp edges, markers.
 *
 * MULTI-LEVEL (issue #94): a subflow node can reference an existing flow (`flow`) OR carry
 * an inline child {@link FlowSpec} (`subflowSpec`). Inline children are compiled into their
 * OWN flows and the parent subflow node's `subflowId` is wired to the compiled child's id.
 * The compiler therefore returns a BUNDLE of flows ({@link CompileResult.flows}) in
 * dependency order (descendants before the root) so the caller can persist them
 * descendants-first, keeping every `subflowId` resolvable. `CompileResult.flow` remains the
 * ROOT flow for back-compatibility with the single-flow callers. Recursion is bounded by a
 * hard depth cap and a total-flow cap. A third field, `generateSubflow`, is a
 * generator-only instruction (a natural-language description of a child to auto-generate);
 * the deterministic compiler cannot fulfil it and flags it — the LLM generator expands it
 * into a `subflowSpec` before compiling.
 *
 * The compiler is BEST-EFFORT: it always returns a flow when at least one node is usable,
 * recording everything it skipped or could not resolve as {@link CompileIssue}s. Semantic
 * problems (unknown model, unresolved subflow target, …) surface here or in the follow-up
 * `validateFlow` pass and feed the generator's repair loop; the reviewed-in-builder draft
 * is the final safety valve, so a flawed flow is still worth returning.
 *
 * Kept in utils/shared: pure data-in/data-out, no services, safe for backend and browser.
 * The edge shapes deliberately mirror the builder's `createEdgeFromConnection`
 * (FlowBuilder/Canvas/utils/edgeUtils.ts) + `mcpEdgeOptions` (Canvas/types.ts) — the
 * compiler must not import frontend component modules, so the shapes are re-declared here
 * and pinned to the originals by __tests__/flow/flowSpecCompiler.test.ts.
 */
import { v4 as uuidv4 } from 'uuid';
import type { Edge } from '@xyflow/react';
import { Flow, FlowNode } from '@/shared/types/flow';
import { getModelConfigurationCapabilities, type ModelAdapter, type ModelProvider } from '@/shared/types/model/provider';
import { findBindings } from './mcpBinding';
import { decisionRuleIssues, type DecisionRule } from './decisionRules';
import { modelDecisionIssues, type DecisionQuestion } from './modelDecision';
import { isValidRunVarName } from './resolveRunVars';
import { HUMAN_ROUTE_HANDLES, HUMAN_ROUTES, humanRouteOfEdge, humanStepIssues, type HumanRoute, type HumanStepProperties } from './humanStep';
import { CONDITION_SOURCE_NODE_TYPES, defaultConditionTarget, EDGE_CONDITION_TARGETS, EdgeCondition, EdgeConditionTarget, isValidConditionKind, isRegexCompilable } from './edgeConditions';
import { buildHandoffToolNameMap, type HandoffTargetRef } from '@/shared/utils/handoffNaming';
import { normalizeExcludedSystemPromptSections } from '@/shared/utils/flujoSystemPrompt';
import { ULTRACODE_SETTINGS, normalizeUltracodeSetting, type UltracodeSetting } from '@/shared/types/workflow';
import { CODE_MODE_SETTINGS, TOOL_LOADING_MODES, normalizeCodeModeSetting, normalizeToolLoadingMode, type CodeModeSetting, type ToolLoadingMode } from '@/shared/types/flow/toolLoading';
import { TOOL_RESULT_CUSTOM_MAX_KB, TOOL_RESULT_CUSTOM_MIN_KB, kilobytesToToolResultBytes, normalizeStepToolResultLimit, toolResultBytesToKilobytes } from '@/shared/toolResultLimit';

// ---------------------------------------------------------------------------
// Recursion bounds (issue #94) — token/latency + loop guards
// ---------------------------------------------------------------------------

/** Hard maximum subflow nesting depth (root is depth 0). Never exceeded, whatever the caller asks. */
export const MAX_SUBFLOW_DEPTH = 3;
/** Hard maximum number of flows a single compile/generate may produce (root + descendants). */
export const MAX_GENERATED_FLOWS = 8;
/** Sanity ceiling for a process node's `maxTurns` override (no hard runtime cap exists). */
export const MAX_PROCESS_MAX_TURNS = 1000;
/** Cap on a static node's `entries` array so a generated spec cannot balloon a flow definition. */
export const MAX_STATIC_ENTRIES = 200;

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

// ---------------------------------------------------------------------------
// FlowSpec — the DSL the generator model emits
// ---------------------------------------------------------------------------

/**
 * Static node (issue #358/#380) entry shape for FlowSpec authoring. Structurally mirrors
 * the runtime `StaticEntry` (src/backend/execution/flow/types.ts) — duplicated rather than
 * imported because this module is shared with the browser and must not import from
 * `src/backend/**`. Keep the two definitions in sync if the runtime shape changes.
 */
export type FlowSpecStaticEntry =
  | {
      kind: 'modelDecision';
      /** In a spec, `model` names it by id, display name or name, as on a process node. */
      model?: string;
      boundModel?: string;
      captureVariable: string;
      question: DecisionQuestion;
      target?: EdgeConditionTarget;
      variable?: string;
      onFailure?: 'fail' | 'continue';
      failureValue?: string;
    }
  | {
      kind: 'message';
      role: 'system' | 'user' | 'assistant';
      content: string;
      attachments?: Array<Record<string, unknown>>;
    }
  | {
      kind: 'toolCall';
      toolName: string;
      argumentsJson: string;
      result: string;
      executionMode?: 'mock' | 'real';
      serverName?: string;
      captureVariable?: string;
      resultFormat?: 'text' | 'json';
      onError?: 'continue' | 'fail';
      /** Real calls only: a person decides on the call before it runs. */
      requireApproval?: boolean;
      onReject?: 'stop' | 'continue';
      rejectedText?: string;
    }
  | {
      /** The run waits here until a person decides, with no tool involved. */
      kind: 'humanGate';
      text: string;
      onReject?: 'stop' | 'continue';
      rejectedText?: string;
    };

/** An MCP server a process step may call tools on. */
export interface FlowSpecServerRef {
  /** MCP server name as configured in FLUJO. */
  name: string;
  /** Tool names to enable. Omitted → all tools known for the server (or none if unknown). */
  tools?: string[];
}

/**
 * The Human step fields a spec node carries (#1095), in the same shape as the node's
 * properties. `prompt` is the question; the rest sit beside it on the node.
 */
export type FlowSpecHumanFields = Omit<HumanStepProperties, 'name' | 'prompt'>;

const HUMAN_STEP_KEYS = [
  'mode', 'title', 'prompt', 'review', 'fields', 'outputVariable',
  'timeoutMinutes', 'onReject', 'onTimeout', 'rejectedText', 'timedOutText',
] as const;
const HUMAN_TEXT_KEYS: ReadonlySet<string> = new Set(['title', 'prompt', 'rejectedText', 'timedOutText']);
const HUMAN_REVIEW_KEYS = ['source', 'variable', 'format'] as const;
const HUMAN_FIELD_KEYS = ['name', 'label', 'type', 'required', 'options', 'min', 'max', 'maxLength'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pickDefined(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
}

/**
 * Keep only the Human step fields of `source` (a spec node or a node's properties).
 * Unknown keys are dropped at every level. Text that is not text is dropped; any other
 * wrong value is kept so {@link humanStepIssues} reports it instead of hiding it.
 */
export function humanStepFields(source: unknown, omit: readonly string[] = []): HumanStepProperties {
  if (!isPlainObject(source)) return {};
  const picked: Record<string, unknown> = {};
  for (const key of HUMAN_STEP_KEYS) {
    const value = source[key];
    if (value === undefined || omit.includes(key)) continue;
    if (HUMAN_TEXT_KEYS.has(key) && typeof value !== 'string') continue;
    if (key === 'review' && isPlainObject(value)) picked.review = pickDefined(value, HUMAN_REVIEW_KEYS);
    else if (key === 'fields' && Array.isArray(value)) {
      picked.fields = value.map((field) => (isPlainObject(field) ? pickDefined(field, HUMAN_FIELD_KEYS) : field));
    } else picked[key] = value;
  }
  return picked as HumanStepProperties;
}

export interface FlowSpecNode extends FlowSpecHumanFields {
  /** Spec-local handle other nodes' edges refer to. Must be unique. */
  key: string;
  /**
   * Inclusion policy (issue #380 decision record:
   * docs/architecture/flowspec-node-inclusion-policy.md) — a node type is in this union
   * when it is a graph-visible control node reached by ordinary edges, its full semantics
   * are expressible as declarative serializable properties, and an author could reasonably
   * choose it when describing intent.
   *
   * 'mcp' is deliberately NOT accepted — it is an ATTACHMENT configured through a process
   * node's `servers` list, not a step an author places on the graph. 'trigger' is likewise
   * excluded — it is an externally-triggered entry point configured outside the flow graph.
   * Both stay out by design; see the policy doc for the full exclusion rationale.
   *
   * 'resource' (Tier 3) is a data artifact: an edge resource→process means the
   * step READS it; process→resource means the step's output is SAVED to it
   * (run artifacts only).
   *
   * 'static' (issue #358/#380) is an ordinary pass-through control node whose entire
   * semantics fit in serializable `entries`/`injectOnce` properties, so it IS included —
   * omitting it silently dropped static nodes on flowToSpec (AI-Improve data loss), the
   * same class of bug previously fixed for 'signal' (#117) and 'resource'.
   *
   * 'human' (#1095) waits for a person and then goes on through ordinary edges. Its
   * whole setup is the Human step fields ({@link FlowSpecHumanFields}) plus `prompt`.
   */
  type: 'start' | 'process' | 'finish' | 'subflow' | 'resource' | 'signal' | 'static' | 'human';
  label?: string;
  /** Free-text description; lands on FlowNode.data.description (wins verbatim in handoff synthesis). */
  description?: string;
  /** start: the flow's system-level prompt. process: the step prompt. subflow: isolated-mode prompt. human: the question. */
  prompt?: string;
  /** process only: model id OR displayName/name — resolved against the context. */
  model?: string;
  /** process/static: MCP servers this node may use (each becomes an MCP node + mcp edge). */
  servers?: FlowSpecServerRef[];
  /**
   * process only: per-node cap on agentic turns (self-orchestrating tool loop). Clamped to
   * [1, {@link MAX_PROCESS_MAX_TURNS}]. Unset ⇒ inherit the model's setting, then the system
   * default (255). Exposing it is the pragmatic "retry until it passes" loop: one process node
   * + a tool + a bounded maxTurns loops internally without a multi-node loop construct.
   */
  maxTurns?: number;
  /** process only (#1796): per-node reasoning effort override for the bound model. */
  reasoningEffort?: string;
  /** process only: require tool-free engine routing to a sole bare Finish edge. */
  terminalRouting?: 'tool-free';
  /** static: ordered decision rules, read after the entries. */
  rules?: DecisionRule[];
  /** static: the run variable that receives a decision. Defaults to `decision`. */
  decisionVariable?: string;
  /** process and static: MCP tool names whose calls in this step always wait for a person. */
  requireApprovalFor?: string[];
  /** process and static: every MCP tool in this step not marked read-only waits for a person. */
  requireApprovalForWrites?: boolean;
  /** process only (#1448): how MCP tool descriptions reach the model. */
  toolLoading?: ToolLoadingMode;
  /** process only (#1448): offer `run_tool_script`. */
  codeMode?: CodeModeSetting;
  /** process only (#259, #1706): offer the `todo` checklist tool. */
  enableTodoTool?: boolean;
  /** process only (#1706): offer `run_workflow` (Ultracode): off (default), when-asked or always. */
  ultracode?: UltracodeSetting;
  /** process only (#1706): a saved workflow; the step runs this script with its input as `args`. */
  workflowScript?: string;
  /** process only (#1226): this step's tool result size limit, as "auto", "off" or whole kilobytes. */
  toolResultLimit?: 'auto' | 'off' | number;
  /** process only: drop the bound model's base/system prompt from the rendered prompt. */
  excludeModelPrompt?: boolean;
  /** process only: drop the start node's prompt from this step's rendered prompt. */
  excludeStartNodePrompt?: boolean;
  /** process only: leave out all of FLUJO's own system sections. */
  excludeSystemPrompt?: boolean;
  /** process only: leave out single FLUJO system sections (`workflow`, `agents`, …). */
  excludeSystemPromptSections?: string[];
  /**
   * process only: a step-level tool allowlist, independent of the per-MCP-node
   * `servers[].tools` (enabledTools). Only these tool names are offered to the model.
   */
  allowedTools?: string[];
  /** process/subflow: what the step receives from the conversation. */
  inputMode?: 'full-history' | 'latest-message' | 'isolated';
  /** process only: fresh authoritative prompt versus stable contextual updates. */
  systemPromptPolicy?: 'stable' | 'per-turn';
  /** process only, inputMode 'isolated': the replacement context. */
  isolatedPrompt?: string;
  /** resource only: the MCP server publishing a STATIC resource (with `uri`). */
  server?: string;
  /** resource only: the static resource's URI (or uriTemplate) on `server`. */
  uri?: string;
  /** resource only: name of a RUN artifact (mutually exclusive with server/uri) —
   *  produced by a step via a process→resource edge, injectable via \${res:NAME}. */
  runName?: string;
  /** signal only (issue #117): the event topic emitted when the node is traversed.
   *  A flow-event trigger with a matching topic source fires in response. */
  topic?: string;
  /** signal only (issue #117): the payload template emitted with the signal;
   *  \${var:NAME} is resolved from run variables at emit time. */
  payloadTemplate?: string;
  /**
   * static only (issue #358/#380): pre-authored entries injected onto the conversation
   * when the node is traversed — either a plain message or a synthetic tool-call + result
   * pair. Mirrors the runtime `StaticEntry` shape (src/backend/execution/flow/types.ts).
   * Untrusted input: sanitised field-by-field at compile time, never spread verbatim.
   */
  entries?: FlowSpecStaticEntry[];
  /** static only (issue #358/#380): inject only the first time the node is traversed in a run. */
  injectOnce?: boolean;
  /** static only: deterministic output template, resolved after the entries. */
  outputTemplate?: string;
  /** subflow only: target flow name OR id of an EXISTING flow — resolved against the context. */
  flow?: string;
  /**
   * @deprecated Saved-spec compatibility only. New Subflow nodes reference one
   * child with `flow`/`subflowSpec`; repeated handoff calls create the job queue.
   */
  parallelFlows?: string[];
  /**
   * @deprecated Saved-spec compatibility only. New Subflow nodes reference one
   * inline child with `subflowSpec`.
   */
  parallelSubflowSpecs?: FlowSpec[];
  /**
   * @deprecated Saved-spec compatibility only. Dynamic work is expressed by
   * repeated handoff calls to the node's one child flow.
   */
  parallelFlowsVariable?: string;
  /** Subflow: maximum active child jobs. Clamped ≥1; default 4. Does not cap queued jobs. */
  concurrencyLimit?: number;
  /** @deprecated Saved-spec compatibility only; new queues use the standard result fold. */
  joinSeparator?: string;
  /** @deprecated Saved-spec compatibility only; new queues always drain. */
  errorStrategy?: 'fail-fast' | 'collect-all';
  /**
   * @deprecated Saved-spec compatibility only. Queue work with repeated handoff calls.
   */
  mapOverList?: boolean;
  /** @deprecated Saved-spec compatibility only. */
  itemSplit?: 'json-array' | 'lines';
  /** @deprecated Saved-spec compatibility only; use `concurrencyLimit: 1`. */
  sequential?: boolean;
  /**
   * subflow only (issue #94): an INLINE child FlowSpec. The compiler compiles it into its
   * own flow and wires this node's subflowId to it. Mutually exclusive with `flow`
   * (precedence: flow > subflowSpec > generateSubflow).
   */
  subflowSpec?: FlowSpec;
  /**
   * subflow only (issue #94): a natural-language description of a child flow to
   * AUTO-GENERATE. Generator-only — the deterministic compiler cannot fulfil it and flags
   * it; the LLM generator expands it into a `subflowSpec` before compiling.
   */
  generateSubflow?: string;
  /** subflow: chat visibility of the child run ('steps' | 'final-only').
   *  process: what LATER steps see of this step's work ('full-conversation' |
   *  'latest-message' — the latter hides its tool calls/results from later
   *  model calls, keeping only its final response). */
  outputMode?: 'steps' | 'final-only' | 'full-conversation' | 'latest-message';
  /** subflow OR process, inputMode 'isolated' (issue #96): controls whether a
   *  step that hands off to this node may pass a `prompt` argument that overrides
   *  the node's authored isolated message (`prompt`/`promptTemplate` for a
   *  subflow, `isolatedPrompt` for a process node). Defaults to true; set false
   *  to forbid it. */
  allowCallerPrompt?: boolean;
  /** @deprecated No-op compatibility field. Every Subflow handoff is queue-backed. */
  allowCallerFanout?: boolean;
  /**
   * @deprecated Saved-spec compatibility only. A model creates jobs with repeated
   * handoff calls and supplies each job's brief through `task`.
   */
  spawnBriefs?: string[];
  /**
   * process/subflow only (Tier 2c — named variables): save this step's final
   * output into a run-scoped variable of this name. Any LATER step can inject it
   * with `${var:NAME}` in its prompt / isolatedPrompt / subflow input, surviving
   * `latest-message`/`isolated` scoping that would otherwise drop it from history.
   * Run-scoped plaintext — NOT config or secrets (distinct from `${global:VAR}`).
   */
  captureVariable?: string;
  /**
   * subflow only (Tier 3 — resource-tracked data flow): save the folded child
   * output as a named run-scoped resource. Process nodes must instead connect
   * to an explicit Resource node and call the supplied `write_resource` tool.
   * The property remains in the type for reading legacy specifications.
   */
  captureResource?: string;
  /**
   * process/subflow only (Tier 4 — persistent kv): ALSO save this step's final
   * output into a PERSISTENT key-value entry that SURVIVES ACROSS RUNS, injected
   * elsewhere with `${kv:NAME}`. Unlike `captureVariable`/`captureResource`
   * (run-scoped), a scheduled flow uses this to carry a loop counter / cursor /
   * flag forward to its next pulse. Defaults to the flow's FOLDER board; prefix
   * the name with `flow/` or `global/` to target another board. Plaintext, never
   * secrets (distinct from `${global:VAR}`).
   */
  captureKv?: string;
  /**
   * subflow only (issue #359): result presentation mode for parallel subflows.
   * - 'separate': each lane produces its own framed assistant message in the
   *   parent conversation, carrying structured lane metadata (index, title, status).
   * - 'joined': one framed message with joined outputs and failure summary.
   * The low-level runtime keeps 'joined' when absent for backward compatibility;
   * new-flow authoring surfaces persist 'separate' when this field is omitted.
   * Only affects runs that actually produce more than one lane.
   */
  resultPresentation?: 'separate' | 'joined';
  /** Subflow child-conversation memory. `per-key` exposes a `sessionKey`
   *  argument on incoming handoff tools when the experiment is enabled. New-flow
   *  authoring surfaces persist `per-key` when omitted; the low-level runtime
   *  still treats absence as `per-visit` for saved-flow compatibility. */
  sessionScope?: 'per-visit' | 'per-run' | 'per-key';
  /** Optional authored key/template for `per-key`; when absent the caller may
   *  choose the key on each handoff. */
  sessionKey?: string;
}

export interface FlowSpecEdge {
  /** Source node key. */
  from: string;
  /** Target node key. */
  to: string;
  /** Handoff-back upgrade: traffic also flows to → from. */
  bidirectional?: boolean;
  /** Tier 2b: a deterministic predicate over the last message. When set, the
   *  engine takes this edge if the predicate matches (first matching outgoing
   *  edge wins, in author order); a bare edge is the fallback. Only meaningful
   *  on edges leaving a process, start or static node. */
  condition?: EdgeCondition;
  /** Only on edges leaving a human node: the answer this edge is for (#1095).
   *  `rejected` and `timed_out` edges are taken for a no or a time-out; an edge
   *  without one is the step's plain path. */
  humanOutcome?: HumanRoute;
}

export interface FlowSpec {
  name?: string;
  description?: string;
  /** The only models this flow and its subflows may send data to, by id or name. */
  allowedModels?: string[];
  nodes: FlowSpecNode[];
  edges: FlowSpecEdge[];
}

// ---------------------------------------------------------------------------
// Compile context + result
// ---------------------------------------------------------------------------

export interface CompileContext {
  /** Known models, for resolving FlowSpecNode.model (id, then displayName, then name). */
  models?: Array<{
    id: string;
    name?: string;
    displayName?: string;
    provider?: ModelProvider;
    adapter?: ModelAdapter;
    reasoningEffortOptions?: string[];
    fallbackPolicy?: { modelIds: string[] };
  }>;
  /** Known MCP server names (unknown server → warning; node still emitted). */
  servers?: Array<{ name: string }>;
  /** Tool names per server; used to default enabledTools and warn on unknown tools. */
  serverTools?: Record<string, string[]>;
  /** Existing flows, for resolving subflow targets and de-duplicating the flow name. */
  flows?: Array<{ id: string; name: string }>;
}

/** Bounds for nested (subflowSpec) compilation. Clamped to the hard caps above. */
export interface CompileOptions {
  /** Max nesting depth (root is 0). Clamped to [0, MAX_SUBFLOW_DEPTH]. */
  maxDepth?: number;
  /** Max total flows in the bundle. Clamped to [1, MAX_GENERATED_FLOWS]. */
  maxFlows?: number;
  /**
   * Layout override for the ROOT level (issue #99, AI-Improve): a map from a spec node's
   * `key` to the canvas position it should keep. Any root node whose key is present is
   * placed there verbatim instead of being auto-laid-out; nodes without an entry (e.g. new
   * ones the model added) still get the layered layout, and MCP nodes follow their process
   * node's final position. This lets an "improve this flow" round-trip keep unchanged nodes
   * exactly where the user left them. Applied at depth 0 only.
   */
  positions?: Record<string, { x: number; y: number }>;
  /**
   * When true, binding pills (${tool:server__name}) that resolve against the node's wired
   * servers or outgoing handoff edges are preserved intact in the compiled output instead of
   * being stripped to the bare tool name. Pills that cannot be resolved are still stripped
   * with a 'pill-unresolved' warning. Default: false (strip all pills — generator-safe
   * behaviour used by the LLM flow-generation path).
   */
  keepPills?: boolean;
  /**
   * Defaults newly authored Subflow nodes to one message per lane and one child
   * conversation per session key. Kept opt-in at the low-level compiler so
   * round-tripping an existing flow with legacy/absent properties cannot change
   * its behavior. Public new-flow authoring surfaces enable this option.
   */
  newSubflowDefaults?: boolean;
}

export interface CompileIssue {
  severity: 'error' | 'warning';
  /** Stable machine code, e.g. 'subflow-unresolved'. */
  code: string;
  /** Human-readable; also fed back to the generator model for repair. */
  message: string;
  /** The spec node the issue is about, when applicable. */
  nodeKey?: string;
}

export interface CompileResult {
  /** Best-effort ROOT flow; null only when the root spec had no usable node at all. */
  flow: Flow | null;
  /**
   * The full bundle — root plus every inline-subflow descendant — in DEPENDENCY ORDER
   * (descendants before the root) so callers can persist them descendants-first and keep
   * each subflowId resolvable. For a non-nested spec this is `[flow]`. Empty when
   * `flow` is null.
   */
  flows: Flow[];
  issues: CompileIssue[];
  errorCount: number;
  warningCount: number;
}

// ---------------------------------------------------------------------------
// Layout + edge constants (edge shapes pinned to edgeUtils by tests)
// ---------------------------------------------------------------------------

const BASE_X = 250;
const BASE_Y = 150;
const X_SPACING = 280;
const Y_SPACING = 170;
/** MCP nodes sit to the right of their process node. */
const MCP_X_OFFSET = 320;
const MCP_Y_SPACING = 150;

/** Mirror of Canvas/types.ts `mcpEdgeOptions` (markers/style); 'arrowclosed' === MarkerType.ArrowClosed. */
const MCP_EDGE_MARKER = { type: 'arrowclosed' as const, width: 20, height: 20, color: '#1976d2' };
const MCP_EDGE_STYLE = { stroke: '#1976d2', strokeWidth: 2 };

/** Mirror of Canvas/types.ts `resourceEdgeOptions` (Tier 3) — directional, teal. */
const RESOURCE_EDGE_MARKER = { type: 'arrowclosed' as const, width: 20, height: 20, color: '#009688' };
const RESOURCE_EDGE_STYLE = { stroke: '#009688', strokeWidth: 2 };

const VALID_INPUT_MODES = new Set(['full-history', 'latest-message', 'isolated']);
const VALID_OUTPUT_MODES = new Set(['steps', 'final-only']);
const VALID_PROCESS_OUTPUT_MODES = new Set(['full-conversation', 'latest-message']);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Flow names must satisfy the builder's `validateFlowName` (`^[\w-]+$`). */
export function sanitizeFlowName(raw: string | undefined, existingNames: string[]): string {
  let name = (raw ?? '').trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!name) name = 'generated_flow';
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name}_${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

interface ProcessPillsOptions {
  keepPills?: boolean;
  /** Server names wired to this node via its `servers` list. */
  wiredServers?: Set<string>;
  /** Handoff tool names (e.g. 'handoff_to_finish_node') for outgoing edges. */
  validHandoffNames?: Set<string>;
}

interface ProcessPillsResult {
  text: string;
  /** True when at least one pill was stripped (replaced by bare tool name). */
  stripped: boolean;
  /** Pills that the caller asked to keep (keepPills) but could not resolve — stripped anyway. */
  unresolved: string[];
}

/**
 * Process binding pills in a prompt template.
 *
 * Default (keepPills false): strips every pill unconditionally — v1 generator-safe
 * behaviour. Any pill the LLM emitted is replaced by its bare tool name.
 *
 * keepPills true: preserves pills that resolve against the node's wired servers or
 * outgoing handoff edges; strips any pill that cannot be resolved and records it in
 * `unresolved` so the caller can emit a 'pill-unresolved' warning.
 */
function processPills(text: string, opts: ProcessPillsOptions = {}): ProcessPillsResult {
  const { keepPills = false, wiredServers = new Set(), validHandoffNames = new Set() } = opts;
  const bindings = findBindings(text);
  if (bindings.length === 0) return { text, stripped: false, unresolved: [] };

  let out = '';
  let cursor = 0;
  let anyStripped = false;
  const unresolved: string[] = [];

  for (const b of bindings) {
    out += text.slice(cursor, b.index);
    cursor = b.index + b.fullMatch.length;

    let keep = false;
    if (keepPills) {
      if (b.server === 'handoff') {
        keep = validHandoffNames.has(b.name);
      } else {
        keep = wiredServers.has(b.server);
      }
    }

    if (keep) {
      out += b.fullMatch;      // preserve the full pill unchanged
    } else {
      out += b.name;           // strip to bare tool/resource name
      anyStripped = true;
      if (keepPills) {
        unresolved.push(b.fullMatch);
      }
    }
  }
  out += text.slice(cursor);
  return { text: out, stripped: anyStripped, unresolved };
}

/**
 * Build the set of valid handoff tool names for a spec node's outgoing control edges.
 * Used by `processPills` under `keepPills` to decide whether a handoff pill resolves.
 */
function buildHandoffNamesForNode(
  specKey: string,
  specEdges: FlowSpecEdge[],
  specNodesByKey: Map<string, FlowSpecNode>
): Set<string> {
  const outgoing = specEdges
    .filter((e) => e.from === specKey)
    .map((e) => specNodesByKey.get(e.to))
    .filter(Boolean) as FlowSpecNode[];
  const targets: HandoffTargetRef[] = outgoing.map((t) => ({
    id: t.key ?? '',
    label: t.label,
    type: t.type,
  }));
  return new Set(buildHandoffToolNameMap(targets).values());
}

function defaultLabel(type: string): string {
  return `${type.charAt(0).toUpperCase()}${type.slice(1)} Node`;
}

/**
 * Canonical label for finish nodes. Auto-generated flows must ALWAYS name their
 * finish node exactly this, regardless of what the model emitted, to stay
 * consistent with the UI FlowBuilder, auto-repair and the runtime fallback
 * (issue #188).
 */
const FINISH_NODE_LABEL = 'Finish Node';


/** Resolve a model reference: exact id, then case-insensitive displayName, then name. */
function resolveModel(
  ref: string,
  models: NonNullable<CompileContext['models']>
): string | null {
  if (models.some((m) => m.id === ref)) return ref;
  const lower = ref.toLowerCase();
  const byDisplay = models.find((m) => m.displayName?.toLowerCase() === lower);
  if (byDisplay) return byDisplay.id;
  const byName = models.find((m) => m.name?.toLowerCase() === lower);
  return byName ? byName.id : null;
}

/** Resolve a subflow reference: exact id, then case-insensitive name. */
function resolveFlowRef(
  ref: string,
  flows: Array<{ id: string; name: string }>
): string | null {
  if (flows.some((f) => f.id === ref)) return ref;
  const lower = ref.toLowerCase();
  const byName = flows.find((f) => f.name.toLowerCase() === lower);
  return byName ? byName.id : null;
}

/** A standard flow-control edge, shaped exactly like `createEdgeFromConnection`'s non-MCP branch.
 * Exported so the auto-repair module (flowAutoRepair.ts) builds injected edges through the
 * SAME factory — edge ids/handles stay pinned to the builder's originals, no third copy.
 * A `condition` (Tier 2b) is spread into `data` only when set, so a plain edge stays
 * byte-for-byte identical to the builder's output (the flowSpecCompiler.test.ts pin). */
export function controlEdge(
  source: FlowNode,
  target: FlowNode,
  bidirectional?: boolean,
  condition?: EdgeCondition,
  humanOutcome?: HumanRoute,
): Edge {
  const sourceHandle = humanOutcome ? HUMAN_ROUTE_HANDLES[humanOutcome] : `${source.type}-bottom`;
  const targetHandle = `${target.type}-top`;
  return {
    id: `${source.id}:${sourceHandle}->${target.id}:${targetHandle}`,
    source: source.id,
    sourceHandle,
    target: target.id,
    targetHandle,
    type: 'custom',
    data: {
      edgeType: 'standard',
      ...(bidirectional ? { bidirectional: true } : {}),
      ...(condition ? { condition } : {}),
      ...(humanOutcome ? { humanOutcome } : {}),
    },
    animated: true,
  } as Edge;
}

/** A resource data-wiring edge (Tier 3), shaped exactly like
 * `createEdgeFromConnection`'s resource branch. Direction is preserved from
 * the spec: resource→process = the step consumes; process→resource = the step
 * produces. Handles follow the side each endpoint plays. */
function resourceEdge(source: FlowNode, target: FlowNode): Edge {
  const sourceHandle = source.type === 'resource' ? 'resource-out' : 'process-right-resource';
  const targetHandle = target.type === 'resource' ? 'resource-in' : 'process-left-resource';
  return {
    id: `${source.id}:${sourceHandle}->${target.id}:${targetHandle}`,
    source: source.id,
    sourceHandle,
    target: target.id,
    targetHandle,
    type: 'resourceEdge',
    data: { edgeType: 'resource' },
    animated: false,
    markerEnd: { ...RESOURCE_EDGE_MARKER },
    style: { ...RESOURCE_EDGE_STYLE },
  } as Edge;
}

/** An MCP tool-wiring edge, shaped exactly like `createEdgeFromConnection`'s MCP branch. */
function mcpEdge(consumerNode: FlowNode, mcpNode: FlowNode): Edge {
  const sourceHandle = consumerNode.type === 'static' ? 'static-right-mcp' : 'process-right-mcp';
  const targetHandle = 'mcp-left';
  return {
    id: `${consumerNode.id}:${sourceHandle}->${mcpNode.id}:${targetHandle}`,
    source: consumerNode.id,
    sourceHandle,
    target: mcpNode.id,
    targetHandle,
    type: 'mcpEdge',
    data: { edgeType: 'mcp' },
    animated: false,
    markerEnd: { ...MCP_EDGE_MARKER },
    markerStart: { ...MCP_EDGE_MARKER },
    style: { ...MCP_EDGE_STYLE },
  } as Edge;
}

// ---------------------------------------------------------------------------
// Compiler
// ---------------------------------------------------------------------------

/**
 * Compile a {@link FlowSpec} into a Flow (or a BUNDLE of flows, when it nests inline
 * subflows via `subflowSpec`). See {@link CompileResult} for the return shape.
 */
export function compileFlowSpec(
  spec: FlowSpec,
  context: CompileContext = {},
  options: CompileOptions = {}
): CompileResult {
  const issues: CompileIssue[] = [];
  const error = (code: string, message: string, nodeKey?: string) =>
    issues.push({ severity: 'error', code, message, nodeKey });
  const warn = (code: string, message: string, nodeKey?: string) =>
    issues.push({ severity: 'warning', code, message, nodeKey });

  const models = context.models ?? [];
  const knownServers = new Set((context.servers ?? []).map((s) => s.name));
  const serverTools = context.serverTools ?? {};

  const maxDepth = clamp(options.maxDepth, 0, MAX_SUBFLOW_DEPTH, MAX_SUBFLOW_DEPTH);
  const maxFlows = clamp(options.maxFlows, 1, MAX_GENERATED_FLOWS, MAX_GENERATED_FLOWS);

  // Bundle state, shared across recursion levels:
  //  - `bundle` collects compiled flows in dependency order (children pushed before parents).
  //  - `takenNames` grows so sibling/child flow names never collide with each other or existing flows.
  //  - `bundleRefs` are the flows already compiled in THIS bundle, resolvable by a later
  //    subflow `flow` reference (a sibling can reference an earlier sibling). Ancestors are
  //    NOT added until their own level finishes, so a descendant can never resolve an
  //    ancestor by name — that structurally prevents reference cycles.
  const bundle: Flow[] = [];
  const takenNames = [...(context.flows ?? []).map((f) => f.name)];
  const bundleRefs: Array<{ id: string; name: string }> = [];
  // Counts every flow whose id has been reserved this bundle (root included, and counted
  // even if a level turns out to have no usable node) so the total-flow cap is honoured
  // exactly regardless of the children-before-parent push order.
  let flowCount = 0;

  const rootFlow = compileLevel(spec, 0, []);
  return finalize(rootFlow, bundle, issues);

  // -------------------------------------------------------------------------
  // Per-level compile (recurses for inline subflowSpec children)
  // -------------------------------------------------------------------------
  function compileLevel(levelSpec: FlowSpec, depth: number, ancestorNames: string[]): Flow | null {
    const specNodes = Array.isArray(levelSpec?.nodes) ? levelSpec.nodes : [];
    const specEdges = Array.isArray(levelSpec?.edges) ? levelSpec.edges : [];

    // Reserve the name up-front so nested children dedupe against it and cycle
    // detection can compare a subflow `flow` reference against ancestor names.
    const flowName = sanitizeFlowName(levelSpec?.name, takenNames);
    takenNames.push(flowName);
    flowCount++;
    const flowId = uuidv4();
    const childAncestors = [...ancestorNames, flowName];

    // --- Pass 1: nodes -------------------------------------------------------
    const nodesByKey = new Map<string, FlowNode>();
    const flowNodes: FlowNode[] = [];
    const mcpAttachments: Array<{ consumerKey: string; mcpNode: FlowNode }> = [];
    // Spec-node-by-key map used for handoff pill resolution under keepPills.
    const specNodesByKey = new Map<string, FlowSpecNode>(
      specNodes.filter((n) => n?.key && typeof n.key === 'string').map((n) => [n.key, n])
    );

    for (const specNode of specNodes) {
      const key = specNode?.key;
      if (!key || typeof key !== 'string') {
        error('node-missing-key', 'A node is missing its "key" — every node needs a unique key.');
        continue;
      }
      if (nodesByKey.has(key)) {
        error('node-duplicate-key', `Duplicate node key "${key}" — keys must be unique; the later node was dropped.`, key);
        continue;
      }
      const type = specNode.type;
      if (type === ('mcp' as string)) {
        error(
          'mcp-node-not-allowed',
          `Node "${key}": do not emit "mcp" nodes — attach servers to a process node via its "servers" list instead.`,
          key
        );
        continue;
      }
      if (type !== 'start' && type !== 'process' && type !== 'finish' && type !== 'subflow' && type !== 'resource' && type !== 'signal' && type !== 'static' && type !== 'human') {
        error('unknown-node-type', `Node "${key}" has unknown type "${String(type)}".`, key);
        continue;
      }

      const properties: Record<string, unknown> = {};
      const prompt = typeof specNode.prompt === 'string' ? specNode.prompt : undefined;

      if (type === 'start') {
        const { text: startText, stripped: startStripped, unresolved: startUnresolved } = processPills(
          prompt ?? '',
          options.keepPills
            ? { keepPills: true, wiredServers: new Set((specNode.servers ?? []).map((s) => s.name)), validHandoffNames: buildHandoffNamesForNode(key, specEdges, specNodesByKey) }
            : {}
        );
        if (startStripped && !options.keepPills) warn('pill-stripped', `Node "${key}": binding pills are not supported in generated prompts and were replaced with plain names.`, key);
        for (const u of startUnresolved) warn('pill-unresolved', `Node "${key}": pill "${u}" not resolved against wired servers — stripped.`, key);
        properties.promptTemplate = startText;
      } else if (type === 'process') {
        const { text: procText, stripped: procStripped, unresolved: procUnresolved } = processPills(
          prompt ?? '',
          options.keepPills
            ? { keepPills: true, wiredServers: new Set((specNode.servers ?? []).map((s) => s.name)), validHandoffNames: buildHandoffNamesForNode(key, specEdges, specNodesByKey) }
            : {}
        );
        if (procStripped && !options.keepPills) warn('pill-stripped', `Node "${key}": binding pills are not supported in generated prompts and were replaced with plain names.`, key);
        for (const u of procUnresolved) warn('pill-unresolved', `Node "${key}": pill "${u}" not resolved against wired servers — stripped.`, key);
        properties.promptTemplate = procText;

        if (specNode.model) {
          const resolved = resolveModel(specNode.model, models);
          if (resolved) {
            properties.boundModel = resolved;
          } else {
            // Keep the raw reference so the intent stays visible in the builder;
            // validateFlow raises the blocking 'process-model-missing' error.
            properties.boundModel = specNode.model;
            warn('model-unresolved', `Node "${key}": model "${specNode.model}" does not match any configured model (by id, display name, or name).`, key);
          }
        }

        if (specNode.systemPromptPolicy !== undefined) {
          if (specNode.systemPromptPolicy === 'stable' || specNode.systemPromptPolicy === 'per-turn') properties.systemPromptPolicy = specNode.systemPromptPolicy;
          else warn('invalid-system-prompt-policy', `Node "${key}": invalid systemPromptPolicy; use stable or per-turn.`, key);
        }

        if (specNode.inputMode !== undefined) {
          if (VALID_INPUT_MODES.has(specNode.inputMode)) {
            properties.inputMode = specNode.inputMode;
            if (specNode.inputMode === 'isolated' && typeof specNode.isolatedPrompt === 'string') {
              properties.isolatedPrompt = specNode.isolatedPrompt;
            }
          } else {
            warn('invalid-input-mode', `Node "${key}": inputMode "${String(specNode.inputMode)}" is not valid (full-history | latest-message | isolated); omitted.`, key);
          }
        }

        // Opt-out caller prompt (issue #96): only meaningful in isolated mode. When
        // absent (default ON) an upstream routing model may hand this isolated step
        // a `prompt` through the handoff tool that overrides its isolatedPrompt.
        if (typeof specNode.allowCallerPrompt === 'boolean') {
          properties.allowCallerPrompt = specNode.allowCallerPrompt;
        }
        if (specNode.outputMode !== undefined) {
          if (VALID_PROCESS_OUTPUT_MODES.has(specNode.outputMode)) {
            properties.outputMode = specNode.outputMode;
          } else {
            warn('invalid-output-mode', `Node "${key}": outputMode "${String(specNode.outputMode)}" is not valid on a process node (full-conversation | latest-message); omitted.`, key);
          }
        }

        if (specNode.terminalRouting !== undefined) {
          if (specNode.terminalRouting === 'tool-free') properties.terminalRouting = 'tool-free';
          else error('invalid-terminal-routing', `Node "${key}": terminalRouting must be "tool-free" or absent.`, key);
        }
        // maxTurns (1b): per-node agentic-turn cap. Clamp to a sane range; absent ⇒ inherit.
        if (specNode.maxTurns !== undefined) {
          if (typeof specNode.maxTurns === 'number' && !Number.isNaN(specNode.maxTurns)) {
            properties.maxTurns = clamp(specNode.maxTurns, 1, MAX_PROCESS_MAX_TURNS, 1);
          } else {
            warn('invalid-max-turns', `Node "${key}": maxTurns "${String(specNode.maxTurns)}" is not a number; omitted.`, key);
          }
        }
        // reasoningEffort (#1796): optional per-node reasoning effort override.
        if (specNode.reasoningEffort !== undefined) {
          const effort = typeof specNode.reasoningEffort === 'string' ? specNode.reasoningEffort.trim() : '';
          if (!effort) {
            warn('invalid-reasoning-effort', `Node "${key}": reasoningEffort must be a non-empty string; omitted.`, key);
          } else {
            const bound = typeof properties.boundModel === 'string'
              ? context.models?.find(item => item.id === properties.boundModel)
              : undefined;
            if (bound && !bound.fallbackPolicy && (bound.provider || bound.adapter || bound.reasoningEffortOptions?.length)) {
              const caps = getModelConfigurationCapabilities(
                bound.provider,
                bound.adapter,
                bound.name ?? '',
                bound.reasoningEffortOptions,
              );
              if (!caps.effortLevels?.includes(effort)) {
                const allowed = caps.effortLevels?.length ? ` (allowed: ${caps.effortLevels.join(', ')})` : '';
                error(
                  'invalid-reasoning-effort',
                  `Node "${key}": reasoningEffort "${effort}" is not supported by model "${bound.displayName || bound.name || bound.id}"${allowed}.`,
                  key,
                );
              } else {
                properties.reasoningEffort = effort;
              }
            } else {
              properties.reasoningEffort = effort;
            }
          }
        }

        // Prompt-composition flags (1c): copy through only when boolean.
        if (typeof specNode.excludeModelPrompt === 'boolean') properties.excludeModelPrompt = specNode.excludeModelPrompt;
        if (specNode.enableTodoTool === true) properties.enableTodoTool = true;
        if (typeof specNode.workflowScript === 'string' && specNode.workflowScript.trim()) properties.workflowScript = specNode.workflowScript;
        if (specNode.ultracode !== undefined) {
          if (ULTRACODE_SETTINGS.includes(specNode.ultracode)) {
            if (specNode.ultracode !== 'off') properties.ultracode = specNode.ultracode;
          } else {
            warn('invalid-ultracode', `Node "${key}": ultracode must be one of ${ULTRACODE_SETTINGS.join(', ')}; workflows stay off.`, key);
          }
        }
        else if (specNode.enableTodoTool !== undefined && specNode.enableTodoTool !== false) {
          warn('invalid-enable-todo-tool', `Node "${key}": enableTodoTool must be true or false; the checklist stays off.`, key);
        }
        if (typeof specNode.excludeStartNodePrompt === 'boolean') properties.excludeStartNodePrompt = specNode.excludeStartNodePrompt;
        if (typeof specNode.excludeSystemPrompt === 'boolean') properties.excludeSystemPrompt = specNode.excludeSystemPrompt;
        const excludedSections = normalizeExcludedSystemPromptSections(specNode.excludeSystemPromptSections);
        if (excludedSections.length > 0) properties.excludeSystemPromptSections = excludedSections;

        // allowedTools (1d): step-level tool allowlist (strings only).
        if (Array.isArray(specNode.allowedTools)) {
          properties.allowedTools = specNode.allowedTools.filter((t) => typeof t === 'string' && t);
        }

        // captureVariable (Tier 2c): save this step's output into a named run var.
        if (typeof specNode.captureVariable === 'string' && specNode.captureVariable.trim()) {
          properties.captureVariable = specNode.captureVariable.trim();
        }
        // ProcessNode has no passive resource-capture seam. Keep this advisory
        // rather than compiling a property the runtime intentionally ignores.
        if (typeof specNode.captureResource === 'string' && specNode.captureResource.trim()) {
          warn(
            'process-capture-resource-unsupported',
            `Node "${key}": process captureResource is not supported; connect the process to a Resource node so it can call write_resource.`,
            key
          );
        }
        // captureKv (Tier 4): also persist this step's output to a cross-run kv key.
        if (typeof specNode.captureKv === 'string' && specNode.captureKv.trim()) {
          properties.captureKv = specNode.captureKv.trim();
        }
      } else if (type === 'subflow') {
        resolveSubflowTarget(specNode, key, depth, childAncestors, properties);
        if (specNode.inputMode !== undefined) {
          if (VALID_INPUT_MODES.has(specNode.inputMode)) {
            properties.inputMode = specNode.inputMode;
          } else {
            warn('invalid-input-mode', `Node "${key}": inputMode "${String(specNode.inputMode)}" is not valid (full-history | latest-message | isolated); omitted.`, key);
          }
        }
        if (specNode.outputMode !== undefined) {
          if (VALID_OUTPUT_MODES.has(specNode.outputMode)) {
            properties.outputMode = specNode.outputMode;
          } else {
            warn('invalid-output-mode', `Node "${key}": outputMode "${String(specNode.outputMode)}" is not valid (steps | final-only); omitted.`, key);
          }
        }
        // A prompt on a subflow is its isolated-mode input (runtime back-compat treats a
        // promptTemplate with no inputMode as isolated).
        // Note: subflow spec nodes have no `servers` array, so keepPills treats all their
        // pills as unresolvable (they are stripped with a 'pill-unresolved' warning).
        if (prompt !== undefined) {
          const { text: subText, stripped: subStripped, unresolved: subUnresolved } = processPills(
            prompt,
            options.keepPills ? { keepPills: true } : {}
          );
          if (subStripped && !options.keepPills) warn('pill-stripped', `Node "${key}": binding pills are not supported in generated prompts and were replaced with plain names.`, key);
          for (const u of subUnresolved) warn('pill-unresolved', `Node "${key}": pill "${u}" not resolved against wired servers — stripped.`, key);
          properties.promptTemplate = subText;
        }
        // Opt-in caller prompt (issue #96): only meaningful in isolated mode.
        if (typeof specNode.allowCallerPrompt === 'boolean') {
          properties.allowCallerPrompt = specNode.allowCallerPrompt;
        }
        // Opt-in agentic fan-out (issue #130 Phase 4): the routing model may pass
        // the parallel target set via the handoff tool.
        if (typeof specNode.allowCallerFanout === 'boolean') {
          properties.allowCallerFanout = specNode.allowCallerFanout;
        }
        const sessionScope = specNode.sessionScope
          ?? (options.newSubflowDefaults ? 'per-key' : undefined);
        if (
          sessionScope === 'per-visit'
          || sessionScope === 'per-run'
          || sessionScope === 'per-key'
        ) {
          // Keep the legacy runtime default implicit when an author explicitly
          // opts out with per-visit. The new-flow default is persisted as per-key.
          if (sessionScope !== 'per-visit') properties.sessionScope = sessionScope;
        } else if (specNode.sessionScope !== undefined) {
          warn('invalid-session-scope', `Node "${key}": sessionScope "${String(specNode.sessionScope)}" is not valid (per-visit | per-run | per-key); omitted.`, key);
        }
        if (typeof specNode.sessionKey === 'string' && specNode.sessionKey.trim()) {
          properties.sessionKey = specNode.sessionKey.trim();
        }
        // A single-child Subflow can still produce multiple lanes when its
        // incoming Process queues repeated handoffs, so presentation belongs
        // to every Subflow node rather than only legacy fan-out shapes.
        // Per requirements: 'separate' is now the only/default behavior.
        const resultPresentation = specNode.resultPresentation ?? 'separate';
        if (resultPresentation === 'separate') {
          properties.resultPresentation = 'separate';
        }
        // captureVariable (Tier 2c): save the subflow's folded output into a named run var.
        if (typeof specNode.captureVariable === 'string' && specNode.captureVariable.trim()) {
          properties.captureVariable = specNode.captureVariable.trim();
        }
        // captureResource (Tier 3): save the folded output as a named run resource.
        if (typeof specNode.captureResource === 'string' && specNode.captureResource.trim()) {
          properties.captureResource = specNode.captureResource.trim();
        }
        // captureKv (Tier 4): also persist the folded output to a cross-run kv key.
        if (typeof specNode.captureKv === 'string' && specNode.captureKv.trim()) {
          properties.captureKv = specNode.captureKv.trim();
        }
      } else if (type === 'resource') {
        // Tier 3: a data artifact. Run artifact (runName) OR static MCP
        // resource (server + uri) — runName wins when both are present.
        const runName = typeof specNode.runName === 'string' ? specNode.runName.trim() : '';
        const server = typeof specNode.server === 'string' ? specNode.server.trim() : '';
        const uri = typeof specNode.uri === 'string' ? specNode.uri.trim() : '';
        if (runName) {
          properties.scope = 'run';
          properties.runName = runName;
          if (server || uri) {
            warn('resource-both-bindings', `Node "${key}": a resource node is EITHER a run artifact ("runName") or a static MCP resource ("server"+"uri"); kept the run artifact.`, key);
          }
        } else {
          properties.scope = 'mcp';
          if (server) properties.boundServer = server;
          if (uri) properties.uri = uri;
          if (!server || !uri) {
            warn('resource-missing-binding', `Node "${key}": a static resource node needs both "server" and "uri" (or a "runName" for a run artifact).`, key);
          } else if (!knownServers.has(server)) {
            warn('server-unknown', `Node "${key}": MCP server "${server}" is not configured in FLUJO.`, key);
          }
        }
      }
      // Dropping a safety requirement silently would be the wrong failure, so a
      // malformed value stops the compile instead of only warning.
      if (type === 'process' || type === 'static') {
        if (specNode.requireApprovalFor !== undefined) {
          if (Array.isArray(specNode.requireApprovalFor) && specNode.requireApprovalFor.every((name) => typeof name === 'string')) {
            if (specNode.requireApprovalFor.length > 0) properties.requireApprovalFor = specNode.requireApprovalFor;
          } else {
            error('invalid-require-approval-for', `Node "${key}": requireApprovalFor must be a list of tool names.`, key);
          }
        }
        if (specNode.requireApprovalForWrites !== undefined) {
          if (typeof specNode.requireApprovalForWrites === 'boolean') {
            if (specNode.requireApprovalForWrites) properties.requireApprovalForWrites = true;
          } else {
            error('invalid-require-approval-for-writes', `Node "${key}": requireApprovalForWrites must be true or false.`, key);
          }
        }
      }
      // #1448: only a choice that differs from the default `auto` is stored.
      if (type === 'process') {
        if (specNode.toolLoading !== undefined) {
          if (TOOL_LOADING_MODES.includes(specNode.toolLoading)) {
            if (specNode.toolLoading !== 'auto') properties.toolLoading = specNode.toolLoading;
          } else {
            warn('invalid-tool-loading', `Node "${key}": toolLoading must be one of ${TOOL_LOADING_MODES.join(', ')}; using auto.`, key);
          }
        }
        if (specNode.codeMode !== undefined) {
          if (CODE_MODE_SETTINGS.includes(specNode.codeMode)) {
            if (specNode.codeMode !== 'auto') properties.codeMode = specNode.codeMode;
          } else {
            warn('invalid-code-mode', `Node "${key}": codeMode must be one of ${CODE_MODE_SETTINGS.join(', ')}; using auto.`, key);
          }
        }
        // #1226: the step's own tool result size limit; absent = the workspace setting.
        if (specNode.toolResultLimit !== undefined) {
          const limit = specNode.toolResultLimit;
          const maxBytes = typeof limit === 'number' ? kilobytesToToolResultBytes(String(limit)) : null;
          if (limit === 'auto' || limit === 'off') properties.toolResultLimit = { mode: limit };
          else if (maxBytes !== null) properties.toolResultLimit = { mode: 'custom', maxBytes };
          else {
            warn('invalid-tool-result-limit', `Node "${key}": toolResultLimit must be "auto", "off" or whole kilobytes from ${TOOL_RESULT_CUSTOM_MIN_KB} to ${TOOL_RESULT_CUSTOM_MAX_KB}; using the workspace setting.`, key);
          }
        }
      }
      if (type === 'signal') {
        // Signal node (issue #117): a pass-through that emits {topic, payload}.
        const topic = typeof specNode.topic === 'string' ? specNode.topic.trim() : '';
        if (topic) {
          properties.topic = topic;
        } else {
          warn('signal-missing-topic', `Node "${key}": a signal node needs a "topic" to emit.`, key);
        }
        if (typeof specNode.payloadTemplate === 'string' && specNode.payloadTemplate) {
          properties.payloadTemplate = specNode.payloadTemplate;
        } else if (prompt !== undefined) {
          // Back-compat authoring convenience: `prompt` doubles as the payload.
          properties.payloadTemplate = prompt;
        }
      } else if (type === 'static') {
        // Static node (issue #358/#380): pre-authored conversation injection; a pass-through
        // control node whose payload is fully declarative. Sanitise field-by-field — `entries`
        // is untrusted spec input and must never be spread verbatim into node properties.
        if (specNode.rules !== undefined) {
          const ruleIssues = decisionRuleIssues(specNode.rules, `Node "${key}"`);
          for (const issue of ruleIssues) issues.push({ ...issue, nodeKey: key });
          if (Array.isArray(specNode.rules) && specNode.rules.length > 0 && !ruleIssues.some((issue) => issue.severity === 'error')) {
            properties.rules = specNode.rules;
          }
        }
        if (specNode.decisionVariable !== undefined) {
          if (isValidRunVarName(specNode.decisionVariable)) properties.decisionVariable = specNode.decisionVariable;
          else error('decision-variable-invalid', `Node "${key}": decisionVariable is not a valid variable name.`, key);
        }
        const rawEntries = Array.isArray(specNode.entries) ? specNode.entries : [];
        const clean: FlowSpecStaticEntry[] = [];
        for (let i = 0; i < rawEntries.length && clean.length < MAX_STATIC_ENTRIES; i++) {
          const entry = rawEntries[i] as Record<string, unknown> | null | undefined;
          if (!entry || typeof entry !== 'object') {
            warn('static-invalid-entry', `Node "${key}": entry #${i + 1} is not an object; dropped.`, key);
            continue;
          }
          // Dropping a wait or a required approval would let a run continue without
          // the person it promised, so these problems stop the compile.
          const rejectOptions: { onReject?: 'stop' | 'continue'; rejectedText?: string } = {
            ...(entry.onReject === 'stop' || entry.onReject === 'continue' ? { onReject: entry.onReject } : {}),
            ...(typeof entry.rejectedText === 'string' && entry.rejectedText ? { rejectedText: entry.rejectedText } : {}),
          };
          if (entry.onReject !== undefined && entry.onReject !== 'stop' && entry.onReject !== 'continue') {
            issues.push({ severity: 'error', code: 'static-invalid-onreject', message: `Node "${key}": onReject must be stop or continue.`, nodeKey: key });
          }
          if (entry.kind === 'modelDecision') {
            // A check that drops out would let everything through, so problems stop the compile.
            const label = `Node "${key}", entry #${i + 1}`;
            const decisionIssues = modelDecisionIssues(entry, label);
            for (const issue of decisionIssues) issues.push({ ...issue, nodeKey: key });
            const ref = typeof entry.model === 'string' && entry.model ? entry.model : entry.boundModel;
            if (typeof ref !== 'string' || !ref) {
              error('model-decision-no-model', `${label}: a model decision needs a model.`, key);
            } else if (!decisionIssues.some((issue) => issue.severity === 'error')) {
              const resolved = resolveModel(ref, models);
              if (!resolved) warn('model-unresolved', `${label}: model "${ref}" does not match any configured model (by id, display name, or name).`, key);
              clean.push({
                kind: 'modelDecision',
                boundModel: resolved ?? ref,
                captureVariable: entry.captureVariable as string,
                question: entry.question as DecisionQuestion,
                ...(typeof entry.target === 'string' ? { target: entry.target as EdgeConditionTarget } : {}),
                ...(typeof entry.variable === 'string' ? { variable: entry.variable } : {}),
                ...(entry.onFailure === 'continue' ? { onFailure: 'continue' as const } : {}),
                ...(typeof entry.failureValue === 'string' ? { failureValue: entry.failureValue } : {}),
              });
            }
          } else if (entry.kind === 'humanGate') {
            if (typeof entry.text === 'string' && entry.text.trim()) {
              if (entry.captureVariable !== undefined && !isValidRunVarName(entry.captureVariable)) {
                error('static-invalid-capture', `Node "${key}": human gate entry #${i + 1} has an invalid capture variable.`, key);
              }
              clean.push({
                kind: 'humanGate',
                text: entry.text,
                ...(typeof entry.captureVariable === 'string' && isValidRunVarName(entry.captureVariable) ? { captureVariable: entry.captureVariable } : {}),
                ...rejectOptions,
              });
            } else {
              issues.push({ severity: 'error', code: 'static-human-gate-text', message: `Node "${key}": human gate entry #${i + 1} needs text that tells the person what to decide.`, nodeKey: key });
            }
          } else if (entry.kind === 'message') {
            const role = entry.role;
            const content = entry.content;
            if ((role === 'system' || role === 'user' || role === 'assistant') && typeof content === 'string') {
              const attachments = Array.isArray(entry.attachments)
                ? entry.attachments.flatMap((candidate) => {
                    if (!candidate || typeof candidate !== 'object') return [];
                    const item = candidate as Record<string, unknown>;
                    if (
                      (item.type !== 'document' && item.type !== 'audio' && item.type !== 'image' && item.type !== 'video')
                      || typeof item.content !== 'string'
                    ) return [];
                    return [{
                      type: item.type,
                      content: item.content,
                      ...(typeof item.id === 'string' ? { id: item.id } : {}),
                      ...(typeof item.originalName === 'string' ? { originalName: item.originalName } : {}),
                      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
                      ...(typeof item.transcript === 'string' ? { transcript: item.transcript } : {}),
                    }];
                  })
                : [];
              clean.push({ kind: 'message', role, content, ...(attachments.length > 0 ? { attachments } : {}) });
            } else {
              warn('static-invalid-entry', `Node "${key}": message entry #${i + 1} has an invalid role/content; dropped.`, key);
            }
          } else if (entry.kind === 'toolCall') {
            const toolName = entry.toolName;
            const argumentsJson = entry.argumentsJson;
            const result = entry.result;
            if (typeof toolName === 'string' && toolName.trim() && typeof argumentsJson === 'string' && typeof result === 'string') {
              const executionMode = entry.executionMode === 'real' ? 'real' : 'mock';
              const serverName = typeof entry.serverName === 'string' ? entry.serverName.trim() : '';
              if (entry.requireApproval !== undefined && entry.requireApproval !== true && entry.requireApproval !== false) {
                issues.push({ severity: 'error', code: 'static-invalid-require-approval', message: `Node "${key}": requireApproval must be true or false.`, nodeKey: key });
              }
              if (entry.requireApproval === true && (executionMode !== 'real' || !serverName)) {
                issues.push({ severity: 'error', code: 'static-mock-require-approval', message: `Node "${key}": requireApproval needs a real call with an MCP server.`, nodeKey: key });
              }
              const captureOptions: Pick<Extract<FlowSpecStaticEntry, { kind: 'toolCall' }>, 'captureVariable' | 'resultFormat' | 'onError' | 'requireApproval' | 'onReject' | 'rejectedText'> = {
                ...(entry.requireApproval === true ? { requireApproval: true, ...rejectOptions } : {}),
                ...(typeof entry.captureVariable === 'string' && entry.captureVariable.trim() ? { captureVariable: entry.captureVariable.trim() } : {}),
                ...(entry.resultFormat === 'text' || entry.resultFormat === 'json' ? { resultFormat: entry.resultFormat } : {}),
                ...(entry.onError === 'continue' || entry.onError === 'fail' ? { onError: entry.onError } : {}),
              };
              if (entry.onError !== undefined && entry.onError !== 'continue' && entry.onError !== 'fail') {
                issues.push({ severity: 'error', code: 'static-invalid-onerror', message: `Node "${key}": onError must be continue or fail.`, nodeKey: key });
              }
              if (entry.onError === 'fail' && (executionMode !== 'real' || !serverName)) {
                issues.push({ severity: 'error', code: 'static-mock-fail-policy', message: `Node "${key}": fail policy requires a real call with an MCP server.`, nodeKey: key });
              }
              if (entry.resultFormat !== undefined && entry.resultFormat !== 'text' && entry.resultFormat !== 'json') {
                issues.push({ severity: 'error', code: 'static-invalid-result-format', message: `Node "${key}": resultFormat must be text or json.`, nodeKey: key });
              }
              if (executionMode === 'real' && !serverName) {
                warn('static-real-toolcall-missing-server', `Node "${key}": real tool-call entry #${i + 1} needs a serverName; kept as a mock.`, key);
                clean.push({ kind: 'toolCall', toolName, argumentsJson, result, executionMode: 'mock', ...captureOptions });
              } else {
                clean.push({
                  kind: 'toolCall',
                  toolName,
                  argumentsJson,
                  result,
                  ...(entry.executionMode === 'real' || entry.executionMode === 'mock' ? { executionMode } : {}),
                  ...(serverName ? { serverName } : {}),
                  ...captureOptions,
                });
              }
              if (argumentsJson.trim()) {
                try {
                  JSON.parse(argumentsJson);
                } catch {
                  warn('static-toolcall-invalid-json', `Node "${key}": tool-call entry #${i + 1} has invalid JSON arguments.`, key);
                }
              }
            } else {
              warn('static-invalid-entry', `Node "${key}": tool-call entry #${i + 1} is missing toolName/argumentsJson/result; dropped.`, key);
            }
          } else {
            warn('static-invalid-entry', `Node "${key}": entry #${i + 1} has unknown kind "${String((entry as { kind?: unknown }).kind)}"; dropped.`, key);
          }
        }
        if (rawEntries.length > MAX_STATIC_ENTRIES) {
          warn('static-too-many-entries', `Node "${key}": only the first ${MAX_STATIC_ENTRIES} entries were kept.`, key);
        }
        if (clean.length > 0) {
          properties.entries = clean;
        } else {
          warn('static-no-entries', `Node "${key}": a static node has no entries; it injects nothing.`, key);
        }
        if (specNode.injectOnce === true) {
          properties.injectOnce = true;
        } else if (specNode.injectOnce !== undefined && typeof specNode.injectOnce !== 'boolean') {
          warn('static-invalid-injectonce', `Node \"${key}\": injectOnce must be a boolean; value ignored.`, key);
        }
        if (typeof specNode.outputTemplate === 'string') properties.outputTemplate = specNode.outputTemplate;
      } else if (type === 'human') {
        // A Human step that cannot run would let the flow promise a person it never asks,
        // so every problem stops the compile.
        Object.assign(properties, humanStepFields(specNode));
        for (const issue of humanStepIssues(properties)) error(issue.code, `Node "${key}": ${issue.message}`, key);
      }
      // finish: no properties.

      const node: FlowNode = {
        id: uuidv4(),
        type,
        position: { x: 0, y: 0 }, // layout pass below
        data: {
          label: type === 'finish' ? FINISH_NODE_LABEL : (specNode.label || defaultLabel(type)),
          type,
          ...(specNode.description ? { description: specNode.description } : {}),
          properties,
        },
      };
      nodesByKey.set(key, node);
      flowNodes.push(node);

      // --- MCP attachments (Process tool access or Static real tool calls) ---
      const attachmentRefs: FlowSpecServerRef[] = Array.isArray(specNode.servers)
        ? specNode.servers.map((ref) => ({ ...ref, ...(Array.isArray(ref.tools) ? { tools: [...ref.tools] } : {}) }))
        : [];
      if (type === 'static') {
        for (const staticEntry of (properties.entries ?? []) as FlowSpecStaticEntry[]) {
          if (staticEntry.kind !== 'toolCall' || staticEntry.executionMode !== 'real' || !staticEntry.serverName) continue;
          const existing = attachmentRefs.find((ref) => ref.name === staticEntry.serverName);
          if (!existing) {
            attachmentRefs.push({ name: staticEntry.serverName, tools: [staticEntry.toolName] });
          } else if (!Array.isArray(existing.tools)) {
            // Static real calls must remain runnable even when the server is
            // currently offline and the compiler cannot expand "all tools".
            existing.tools = [staticEntry.toolName];
          } else if (!existing.tools.includes(staticEntry.toolName)) {
            existing.tools.push(staticEntry.toolName);
          }
        }
      }
      if ((type === 'process' || type === 'static') && attachmentRefs.length > 0) {
        const seenServers = new Set<string>();
        for (const ref of attachmentRefs) {
          const serverName = ref?.name;
          if (!serverName || typeof serverName !== 'string') {
            warn('server-missing-name', `Node "${key}": a server reference is missing its "name"; skipped.`, key);
            continue;
          }
          if (seenServers.has(serverName)) continue;
          seenServers.add(serverName);
          if (!knownServers.has(serverName)) {
            warn('server-unknown', `Node "${key}": MCP server "${serverName}" is not configured in FLUJO.`, key);
          }
          const known = serverTools[serverName];
          let enabledTools: string[];
          if (Array.isArray(ref.tools)) {
            enabledTools = ref.tools.filter((t) => typeof t === 'string' && t);
            if (known) {
              const unknown = enabledTools.filter((t) => !known.includes(t));
              if (unknown.length > 0) {
                warn('tool-unknown', `Node "${key}": server "${serverName}" does not report tool(s): ${unknown.join(', ')}.`, key);
              }
            }
          } else {
            // Tools omitted → enable everything we know about (empty if the server is
            // unknown/offline — the builder is where the user refines this).
            enabledTools = known ? [...known] : [];
          }
          const mcpNode: FlowNode = {
            id: uuidv4(),
            type: 'mcp',
            position: { x: 0, y: 0 },
            data: {
              label: serverName,
              type: 'mcp',
              properties: { boundServer: serverName, enabledTools },
            },
          };
          flowNodes.push(mcpNode);
          mcpAttachments.push({ consumerKey: key, mcpNode });
        }
      } else if (type !== 'process' && type !== 'static' && attachmentRefs.length > 0) {
        warn('servers-on-unsupported-node', `Node "${key}": only process and static nodes can have "servers"; ignored.`, key);
      }
    }

    if (nodesByKey.size === 0) {
      error('no-usable-nodes', 'No usable nodes — the spec must contain at least a start node and one step.');
      return null;
    }

    // --- Pass 2: edges -------------------------------------------------------
    const edges: Edge[] = [];
    const seenControlPairs = new Set<string>();
    for (const specEdge of specEdges) {
      const fromKey = specEdge?.from;
      const toKey = specEdge?.to;
      const source = fromKey ? nodesByKey.get(fromKey) : undefined;
      const target = toKey ? nodesByKey.get(toKey) : undefined;
      if (!source || !target) {
        error('edge-unknown-node', `Edge "${String(fromKey)}" -> "${String(toKey)}" references a node key that does not exist (or was dropped).`);
        continue;
      }
      if (source === target) {
        error('edge-self-loop', `Edge "${fromKey}" -> "${toKey}": a node cannot connect to itself.`);
        continue;
      }
      // Tier 3: an edge touching a resource node is DATA wiring, not flow
      // control. Legality mirrors getConnectionError: resource ↔ process only.
      // Direction is meaning (resource→process = consume, process→resource =
      // produce), so it is preserved verbatim; conditions/bidirectional don't
      // apply to data wiring and are dropped with a warning.
      if (source.type === 'resource' || target.type === 'resource') {
        const resourcePair =
          (source.type === 'resource' && target.type === 'process') ||
          (source.type === 'process' && target.type === 'resource');
        if (!resourcePair) {
          error('resource-edge-invalid', `Edge "${fromKey}" -> "${toKey}": resource nodes connect only to process nodes.`);
          continue;
        }
        if (specEdge.condition) {
          warn('resource-edge-condition', `Edge "${fromKey}" -> "${toKey}": conditions do not apply to resource wiring; dropped.`);
        }
        if (specEdge.bidirectional === true) {
          warn('resource-edge-bidirectional', `Edge "${fromKey}" -> "${toKey}": resource wiring is directional (read vs write); "bidirectional" was ignored — add the opposite edge explicitly if the step both reads and writes.`);
        }
        const pairKey = `${fromKey}->${toKey}`;
        if (seenControlPairs.has(pairKey)) {
          warn('edge-duplicate', `Edge "${fromKey}" -> "${toKey}" appears more than once; kept the first.`);
          continue;
        }
        seenControlPairs.add(pairKey);
        edges.push(resourceEdge(source, target));
        continue;
      }
      // Same legality rules as the builder's getConnectionError for flow control.
      if (target.type === 'start') {
        error('edge-into-start', `Edge "${fromKey}" -> "${toKey}": nothing may connect INTO a start node.`);
        continue;
      }
      if (source.type === 'finish') {
        error('edge-out-of-finish', `Edge "${fromKey}" -> "${toKey}": nothing may connect OUT OF a finish node.`);
        continue;
      }
      let humanOutcome: HumanRoute | undefined;
      if (specEdge.humanOutcome !== undefined) {
        if (source.type !== 'human') {
          warn('edge-human-outcome-non-human', `Edge "${fromKey}" -> "${toKey}": only edges leaving a human node can be for an answer; humanOutcome dropped.`);
        } else if (!(HUMAN_ROUTES as readonly string[]).includes(specEdge.humanOutcome)) {
          error('edge-human-outcome', `Edge "${fromKey}" -> "${toKey}": humanOutcome is accepted, rejected or timed_out.`);
          continue;
        } else {
          humanOutcome = specEdge.humanOutcome;
        }
      }
      const pair = `${fromKey}->${toKey}${humanOutcome ? `:${humanOutcome}` : ''}`;
      if (seenControlPairs.has(pair)) {
        warn('edge-duplicate', `Edge "${fromKey}" -> "${toKey}" appears more than once; kept the first.`);
        continue;
      }
      seenControlPairs.add(pair);
      let bidirectional = specEdge.bidirectional === true;
      if (bidirectional && (source.type === 'start' || target.type === 'finish')) {
        // The reverse direction would be illegal (into start / out of finish).
        warn('bidirectional-illegal', `Edge "${fromKey}" -> "${toKey}" cannot be bidirectional; downgraded to one-way.`);
        bidirectional = false;
      }

      // Tier 2b: deterministic edge condition. Sanitize here so a bad predicate
      // is dropped (warned) rather than carried into the runtime graph. Only
      // process, start, static and human nodes route deterministically, so a condition on
      // any other source is dropped with a warning (it would be silently ignored).
      let condition: EdgeCondition | undefined;
      const rawCond = specEdge.condition;
      if (rawCond && typeof rawCond === 'object') {
        // A default target is omitted so a plain condition keeps its compact form.
        const targetProp: { target?: EdgeConditionTarget } = rawCond.target && rawCond.target !== defaultConditionTarget(source.type)
          && (EDGE_CONDITION_TARGETS as readonly string[]).includes(rawCond.target)
          ? { target: rawCond.target }
          : {};
        const variableProp = rawCond.target === 'variable' && typeof rawCond.variable === 'string' && rawCond.variable.trim()
          ? { variable: rawCond.variable.trim(), ...(rawCond.from !== undefined ? { from: rawCond.from } : {}) }
          : {};
        if (rawCond.target === 'variable' && !('variable' in variableProp)) {
          // Dropping this condition would turn a checked route into an open one.
          error('edge-condition-variable', `Edge "${fromKey}" -> "${toKey}" tests a variable but does not name one.`);
        } else if (!CONDITION_SOURCE_NODE_TYPES.includes(source.type ?? 'unknown')) {
          warn(
            'edge-condition-non-process',
            `Edge "${fromKey}" -> "${toKey}" has a condition but leaves a ${source.type} node; conditions only route from process, start, static and human nodes and were dropped.`
          );
        } else if (!isValidConditionKind(rawCond.kind)) {
          warn(
            'edge-condition-kind',
            `Edge "${fromKey}" -> "${toKey}" has an unknown condition kind "${String(rawCond.kind)}"; the condition was dropped.`
          );
        } else if (rawCond.kind === 'exists') {
          condition = {
            kind: 'exists',
            ...targetProp,
            ...variableProp,
            ...(rawCond.negate === true ? { negate: true } : {}),
          };
        } else if (rawCond.kind === 'always') {
          // Tier 2b (issue #111): explicit always-true fallback predicate. It
          // routes on ANY reply and legitimately carries no "value", so it must
          // NOT be dropped by the value-required check below.
          condition = {
            kind: 'always',
            ...targetProp,
            ...(rawCond.negate === true ? { negate: true } : {}),
          };
        } else if (typeof rawCond.value !== 'string' || rawCond.value.length === 0) {
          warn(
            'edge-condition-value',
            `Edge "${fromKey}" -> "${toKey}" has a condition with no "value"; the condition was dropped.`
          );
        } else {
          if (rawCond.kind === 'regex' && !isRegexCompilable(rawCond.value)) {
            warn(
              'edge-condition-regex',
              `Edge "${fromKey}" -> "${toKey}" has a regex condition that does not compile; it is kept but will never match at runtime.`
            );
          }
          condition = {
            kind: rawCond.kind,
            value: rawCond.value,
            ...targetProp,
            ...variableProp,
            ...(rawCond.ignoreCase === true ? { ignoreCase: true } : {}),
            ...(rawCond.negate === true ? { negate: true } : {}),
          };
        }
      }

      edges.push(controlEdge(source, target, bidirectional, condition, humanOutcome));
    }

    // MCP edges after control edges (order is cosmetic; grouping aids debugging).
    for (const { consumerKey, mcpNode } of mcpAttachments) {
      const consumerNode = nodesByKey.get(consumerKey)!;
      edges.push(mcpEdge(consumerNode, mcpNode));
    }

    // --- Pass 3: layout ------------------------------------------------------
    // Positions are honoured only at the root level (they key off root node ids).
    layout(flowNodes, nodesByKey, edges, mcpAttachments, depth === 0 ? options.positions : undefined);

    // Dropping an entry would change what the list means, and dropping the list would
    // lift the limit, so an unknown model or a malformed list stops the compile.
    const allowedModels: string[] = [];
    if (levelSpec?.allowedModels !== undefined) {
      if (!Array.isArray(levelSpec.allowedModels) || levelSpec.allowedModels.some((ref) => typeof ref !== 'string')) {
        issues.push({ severity: 'error', code: 'invalid-allowed-models', message: 'allowedModels must be a list of model ids or names.' });
      } else {
        for (const ref of levelSpec.allowedModels) {
          const resolved = resolveModel(ref, context.models ?? []);
          if (resolved) allowedModels.push(resolved);
          else issues.push({ severity: 'error', code: 'allowed-model-unknown', message: `allowedModels names "${ref}", which is not a known model.` });
        }
      }
    }

    const flow: Flow = {
      id: flowId,
      name: flowName,
      ...(levelSpec?.description ? { description: levelSpec.description } : {}),
      ...(levelSpec?.allowedModels !== undefined ? { allowedModels } : {}),
      nodes: flowNodes,
      edges,
    };
    // Register AFTER children compiled so a descendant can never resolve this flow (cycle
    // guard); a later sibling, compiled after this returns, still can.
    bundle.push(flow);
    bundleRefs.push({ id: flow.id, name: flow.name });
    return flow;
  }

  /**
   * Resolve a subflow node's target, honouring the precedence
   *   flow (single existing) > subflowSpec (single inline child) >
   *   parallelFlows (fan-out to existing) > parallelSubflowSpecs (fan-out to inline) >
   *   generateSubflow (generator-only).
   * Single-child sources set `properties.subflowId`; the parallel sources set
   * `properties.parallelSubflowIds` (issue #102) plus the tuning fields.
   */
  function resolveSubflowTarget(
    specNode: FlowSpecNode,
    key: string,
    depth: number,
    ancestorNames: string[],
    properties: Record<string, unknown>
  ): void {
    const hasParallelFlows = Array.isArray(specNode.parallelFlows) && specNode.parallelFlows.length > 0;
    const hasParallelSpecs = Array.isArray(specNode.parallelSubflowSpecs) && specNode.parallelSubflowSpecs.length > 0;
    // Dynamic fan-out (issue #130): a run-variable name whose value lists the
    // fan-out targets at runtime. It can decorate a static `parallelFlows` base
    // (runtime override) or stand ALONE as the sole target source.
    const parallelVar =
      typeof specNode.parallelFlowsVariable === 'string' ? specNode.parallelFlowsVariable.trim() : '';
    const present = [
      specNode.flow !== undefined && specNode.flow !== null ? 'flow' : null,
      specNode.subflowSpec !== undefined && specNode.subflowSpec !== null ? 'subflowSpec' : null,
      hasParallelFlows ? 'parallelFlows' : null,
      hasParallelSpecs ? 'parallelSubflowSpecs' : null,
      specNode.generateSubflow !== undefined && specNode.generateSubflow !== null ? 'generateSubflow' : null,
    ].filter(Boolean);
    if (present.length > 1) {
      warn(
        'subflow-multiple-sources',
        `Node "${key}": a subflow node should have only one target source ("flow", "subflowSpec", "parallelFlows", "parallelSubflowSpecs", or "generateSubflow"); applying precedence flow > subflowSpec > parallelFlows > parallelSubflowSpecs > generateSubflow.`,
        key
      );
    }

    // Map-over-list (Tier 2a): a modifier on a SINGLE-child subflow that runs the
    // child once per item. It is NOT a target source — it decorates `flow` /
    // `subflowSpec` — so it is resolved here (stamped onto properties before the
    // single-child branches below set subflowId) and is mutually exclusive with
    // the parallel fan-out sources.
    if (specNode.mapOverList === true) {
      const hasSingleChild =
        (specNode.flow !== undefined && specNode.flow !== null) ||
        (specNode.subflowSpec !== undefined && specNode.subflowSpec !== null);
      if (hasParallelFlows || hasParallelSpecs) {
        error(
          'subflow-map-and-parallel',
          `Node "${key}": "mapOverList" runs a SINGLE child once per item and cannot be combined with "parallelFlows"/"parallelSubflowSpecs".`,
          key
        );
      }
      if (!hasSingleChild) {
        error(
          'subflow-map-no-child',
          `Node "${key}": "mapOverList" needs a single child ("flow" or "subflowSpec") to run once per item.`,
          key
        );
      } else {
        properties.mapOverList = true;
        if (specNode.itemSplit !== undefined) {
          if (specNode.itemSplit === 'json-array' || specNode.itemSplit === 'lines') {
            properties.itemSplit = specNode.itemSplit;
          } else {
            warn('invalid-item-split', `Node "${key}": itemSplit "${String(specNode.itemSplit)}" is not valid (json-array | lines); using json-array.`, key);
          }
        }
        if (specNode.sequential === true) properties.sequential = true;
        // Per-item runs reuse the parallel pool/join/error tuning.
        applyParallelTuning(specNode, properties);
      }
    }

    // Spawn briefs (issue #156): a modifier on a SINGLE-child subflow that runs
    // the child once per author-defined brief, in parallel. Like map-over-list it
    // is NOT a target source — it decorates `flow` / `subflowSpec` — and it is
    // mutually exclusive with the parallel fan-out sources and map-over-list.
    const specBriefs = Array.isArray(specNode.spawnBriefs)
      ? specNode.spawnBriefs.filter((b): b is string => typeof b === 'string' && b.trim() !== '')
      : [];
    if (specBriefs.length > 0) {
      const hasSingleChild =
        (specNode.flow !== undefined && specNode.flow !== null) ||
        (specNode.subflowSpec !== undefined && specNode.subflowSpec !== null);
      if (hasParallelFlows || hasParallelSpecs) {
        error(
          'subflow-spawn-and-parallel',
          `Node "${key}": "spawnBriefs" runs a SINGLE child once per brief and cannot be combined with "parallelFlows"/"parallelSubflowSpecs".`,
          key
        );
      } else if (specNode.mapOverList === true) {
        error(
          'subflow-spawn-and-map',
          `Node "${key}": "spawnBriefs" cannot be combined with "mapOverList"; use one lane source or the other.`,
          key
        );
      } else if (!hasSingleChild) {
        error(
          'subflow-spawn-no-child',
          `Node "${key}": "spawnBriefs" needs a single child ("flow" or "subflowSpec") to spawn once per brief.`,
          key
        );
      } else {
        properties.spawnBriefs = specBriefs;
        // Spawn lanes reuse the parallel pool/join/error tuning.
        applyParallelTuning(specNode, properties);
      }
    }

    // Dynamic fan-out target selection (issue #130): stamp the run-variable name
    // so the runtime resolves the targets. Mutually exclusive with map-over-list
    // (fan-out vs per-item). It never resolves a static child here — the target
    // set is runtime-determined — so it does not participate in the single-child
    // precedence and can accompany a static `parallelFlows` base.
    if (parallelVar) {
      if (specNode.mapOverList === true) {
        error(
          'subflow-map-and-parallel-var',
          `Node "${key}": "parallelFlowsVariable" (dynamic fan-out) cannot be combined with "mapOverList".`,
          key
        );
      } else {
        properties.parallelSubflowIdsVar = parallelVar;
      }
    }

    if (specNode.flow) {
      // A reference to an ancestor by name would close a loop (A → B → A).
      if (ancestorNames.some((n) => n.toLowerCase() === specNode.flow!.toLowerCase())) {
        error('subflow-cycle', `Node "${key}": flow "${specNode.flow}" refers to an ancestor flow, which would create a cycle.`, key);
        return;
      }
      const resolved = resolveFlowRef(specNode.flow, [...(context.flows ?? []), ...bundleRefs]);
      if (resolved) {
        properties.subflowId = resolved;
      } else {
        error('subflow-unresolved', `Node "${key}": flow "${specNode.flow}" does not match any existing flow (by id or name).`, key);
      }
      return;
    }

    if (specNode.subflowSpec) {
      if (depth + 1 > maxDepth) {
        error('subflow-too-deep', `Node "${key}": nested subflows may not go deeper than ${maxDepth} level(s); this inline subflow was not compiled.`, key);
        return;
      }
      if (flowCount >= maxFlows) {
        error('subflow-too-many', `Node "${key}": compiling this inline subflow would exceed the maximum of ${maxFlows} flows in one bundle; it was not compiled.`, key);
        return;
      }
      const childFlow = compileLevel(specNode.subflowSpec, depth + 1, ancestorNames);
      if (childFlow) {
        properties.subflowId = childFlow.id;
      } else {
        error('subflow-child-empty', `Node "${key}": the inline "subflowSpec" produced no usable flow.`, key);
      }
      return;
    }

    // --- Parallel fan-out to EXISTING flows (issue #102) --------------------
    if (hasParallelFlows) {
      const laneIds: string[] = [];
      for (const ref of specNode.parallelFlows!) {
        if (typeof ref !== 'string' || !ref) {
          error('parallel-flow-invalid', `Node "${key}": a "parallelFlows" entry is missing or not a string.`, key);
          continue;
        }
        // Per-lane cycle guard, mirroring the single-child `flow` path.
        if (ancestorNames.some((n) => n.toLowerCase() === ref.toLowerCase())) {
          error('subflow-cycle', `Node "${key}": parallel flow "${ref}" refers to an ancestor flow, which would create a cycle.`, key);
          continue;
        }
        const resolved = resolveFlowRef(ref, [...(context.flows ?? []), ...bundleRefs]);
        if (resolved) {
          if (!laneIds.includes(resolved)) laneIds.push(resolved);
        } else {
          error('parallel-flow-unresolved', `Node "${key}": parallel flow "${ref}" does not match any existing flow (by id or name).`, key);
        }
      }
      if (laneIds.length > 0) {
        properties.parallelSubflowIds = laneIds;
        applyParallelTuning(specNode, properties);
      } else {
        error('parallel-empty', `Node "${key}": "parallelFlows" resolved to no runnable lanes.`, key);
      }
      return;
    }

    // --- Parallel fan-out to INLINE child specs (issue #102) ---------------
    if (hasParallelSpecs) {
      const laneIds: string[] = [];
      for (const childSpec of specNode.parallelSubflowSpecs!) {
        if (!childSpec || typeof childSpec !== 'object') {
          error('parallel-spec-invalid', `Node "${key}": a "parallelSubflowSpecs" entry is not a FlowSpec object.`, key);
          continue;
        }
        if (depth + 1 > maxDepth) {
          error('subflow-too-deep', `Node "${key}": nested subflows may not go deeper than ${maxDepth} level(s); a parallel inline subflow was not compiled.`, key);
          continue;
        }
        if (flowCount >= maxFlows) {
          error('subflow-too-many', `Node "${key}": compiling a parallel inline subflow would exceed the maximum of ${maxFlows} flows in one bundle; it was not compiled.`, key);
          continue;
        }
        const childFlow = compileLevel(childSpec, depth + 1, ancestorNames);
        if (childFlow) {
          laneIds.push(childFlow.id);
        } else {
          error('subflow-child-empty', `Node "${key}": a "parallelSubflowSpecs" entry produced no usable flow.`, key);
        }
      }
      if (laneIds.length > 0) {
        properties.parallelSubflowIds = laneIds;
        applyParallelTuning(specNode, properties);
      } else {
        error('parallel-empty', `Node "${key}": "parallelSubflowSpecs" produced no runnable lanes.`, key);
      }
      return;
    }

    // Standalone DYNAMIC fan-out (issue #130): the whole target set comes from the
    // runtime variable, so there is no static child to resolve above. Apply the
    // parallel tuning and return before the "missing flow" error.
    if (parallelVar && properties.parallelSubflowIdsVar) {
      applyParallelTuning(specNode, properties);
      return;
    }

    if (specNode.generateSubflow !== undefined && specNode.generateSubflow !== null) {
      error(
        'subflow-generate-unsupported',
        `Node "${key}": "generateSubflow" is only available through the AI flow generator. Use "subflowSpec" for deterministic nested authoring, or "flow" to reference an existing flow.`,
        key
      );
      return;
    }

    error('subflow-missing-flow', `Node "${key}": subflow nodes need a "flow" (existing flow), a "subflowSpec" (inline child), "parallelFlows"/"parallelSubflowSpecs" (concurrent children), or "generateSubflow".`, key);
  }

  /** Map the parallel tuning fields onto the subflow node's properties (issue #102). */
  function applyParallelTuning(specNode: FlowSpecNode, properties: Record<string, unknown>): void {
    if (specNode.concurrencyLimit !== undefined) {
      if (typeof specNode.concurrencyLimit === 'number' && !Number.isNaN(specNode.concurrencyLimit)) {
        properties.concurrencyLimit = Math.max(1, Math.floor(specNode.concurrencyLimit));
      } else {
        warn('invalid-concurrency-limit', `Node "${specNode.key}": concurrencyLimit "${String(specNode.concurrencyLimit)}" is not a number; using the runtime default.`, specNode.key);
      }
    }
    if (typeof specNode.joinSeparator === 'string') {
      properties.joinSeparator = specNode.joinSeparator;
    }
    if (specNode.errorStrategy !== undefined) {
      if (specNode.errorStrategy === 'fail-fast' || specNode.errorStrategy === 'collect-all') {
        properties.errorStrategy = specNode.errorStrategy;
      } else {
        warn('invalid-error-strategy', `Node "${specNode.key}": errorStrategy "${String(specNode.errorStrategy)}" is not valid (fail-fast | collect-all); using collect-all.`, specNode.key);
      }
    }
  }
}

/**
 * Reverse of {@link compileFlowSpec} (issue #99, AI-Improve): serialize an existing Flow
 * back into a semantic {@link FlowSpec} so it can be shown to the flow-generation model for
 * an "improve this flow" pass.
 *
 * Each spec node's `key` is the ORIGINAL FlowNode id, so the improve caller can (a) tell the
 * model to preserve keys for nodes it does not restructure and (b) hand compileFlowSpec a
 * `positions` map keyed by those same keys, keeping unchanged nodes exactly where they were
 * on the canvas. MCP nodes are folded back into their process node's `servers` list (never
 * emitted as spec nodes — mirroring compileFlowSpec's rule 3), and MCP edges are
 * reconstructed from `servers`, not serialized.
 *
 * Round-trip goal: `compileFlowSpec(flowToSpec(flow))` reproduces `flow` modulo cosmetic
 * defaults (fresh uuids; auto-layout when no positions are supplied). Pinned by
 * __tests__/flow/flowToSpec.test.ts.
 */
export function flowToSpec(flow: Flow): FlowSpec {
  const nodes: FlowNode[] = Array.isArray(flow?.nodes) ? flow.nodes : [];
  const edges: Edge[] = Array.isArray(flow?.edges) ? flow.edges : [];

  // Index MCP nodes so each process node can pull back its bound server + enabled tools.
  const mcpById = new Map<string, FlowNode>();
  for (const n of nodes) if (n.type === 'mcp') mcpById.set(n.id, n);
  const humanNodeIds = new Set(nodes.filter((n) => n.type === 'human').map((n) => n.id));

  // Tool-consumer node id → server refs, independent of authored edge direction.
  const serversByConsumer = new Map<string, FlowSpecServerRef[]>();
  for (const e of edges) {
    if ((e.data as { edgeType?: string } | undefined)?.edgeType !== 'mcp') continue;
    const mcp = mcpById.get(e.target) ?? mcpById.get(e.source);
    if (!mcp) continue;
    const consumerId = mcp.id === e.target ? e.source : e.target;
    const props = (mcp.data?.properties ?? {}) as Record<string, unknown>;
    const name =
      typeof props.boundServer === 'string' && props.boundServer ? props.boundServer : mcp.data?.label;
    if (!name || typeof name !== 'string') continue;
    const tools = Array.isArray(props.enabledTools)
      ? (props.enabledTools.filter((t): t is string => typeof t === 'string' && !!t))
      : undefined;
    const list = serversByConsumer.get(consumerId) ?? [];
    list.push({ name, ...(tools ? { tools } : {}) });
    serversByConsumer.set(consumerId, list);
  }

  const specNodes: FlowSpecNode[] = [];
  for (const node of nodes) {
    if (node.type === 'mcp') continue; // folded into `servers`
    const type = node.type;
    if (type !== 'start' && type !== 'process' && type !== 'finish' && type !== 'subflow' && type !== 'resource' && type !== 'signal' && type !== 'static' && type !== 'human') continue;
    const props = (node.data?.properties ?? {}) as Record<string, unknown>;
    const specNode: FlowSpecNode = {
      key: node.id,
      type,
      // Finish nodes always carry the canonical name; never round-trip a custom label for them (issue #188).
      ...(type !== 'finish' && node.data?.label ? { label: node.data.label } : {}),
      ...(node.data?.description ? { description: node.data.description } : {}),
    };
    if (type === 'start') {
      if (typeof props.promptTemplate === 'string' && props.promptTemplate) specNode.prompt = props.promptTemplate;
    } else if (type === 'process') {
      if (typeof props.promptTemplate === 'string' && props.promptTemplate) specNode.prompt = props.promptTemplate;
      if (typeof props.boundModel === 'string' && props.boundModel) specNode.model = props.boundModel;
      if (props.systemPromptPolicy === 'stable' || props.systemPromptPolicy === 'per-turn') specNode.systemPromptPolicy = props.systemPromptPolicy;
      if (typeof props.inputMode === 'string') specNode.inputMode = props.inputMode as FlowSpecNode['inputMode'];
      if (typeof props.isolatedPrompt === 'string' && props.isolatedPrompt) specNode.isolatedPrompt = props.isolatedPrompt;
      // Opt-out caller prompt (issue #96): round-trip only the explicit false
      // (true is the default and stays implicit, like the subflow side).
      if (props.allowCallerPrompt === false) specNode.allowCallerPrompt = false;
      if (typeof props.outputMode === 'string') specNode.outputMode = props.outputMode as FlowSpecNode['outputMode'];
      if (typeof props.maxTurns === 'number' && props.maxTurns > 0) specNode.maxTurns = props.maxTurns;
      if (typeof props.reasoningEffort === 'string' && props.reasoningEffort.trim()) {
        specNode.reasoningEffort = props.reasoningEffort.trim();
      }
      if (props.terminalRouting === 'tool-free') specNode.terminalRouting = 'tool-free';
      if (Array.isArray(props.requireApprovalFor) && props.requireApprovalFor.length > 0) specNode.requireApprovalFor = props.requireApprovalFor as string[];
      if (props.requireApprovalForWrites === true) specNode.requireApprovalForWrites = true;
      const toolLoading = normalizeToolLoadingMode(props.toolLoading);
      if (toolLoading !== 'auto') specNode.toolLoading = toolLoading;
      const codeMode = normalizeCodeModeSetting(props.codeMode);
      if (codeMode !== 'auto') specNode.codeMode = codeMode;
      if (props.enableTodoTool === true) specNode.enableTodoTool = true;
      const ultracode = normalizeUltracodeSetting(props.ultracode);
      if (ultracode !== 'off') specNode.ultracode = ultracode;
      if (typeof props.workflowScript === 'string' && props.workflowScript) specNode.workflowScript = props.workflowScript;
      const toolResultLimit = normalizeStepToolResultLimit(props.toolResultLimit);
      if (toolResultLimit) {
        specNode.toolResultLimit = toolResultLimit.mode === 'custom' ? toolResultBytesToKilobytes(toolResultLimit.maxBytes) : toolResultLimit.mode;
      }
      if (props.excludeModelPrompt === true) specNode.excludeModelPrompt = true;
      if (props.excludeStartNodePrompt === true) specNode.excludeStartNodePrompt = true;
      if (props.excludeSystemPrompt === true) specNode.excludeSystemPrompt = true;
      const excludedSections = normalizeExcludedSystemPromptSections(props.excludeSystemPromptSections);
      if (excludedSections.length > 0) specNode.excludeSystemPromptSections = excludedSections;
      if (Array.isArray(props.allowedTools) && props.allowedTools.length > 0) {
        specNode.allowedTools = props.allowedTools.filter((t: unknown): t is string => typeof t === 'string' && !!t);
      }
      if (typeof props.captureVariable === 'string' && props.captureVariable) specNode.captureVariable = props.captureVariable;
      if (typeof props.captureResource === 'string' && props.captureResource) specNode.captureResource = props.captureResource;
      if (typeof props.captureKv === 'string' && props.captureKv) specNode.captureKv = props.captureKv;
      const servers = serversByConsumer.get(node.id);
      if (servers && servers.length > 0) specNode.servers = servers;
    } else if (type === 'subflow') {
      // Parallel fan-out (issue #102) takes precedence over the single-child target.
      if (Array.isArray(props.parallelSubflowIds) && props.parallelSubflowIds.length > 0) {
        specNode.parallelFlows = props.parallelSubflowIds.filter((id: unknown): id is string => typeof id === 'string' && !!id);
        if (typeof props.concurrencyLimit === 'number' && props.concurrencyLimit > 0) specNode.concurrencyLimit = props.concurrencyLimit;
        if (typeof props.joinSeparator === 'string') specNode.joinSeparator = props.joinSeparator;
        if (props.errorStrategy === 'fail-fast' || props.errorStrategy === 'collect-all') specNode.errorStrategy = props.errorStrategy;
      } else if (typeof props.subflowId === 'string' && props.subflowId) {
        specNode.flow = props.subflowId;
        // Map-over-list (Tier 2a): a single-child modifier — round-trip alongside `flow`.
        if (props.mapOverList === true) {
          specNode.mapOverList = true;
          if (props.itemSplit === 'json-array' || props.itemSplit === 'lines') specNode.itemSplit = props.itemSplit;
          if (props.sequential === true) specNode.sequential = true;
          if (typeof props.concurrencyLimit === 'number' && props.concurrencyLimit > 0) specNode.concurrencyLimit = props.concurrencyLimit;
          if (typeof props.joinSeparator === 'string') specNode.joinSeparator = props.joinSeparator;
          if (props.errorStrategy === 'fail-fast' || props.errorStrategy === 'collect-all') specNode.errorStrategy = props.errorStrategy;
        }
        // Spawn briefs (issue #156): the other single-child lane modifier.
        const roundTripBriefs = Array.isArray(props.spawnBriefs)
          ? props.spawnBriefs.filter((b: unknown): b is string => typeof b === 'string' && b.trim() !== '')
          : [];
        if (roundTripBriefs.length > 0) {
          specNode.spawnBriefs = roundTripBriefs;
          if (typeof props.concurrencyLimit === 'number' && props.concurrencyLimit > 0) specNode.concurrencyLimit = props.concurrencyLimit;
          if (typeof props.joinSeparator === 'string') specNode.joinSeparator = props.joinSeparator;
          if (props.errorStrategy === 'fail-fast' || props.errorStrategy === 'collect-all') specNode.errorStrategy = props.errorStrategy;
        }
      }
      // Dynamic fan-out (issue #130): round-trip the run-variable target selector.
      // It can accompany a static `parallelFlows` base or stand alone; when alone,
      // the parallel/single branches above did not carry the tuning, so do it here.
      if (typeof props.parallelSubflowIdsVar === 'string' && props.parallelSubflowIdsVar) {
        specNode.parallelFlowsVariable = props.parallelSubflowIdsVar;
        if (!specNode.parallelFlows && !specNode.flow) {
          if (typeof props.concurrencyLimit === 'number' && props.concurrencyLimit > 0) specNode.concurrencyLimit = props.concurrencyLimit;
          if (typeof props.joinSeparator === 'string') specNode.joinSeparator = props.joinSeparator;
          if (props.errorStrategy === 'fail-fast' || props.errorStrategy === 'collect-all') specNode.errorStrategy = props.errorStrategy;
        }
      }
      if (typeof props.inputMode === 'string') specNode.inputMode = props.inputMode as FlowSpecNode['inputMode'];
      if (typeof props.outputMode === 'string') specNode.outputMode = props.outputMode as FlowSpecNode['outputMode'];
      if (typeof props.promptTemplate === 'string' && props.promptTemplate) specNode.prompt = props.promptTemplate;
      if (props.allowCallerPrompt === true) specNode.allowCallerPrompt = true;
      if (props.allowCallerFanout === true) specNode.allowCallerFanout = true;
      if (props.sessionScope === 'per-run' || props.sessionScope === 'per-key') specNode.sessionScope = props.sessionScope;
      if (typeof props.sessionKey === 'string' && props.sessionKey.trim()) specNode.sessionKey = props.sessionKey.trim();
      if (typeof props.captureVariable === 'string' && props.captureVariable) specNode.captureVariable = props.captureVariable;
      if (typeof props.captureResource === 'string' && props.captureResource) specNode.captureResource = props.captureResource;
      if (typeof props.captureKv === 'string' && props.captureKv) specNode.captureKv = props.captureKv;
      // Result presentation mode (issue #359): round-trip only the explicit 'separate'
      // ('joined' is the default and stays implicit).
      if (props.resultPresentation === 'separate') specNode.resultPresentation = 'separate';
    } else if (type === 'resource') {
      // Tier 3: round-trip the binding so AI-Improve never drops resource nodes.
      if (props.scope === 'run' && typeof props.runName === 'string' && props.runName) {
        specNode.runName = props.runName;
      } else {
        if (typeof props.boundServer === 'string' && props.boundServer) specNode.server = props.boundServer;
        if (typeof props.uri === 'string' && props.uri) specNode.uri = props.uri;
      }
    } else if (type === 'signal') {
      // Issue #117: round-trip topic/payload so AI-Improve never drops signal nodes.
      if (typeof props.topic === 'string' && props.topic) specNode.topic = props.topic;
      if (typeof props.payloadTemplate === 'string' && props.payloadTemplate) specNode.payloadTemplate = props.payloadTemplate;
    } else if (type === 'static') {
      // Issue #358/#380: round-trip entries so AI-Improve never drops static nodes.
      if (Array.isArray(props.entries) && props.entries.length > 0) specNode.entries = props.entries;
      if (props.injectOnce === true) specNode.injectOnce = true;
      if (typeof props.outputTemplate === 'string') specNode.outputTemplate = props.outputTemplate;
      if (Array.isArray(props.requireApprovalFor) && props.requireApprovalFor.length > 0) specNode.requireApprovalFor = props.requireApprovalFor as string[];
      if (props.requireApprovalForWrites === true) specNode.requireApprovalForWrites = true;
      if (Array.isArray(props.rules) && props.rules.length > 0) specNode.rules = props.rules as DecisionRule[];
      if (typeof props.decisionVariable === 'string' && props.decisionVariable) specNode.decisionVariable = props.decisionVariable;
      const servers = serversByConsumer.get(node.id);
      if (servers && servers.length > 0) specNode.servers = servers;
    } else if (type === 'human') {
      Object.assign(specNode, humanStepFields(props));
    }
    // finish: no properties to carry.
    specNodes.push(specNode);
  }

  // Control edges only — MCP edges are rebuilt from `servers`. Guard against edges that
  // reference an MCP node on a control handle (shouldn't happen, but keeps the spec clean).
  const specEdges: FlowSpecEdge[] = [];
  for (const e of edges) {
    if ((e.data as { edgeType?: string } | undefined)?.edgeType === 'mcp') continue;
    if (!e.source || !e.target) continue;
    if (mcpById.has(e.source) || mcpById.has(e.target)) continue;
    const edgeData = e.data as { bidirectional?: boolean; condition?: EdgeCondition } | undefined;
    const humanOutcome = humanNodeIds.has(e.source) ? humanRouteOfEdge(e) : undefined;
    specEdges.push({
      from: e.source,
      to: e.target,
      ...(edgeData?.bidirectional ? { bidirectional: true } : {}),
      ...(edgeData?.condition ? { condition: edgeData.condition } : {}),
      ...(humanOutcome ? { humanOutcome } : {}),
    });
  }

  return {
    ...(flow?.name ? { name: flow.name } : {}),
    ...(flow?.description ? { description: flow.description } : {}),
    ...(flow?.allowedModels ? { allowedModels: flow.allowedModels } : {}),
    nodes: specNodes,
    edges: specEdges,
  };
}

/**
 * Context-saving defaults for GENERATED flows (not part of compileFlowSpec: the
 * compile API and MCP authoring tools keep the runtime defaults — full-history /
 * full-conversation — so hand-authored specs behave exactly as documented).
 *
 * Auto-generated flows always give process nodes the full conversation as
 * input. An omitted or explicitly generated 'latest-message' inputMode is
 * normalized to 'full-history'; advanced 'isolated' inputs remain explicit.
 * Output still defaults to 'latest-message' so later steps do not re-receive
 * this node's tool calls/results unless the spec opts into full-conversation.
 */
export function applyGenerationDefaults(flow: Flow): void {
  for (const node of flow.nodes) {
    // Finish nodes are identified by type, not label. The UI always renders the
    // canonical "Finish Node" label, so normalize any custom label the generator
    // may have emitted so authored and generated flows stay consistent (#188).
    if (node.type === 'finish') {
      node.data.label = 'Finish Node';
      continue;
    }

    if (node.type !== 'process') continue;
    const properties = (node.data.properties ?? {}) as Record<string, unknown>;
    if (properties.inputMode === undefined || properties.inputMode === 'latest-message') {
      properties.inputMode = 'full-history';
    }
    if (properties.outputMode === undefined) properties.outputMode = 'latest-message';
    node.data.properties = properties;
  }
}

/** Layered top-down layout: BFS depth over flow-control edges; MCP nodes beside their process.
 *  When `positions` is supplied (root improve), a node whose spec key has a pinned position
 *  keeps it verbatim; the rest are laid out and MCP nodes follow their process node. */
function layout(
  flowNodes: FlowNode[],
  nodesByKey: Map<string, FlowNode>,
  edges: Edge[],
  mcpAttachments: Array<{ consumerKey: string; mcpNode: FlowNode }>,
  positions?: Record<string, { x: number; y: number }>
): void {
  const controlAdj = new Map<string, string[]>();
  for (const e of edges) {
    const t = (e.data as { edgeType?: string } | undefined)?.edgeType;
    if (t === 'mcp' || t === 'resource') continue; // attachments are not flow control
    if (!controlAdj.has(e.source)) controlAdj.set(e.source, []);
    controlAdj.get(e.source)!.push(e.target);
  }

  // Resource nodes are satellites like MCP nodes: excluded from the layered
  // layout and parked beside the process node they touch (left side,
  // mirroring MCP on the right).
  const allSpecNodes = [...nodesByKey.values()];
  const resourceSpecNodes = allSpecNodes.filter((n) => n.type === 'resource');
  const specNodes = allSpecNodes.filter((n) => n.type !== 'resource');
  const roots = specNodes.filter((n) => n.type === 'start');
  const bfsRoots = roots.length > 0 ? roots : specNodes.slice(0, 1);
  const depths = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = bfsRoots.map((n) => ({ id: n.id, depth: 0 }));
  for (const q of queue) depths.set(q.id, 0);
  while (queue.length) {
    const { id, depth } = queue.shift()!;
    for (const next of controlAdj.get(id) ?? []) {
      if (!depths.has(next)) {
        depths.set(next, depth + 1);
        queue.push({ id: next, depth: depth + 1 });
      }
    }
  }
  // Unreachable spec nodes go below everything placed so far.
  let maxDepth = 0;
  for (const d of depths.values()) maxDepth = Math.max(maxDepth, d);
  for (const n of specNodes) {
    if (!depths.has(n.id)) depths.set(n.id, maxDepth + 1);
  }

  // Reverse lookup so a pinned position (keyed by spec key) can find its compiled node.
  const keyByNodeId = new Map<string, string>();
  for (const [key, node] of nodesByKey) keyByNodeId.set(node.id, key);

  const columnCounters = new Map<number, number>();
  for (const n of specNodes) {
    const key = keyByNodeId.get(n.id);
    const pinned = positions && key ? positions[key] : undefined;
    if (pinned && typeof pinned.x === 'number' && typeof pinned.y === 'number') {
      n.position = { x: pinned.x, y: pinned.y };
      continue;
    }
    const depth = depths.get(n.id)!;
    const col = columnCounters.get(depth) ?? 0;
    columnCounters.set(depth, col + 1);
    n.position = { x: BASE_X + col * X_SPACING, y: BASE_Y + depth * Y_SPACING };
  }

  // MCP nodes: to the right of their process node, stacked.
  const mcpCounters = new Map<string, number>();
  for (const { consumerKey, mcpNode } of mcpAttachments) {
    const processNode = nodesByKey.get(consumerKey)!;
    const idx = mcpCounters.get(consumerKey) ?? 0;
    mcpCounters.set(consumerKey, idx + 1);
    mcpNode.position = {
      x: processNode.position.x + MCP_X_OFFSET,
      y: processNode.position.y + idx * MCP_Y_SPACING,
    };
  }

  // Resource nodes: to the LEFT of the first process node they touch, stacked.
  // A pinned position (improve round-trip) wins; an unattached resource node
  // falls back to the bottom row like any unreachable node.
  const nodeById = new Map(allSpecNodes.map((n) => [n.id, n]));
  const resourceCounters = new Map<string, number>();
  let unattachedCol = 0;
  for (const rNode of resourceSpecNodes) {
    const key = keyByNodeId.get(rNode.id);
    const pinned = positions && key ? positions[key] : undefined;
    if (pinned && typeof pinned.x === 'number' && typeof pinned.y === 'number') {
      rNode.position = { x: pinned.x, y: pinned.y };
      continue;
    }
    const touching = edges.find(
      (e) =>
        (e.data as { edgeType?: string } | undefined)?.edgeType === 'resource' &&
        (e.source === rNode.id || e.target === rNode.id)
    );
    const partnerId = touching ? (touching.source === rNode.id ? touching.target : touching.source) : undefined;
    const partner = partnerId ? nodeById.get(partnerId) : undefined;
    if (partner) {
      const idx = resourceCounters.get(partner.id) ?? 0;
      resourceCounters.set(partner.id, idx + 1);
      rNode.position = {
        x: partner.position.x - MCP_X_OFFSET,
        y: partner.position.y + idx * MCP_Y_SPACING,
      };
    } else {
      let maxY = 0;
      for (const n of specNodes) maxY = Math.max(maxY, n.position.y);
      rNode.position = { x: BASE_X + unattachedCol * X_SPACING, y: maxY + Y_SPACING };
      unattachedCol++;
    }
  }
}

function finalize(flow: Flow | null, flows: Flow[], issues: CompileIssue[]): CompileResult {
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  return { flow, flows, issues, errorCount, warningCount: issues.length - errorCount };
}
