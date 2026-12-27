import { createLogger } from '@/utils/logger';
import type { MCPServerConfig, MCPServiceResponse, MCPToolResponse } from '@/shared/types/mcp';
import type { MissingApp } from '@/shared/types/mcp/missingApp';
import { stoppedCallText } from '@/shared/utils/stoppedCall';
import type { ToolListAudience } from '@/backend/services/mcp/appsProtocol';
import { untilAppIsReady } from '@/backend/services/mcp/untilAppIsReady';
import { isProtectedExecutionServer } from '@/backend/execution/extensions';
import type { MCPNodeReference, ToolDefinition } from '../types';
import type { MCPNodeProcessingInput } from '../types/toolHandler';
import { encodeToolName } from '../handlers/toolNamespace';
import { ToolHandler } from '../handlers/ToolHandler';
import { addLoadedDeferredTools } from './planStepTools';

const log = createLogger('backend/flow/execution/toolLoading/learnedTools');

/**
 * Dynamic tool learning / registration for the FLUJO tool discovery layer.
 *
 * When a step has cross-server discovery (`call_mcp_tool`), the model can
 * register (learn) specific tools — or an entire server — into the conversation
 * using `register_tools`. Learned tools are persisted on `SharedState.learnedTools`
 * and advertised by their proper tool name with full JSON schemas from the next
 * turn onward, passing through the exact same ToolHandler / approval / preset /
 * identity pipeline as statically wired MCP nodes.
 */
export const REGISTER_TOOLS_TOOL_NAME = 'register_tools';

export interface LearnedToolEntry {
  /** Configured MCP server name. */
  server: string;
  /** Original MCP tool names registered from this server (sorted, unique). */
  tools: string[];
}

/**
 * The live implementation is the `mcpService` class instance, whose methods use
 * `this`. The `this` parameters make TypeScript reject calling a method that was
 * taken off the service (`const { connectServer } = service`), which fails at
 * runtime with "Cannot read properties of undefined (reading 'getClient')" (#1856).
 */
export interface RegisterToolsService {
  loadServerConfigs?(this: RegisterToolsService): Promise<MCPServerConfig[] | MCPServiceResponse>;
  connectServer?(this: RegisterToolsService, serverName: string): Promise<MCPServiceResponse>;
  listServerTools?(
    this: RegisterToolsService,
    serverName: string,
    audience?: ToolListAudience,
  ): Promise<{ tools: MCPToolResponse[]; error?: string }>;
}

export function isRegisterToolsName(name: string): boolean {
  return name === REGISTER_TOOLS_TOOL_NAME;
}

/**
 * Only offer `register_tools` when the step already holds cross-server
 * invocation capability (`call_mcp_tool`) and is not restricted by an execution
 * extension, tool-free terminal routing, or a decision allowlist.
 */
export function canOfferRegisterTools(
  availableTools: readonly ToolDefinition[],
  options: { restricted: boolean },
): boolean {
  if (options.restricted) return false;
  if (availableTools.some((tool) => tool.name === REGISTER_TOOLS_TOOL_NAME)) return false;
  return availableTools.some((tool) => Boolean(tool.server) && tool.originalName === 'call_mcp_tool');
}

export function buildRegisterToolsTool(options: { callThrough: boolean }): ToolDefinition {
  const availability = options.callThrough
    ? 'Registered tools become directly callable by their proper tool name from the next turn onward; if you need one before this turn ends, call it via call_mcp_tool.'
    : 'Registered tools become directly callable by their proper tool name with full input schemas from your next step onward.';
  return {
    name: REGISTER_TOOLS_TOOL_NAME,
    description:
      'Learn (register) tools from an enabled MCP server into this conversation so you can call them directly by their proper tool name instead of going through call_mcp_tool. ' +
      `${availability} ` +
      'Pass `server` and optionally `tools` (omit `tools` to register every tool the server exposes).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        server: {
          type: 'string',
          description: 'Exact name of an enabled MCP server (from discover_capabilities or list_mcp_servers).',
        },
        tools: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of tool names from that server to register. Omit to register all tools exposed by the server.',
        },
      },
      required: ['server'],
    },
  };
}

/**
 * Merge newly learned `(server, toolNames)` into `SharedState.learnedTools` in
 * canonical sorted order, and mark their model-facing names as loaded so
 * deferred tool loading never hides tools the model explicitly asked to learn.
 */
export function addLearnedTools(
  state: { learnedTools?: LearnedToolEntry[]; loadedDeferredTools?: string[] },
  server: string,
  toolNames: readonly string[],
): void {
  const normalizedServer = server.trim();
  const cleanTools = [...new Set(toolNames.map((name) => name.trim()).filter(Boolean))];
  if (!normalizedServer || cleanTools.length === 0) return;

  const byServer = new Map<string, Set<string>>();
  for (const entry of state.learnedTools ?? []) {
    if (!entry?.server || !Array.isArray(entry.tools)) continue;
    const existing = byServer.get(entry.server) ?? new Set<string>();
    for (const tool of entry.tools) {
      if (typeof tool === 'string' && tool.trim()) existing.add(tool.trim());
    }
    byServer.set(entry.server, existing);
  }
  const target = byServer.get(normalizedServer) ?? new Set<string>();
  for (const tool of cleanTools) target.add(tool);
  byServer.set(normalizedServer, target);

  state.learnedTools = [...byServer.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([srv, set]) => ({
      server: srv,
      tools: [...set].sort(),
    }));

  addLoadedDeferredTools(
    state,
    cleanTools.map((tool) => encodeToolName(normalizedServer, tool)),
  );
}

/** Model-facing names of all currently learned tools (for keeping them non-deferred). */
export function learnedToolEncodedNames(learnedTools: readonly LearnedToolEntry[] | undefined): string[] {
  if (!learnedTools?.length) return [];
  const names: string[] = [];
  for (const entry of learnedTools) {
    if (!entry?.server || !Array.isArray(entry.tools)) continue;
    for (const tool of entry.tools) {
      if (typeof tool === 'string' && tool) names.push(encodeToolName(entry.server, tool));
    }
  }
  return names;
}

export interface ExecuteRegisterToolsContext {
  service: RegisterToolsService;
  callThrough: boolean;
  registerLearnedTools?: (server: string, tools: readonly string[]) => void;
  /** The chat says here that it waits while the app is updated. */
  conversationId?: string;
  signal?: AbortSignal;
}

export async function executeRegisterTools(
  args: Record<string, unknown>,
  context: ExecuteRegisterToolsContext,
): Promise<{ success: boolean; content: string }> {
  const fail = (error: string, extra?: Record<string, unknown>) => ({
    success: false,
    content: JSON.stringify({ error, ...(extra ?? {}) }),
  });

  const server = typeof args.server === 'string' ? args.server.trim() : '';
  if (!server) return fail('Provide "server": the exact name of an enabled MCP server.');
  if (isProtectedExecutionServer(server)) {
    return fail(`Server "${server}" cannot be registered dynamically.`);
  }

  let requestedTools: string[] | undefined;
  if (args.tools !== undefined) {
    if (!Array.isArray(args.tools)) {
      return fail('"tools" must be an array of tool names when provided.');
    }
    const cleaned = [...new Set(
      args.tools
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean),
    )];
    if (cleaned.length === 0) {
      return fail('"tools" must contain at least one tool name, or omit it to register all tools from the server.');
    }
    requestedTools = cleaned;
  }

  const { service } = context;
  if (!service.loadServerConfigs || !service.connectServer || !service.listServerTools) {
    return fail('Dynamic tool registration is unavailable in this runtime.');
  }

  const configs = await service.loadServerConfigs();
  if (!Array.isArray(configs)) {
    return fail(configs?.error ?? 'Could not load configured MCP servers.');
  }
  const serverConfig = configs.find((config) => config.name === server);
  if (!serverConfig) {
    return fail(`No MCP server named "${server}". Use list_mcp_servers or discover_capabilities to find valid server names.`);
  }
  if (serverConfig.disabled) {
    return fail(`MCP server "${server}" is disabled. Enable it on the Connected apps page first.`);
  }

  if (!await untilAppIsReady(async () => serverConfig, context)) {
    return fail(stoppedCallText(REGISTER_TOOLS_TOOL_NAME, context.signal?.reason));
  }

  const connectResult = await service.connectServer(server);
  if (!connectResult.success) {
    return fail(`Could not connect to MCP server "${server}": ${connectResult.error ?? 'connection failed'}`);
  }

  const listed = await service.listServerTools(server, 'model');
  if (listed.error) {
    return fail(`Could not list tools for MCP server "${server}": ${listed.error}`);
  }

  const available = listed.tools ?? [];
  if (available.length === 0) {
    return fail(`MCP server "${server}" does not expose any model-callable tools.`);
  }

  let matched: MCPToolResponse[] = [];
  const unknownTools: string[] = [];
  if (requestedTools) {
    const byOriginal = new Map(available.map((tool) => [tool.name, tool]));
    const byEncoded = new Map(available.map((tool) => [encodeToolName(server, tool.name), tool]));
    const seen = new Set<string>();
    for (const wanted of requestedTools) {
      const found = byOriginal.get(wanted) ?? byEncoded.get(wanted);
      if (!found) {
        unknownTools.push(wanted);
        continue;
      }
      if (!seen.has(found.name)) {
        seen.add(found.name);
        matched.push(found);
      }
    }
    if (matched.length === 0) {
      return fail(`None of the requested tools were found on "${server}".`, {
        unknownTools,
        availableTools: available.map((tool) => tool.name),
      });
    }
  } else {
    matched = available;
  }

  context.registerLearnedTools?.(server, matched.map((tool) => tool.name));

  const note = context.callThrough
    ? 'These tools are now registered and will be directly callable by their `name` from the next turn onward (for immediate calls within this turn, use call_mcp_tool).'
    : 'These tools are now registered and directly callable by their `name` from your next step onward.';

  return {
    success: true,
    content: JSON.stringify({
      server,
      registered: matched.map((tool) => ({
        name: encodeToolName(server, tool.name),
        tool: tool.name,
        description: tool.description ?? '',
        inputSchema: ToolHandler.sanitizeSchema(tool.inputSchema),
      })),
      ...(unknownTools.length > 0 ? { unknownTools } : {}),
      note,
    }),
  };
}

/**
 * Resolve `SharedState.learnedTools` into concrete `ToolDefinition`s using the
 * standard `ToolHandler.processMCPNodes` pipeline, while skipping tools already
 * statically bound on the step. The step goes on without servers that cannot be
 * used right now, and gets to know which ones these are.
 */
export async function resolveLearnedToolsForStep(
  learnedTools: readonly LearnedToolEntry[] | undefined,
  existingTools: readonly ToolDefinition[],
  existingMcpNodes: readonly MCPNodeReference[],
  step: Omit<MCPNodeProcessingInput, 'mcpNodes'> = {},
): Promise<{ tools: ToolDefinition[]; mcpNodes: MCPNodeReference[]; missingApps: MissingApp[] }> {
  if (!learnedTools?.length) return { tools: [], mcpNodes: [], missingApps: [] };

  const alreadyBoundPairs = new Set(
    existingTools
      .filter((tool) => tool.server && tool.originalName)
      .map((tool) => `${tool.server}\0${tool.originalName}`),
  );
  const takenNames = new Set(existingTools.map((tool) => tool.name));
  const existingServers = new Set(
    existingMcpNodes
      .map((node) => node.properties?.boundServer)
      .filter((name): name is string => Boolean(name)),
  );

  const resolvedTools: ToolDefinition[] = [];
  const addedNodes: MCPNodeReference[] = [];
  const missingApps: MissingApp[] = [];

  for (const entry of learnedTools) {
    if (!entry?.server || !Array.isArray(entry.tools) || entry.tools.length === 0) continue;
    const server = entry.server;
    if (isProtectedExecutionServer(server)) continue;
    const missingTools = entry.tools.filter((tool) => !alreadyBoundPairs.has(`${server}\0${tool}`));
    if (missingTools.length === 0) continue;

    const virtualNode: MCPNodeReference = {
      id: `learned-${server}`,
      properties: {
        boundServer: server,
        enabledTools: missingTools,
      },
    };
    try {
      const result = await ToolHandler.processMCPNodes({ ...step, mcpNodes: [virtualNode] });
      if (!result.success) {
        log.warn(`Could not resolve learned tools for server ${server}: ${result.error.message}`);
        continue;
      }
      if (result.value.missingApps?.length) {
        missingApps.push(...result.value.missingApps);
        continue;
      }
      for (const tool of result.value.availableTools) {
        if (takenNames.has(tool.name)) continue;
        if (tool.server && tool.originalName) {
          const key = `${tool.server}\0${tool.originalName}`;
          if (alreadyBoundPairs.has(key)) continue;
          alreadyBoundPairs.add(key);
        }
        takenNames.add(tool.name);
        resolvedTools.push(tool);
      }
      if (!existingServers.has(server)) {
        existingServers.add(server);
        addedNodes.push(virtualNode);
      }
    } catch (error) {
      log.warn(`Error resolving learned tools for server ${server}`, error);
    }
  }

  return { tools: resolvedTools, mcpNodes: addedNodes, missingApps };
}

/** Tool-loading callbacks wired into ModelHandler.processToolCalls / approval resume. */
export function stepToolLoadingHooks(state: {
  stepToolCatalog?: import('./toolLoadingExecutors').StepToolCatalog;
  loadedDeferredTools?: string[];
  learnedTools?: LearnedToolEntry[];
}) {
  return {
    toolCatalog: state.stepToolCatalog,
    markToolsLoaded: (names: readonly string[]) => addLoadedDeferredTools(state, names),
    registerLearnedTools: (server: string, tools: readonly string[]) => addLearnedTools(state, server, tools),
  };
}
