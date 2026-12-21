import type { FlujoChatMessage } from '@/shared/types/chat';
import { formatPartialJson } from '@/frontend/utils/partialJson';
import { displayToolName } from '@/utils/shared/common';
import type { ToolCallPair } from './toolCallPairing';

export type ToolCallStatus = 'pending' | 'done' | 'error';

export interface McpToolMetadata {
  name: string;
  title?: string;
  description?: string;
  annotations?: {
    title?: string;
  };
}

export type McpToolCatalog = Readonly<Record<string, ReadonlyArray<McpToolMetadata>>>;

export interface ResolvedToolCall<TMessage extends FlujoChatMessage = FlujoChatMessage> {
  key: string;
  pair: ToolCallPair<TMessage>;
  index: number;
  status: ToolCallStatus;
  rawFunctionName: string;
  serverName?: string;
  toolName: string;
  viaWrapper: boolean;
  parsedArgs?: Record<string, unknown>;
  innerArgsJson?: string;
  itemHint?: string;
}

export interface ToolUseGroup<TMessage extends FlujoChatMessage = FlujoChatMessage> {
  groupKey: string;
  serverName?: string;
  toolName: string;
  label: string;
  countEmbeddedInLabel: boolean;
  mcpDescription?: string;
  showServerBadge: boolean;
  calls: ResolvedToolCall<TMessage>[];
  status: ToolCallStatus;
  pendingCount: number;
  errorCount: number;
  awaitingApprovalCount: number;
}

const LARGE_STATUS_SCAN_CHARS = 64 * 1024;
const MAX_WRAPPER_UNWRAP_DEPTH = 4;
const MAX_DESCRIPTION_CHARS = 110;
const MAX_HINT_CHARS = 56;
const LAZY_ARGS_PREVIEW_FOOTER = /\n\n\[tool parameters preview[\s\S]*$/;

const MCP_WRAPPER_TOOLS = new Set([
  'call_mcp_tool',
  'invoke_mcp_tool',
  'execute_mcp_tool',
  'mcp_tool_call',
]);

const STEP_WRAPPER_TOOLS = new Set([
  'call_tool',
]);

const BUILTIN_SERVER_NAMES = new Set([
  'filesystem',
  'flujo',
  'bash',
  'browser',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Classify a tool result: pending (none yet), error (MCP isError / error field), else done. */
export function classifyToolCallStatus(result?: FlujoChatMessage): ToolCallStatus {
  if (!result) return 'pending';
  if (result.ui?.isError) return 'error';
  if (typeof result.content === 'string' && result.content.length <= LARGE_STATUS_SCAN_CHARS) {
    try {
      const parsed: unknown = JSON.parse(result.content);
      if (isRecord(parsed) && (parsed.isError === true || parsed.error != null)) {
        return 'error';
      }
    } catch {
      return 'done';
    }
  }
  return 'done';
}

/** Parse complete, streaming-partial, or lazy-preview JSON object arguments safely. */
export function parseBestEffortArgs(raw: string | undefined): Record<string, unknown> | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.replace(LAZY_ARGS_PREVIEW_FOOTER, '').trim();
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    const repaired = formatPartialJson(trimmed);
    try {
      const parsed: unknown = JSON.parse(repaired.text);
      return isRecord(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
}

function decodeEncodedFunctionName(fnName: string): { serverName?: string; toolName: string } {
  if (!fnName) return { toolName: '' };

  if (fnName.includes('_-_-_')) {
    const parts = fnName.split('_-_-_');
    if (parts.length === 3 && parts[1] && parts[2]) {
      return { serverName: parts[1], toolName: parts[2] };
    }
  }

  if (fnName.startsWith('mcp__')) {
    const rest = fnName.slice('mcp__'.length);
    const sep = rest.indexOf('__');
    if (sep > 0 && sep + 2 < rest.length) {
      return { serverName: rest.slice(0, sep), toolName: rest.slice(sep + 2) };
    }
  }

  const doubleUnderscore = fnName.indexOf('__');
  if (doubleUnderscore > 0 && doubleUnderscore + 2 < fnName.length) {
    return {
      serverName: fnName.slice(0, doubleUnderscore),
      toolName: fnName.slice(doubleUnderscore + 2),
    };
  }

  return { toolName: displayToolName(fnName) };
}

function pickNonEmptyString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function pickInnerArgs(
  record: Record<string, unknown>,
): { parsed?: Record<string, unknown>; json?: string } {
  const keys = ['args', 'arguments', 'Arguments', 'input', 'params', 'parameters'] as const;
  for (const key of keys) {
    if (!(key in record) || record[key] === undefined) continue;
    const raw = record[key];
    if (isRecord(raw)) {
      return { parsed: raw, json: JSON.stringify(raw) };
    }
    if (typeof raw === 'string') {
      return { parsed: parseBestEffortArgs(raw), json: raw };
    }
  }
  return {};
}

function shortenText(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= maxChars) return flat;
  const sliced = flat.slice(0, maxChars - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  const clean = lastSpace >= Math.floor(maxChars * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${clean.trimEnd()}…`;
}

function compactPathHint(rawPath: string): string {
  const normalized = rawPath.trim().replace(/\\/g, '/');
  if (!normalized) return '';
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length <= 2) return shortenText(normalized, MAX_HINT_CHARS);
  return shortenText(segments.slice(-2).join('/'), MAX_HINT_CHARS);
}

/** Extract a concise human hint for a single call's `Params/Result` row (path, flow, query, command, url). */
export function extractCallItemHint(
  toolName: string,
  args?: Record<string, unknown>,
): string | undefined {
  if (!args) return undefined;

  const pathValue = pickNonEmptyString(args, ['path', 'filePath', 'file_path', 'target', 'destination', 'source']);
  if (pathValue) return compactPathHint(pathValue);

  if (Array.isArray(args.paths) && args.paths.length > 0) {
    const first = typeof args.paths[0] === 'string' ? compactPathHint(args.paths[0]) : '';
    if (args.paths.length === 1 && first) return first;
    if (first) return `${first} (+${args.paths.length - 1})`;
  }

  const commandValue = pickNonEmptyString(args, ['command', 'cmd']);
  if (commandValue) return shortenText(commandValue, MAX_HINT_CHARS);

  const flowValue = pickNonEmptyString(args, ['flow', 'flowId', 'flow_id', 'execution']);
  if (flowValue) return shortenText(flowValue, MAX_HINT_CHARS);

  const urlValue = pickNonEmptyString(args, ['url', 'uri']);
  if (urlValue) return shortenText(urlValue, MAX_HINT_CHARS);

  const queryValue = pickNonEmptyString(args, ['query', 'pattern', 'search', 'topic', 'title', 'name']);
  if (queryValue && toolName !== 'call_mcp_tool' && toolName !== 'call_tool') {
    return shortenText(queryValue, MAX_HINT_CHARS);
  }

  const serverValue = pickNonEmptyString(args, ['server', 'serverName', 'server_name', 'ServerName']);
  if (serverValue) return shortenText(serverValue, MAX_HINT_CHARS);

  return undefined;
}

/**
 * Resolve one `ToolCallPair` to its real underlying tool identity, unwrapping
 * `call_mcp_tool` / `call_tool` envelopes (including nested proxy envelopes).
 */
export function resolveToolCall<TMessage extends FlujoChatMessage>(
  pair: ToolCallPair<TMessage>,
  index: number,
  messageId: string,
): ResolvedToolCall<TMessage> {
  const key = pair.toolCall.id || `tc-${messageId}-${index}`;
  const rawFunctionName = pair.toolCall.function?.name ?? '';
  const decodedOuter = pair.mcpDestination?.toolName
    ? { serverName: pair.mcpDestination.serverName, toolName: pair.mcpDestination.toolName }
    : decodeEncodedFunctionName(rawFunctionName);

  let serverName = decodedOuter.serverName;
  let toolName = decodedOuter.toolName || rawFunctionName || 'tool';
  let parsedArgs = parseBestEffortArgs(pair.toolCall.function?.arguments);
  let innerArgsJson: string | undefined;
  let viaWrapper = false;

  for (let depth = 0; depth < MAX_WRAPPER_UNWRAP_DEPTH; depth += 1) {
    if (MCP_WRAPPER_TOOLS.has(toolName)) {
      if (!parsedArgs) break;
      const targetServer = pickNonEmptyString(parsedArgs, [
        'server',
        'serverName',
        'server_name',
        'ServerName',
        'mcpServer',
        'mcp_server',
      ]);
      const targetToolRaw = pickNonEmptyString(parsedArgs, [
        'tool',
        'toolName',
        'tool_name',
        'ToolName',
        'name',
        'function',
        'functionName',
        'function_name',
      ]);
      if (!targetToolRaw) {
        if (targetServer) {
          serverName = targetServer;
          viaWrapper = true;
        }
        break;
      }
      const decodedTarget = decodeEncodedFunctionName(targetToolRaw);
      const inner = pickInnerArgs(parsedArgs);
      serverName = targetServer ?? decodedTarget.serverName ?? serverName;
      toolName = decodedTarget.toolName || targetToolRaw;
      parsedArgs = inner.parsed;
      innerArgsJson = inner.json;
      viaWrapper = true;
      continue;
    }

    if (STEP_WRAPPER_TOOLS.has(toolName)) {
      if (!parsedArgs) break;
      const targetToolRaw = pickNonEmptyString(parsedArgs, [
        'name',
        'tool',
        'toolName',
        'tool_name',
        'ToolName',
      ]);
      const targetServer = pickNonEmptyString(parsedArgs, [
        'server',
        'serverName',
        'server_name',
        'ServerName',
      ]);
      if (!targetToolRaw) break;

      let nextServer = targetServer;
      let nextTool = targetToolRaw;
      if (!nextServer && targetToolRaw.includes('.') && !targetToolRaw.startsWith('.')) {
        const dot = targetToolRaw.indexOf('.');
        if (dot > 0 && dot + 1 < targetToolRaw.length) {
          nextServer = targetToolRaw.slice(0, dot);
          nextTool = targetToolRaw.slice(dot + 1);
        }
      }
      const decodedTarget = decodeEncodedFunctionName(nextTool);
      const inner = pickInnerArgs(parsedArgs);
      serverName = nextServer ?? decodedTarget.serverName ?? serverName;
      toolName = decodedTarget.toolName || nextTool;
      parsedArgs = inner.parsed;
      innerArgsJson = inner.json;
      viaWrapper = true;
      continue;
    }

    break;
  }

  if (MCP_WRAPPER_TOOLS.has(toolName) || STEP_WRAPPER_TOOLS.has(toolName)) {
    const ui = pair.result?.ui;
    if (ui?.toolName && !MCP_WRAPPER_TOOLS.has(ui.toolName) && !STEP_WRAPPER_TOOLS.has(ui.toolName)) {
      serverName = ui.serverName || serverName;
      toolName = decodeEncodedFunctionName(ui.toolName).toolName || ui.toolName;
      if (ui.toolArgs) {
        parsedArgs = parseBestEffortArgs(ui.toolArgs);
        innerArgsJson = ui.toolArgs;
      }
      viaWrapper = true;
    }
  }

  return {
    key,
    pair,
    index,
    status: classifyToolCallStatus(pair.result),
    rawFunctionName,
    serverName: serverName || undefined,
    toolName,
    viaWrapper,
    parsedArgs,
    innerArgsJson,
    itemHint: extractCallItemHint(toolName, parsedArgs),
  };
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Turn an MCP tool's `description` / `title` metadata into a clean, concise
 * single-line description suitable for a chat bubble tree row.
 */
export function formatMcpToolDescription(meta?: McpToolMetadata): string | undefined {
  if (!meta) return undefined;
  const title = (meta.title ?? meta.annotations?.title ?? '').replace(/\s+/g, ' ').trim();
  const rawDescription = (meta.description ?? '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!rawDescription) {
    return title ? shortenText(capitalizeFirst(title), MAX_DESCRIPTION_CHARS) : undefined;
  }

  const strippedBoilerplate = rawDescription.replace(
    /^(?:use this tool to|this tool is used to|used to|a tool that|this tool)\s+/i,
    '',
  );
  const sentenceBoundary = strippedBoilerplate.search(/[.!?](?=\s+[A-Z(“"']|\s*$)/);
  const firstSentence = (sentenceBoundary >= 0
    ? strippedBoilerplate.slice(0, sentenceBoundary)
    : strippedBoilerplate
  ).replace(/[.]+$/, '').trim();

  if (!firstSentence) {
    return title ? shortenText(capitalizeFirst(title), MAX_DESCRIPTION_CHARS) : undefined;
  }
  if (firstSentence.length > MAX_DESCRIPTION_CHARS && title && title.length <= MAX_DESCRIPTION_CHARS) {
    return capitalizeFirst(title);
  }
  return shortenText(capitalizeFirst(firstSentence), MAX_DESCRIPTION_CHARS);
}

export function lookupMcpToolMetadata(
  catalog: McpToolCatalog | undefined,
  serverName: string | undefined,
  toolName: string,
): { meta?: McpToolMetadata; matchedServer?: string } {
  if (!catalog || !toolName) return {};
  if (serverName) {
    const direct = catalog[serverName]?.find((tool) => tool.name === toolName);
    if (direct) return { meta: direct, matchedServer: serverName };
    const lowerServer = serverName.toLowerCase();
    for (const [key, tools] of Object.entries(catalog)) {
      if (key.toLowerCase() === lowerServer) {
        const found = tools.find((tool) => tool.name === toolName);
        if (found) return { meta: found, matchedServer: key };
      }
    }
    return {};
  }

  let uniqueMatch: { meta: McpToolMetadata; matchedServer: string } | undefined;
  for (const [key, tools] of Object.entries(catalog)) {
    const found = tools.find((tool) => tool.name === toolName);
    if (found) {
      if (uniqueMatch) return {};
      uniqueMatch = { meta: found, matchedServer: key };
    }
  }
  return uniqueMatch ?? {};
}

interface BuiltinActionSummary {
  label: string;
  countEmbedded: boolean;
}

function counted(count: number, singular: string, plural: string): BuiltinActionSummary {
  return {
    label: count === 1 ? singular : plural.replace('{count}', String(count)),
    countEmbedded: true,
  };
}

function uncounted(label: string): BuiltinActionSummary {
  return { label, countEmbedded: false };
}

function humanizeSlug(slug: string): string {
  return slug
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_\-./]+/)
    .filter(Boolean)
    .map((word, idx) => (idx === 0 ? capitalizeFirst(word.toLowerCase()) : word.toLowerCase()))
    .join(' ');
}

function isBuiltinOrUnspecifiedServer(serverName: string | undefined, expected: string): boolean {
  return !serverName || serverName.toLowerCase() === expected;
}

/**
 * Curated human-readable action summaries for FLUJO's built-in filesystem,
 * controller/flow, bash, browser, and runtime tools (e.g. `Read 5 Files`,
 * `Wrote 3 Files`, `Listed available Flows`). Returns `undefined` for
 * non-curated or third-party MCP tools so their MCP `description` leads.
 */
export function summarizeBuiltinToolAction(
  serverName: string | undefined,
  toolName: string,
  count: number,
): BuiltinActionSummary | undefined {
  if (MCP_WRAPPER_TOOLS.has(toolName) && serverName && serverName.toLowerCase() !== 'flujo') {
    return counted(count, `Called 1 Tool on ${serverName}`, `Called {count} Tools on ${serverName}`);
  }

  if (toolName.startsWith('start_subflow_')) {
    const target = humanizeSlug(toolName.slice('start_subflow_'.length)) || 'Worker';
    return uncounted(`Started Subflow "${target}"`);
  }
  if (toolName.startsWith('call_subflow_')) {
    const target = humanizeSlug(toolName.slice('call_subflow_'.length)) || 'Worker';
    return uncounted(`Ran Subflow "${target}"`);
  }

  if (isBuiltinOrUnspecifiedServer(serverName, 'filesystem')) {
    switch (toolName) {
      case 'read_file':
      case 'read_text_file':
      case 'read_media_file':
      case 'read_multiple_files':
        return counted(count, 'Read 1 File', 'Read {count} Files');
      case 'write_file':
        return counted(count, 'Wrote 1 File', 'Wrote {count} Files');
      case 'edit_file':
      case 'multi_edit':
      case 'apply_patch':
        return counted(count, 'Edited 1 File', 'Edited {count} Files');
      case 'list_dir':
      case 'list_directory':
      case 'list_directory_with_sizes':
        return counted(count, 'Listed 1 Directory', 'Listed {count} Directories');
      case 'dir_tree':
      case 'directory_tree':
        return counted(count, 'Inspected 1 Directory Tree', 'Inspected {count} Directory Trees');
      case 'search':
      case 'search_files':
        return uncounted('Searched Files');
      case 'get_file_info':
        return counted(count, 'Checked Info for 1 File', 'Checked Info for {count} Files');
      case 'create_directory':
        return counted(count, 'Created 1 Directory', 'Created {count} Directories');
      case 'move':
      case 'move_file':
        return counted(count, 'Moved 1 File', 'Moved {count} Files');
      case 'delete':
      case 'delete_file':
        return counted(count, 'Deleted 1 File', 'Deleted {count} Files');
      case 'get_allowed_directories':
        return uncounted('Checked Allowed Directories');
      case 'file_browser_ui':
        return uncounted('Opened File Browser');
      default:
        break;
    }
  }

  if (isBuiltinOrUnspecifiedServer(serverName, 'flujo')) {
    switch (toolName) {
      case 'list_flows':
        return uncounted('Listed available Flows');
      case 'list_flow_building_blocks':
        return uncounted('Listed Flow Building Blocks');
      case 'get_flow_authoring_guide':
        return uncounted('Read Flow Authoring Guide');
      case 'read_flow':
        return counted(count, 'Read 1 Flow', 'Read {count} Flows');
      case 'explain_flow':
        return counted(count, 'Explained 1 Flow', 'Explained {count} Flows');
      case 'execute_flow':
        return counted(count, 'Executed 1 Flow', 'Executed {count} Flows');
      case 'create_flow':
        return counted(count, 'Created 1 Flow', 'Created {count} Flows');
      case 'update_flow':
        return counted(count, 'Updated 1 Flow', 'Updated {count} Flows');
      case 'delete_flow':
        return counted(count, 'Deleted 1 Flow', 'Deleted {count} Flows');
      case 'validate_flow_spec':
        return uncounted('Validated Flow Specification');
      case 'draft_flow':
      case 'draft_generated_flow':
        return uncounted('Drafted Flow');
      case 'check_flow_plausibility':
        return uncounted('Checked Flow Plausibility');
      case 'suggest_tools_for_flow_step':
        return uncounted('Suggested Tools for Flow Step');
      case 'apply_tools_to_flow_step':
        return uncounted('Applied Tools to Flow Step');
      case 'list_flow_versions':
        return uncounted('Listed Flow Versions');
      case 'read_flow_version':
        return counted(count, 'Read 1 Flow Version', 'Read {count} Flow Versions');
      case 'revert_flow':
        return counted(count, 'Reverted 1 Flow', 'Reverted {count} Flows');
      case 'discover_capabilities':
        return uncounted('Discovered Capabilities');
      case 'list_mcp_servers':
        return uncounted('Listed configured MCP Servers');
      case 'list_mcp_server_tools':
        return counted(count, 'Listed Tools for 1 MCP Server', 'Listed Tools for {count} MCP Servers');
      case 'find_mcp_server':
      case 'find_best_mcp_server':
        return uncounted('Searched MCP Server Registry');
      case 'install_mcp_server':
      case 'install_best_mcp_server':
        return counted(count, 'Installed 1 MCP Server', 'Installed {count} MCP Servers');
      case 'restart_mcp_server':
        return counted(count, 'Restarted 1 MCP Server', 'Restarted {count} MCP Servers');
      case 'set_mcp_server_enabled':
        return uncounted('Updated MCP Server State');
      case 'list_models':
        return uncounted('Listed configured Models');
      case 'list_planned_executions':
        return uncounted('Listed Planned Executions');
      case 'run_planned_execution':
        return counted(count, 'Ran 1 Planned Execution', 'Ran {count} Planned Executions');
      case 'create_planned_execution':
        return counted(count, 'Created 1 Planned Execution', 'Created {count} Planned Executions');
      case 'update_planned_execution':
        return counted(count, 'Updated 1 Planned Execution', 'Updated {count} Planned Executions');
      case 'delete_planned_execution':
        return counted(count, 'Deleted 1 Planned Execution', 'Deleted {count} Planned Executions');
      case 'list_conversations':
        return uncounted('Listed Conversations');
      case 'read_conversation':
        return counted(count, 'Read 1 Conversation', 'Read {count} Conversations');
      case 'create_ticket_for_human':
        return counted(count, 'Created 1 Ticket for Operator', 'Created {count} Tickets for Operator');
      case 'propose_ui_action':
        return counted(count, 'Proposed 1 UI Action', 'Proposed {count} UI Actions');
      case 'kv_get':
        return counted(count, 'Read 1 Key-Value Entry', 'Read {count} Key-Value Entries');
      case 'kv_set':
        return counted(count, 'Wrote 1 Key-Value Entry', 'Wrote {count} Key-Value Entries');
      default:
        break;
    }
  }

  if (isBuiltinOrUnspecifiedServer(serverName, 'bash')) {
    switch (toolName) {
      case 'run':
        return counted(count, 'Ran 1 Shell Command', 'Ran {count} Shell Commands');
      case 'start':
        return counted(count, 'Started 1 Background Command', 'Started {count} Background Commands');
      case 'status':
        return uncounted('Checked Command Status');
      case 'wait':
        return uncounted('Waited for Command Output');
      case 'write_stdin':
        return uncounted('Sent Input to Command');
      case 'kill':
        return counted(count, 'Stopped 1 Background Command', 'Stopped {count} Background Commands');
      case 'open_terminal':
        return uncounted('Opened Interactive Terminal');
      case 'shell_info':
        return uncounted('Checked Shell Environment');
      default:
        break;
    }
  }

  if (isBuiltinOrUnspecifiedServer(serverName, 'browser')) {
    switch (toolName) {
      case 'browser_open':
        return uncounted('Opened Browser Session');
      case 'browser_navigate':
        return counted(count, 'Navigated Browser to 1 Page', 'Navigated Browser to {count} Pages');
      case 'browser_snapshot':
        return counted(count, 'Read 1 Page Snapshot', 'Read {count} Page Snapshots');
      case 'browser_click':
        return counted(count, 'Clicked 1 Page Element', 'Clicked {count} Page Elements');
      case 'browser_type':
        return counted(count, 'Typed into 1 Page Field', 'Typed into {count} Page Fields');
      case 'browser_press':
        return counted(count, 'Pressed 1 Keyboard Shortcut', 'Pressed {count} Keyboard Shortcuts');
      case 'browser_screenshot':
      case 'browser_capture_page':
      case 'browser_capture_region':
        return counted(count, 'Captured 1 Page Screenshot', 'Captured {count} Page Screenshots');
      case 'browser_close':
        return uncounted('Closed Browser Session');
      default:
        break;
    }
  }

  if (!serverName) {
    switch (toolName) {
      case 'search_tools':
        return uncounted('Searched available Tools');
      case 'register_tools':
        return uncounted('Loaded MCP Server Tools');
      case 'run_tool_script':
        return counted(count, 'Ran 1 Tool Script', 'Ran {count} Tool Scripts');
      case 'run_workflow':
        return counted(count, 'Ran 1 Workflow', 'Ran {count} Workflows');
      case 'workflow_control':
        return uncounted('Updated Workflow State');
      case 'todo':
        return uncounted('Updated Task Checklist');
      case 'question':
        return counted(count, 'Asked 1 Question', 'Asked {count} Questions');
      case 'read_resource':
        return counted(count, 'Read 1 Resource', 'Read {count} Resources');
      case 'write_resource':
        return counted(count, 'Saved 1 Resource', 'Saved {count} Resources');
      case 'list_mcp_resources':
        return uncounted('Listed MCP Resources');
      case 'load_mcp_skill':
        return counted(count, 'Loaded 1 MCP Skill', 'Loaded {count} MCP Skills');
      case 'subflow_list':
        return uncounted('Listed Subflow Workers');
      case 'subflow_send_message':
        return counted(count, 'Sent 1 Subflow Message', 'Sent {count} Subflow Messages');
      case 'subflow_wait':
        return uncounted('Waited for Subflow Workers');
      case 'subflow_task_get':
        return uncounted('Checked Subflow Task Status');
      case 'subflow_task_cancel':
        return uncounted('Cancelled Subflow Task');
      default:
        break;
    }
  }

  return undefined;
}

/**
 * Resolve and visually group an assistant turn's tool calls in first-seen order.
 *
 * Calls that target the same resolved `(serverName, toolName)` — whether invoked
 * directly or through `call_mcp_tool` / `call_tool` — collapse into one expandable
 * group row while preserving each individual call in order underneath.
 */
export function buildToolUseGroups<TMessage extends FlujoChatMessage>(
  pairs: readonly ToolCallPair<TMessage>[],
  messageId: string,
  options?: {
    catalog?: McpToolCatalog;
    pendingApprovalToolCallIds?: ReadonlySet<string>;
  },
): {
  resolvedCalls: ResolvedToolCall<TMessage>[];
  groups: ToolUseGroup<TMessage>[];
  referencedServers: string[];
  pendingCount: number;
  errorCount: number;
  awaitingApprovalCount: number;
} {
  const resolvedCalls = pairs.map((pair, index) => resolveToolCall(pair, index, messageId));

  // If some calls to `toolName` carry an explicit serverName (for example from
  // `call_mcp_tool`) and others in the same turn omit serverName, reconcile them
  // when there is only one explicit server for that toolName in this turn.
  const serversByTool = new Map<string, Set<string>>();
  for (const call of resolvedCalls) {
    if (!call.serverName) continue;
    let set = serversByTool.get(call.toolName);
    if (!set) {
      set = new Set<string>();
      serversByTool.set(call.toolName, set);
    }
    set.add(call.serverName);
  }

  const buckets = new Map<string, { serverName?: string; toolName: string; calls: ResolvedToolCall<TMessage>[] }>();
  const serverSet = new Set<string>();

  for (const call of resolvedCalls) {
    const knownServers = serversByTool.get(call.toolName);
    const effectiveServer = call.serverName
      ?? (knownServers && knownServers.size === 1 ? [...knownServers][0] : undefined);
    if (effectiveServer) serverSet.add(effectiveServer);
    const groupKey = `${(effectiveServer ?? '').toLowerCase()}::${call.toolName}`;
    const existing = buckets.get(groupKey);
    if (existing) {
      existing.calls.push(call);
    } else {
      buckets.set(groupKey, {
        serverName: effectiveServer,
        toolName: call.toolName,
        calls: [call],
      });
    }
  }

  let totalPending = 0;
  let totalError = 0;
  let totalAwaitingApproval = 0;
  const approvalIds = options?.pendingApprovalToolCallIds;

  const groups: ToolUseGroup<TMessage>[] = [];
  for (const [groupKey, bucket] of buckets.entries()) {
    const count = bucket.calls.length;
    let pendingCount = 0;
    let errorCount = 0;
    let awaitingApprovalCount = 0;
    for (const call of bucket.calls) {
      if (call.status === 'pending') pendingCount += 1;
      if (call.status === 'error') errorCount += 1;
      if (call.pair.toolCall.id && approvalIds?.has(call.pair.toolCall.id)) {
        awaitingApprovalCount += 1;
      }
    }
    totalPending += pendingCount;
    totalError += errorCount;
    totalAwaitingApproval += awaitingApprovalCount;

    const status: ToolCallStatus = errorCount > 0
      ? 'error'
      : pendingCount > 0
        ? 'pending'
        : 'done';

    const { meta, matchedServer } = lookupMcpToolMetadata(
      options?.catalog,
      bucket.serverName,
      bucket.toolName,
    );
    const resolvedServer = bucket.serverName ?? matchedServer;
    const mcpDescription = formatMcpToolDescription(meta);
    const builtin = summarizeBuiltinToolAction(resolvedServer, bucket.toolName, count);

    const label = builtin?.label
      ?? mcpDescription
      ?? (humanizeSlug(bucket.toolName) || bucket.toolName);
    const countEmbeddedInLabel = Boolean(builtin?.countEmbedded);
    const showServerBadge = Boolean(
      resolvedServer && !BUILTIN_SERVER_NAMES.has(resolvedServer.toLowerCase()),
    );

    groups.push({
      groupKey,
      serverName: resolvedServer,
      toolName: bucket.toolName,
      label,
      countEmbeddedInLabel,
      mcpDescription,
      showServerBadge,
      calls: bucket.calls,
      status,
      pendingCount,
      errorCount,
      awaitingApprovalCount,
    });
  }

  return {
    resolvedCalls,
    groups,
    referencedServers: [...serverSet],
    pendingCount: totalPending,
    errorCount: totalError,
    awaitingApprovalCount: totalAwaitingApproval,
  };
}
