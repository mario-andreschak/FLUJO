/**
 * Flow consistency checks — a pure, dependency-light validator that surfaces the ways a
 * saved flow can quietly become broken or un-runnable over time:
 *
 *   - a bound model was deleted
 *   - an MCP node's server is missing from the current server list (renamed, removed, or
 *     just offline)
 *   - the flow has no Start node (or more than one), or no Finish node
 *   - a Process node has no model bound
 *   - nodes are orphaned / unreachable from Start (missing connections)
 *   - a Process prompt still references tools from a server it is no longer connected to
 *     (e.g. after deleting an MCP node or renaming its server)
 *
 * This is intentionally framework-agnostic: it works off minimal structural shapes so it
 * can run in the browser (Flow builder "Check" button) and on the backend (before
 * execution) alike. Pass whatever context you have — model/server lookups are optional and
 * checks that need them are simply skipped when absent.
 */
import { decisionRuleIssues } from './decisionRules';
import { canAnswer, standInModel } from './flowModelReplacement';
import { subflowStepTargets } from './whereUsed';
import { findBindings } from './mcpBinding';
import { buildHandoffToolNameMap, type HandoffTargetRef } from '@/shared/utils/handoffNaming';
import { CONDITION_SOURCE_NODE_TYPES, EdgeCondition, isValidConditionKind, isRegexCompilable } from './edgeConditions';
import { modelsOutsideBoundary, stepModelIds } from './flowModelBoundary';
import { modelDecisionIssues } from './modelDecision';
import { DEFAULT_HUMAN_OUTPUT_VARIABLE, humanRouteOfEdge, humanStepIssues, type HumanStepProperties } from './humanStep';
import { referencedRunVars, isValidRunVarName } from './resolveRunVars';
import { referencedKvKeys, isValidKvName, parseKvRef } from './resolveKvRefs';
import {
  PERSONA_MEMORY_GATEWAY_SERVER,
  PERSONA_MEMORY_MAINTENANCE_COMMIT_TOOL,
} from '@/shared/types/enduringAgent/personaMemoryGateway';
import { isRecord } from '@/shared/utils/records';

export type FlowIssueSeverity = 'error' | 'warning';

export interface FlowValidationIssue {
  severity: FlowIssueSeverity;
  /** Stable machine code, e.g. 'process-model-missing'. */
  code: string;
  /** Human-readable, ready to render. */
  message: string;
  /** The node the issue is about, when applicable (lets the UI select/open it). */
  nodeId?: string;
  nodeLabel?: string;
}

export interface FlowValidationResult {
  issues: FlowValidationIssue[];
  errorCount: number;
  warningCount: number;
  /** True when there are no error-severity issues (warnings don't block a run). */
  isRunnable: boolean;
}

export const PROCESS_FILEPATH_MCP_UNAVAILABLE = 'process-filepath-mcp-unavailable';
export const PROCESS_FILEPATH_MCP_ROOTS_MISSING = 'process-filepath-mcp-roots-missing';

export type FileAccessMcpUsability = 'usable' | 'unavailable' | 'unknown';

export interface FileAccessMcpServerSnapshot {
  /** Whether this capability-bearing server was present in a successfully loaded config list. */
  configured: boolean;
  disabled: boolean;
  /** A live tool-list result proves usability; a load failure remains unknown. */
  usability: FileAccessMcpUsability;
  roots?: unknown[];
  rootPath?: unknown;
}

export type FileAccessMcpSnapshot = Record<string, FileAccessMcpServerSnapshot>;

export interface FlowValidationContext {
  /** Known models, for detecting a deleted/renamed bound model. Omit to skip those checks. */
  models?: Array<{ id: string; name?: string; displayName?: string; fallbackPolicy?: { modelIds: string[] } }>;
  /** Whether another AI answers for one that was deleted, so that a run goes on with it. */
  standInForDeletedModels?: boolean;
  /** Known flows, for detecting a deleted helper. Omit to skip. */
  flows?: Array<{ id: string }>;
  /** Known MCP servers, for detecting a deleted/renamed bound server. Omit to skip. */
  servers?: Array<{ name: string; status?: string }>;
  /**
   * Tool names available per server (keyed by server name). When provided, tool pills are
   * checked against actual availability. Omit to skip the per-tool availability check.
   */
  serverTools?: Record<string, string[]>;
  /**
   * Design-time snapshot for capability-bearing file-access servers. Omit when MCP
   * configuration could not be loaded so uncertainty never becomes a false warning.
   */
  fileAccessMcp?: FileAccessMcpSnapshot;
}

// --- Minimal structural shapes (avoid a hard dependency on @xyflow/react types) ---

interface VNodeData {
  label?: string;
  type?: string;
  properties?: Record<string, unknown> | null;
}
export interface VNode {
  id: string;
  type?: string;
  data?: VNodeData | null;
}
export interface VEdge {
  id?: string;
  source: string;
  target: string;
  data?: { edgeType?: string; bidirectional?: boolean; condition?: EdgeCondition } | null;
}
export interface VFlow {
  id?: string;
  name?: string;
  allowedModels?: string[];
  nodes: VNode[];
  edges: VEdge[];
}

/** A node's effective type — prefer data.type (frontend) and fall back to node.type. */
export function getNodeType(node: VNode): string {
  return node.data?.type ?? node.type ?? 'unknown';
}

/** A node's display label, falling back to its id. */
export function getNodeLabel(node: VNode): string {
  return node.data?.label || node.id;
}

/** MCP (tool-wiring) edges are tagged edgeType 'mcp'. */
export function isMcpEdge(edge: VEdge): boolean {
  return edge.data?.edgeType === 'mcp';
}

/** Resource (data-wiring, Tier 3) edges are tagged edgeType 'resource'. */
export function isResourceEdge(edge: VEdge): boolean {
  return edge.data?.edgeType === 'resource';
}

/**
 * Attachment edges (mcp/resource) are configuration wiring, not flow control.
 * Every control-flow discrimination below must use THIS predicate, not
 * isMcpEdge alone — a resource edge misread as a control edge corrupts
 * reachability, subflow outgoing counting and condition routing.
 */
export function isAttachmentEdge(edge: VEdge): boolean {
  return isMcpEdge(edge) || isResourceEdge(edge);
}

/**
 * The set of MCP server names a Process node is wired to, via mcp edges to MCP nodes that
 * still exist and are bound to a server. This is the authority for "can this node call
 * tools from server X" — the same edge-derived view the execution converter builds.
 */
export function mcpServersConnectedToProcess(
  processNodeId: string,
  nodes: VNode[],
  edges: VEdge[]
): Set<string> {
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const servers = new Set<string>();
  for (const edge of edges) {
    if (!isMcpEdge(edge)) continue;
    let otherId: string | null = null;
    if (edge.source === processNodeId) otherId = edge.target;
    else if (edge.target === processNodeId) otherId = edge.source;
    if (!otherId) continue;
    const mcpNode = nodesById.get(otherId);
    if (!mcpNode || getNodeType(mcpNode) !== 'mcp') continue;
    const server = mcpNode.data?.properties?.boundServer;
    if (typeof server === 'string' && server) servers.add(server);
  }
  return servers;
}

/**
 * The set of handoff tool names a Process node currently exposes, derived the SAME
 * way the runtime does (ProcessNode.generateHandoffTools) and the FlowBuilder preview
 * (useHandoffTools): one tool per unique flow-control successor (outgoing edges, plus
 * the source of a bidirectional edge pointing at this node), named via the shared
 * buildHandoffToolNameMap. This lets the checker detect prompt pills that reference a
 * handoff tool which no longer exists — the target was removed, or it was renamed/retyped
 * so its slug (and thus the tool name) shifted.
 */
export function handoffToolNamesForNode(
  nodeId: string,
  nodes: VNode[],
  edges: VEdge[]
): Set<string> {
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const targetIds: string[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    if (isAttachmentEdge(edge)) continue; // tool/resource wiring is not a handoff route
    let otherId: string | null = null;
    if (edge.source === nodeId) otherId = edge.target;
    else if (edge.target === nodeId && edge.data?.bidirectional) otherId = edge.source;
    if (!otherId || seen.has(otherId)) continue;
    seen.add(otherId);
    targetIds.push(otherId);
  }
  const targets: HandoffTargetRef[] = targetIds
    .map((id) => nodesById.get(id))
    .filter((n): n is VNode => !!n)
    // Pass the raw label (may be undefined) so slugifyHandoffTarget falls back to the
    // node type exactly like the runtime/preview — getNodeLabel would substitute the id.
    .map((n) => ({ id: n.id, label: n.data?.label, type: getNodeType(n) }));
  return new Set(buildHandoffToolNameMap(targets).values());
}

/** Build adjacency (source -> targets) over flow-control (non-attachment) edges
 * only. Bidirectional edges connect both ways. */
function buildControlAdjacency(edges: VEdge[]): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  const add = (from: string, to: string) => {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from)!.push(to);
  };
  for (const edge of edges) {
    if (isAttachmentEdge(edge)) continue;
    add(edge.source, edge.target);
    if (edge.data?.bidirectional) add(edge.target, edge.source);
  }
  return adj;
}

/** `${var:NAME}` / `${res:NAME}` references inside authored static-node text. Their
 *  values are only known at run time, so text containing them cannot be JSON-parsed
 *  at authoring time (issue #381). No /g flag: this is used with `.test()`. */
const STATIC_PLACEHOLDER_PATTERN = /\$\{(?:var|res):[^}]*\}/;

/** True when a node lies on a control-flow cycle, i.e. it can reach itself again.
 *  Used to tell whether a node can ever be re-entered within one run. */
function isOnControlCycle(nodeId: string, adj: Map<string, string[]>): boolean {
  const seen = new Set<string>();
  const queue = [...(adj.get(nodeId) ?? [])];
  while (queue.length) {
    const id = queue.shift()!;
    if (id === nodeId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(adj.get(id) ?? []));
  }
  return false;
}

/** Node ids reachable from the given start ids over flow-control edges. */
function reachableFrom(startIds: string[], adj: Map<string, string[]>): Set<string> {
  const seen = new Set<string>(startIds);
  const queue = [...startIds];
  while (queue.length) {
    const id = queue.shift()!;
    for (const next of adj.get(id) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** Prompt fields that can actually reach a Process model for its current input mode. */
function processPromptTexts(node: VNode): string[] {
  const props = node.data?.properties ?? {};
  const texts: string[] = [];
  if (typeof props.promptTemplate === 'string' && props.promptTemplate) {
    texts.push(props.promptTemplate);
  }
  if (props.inputMode === 'isolated' && typeof props.isolatedPrompt === 'string' && props.isolatedPrompt) {
    texts.push(props.isolatedPrompt);
  }
  return texts;
}

/** Remove an entire whitespace-delimited token when any part is runtime interpolation. */
function stripDynamicPathTokens(text: string): string {
  return text.replace(/\S*\$\{[^}]*\}\S*/g, ' ');
}

/** Conservative literal detector: file:// URIs plus absolute POSIX, drive, and UNC paths. */
function containsLiteralFilepath(text: string): boolean {
  const literal = stripDynamicPathTokens(text);
  const fileUri = /(?:^|[\s("'`])file:\/\/(?:\/|[^/\s]+\/)[^\s<>"'`]+/i;
  const windows = /(?:^|[\s("'`])(?:[A-Za-z]:[\\/][^\s<>"'`]*|\\\\[^\\\s<>"'`]+\\[^\\\s<>"'`]+(?:\\[^\s<>"'`]*)?)/;
  const posix = /(?:^|[\s("'`])\/(?!\/)[^\s<>"'`]+/;
  return fileUri.test(literal) || windows.test(literal) || posix.test(literal);
}

/**
 * Browser-side roots stay intentionally syntactic. `${global:...}` roots and environment
 * ceilings (FLUJO_FS_ROOTS / FLUJO_BASH_ROOTS) resolve only at runtime, so a configured
 * global token counts as meaningful and environment ceilings are not guessed here.
 */
function isMeaningfulFileAccessRoot(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const root = value.trim();
  if (!root) return false;
  if (/^\$\{global:[^{}]+\}$/.test(root)) return true;
  if (root.includes('${')) return false;
  if (/^file:/i.test(root)) {
    try {
      const uri = new URL(root);
      if (uri.protocol !== 'file:') return false;
      // A bare "file://" normalises to "file:///" (pathname "/"), which points at
      // nothing the runtime can use as a root — treat it as malformed/blank.
      const hasPath = uri.pathname.replace(/\/+$/, '') !== '';
      return !!uri.hostname || hasPath;
    } catch {
      return false;
    }
  }
  // Literal absolute and relative roots are both supported by the runtime.
  return !root.includes('\0');
}

function fileAccessServerHasEffectiveRoot(
  name: string,
  server: FileAccessMcpServerSnapshot,
  mcpNodes: VNode[]
): boolean {
  const serverRoots = Array.isArray(server.roots) ? server.roots : [];
  const nodeRoots = mcpNodes
    .filter((node) => node.data?.properties?.boundServer === name)
    .flatMap((node) => {
      const roots = node.data?.properties?.roots;
      return Array.isArray(roots) ? roots : [];
    });
  if ([...serverRoots, ...nodeRoots].some(isMeaningfulFileAccessRoot)) return true;
  // Runtime roots/list falls back to rootPath only when the additive roots union is empty.
  return isMeaningfulFileAccessRoot(server.rootPath);
}

/**
 * Validate a flow against the (optional) current models/servers, returning a structured
 * list of issues. Errors block a run; warnings are advisory.
 */
export function validateFlow(flow: VFlow, context: FlowValidationContext = {}): FlowValidationResult {
  const issues: FlowValidationIssue[] = [];
  const nodes = Array.isArray(flow?.nodes) ? flow.nodes : [];
  const edges = Array.isArray(flow?.edges) ? flow.edges : [];

  const add = (severity: FlowIssueSeverity, code: string, message: string, node?: VNode) =>
    issues.push({
      severity,
      code,
      message,
      nodeId: node?.id,
      nodeLabel: node ? getNodeLabel(node) : undefined,
    });

  const serverByName = new Map((context.servers ?? []).map((s) => [s.name, s]));
  const answering = new Set((context.models ?? []).filter((model, _index, all) => canAnswer(model, all)).map(({ id }) => id));
  const haveModels = !!context.models;
  const standIn = context.standInForDeletedModels ? standInModel(context.models ?? [], flow?.allowedModels) : undefined;
  const haveServers = !!context.servers;

  const startNodes = nodes.filter((n) => getNodeType(n) === 'start');
  const finishNodes = nodes.filter((n) => getNodeType(n) === 'finish');
  const processNodes = nodes.filter((n) => getNodeType(n) === 'process');
  const mcpNodes = nodes.filter((n) => getNodeType(n) === 'mcp');

  // --- Structure: start / finish ---
  if (startNodes.length === 0) {
    add('error', 'no-start-node', 'The flow has no Start node, so it has no entry point.');
  } else if (startNodes.length > 1) {
    for (const extra of startNodes.slice(1)) {
      add('error', 'multiple-start-nodes', 'The flow has more than one Start node; only one is allowed.', extra);
    }
  }
  if (finishNodes.length === 0) {
    add('warning', 'no-finish-node', 'The flow has no Finish node; it will run but never reaches a defined end.');
  }

  // --- Process nodes: model binding ---
  // Note: we deliberately do NOT flag a stale cached technical name (props.modelName).
  // Binding is by id (boundModel) and execution always resolves the current model by id, so
  // the cached name is a display-only fallback with no effect on a run — warning about it
  // would be noise the user can't meaningfully act on.
  for (const node of processNodes) {
    const props = node.data?.properties ?? {};
    if (Array.isArray(props.requireApprovalFor)) {
      const enabled = new Set(
        edges
          .filter((edge) => isMcpEdge(edge) && (edge.source === node.id || edge.target === node.id))
          .flatMap((edge) => {
            const other = nodes.find((candidate) => candidate.id === (edge.source === node.id ? edge.target : edge.source));
            const tools = other?.data?.properties?.enabledTools;
            return Array.isArray(tools) ? tools : [];
          }),
      );
      for (const name of props.requireApprovalFor) {
        if (!enabled.has(name)) {
          add('warning', 'require-approval-unknown-tool', `Process node "${getNodeLabel(node)}" requires approval for "${String(name)}", but this step does not offer a tool with that name.`, node);
        }
      }
    }
    if (props.terminalRouting !== undefined) {
      if (props.terminalRouting !== 'tool-free') {
        add('error', 'invalid-terminal-routing', 'terminalRouting must be "tool-free" or absent.', node);
      } else {
        const outgoing = flow.edges.filter(edge => edge.source === node.id);
        const incomingToolEdges = flow.edges.filter(edge => edge.target === node.id && edge.data?.edgeType === 'mcp');
        const target = outgoing.length === 1 ? flow.nodes.find(candidate => candidate.id === outgoing[0].target) : undefined;
        if (outgoing.length !== 1 || outgoing[0].data?.condition || outgoing[0].data?.bidirectional
            || (target?.data?.type ?? target?.type) !== 'finish') {
          add('error', 'tool-free-terminal-route-invalid', 'Tool-free terminal routing requires a sole unconditioned Finish successor.', node);
        }
        if (incomingToolEdges.length || ['mcpNodes', 'resourceNodes', 'personaTools'].some(key => Array.isArray(props[key]) && (props[key] as unknown[]).length)
            || props.allowQuestion === true || props.enableTodoTool === true) {
          add('error', 'tool-free-terminal-tools-denied', 'Tool-free terminal routing cannot authorize executable tools.', node);
        }
      }
    }
    const boundModel = props.boundModel as string | undefined;
    if (!boundModel) {
      add('error', 'process-missing-model', `Process node "${getNodeLabel(node)}" has no model bound.`, node);
    } else if (haveModels && !answering.has(boundModel)) {
      const cachedName = typeof props.modelName === 'string' && props.modelName ? ` (was "${props.modelName}")` : '';
      if (standIn) {
        add('warning', 'process-model-stand-in', `The model of process node "${getNodeLabel(node)}" was deleted${cachedName}. Another model answers until you choose one.`, node);
      } else {
        add('error', 'process-model-missing', `Process node "${getNodeLabel(node)}" is bound to a model that no longer exists${cachedName}.`, node);
      }
    }
  }

  // --- MCP nodes: server binding + connectivity ---
  for (const node of mcpNodes) {
    const props = node.data?.properties ?? {};
    const boundServer = props.boundServer as string | undefined;
    if (!boundServer) {
      add('warning', 'mcp-missing-server', `MCP node "${getNodeLabel(node)}" is not bound to a server.`, node);
    } else if (haveServers && !serverByName.has(boundServer)) {
      // Absence from the current server list is ambiguous: the server may have been renamed
      // or removed, but it may equally be a remote server that's simply offline right now
      // (e.g. it's behind a VPN that isn't connected). Don't assert deletion as fact, and
      // don't block the run — if the binding is stale the user can rebind; if the server
      // comes back the flow just works. So this is an advisory warning, not an error.
      add(
        'warning',
        'mcp-server-missing',
        `MCP node "${getNodeLabel(node)}" is bound to server "${boundServer}", which isn't in your current MCP server list. It may be offline (e.g. not connected), renamed, or removed — if it was renamed or removed, rebind this node.`,
        node
      );
    } else if (haveServers) {
      const server = serverByName.get(boundServer)!;
      if (server.status && server.status !== 'connected') {
        const readable = server.status === 'disabled' ? 'disabled' : `not connected (${server.status})`;
        add(
          'warning',
          'mcp-server-disconnected',
          `MCP node "${getNodeLabel(node)}" is bound to server "${boundServer}", which is currently ${readable}. It will provide tools again once it reconnects.`,
          node
        );
      }
    }

    // An MCP node wired to no executable tool consumer contributes nothing.
    const wiredToConsumer = edges.some(
      (e) => isMcpEdge(e) && (e.source === node.id || e.target === node.id)
    );
    if (!wiredToConsumer) {
      add('warning', 'mcp-node-unconnected', `MCP node "${getNodeLabel(node)}" is not connected to any Process or Static node.`, node);
    }
  }

  // --- Process prompts: literal filepath support (issue #321) ---
  // One warning per node, never per candidate path/server. Missing context means MCP config
  // loading failed, so the check is skipped instead of presenting uncertainty as absence.
  if (context.fileAccessMcp) {
    const snapshot = context.fileAccessMcp;
    const available = Object.entries(snapshot)
      .filter(([, server]) => server.configured && !server.disabled && server.usability === 'usable')
      .map(([name]) => name);
    const availabilityUnknown = Object.values(snapshot).some((server) => (
      server.configured && !server.disabled && server.usability === 'unknown'
    ));

    for (const node of processNodes) {
      if (!processPromptTexts(node).some(containsLiteralFilepath)) continue;

      if (available.length === 0) {
        if (!availabilityUnknown) {
          add(
            'warning',
            PROCESS_FILEPATH_MCP_UNAVAILABLE,
            `Process node "${getNodeLabel(node)}" contains a literal filepath, but no configured file-access MCP server is currently available. Enable or reconnect one so this flow can access the path.`,
            node
          );
        }
        continue;
      }

      // A failed status/tool load could hide another usable server with roots. Suppress the
      // roots warning until every enabled file-access server has a known availability result.
      if (
        !availabilityUnknown &&
        available.every((name) => !fileAccessServerHasEffectiveRoot(name, snapshot[name], mcpNodes))
      ) {
        add(
          'warning',
          PROCESS_FILEPATH_MCP_ROOTS_MISSING,
          `Process node "${getNodeLabel(node)}" contains a literal filepath, but the available file-access MCP servers have no effective roots configured. Add roots globally or on the corresponding MCP node in this flow.`,
          node
        );
      }
    }
  }

  // --- Resource nodes (Tier 3: data artifacts in the graph) ---
  // A resource node is a config holder like an MCP node. Edge direction
  // encodes role: resource → process = the step CONSUMES the artifact;
  // process → resource = the step PRODUCES it (run scope only).
  const resourceNodes = nodes.filter((n) => getNodeType(n) === 'resource');
  for (const node of resourceNodes) {
    const props = node.data?.properties ?? {};
    const scope = props.scope === 'run' ? 'run' : 'mcp';
    const boundServer = typeof props.boundServer === 'string' ? props.boundServer : '';
    const uri = typeof props.uri === 'string' ? props.uri : '';
    const runName = typeof props.runName === 'string' ? props.runName.trim() : '';

    if (scope === 'mcp' && (!boundServer || !uri)) {
      add(
        'warning',
        'resource-missing-binding',
        `Resource node "${getNodeLabel(node)}" has no ${!boundServer ? 'server' : 'resource URI'} bound; connected steps will receive nothing.`,
        node
      );
    }
    if (scope === 'run' && !runName) {
      add(
        'warning',
        'resource-missing-binding',
        `Resource node "${getNodeLabel(node)}" is a run artifact with no name; give it a name so steps can produce/consume it.`,
        node
      );
    }
    if (scope === 'run' && runName && !isValidRunVarName(runName)) {
      add(
        'warning',
        'resource-run-name',
        `Resource node "${getNodeLabel(node)}" is named "${runName}", which is not a valid artifact name (letters, digits, _ and - only, not starting with a digit); it will be awkward to reference with \${res:...}.`,
        node
      );
    }

    if (scope === 'mcp' && boundServer && haveServers && !serverByName.has(boundServer)) {
      add(
        'warning',
        'resource-server-missing',
        `Resource node "${getNodeLabel(node)}" is bound to server "${boundServer}", which isn't in your current MCP server list.`,
        node
      );
    }

    const touching = edges.filter(
      (e) => isResourceEdge(e) && (e.source === node.id || e.target === node.id)
    );
    if (touching.length === 0) {
      add('warning', 'resource-node-unconnected', `Resource node "${getNodeLabel(node)}" is not connected to any Process node.`, node);
    }

    // Produce edges (process → resource) are only meaningful for run artifacts:
    // a static MCP resource cannot be written by a step.
    const produceEdges = touching.filter((e) => e.target === node.id);
    if (scope === 'mcp' && produceEdges.length > 0) {
      add(
        'error',
        'resource-produce-static',
        `Resource node "${getNodeLabel(node)}" is a static MCP resource, but a step writes INTO it. Only run artifacts (scope "run") can be produced by a step — flip the edge or make this a run artifact.`,
        node
      );
    }
    if (scope === 'run' && produceEdges.length > 1) {
      add(
        'warning',
        'resource-multiple-producers',
        `Resource node "${getNodeLabel(node)}" is produced by ${produceEdges.length} steps; the last writer wins. Consider one producer per artifact.`,
        node
      );
    }
    if (scope === 'run' && produceEdges.length === 0 && touching.length > 0) {
      add(
        'warning',
        'resource-consumed-never-produced',
        `Resource node "${getNodeLabel(node)}" is consumed but no step in this flow produces it; it resolves to nothing unless an earlier run captured it.`,
        node
      );
    }
  }

  // --- Signal nodes (issue #117: deterministic in-flow event emission) ---
  // A signal node emits {topic, payload} onto the flow-run bus when traversed.
  // Without a topic nothing can listen, so the node is inert — advisory only.
  //
  // Note (issue #180): signals have no PILL/reference form in a prompt — they are
  // emitted, never referenced by name from a template — so "signal name changed"
  // has no dangling-reference surface to obsolete the way handoff/MCP tool pills do.
  // The empty-topic check below is the meaningful signal coverage; a renamed topic
  // simply changes who can listen, which a flow-event trigger surfaces separately.
  const signalNodes = nodes.filter((n) => getNodeType(n) === 'signal');
  for (const node of signalNodes) {
    const props = node.data?.properties ?? {};
    const topic = typeof props.topic === 'string' ? props.topic.trim() : '';
    if (!topic) {
      add(
        'warning',
        'signal-missing-topic',
        `Signal node "${getNodeLabel(node)}" has no topic; it emits nothing. Give it a topic that a flow-event trigger can listen for.`,
        node
      );
    }
  }

  // --- Static nodes (issue #358: pre-authored conversation injection) ---
  // A static node with no entries injects nothing (inert); a tool-call entry
  // must be well-formed or provider adapters reject the resulting history, so
  // missing tool names / invalid JSON arguments are hard errors at authoring time.
  const staticNodes = nodes.filter((n) => getNodeType(n) === 'static');
  // Built lazily: only `injectOnce` nodes need the graph shape (issue #381).
  let staticAdjacency: Map<string, string[]> | null = null;
  for (const node of staticNodes) {
    const props = node.data?.properties ?? {};
    const entries = Array.isArray(props.entries) ? props.entries : [];

    if (props.rules !== undefined) {
      for (const issue of decisionRuleIssues(props.rules, `Static node "${node.data?.label ?? node.id}"`)) {
        add(issue.severity, issue.code, issue.message, node);
      }
    }

    // `injectOnce` only ever changes behaviour on a *repeat* traversal, which can only
    // happen when the node sits on a loop. On an acyclic path the toggle is a no-op and
    // usually signals a misunderstanding of "once per run" — advisory only, never blocking.
    if (props.injectOnce === true) {
      staticAdjacency = staticAdjacency ?? buildControlAdjacency(edges);
      if (!isOnControlCycle(node.id, staticAdjacency)) {
        add(
          'warning',
          'static-injectonce-without-loop',
          `Static node "${getNodeLabel(node)}" has "inject once" enabled but is never re-entered (it is not on a loop), so the setting has no effect.`,
          node
        );
      }
    }

    if (entries.length === 0) {
      add(
        'warning',
        'static-no-entries',
        `Static node "${getNodeLabel(node)}" has no entries; it injects nothing into the conversation.`,
        node
      );
      continue;
    }
    entries.forEach((entry: unknown, index: number) => {
      if (isRecord(entry) && entry.kind === 'modelDecision') {
        for (const issue of modelDecisionIssues(entry, `Static node "${getNodeLabel(node)}"`)) {
          add(issue.severity, issue.code, issue.message, node);
        }
        const bound = entry.boundModel;
        if (typeof bound !== 'string' || !bound) {
          add('error', 'model-decision-no-model', `Static node "${getNodeLabel(node)}" has a model decision with no model.`, node);
        } else if (haveModels && !answering.has(bound)) {
          add(standIn ? 'warning' : 'error', 'model-decision-unknown-model', `Static node "${getNodeLabel(node)}" has a model decision with a model that no longer exists.`, node);
        }
      }
      if (entry && typeof entry === 'object' && 'kind' in entry && entry.kind === 'humanGate') {
        const gate = entry as { text?: unknown };
        if (typeof gate.text !== 'string' || !gate.text.trim()) {
          add('error', 'static-human-gate-text', `Static node "${getNodeLabel(node)}": entry #${index + 1} waits for a person but does not say what they should decide.`, node);
        }
        return;
      }
      if (!entry || typeof entry !== 'object' || !('kind' in entry) || entry.kind !== 'toolCall') return;
      if ((entry as { requireApproval?: unknown }).requireApproval === true && (entry as { executionMode?: unknown }).executionMode !== 'real') {
        add('error', 'static-mock-require-approval', `Static node "${getNodeLabel(node)}": entry #${index + 1} requires approval, which only works on a real tool call.`, node);
      }
      const toolEntry = entry as {
        toolName?: unknown;
        executionMode?: unknown;
        serverName?: unknown;
        argumentsJson?: unknown;
        captureVariable?: unknown;
        resultFormat?: unknown;
        onError?: unknown;
      };
      if (toolEntry.captureVariable !== undefined && toolEntry.captureVariable !== ''
        && (typeof toolEntry.captureVariable !== 'string' || !isValidRunVarName(toolEntry.captureVariable.trim()))) {
        add('error', 'static-capture-var-name', `Static node "${getNodeLabel(node)}": entry #${index + 1} has an invalid capture variable.`, node);
      }
      if (toolEntry.resultFormat !== undefined && toolEntry.resultFormat !== 'text' && toolEntry.resultFormat !== 'json') {
        add('error', 'static-invalid-result-format', `Static node "${getNodeLabel(node)}": resultFormat must be text or json.`, node);
      }
      if (toolEntry.onError !== undefined && toolEntry.onError !== 'continue' && toolEntry.onError !== 'fail') {
        add('error', 'static-invalid-onerror', `Static node "${getNodeLabel(node)}": onError must be continue or fail.`, node);
      }
      if (toolEntry.onError === 'fail' && toolEntry.executionMode !== 'real') {
        add('error', 'static-mock-fail-policy', `Static node "${getNodeLabel(node)}": fail policy requires a real tool call.`, node);
      }
      const toolName = typeof toolEntry.toolName === 'string' ? toolEntry.toolName.trim() : '';
      if (!toolName) {
        add(
          'error',
          'static-toolcall-missing-name',
          `Static node "${getNodeLabel(node)}": tool-call entry #${index + 1} has no tool name.`,
          node
        );
      }
      if (toolEntry.executionMode === 'real') {
        const serverName = typeof toolEntry.serverName === 'string' ? toolEntry.serverName.trim() : '';
        if (!serverName) {
          add(
            'error',
            'static-real-toolcall-missing-server',
            `Static node "${getNodeLabel(node)}": real tool-call entry #${index + 1} has no MCP server.`,
            node,
          );
        } else if (
          serverName !== PERSONA_MEMORY_GATEWAY_SERVER
          || toolName !== PERSONA_MEMORY_MAINTENANCE_COMMIT_TOOL
        ) {
          const matchingMcp = edges.flatMap((edge) => {
            if (!isMcpEdge(edge)) return [];
            const otherId = edge.source === node.id ? edge.target : edge.target === node.id ? edge.source : null;
            if (!otherId) return [];
            const candidate = nodes.find((flowNode) => flowNode.id === otherId && getNodeType(flowNode) === 'mcp');
            return candidate ? [candidate] : [];
          }).find((candidate) => candidate.data?.properties?.boundServer === serverName);
          const enabledTools = Array.isArray(matchingMcp?.data?.properties?.enabledTools)
            ? matchingMcp.data.properties.enabledTools
            : [];
          if (!matchingMcp || (toolName && !enabledTools.includes(toolName))) {
            add(
              'error',
              'static-real-toolcall-not-wired',
              `Static node "${getNodeLabel(node)}": real tool-call entry #${index + 1} is not connected to server "${serverName}" with tool "${toolName || '(missing)'}" enabled.`,
              node,
            );
          }
        }
      }
      const args = typeof toolEntry.argumentsJson === 'string' ? toolEntry.argumentsJson.trim() : '';
      if (args && STATIC_PLACEHOLDER_PATTERN.test(args)) {
        // `${var:…}` / `${res:…}` are substituted at injection time and may legitimately
        // sit in a non-string position (e.g. {"n": ${var:COUNT}}), so the authored text
        // is not valid JSON yet. Parsing it here would block a valid flow: advise instead.
        add(
          'warning',
          'static-toolcall-unverifiable-json',
          `Static node "${getNodeLabel(node)}": tool-call entry #${index + 1} contains runtime placeholders, so its JSON arguments can only be validated when the flow runs.`,
          node
        );
      } else if (args) {
        try {
          JSON.parse(args);
        } catch {
          add(
            'error',
            'static-toolcall-invalid-json',
            `Static node "${getNodeLabel(node)}": tool-call entry #${index + 1} has invalid JSON arguments.`,
            node
          );
        }
      }
    });
  }

  // --- Human steps (#1095): a step that cannot ask its question would never let the run go on ---
  for (const node of nodes.filter((n) => getNodeType(n) === 'human')) {
    const props = (node.data?.properties ?? {}) as HumanStepProperties;
    for (const issue of humanStepIssues(props)) {
      add('error', issue.code, `Human step "${getNodeLabel(node)}": ${issue.message}`, node);
    }
    const goesOnAfter = [
      ...(props.onReject === 'continue' ? ['a no'] : []),
      ...(props.onTimeout === 'continue' ? ['a time-out'] : []),
    ];
    const checksAnswer = edges.some((edge) => edge.source === node.id && !isAttachmentEdge(edge)
      && (!!edge.data?.condition || humanRouteOfEdge(edge) !== undefined));
    if (goesOnAfter.length > 0 && !checksAnswer) {
      add(
        'warning',
        'human-continue-without-route',
        `Human step "${getNodeLabel(node)}" goes on after ${goesOnAfter.join(' or ')}, but none of its connections checks the answer, so every answer takes the same path.`,
        node
      );
    }
  }

  // --- Connectivity / runnability ---
  if (startNodes.length > 0) {
    const adj = buildControlAdjacency(edges);

    // A Start node with no outgoing flow-control edge can't drive the flow.
    for (const start of startNodes) {
      if (!(adj.get(start.id)?.length)) {
        add('error', 'start-no-outgoing', 'The Start node is not connected to anything; the flow cannot run.', start);
      }
    }

    // Process/Finish nodes unreachable from any Start are dead weight (or a missing link).
    const reachable = reachableFrom(startNodes.map((s) => s.id), adj);
    for (const node of [...processNodes, ...finishNodes]) {
      if (!reachable.has(node.id)) {
        add(
          'warning',
          'unreachable-node',
          `${getNodeType(node) === 'finish' ? 'Finish' : 'Process'} node "${getNodeLabel(node)}" is not reachable from the Start node.`,
          node
        );
      }
    }
  }

  // --- Subflow nodes: single outgoing path ---
  // A subflow hands off blindly to its first successor — it has no model to
  // choose between routes. Allowed shapes: one outgoing edge (A > B > C) or
  // one bidirectional edge back to the caller (A <> B). More than one
  // outgoing path (counting the reverse transition a bidirectional edge
  // gives its target) makes the follow-up node order-dependent.
  const subflowNodes = nodes.filter((n) => getNodeType(n) === 'subflow');
  for (const node of subflowNodes) {
    if (context.flows && subflowStepTargets(node).some((target) => !context.flows!.some(({ id }) => id === target))) {
      add('warning', 'subflow-target-missing', `The agent of step "${getNodeLabel(node)}" was deleted. Choose another one, or restore it.`, node);
    }
    const outgoing = edges.filter(
      (e) =>
        !isAttachmentEdge(e) &&
        (e.source === node.id || (e.target === node.id && !!e.data?.bidirectional))
    );
    if (outgoing.length > 1) {
      add(
        'error',
        'subflow-multiple-outgoing',
        `Subflow node "${getNodeLabel(node)}" has ${outgoing.length} outgoing connections; a subflow can only have one (either A > B > C or a bidirectional A <> B).`,
        node
      );
    }

    // --- Fan-out target: a single child (subflowId) OR parallel lanes (parallelSubflowIds).
    // The single-outgoing-edge rule above is about SUCCESSORS and is unchanged; this is about
    // CHILDREN. Only ADD the parallel acceptance path — never regress single-child subflows.
    const props = node.data?.properties ?? {};
    const subflowId = typeof props.subflowId === 'string' && props.subflowId ? props.subflowId : undefined;
    const parallelIds = Array.isArray(props.parallelSubflowIds)
      ? props.parallelSubflowIds.filter((id: unknown): id is string => typeof id === 'string' && !!id)
      : [];
    if (subflowId && parallelIds.length > 0) {
      add(
        'error',
        'subflow-both-targets',
        `Subflow node "${getNodeLabel(node)}" sets both a single "subflowId" and "parallelSubflowIds"; use one or the other.`,
        node
      );
    }

    // --- Map-over-list (Tier 2a): runs the SINGLE child once per item. It needs a
    // resolvable single subflowId and is mutually exclusive with the parallel
    // fan-out lanes. This mirrors the subflow-both-targets shape.
    const mapOverList = props.mapOverList === true;
    if (mapOverList && parallelIds.length > 0) {
      add(
        'error',
        'subflow-map-and-parallel',
        `Subflow node "${getNodeLabel(node)}" combines "mapOverList" with "parallelSubflowIds"; map-over-list runs a single child once per item and cannot be combined with parallel fan-out.`,
        node
      );
    }
    if (mapOverList && !subflowId && parallelIds.length === 0) {
      add(
        'error',
        'subflow-map-no-child',
        `Subflow node "${getNodeLabel(node)}" has "mapOverList" but no child flow ("subflowId"); select a flow to run once per item.`,
        node
      );
    }

    // --- Spawn briefs (issue #156): author-defined parallel briefs run the
    // SINGLE sub-agent once per brief. They need that single subflowId and are
    // mutually exclusive with the multi-flow fan-out list and map-over-list
    // (both would fight over the lane plan).
    const spawnBriefs = Array.isArray(props.spawnBriefs)
      ? props.spawnBriefs.filter((b: unknown): b is string => typeof b === 'string' && b.trim() !== '')
      : [];
    if (spawnBriefs.length > 0 && !subflowId) {
      add(
        'error',
        'subflow-spawn-no-child',
        `Subflow node "${getNodeLabel(node)}" has spawn briefs but no sub-agent flow ("subflowId"); select the flow to spawn once per brief.`,
        node
      );
    }
    if (spawnBriefs.length > 0 && parallelIds.length > 0) {
      add(
        'error',
        'subflow-spawn-and-parallel',
        `Subflow node "${getNodeLabel(node)}" combines "spawnBriefs" with "parallelSubflowIds"; spawn briefs run one sub-agent per brief and cannot be combined with a multi-flow fan-out list.`,
        node
      );
    }
    if (spawnBriefs.length > 0 && mapOverList) {
      add(
        'error',
        'subflow-spawn-and-map',
        `Subflow node "${getNodeLabel(node)}" combines "spawnBriefs" with "mapOverList"; use one lane source or the other.`,
        node
      );
    }

    // --- Dynamic fan-out (issue #130): parallelSubflowIdsVar names a run-scoped
    // variable whose value lists the fan-out target flow ids AT RUNTIME. It is a
    // fan-out (multiple CHILDREN), so — like the static parallel list — it is
    // mutually exclusive with map-over-list; and it needs a valid variable name
    // that some node actually captures (advisory: it may also be caller-seeded).
    const parallelVar =
      typeof props.parallelSubflowIdsVar === 'string' ? props.parallelSubflowIdsVar.trim() : '';
    if (parallelVar) {
      if (!isValidRunVarName(parallelVar)) {
        add(
          'warning',
          'subflow-parallel-var-name',
          `Subflow node "${getNodeLabel(node)}" reads dynamic fan-out targets from "${parallelVar}", which is not a valid variable name (letters, digits, _ and - only, not starting with a digit); it will be awkward to capture with \${var:...}.`,
          node
        );
      }
      if (mapOverList) {
        add(
          'error',
          'subflow-map-and-parallel-var',
          `Subflow node "${getNodeLabel(node)}" combines "mapOverList" with dynamic fan-out ("parallelSubflowIdsVar"); map-over-list runs a single child once per item and cannot be combined with fan-out.`,
          node
        );
      }
      const capturedSomewhere = nodes.some((n) => {
        const c = n.data?.properties?.captureVariable;
        return typeof c === 'string' && c.trim() === parallelVar;
      });
      if (!capturedSomewhere) {
        add(
          'warning',
          'subflow-parallel-var-uncaptured',
          `Subflow node "${getNodeLabel(node)}" reads dynamic fan-out targets from variable "${parallelVar}", but no node captures it (captureVariable). It may be seeded by the caller; otherwise it resolves to no targets and the node falls back to its static parallel list.`,
          node
        );
      }
    }

    // --- Agentic fan-out (issue #130 Phase 4): allowCallerFanout lets the ROUTING
    // model pass the parallel set via the handoff tool at call time. Like the
    // other fan-out sources it is a fan-out (multiple CHILDREN) and so is mutually
    // exclusive with map-over-list (which runs a single child once per item).
    if (props.allowCallerFanout === true && mapOverList) {
      add(
        'error',
        'subflow-map-and-caller-fanout',
        `Subflow node "${getNodeLabel(node)}" combines "mapOverList" with agentic fan-out ("allowCallerFanout"); map-over-list runs a single child once per item and cannot be combined with fan-out.`,
        node
      );
    }
    // Every Subflow uses the bounded queue, even when it runs one child once.
    const limit = props.concurrencyLimit;
    if (typeof limit === 'number' && limit < 1) {
      add(
        'warning',
        'subflow-concurrency-limit',
        `Subflow node "${getNodeLabel(node)}" has a concurrencyLimit of ${limit}; it must be at least 1 (the runtime default will be used).`,
        node
      );
    }
  }

  // --- Allowed models ---
  // The runtime check is the authority. This reports the problem before a run starts.
  // Without a model list there is nothing to compare a fallback policy's members with.
  if (flow?.allowedModels && context.models) {
    for (const node of nodes) {
      for (const bound of stepModelIds(getNodeType(node), node.data?.properties ?? undefined)) {
      const outside = modelsOutsideBoundary(
        context.models.find((model) => model.id === bound) ?? { id: bound },
        flow.allowedModels,
      );
      if (outside.length > 0) {
        add('error', 'model-outside-allowed', `Step "${getNodeLabel(node)}" uses a model this flow's allowed list does not include: ${outside.join(', ')}.`, node);
      }
      }
    }
  }

  // --- Tier 2b: deterministic edge conditions ---
  // A condition lets the engine route on the last message (first matching
  // outgoing edge wins, a bare edge is the fallback). Only process, start,
  // static and human nodes route this way, so a condition anywhere else is an error; and a
  // conditioned node with no bare fallback can dead-end when nothing matches
  // (advisory).
  {
    const nodesById = new Map(nodes.map((n) => [n.id, n]));
    const conditionedSources = new Set<string>();
    for (const edge of edges) {
      if (isAttachmentEdge(edge)) continue;
      const condition = edge.data?.condition;
      if (!condition || typeof condition !== 'object') continue;

      const sourceNode = nodesById.get(edge.source);
      const sourceType = sourceNode ? getNodeType(sourceNode) : 'unknown';
      if (!CONDITION_SOURCE_NODE_TYPES.includes(sourceType)) {
        add(
          'error',
          'edge-condition-non-process',
          `An edge leaving ${sourceType === 'unknown' ? 'an unknown' : `the ${sourceType}`} node "${sourceNode ? getNodeLabel(sourceNode) : edge.source}" has a routing condition, but only process, start, static and human nodes can route on a condition.`,
          sourceNode ?? undefined
        );
        continue;
      }
      const sourceLabel = `${sourceType[0].toUpperCase()}${sourceType.slice(1)} node "${getNodeLabel(sourceNode!)}"`;

      conditionedSources.add(edge.source);

      if (!isValidConditionKind(condition.kind)) {
        add(
          'warning',
          'edge-condition-kind',
          `${sourceLabel} has an outgoing edge whose condition kind "${String(condition.kind)}" is unknown; it will never match.`,
          sourceNode!
        );
      } else if (condition.target === 'variable' && !condition.variable?.trim()) {
        add('error', 'edge-condition-variable', `${sourceLabel} has an outgoing edge that tests a variable but does not name one.`, sourceNode!);
      } else if (condition.kind === 'always' || condition.kind === 'exists') {
        // Value-less predicates. 'always' is the deterministic default route (issue
        // #111), and 'exists' only asks whether something is there.
      } else if (typeof condition.value !== 'string' || condition.value.length === 0) {
        add(
          'warning',
          'edge-condition-value',
          `${sourceLabel} has an outgoing edge condition with no "value"; it will never match.`,
          sourceNode!
        );
      } else if (condition.kind === 'regex' && !isRegexCompilable(condition.value)) {
        add(
          'warning',
          'edge-condition-regex',
          `${sourceLabel} has an outgoing edge with a regex condition that does not compile; it will never match.`,
          sourceNode!
        );
      }
    }

    // A conditioned node with no bare (predicate-less) outgoing edge dead-ends
    // whenever no predicate matches. A bidirectional edge pointing AT the node
    // gives it a bare reverse route, which counts as a fallback.
    for (const nodeId of conditionedSources) {
      const node = nodesById.get(nodeId);
      if (!node) continue;
      const hasBareFallback = edges.some((e) => {
        if (isAttachmentEdge(e)) return false;
        // A bare edge, OR an `always` edge (issue #111) which always matches, is a
        // fallback: the node can never dead-end on a non-matching reply.
        if (e.source === nodeId) {
          return !e.data?.condition || (e.data.condition.kind === 'always' && !e.data.condition.negate);
        }
        if (e.target === nodeId && e.data?.bidirectional) return true; // reverse route is bare
        return false;
      });
      if (!hasBareFallback) {
        add(
          'warning',
          'edge-condition-no-fallback',
          `${getNodeType(node)[0].toUpperCase()}${getNodeType(node).slice(1)} node "${getNodeLabel(node)}" has conditioned outgoing edges but no bare fallback edge; if no condition matches, the flow ends here.`,
          node
        );
      }
    }
  }

  // --- Tier 2c: named variables (${var:NAME} + captureVariable) ---
  // Advisory only — never blocks a run. A var can also be seeded from
  // FlowRunInput.variables (caller-supplied), so an "uncaptured" reference is a
  // likely typo/ordering bug, not proof of breakage.
  {
    // Every variable name some node captures via captureVariable.
    const capturedNames = new Set<string>();
    for (const node of nodes) {
      if (getNodeType(node) === 'static' && Array.isArray(node.data?.properties?.entries)) {
        for (const entry of node.data.properties.entries) {
          if (entry.kind === 'toolCall' && typeof entry.captureVariable === 'string' && entry.captureVariable.trim()) {
            capturedNames.add(entry.captureVariable.trim());
          }
        }
      }
      if (getNodeType(node) === 'human') {
        const output = node.data?.properties?.outputVariable;
        capturedNames.add(typeof output === 'string' && output ? output : DEFAULT_HUMAN_OUTPUT_VARIABLE);
      }
      const capture = node.data?.properties?.captureVariable;
      if (typeof capture === 'string' && capture.trim()) {
        const name = capture.trim();
        capturedNames.add(name);
        if (!isValidRunVarName(name)) {
          add(
            'warning',
            'capture-var-name',
            `${getNodeType(node) === 'subflow' ? 'Subflow' : 'Process'} node "${getNodeLabel(node)}" captures into "${name}", which is not a valid variable name (letters, digits, _ and - only, not starting with a digit); it will be awkward to reference with \${var:...}.`,
            node
          );
        }
      }
    }

    // Any ${var:NAME} reference to a name nothing in the flow captures.
    const referenceFields = ['promptTemplate', 'isolatedPrompt', 'outputTemplate'] as const;
    const warnedRefs = new Set<string>();
    for (const node of nodes) {
      const props = node.data?.properties ?? {};
      for (const field of referenceFields) {
        const text = (props as Record<string, unknown>)[field];
        if (typeof text !== 'string' || !text) continue;
        for (const name of referencedRunVars(text)) {
          if (capturedNames.has(name) || capturedNames.has(name.split('.')[0])) continue;
          const dedupeKey = `${node.id}:${name}`;
          if (warnedRefs.has(dedupeKey)) continue;
          warnedRefs.add(dedupeKey);
          add(
            'warning',
            'var-ref-uncaptured',
            `${getNodeLabel(node)} references \${var:${name}} but no step in this flow captures "${name}" (via captureVariable). It resolves to empty unless supplied as a run input — check for a typo or a step ordered after this one.`,
            node
          );
        }
      }
    }
  }

  // --- Tier 4: persistent kv (${kv:NAME} + captureKv) ---
  // Advisory only. kv is CROSS-RUN state, so — unlike ${var:} — a reference to a key
  // nothing in THIS flow captures is expected (an earlier run, or another flow in the
  // same folder, may have seeded it). We only flag a malformed key NAME.
  {
    for (const node of nodes) {
      const capture = node.data?.properties?.captureKv;
      if (typeof capture === 'string' && capture.trim()) {
        const { key } = parseKvRef(capture.trim());
        if (!isValidKvName(key)) {
          add(
            'warning',
            'capture-kv-name',
            `${getNodeType(node) === 'subflow' ? 'Subflow' : 'Process'} node "${getNodeLabel(node)}" captures into kv "${capture.trim()}", whose key is not a valid name (letters, digits, _ and - only, not starting with a digit); it will be awkward to reference with \${kv:...}.`,
            node
          );
        }
      }
    }

    const kvFields = ['promptTemplate', 'isolatedPrompt'] as const;
    const warnedKvRefs = new Set<string>();
    for (const node of nodes) {
      const props = node.data?.properties ?? {};
      for (const field of kvFields) {
        const text = (props as Record<string, unknown>)[field];
        if (typeof text !== 'string' || !text) continue;
        for (const token of referencedKvKeys(text)) {
          const { key } = parseKvRef(token);
          if (isValidKvName(key)) continue;
          const dedupeKey = `${node.id}:${token}`;
          if (warnedKvRefs.has(dedupeKey)) continue;
          warnedKvRefs.add(dedupeKey);
          add(
            'warning',
            'kv-ref-name',
            `${getNodeLabel(node)} references \${kv:${token}}, whose key is not a valid name (letters, digits, _ and - only, not starting with a digit); it resolves to empty.`,
            node
          );
        }
      }
    }
  }

  // --- Dangling tool/resource pills in Process prompts ---
  for (const node of processNodes) {
    const promptTemplate = node.data?.properties?.promptTemplate;
    if (typeof promptTemplate !== 'string' || !promptTemplate) continue;

    const connectedServers = mcpServersConnectedToProcess(node.id, nodes, edges);
    // Built lazily (only if a handoff pill actually appears) so nodes without
    // handoff pills pay nothing.
    let handoffNames: Set<string> | null = null;
    // Handoff tool names the prompt actually references. Used by the reverse check
    // below to spot outgoing handoff targets the model is never told to route to.
    const referencedHandoffNames = new Set<string>();
    const seen = new Set<string>();
    for (const binding of findBindings(promptTemplate)) {
      // Handoff pills aren't server-bound: their validity is whether the named
      // handoff tool still exists for THIS node's current successors. A pill that
      // no longer resolves (target removed, or renamed/retyped so the slug shifted)
      // is dead — warn (non-blocking: the flow can still route via other paths).
      if (binding.server === 'handoff') {
        const hkey = `handoff:${binding.name}`;
        if (seen.has(hkey)) continue;
        seen.add(hkey);
        referencedHandoffNames.add(binding.name);
        if (!handoffNames) handoffNames = handoffToolNamesForNode(node.id, nodes, edges);
        if (!handoffNames.has(binding.name)) {
          add(
            'warning',
            'handoff-pill-obsolete',
            `Process node "${getNodeLabel(node)}" references handoff tool "${binding.name}", which no longer exists (the target node was removed, or renamed so the tool name changed). Update or remove the pill.`,
            node
          );
        }
        continue;
      }
      const key = `${binding.kind}:${binding.server}:${binding.name}`;
      if (seen.has(key)) continue;
      seen.add(key);

      if (!connectedServers.has(binding.server)) {
        add(
          'error',
          'tool-pill-disconnected',
          `Process node "${getNodeLabel(node)}" references ${binding.kind} "${binding.name}" from server "${binding.server}", but it is not connected to that server (the MCP node was removed or the server was renamed).`,
          node
        );
      } else if (
        binding.kind === 'tool' &&
        context.serverTools &&
        context.serverTools[binding.server] &&
        !context.serverTools[binding.server].includes(binding.name)
      ) {
        add(
          'warning',
          'tool-unavailable',
          `Process node "${getNodeLabel(node)}" references tool "${binding.name}" which server "${binding.server}" does not currently expose.`,
          node
        );
      }
    }

    // --- Reverse handoff check (issue #219): outgoing handoff targets the prompt
    // never references, so the model may never route there. Only run on nodes that
    // already use >=1 handoff pill (i.e. handoff-routing nodes); a node with no
    // handoff pills may route via edge-conditions/post-routing or be mid-authoring,
    // so flagging every successor would be pure noise. Report-only, never blocks.
    if (referencedHandoffNames.size > 0) {
      const validHandoffNames =
        handoffNames ?? handoffToolNamesForNode(node.id, nodes, edges);
      for (const toolName of validHandoffNames) {
        if (!referencedHandoffNames.has(toolName)) {
          add(
            'warning',
            'handoff-target-unreferenced',
            `Process node "${getNodeLabel(node)}" can hand off to "${toolName}" but its prompt never references \${tool:handoff__${toolName}}, so the model may never route there.`,
            node
          );
        }
      }
    }
  }

  // --- Process nodes wired to an MCP server that currently exposes 0 tools ---
  // A dead attachment: the mcp edge is there but the server provides nothing, so the
  // node gains no callable tools from it. Only flagged when we positively KNOW the
  // server is connected with an empty tool list (serverTools[name] === []). An
  // undefined entry means "not gathered / offline / disconnected" — which the pill and
  // server-binding checks already cover — so we never guess a zero-tools warning there.
  if (context.serverTools) {
    for (const node of processNodes) {
      const connected = mcpServersConnectedToProcess(node.id, nodes, edges);
      // Track tool-unavailable issues already emitted for this node (dedup across
      // prompt-pill checks above and enabledTools checks below).
      const warnedTools = new Set<string>();
      for (const server of connected) {
        const tools = context.serverTools[server];
        if (Array.isArray(tools) && tools.length === 0) {
          add(
            'warning',
            'mcp-server-no-tools',
            `Process node "${getNodeLabel(node)}" is connected to MCP server "${server}", which currently exposes 0 tools. The connection has no effect until the server provides tools.`,
            node
          );
        }
        // --- enabledTools cross-check: tools explicitly enabled on the node ---
        // The prompt-pill check above only covers pills in the template string.
        // A node can also have an explicit enabledTools allow-list that restricts
        // which server tools are offered; if a tool there is gone from the live
        // list, flag it (same severity as prompt-pill: warning, not error).
        if (Array.isArray(tools)) {
          const enabledTools: string[] = Array.isArray(node.data?.properties?.enabledTools)
            ? (node.data!.properties!.enabledTools as string[])
            : [];
          for (const toolName of enabledTools) {
            const dedupeKey = `enabledTool:${server}:${toolName}`;
            if (warnedTools.has(dedupeKey)) continue;
            if (!tools.includes(toolName)) {
              warnedTools.add(dedupeKey);
              add(
                'warning',
                'tool-unavailable',
                `Process node "${getNodeLabel(node)}" has enabledTool "${toolName}" which server "${server}" does not currently expose.`,
                node
              );
            }
          }
        }
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.length - errorCount;
  return { issues, errorCount, warningCount, isRunnable: errorCount === 0 };
}
