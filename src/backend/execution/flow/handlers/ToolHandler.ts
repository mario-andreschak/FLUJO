import { createLogger } from '@/utils/logger';
import { 
  ToolPreparationInput, 
  ToolPreparationResult, 
  MCPNodeProcessingInput, 
  MCPNodeProcessingResult 
} from '../types/toolHandler';
import { Result } from '../errors';
import { createToolError, createMCPError } from '../errorFactory';
import { mcpService } from '@/backend/services/mcp';
import { serverConfigInUse } from '@/backend/services/mcp/retiringServers';
import { untilAppIsReady } from '@/backend/services/mcp/untilAppIsReady';
import { ToolDefinition } from '../types';
import { encodeToolName, hashSchema } from './toolNamespace';
import { isBackSoon } from './isBackSoon';
import { buildMCPResourceTools } from './mcpResourceTools';
import { buildMcpSkillTools } from './mcpSkillTools';
import { extractUiResourceUri } from '@/shared/utils/mcpApps';
import OpenAI from 'openai';
import { hidePresetParameters, mergeToolParameterPresets } from '@/utils/shared/toolParameterPresets';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import { waitsForApproval } from '@/shared/types/mcp/appStatus';
import type { MissingApp } from '@/shared/types/mcp/missingApp';
import { waitingValueIn } from '@/shared/types/valuePlaces';
import { valuesAppWaitsFor } from '@/backend/services/mcp/valuesAppWaitsFor';
import { offerBrowser } from '@/backend/services/agentPermissions';
import { toolTimeoutFor } from '@/backend/services/fleet/fleetCaller';
import { ExecutionExtensionError, assertExecutionExtensionCurrent, executionExtensionProtectedServer, isProtectedExecutionServer } from '@/backend/execution/extensions';
import { mayUseTool } from '@/shared/utils/enabledTools';

const log = createLogger('backend/flow/execution/handlers/ToolHandler');

function uniqueToolNames(tools: readonly ToolDefinition[]): ToolDefinition[] {
  const byName = new Map<string, ToolDefinition>();
  for (const tool of tools) {
    if (!byName.has(tool.name)) byName.set(tool.name, tool);
  }
  if (byName.size < tools.length) {
    const names = tools.map((tool) => tool.name);
    log.warn('A step offered the same tool name twice; the model gets each name once', {
      repeated: [...new Set(names.filter((name, index) => names.indexOf(name) !== index))],
    });
  }
  return [...byName.values()];
}

export interface SanitizedToolSchema extends OpenAI.FunctionParameters {
  type?: string;
  format?: string;
  description?: string;
  properties?: Record<string, SanitizedToolSchema>;
  required?: string[];
  items?: SanitizedToolSchema;
  oneOf?: SanitizedToolSchema[];
  anyOf?: SanitizedToolSchema[];
  allOf?: SanitizedToolSchema[];
}

/** Why an app cannot be used, as far as that is known without starting it. A try to reach a computer that is away takes many seconds. */
async function missingWithoutStart(name: string, config: MCPServerConfig | undefined, isListKnown: boolean, work: MCPNodeProcessingInput): Promise<MissingApp | undefined> {
  if (!config) return isListKnown ? { name, why: 'not_here' } : undefined;
  if (config.disabled) return { name, why: 'off' };
  const { away } = await mcpService.getServerStatus(name);
  const before = work.triedApps?.find((app) => app.name === name && ['broken', 'approval', 'values', 'waits_for_yes', 'sign_in', 'away'].includes(app.why))
    ?? (away?.code === 'PEER_UNREACHABLE' && !await isBackSoon(name, work) ? { name, why: 'away' as const, away } : undefined);
  if (!before || mcpService.getClient(name)) return undefined;
  void mcpService.connectServer(name).catch((error: unknown) => log.debug(`${name} still does not start`, error));
  return before;
}

async function missingAfterStart(name: string, config: MCPServerConfig | undefined, { requiresAuthentication, errorType, errorCode, error }: Partial<MCPServiceResponse> = {}): Promise<MissingApp> {
  const waiting = waitingValueIn(error ?? '');
  if (waiting) return { name, why: 'waits_for_yes', values: [waiting.value] };
  const { away } = await mcpService.getServerStatus(name);
  if (away) return { name, why: 'away', away };
  if (errorCode === HOST_ACCESS_REQUIRED) return { name, why: 'host_only' };
  if (waitsForApproval(errorCode)) return { name, why: 'approval' };
  const values = config ? await valuesAppWaitsFor(config) : [];
  if (values.length > 0) return { name, why: 'values', values };
  if (requiresAuthentication) return { name, why: 'sign_in' };
  return { name, why: errorType === 'app-updating' ? 'updating' : 'broken' };
}

export class ToolHandler {
  /**
   * Sanitizes a JSON Schema to ensure compatibility with all LLM providers
   * Specifically removes unsupported 'format' fields from string properties
   * and removes invalid entries from 'required' arrays without changing their
   * JSON Schema scope.
   */
  static sanitizeSchema(schema: unknown): SanitizedToolSchema {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return {};
    
    // Make a deep copy to avoid modifying the original
    const result = JSON.parse(JSON.stringify(schema)) as SanitizedToolSchema;
    
    // Handle string type with format
    if (result.type === 'string' && result.format) {
      // Only keep enum and date-time formats as they're universally supported
      if (result.format !== 'enum' && result.format !== 'date-time') {
        // Save the format info in the description
        if (!result.description) result.description = '';
        result.description += ` (format: ${result.format})`;
        
        // Remove the unsupported format
        delete result.format;
      }
    }
    
    // Process properties recursively
    if (result.properties) {
      const properties = result.properties;
      Object.keys(properties).forEach(key => {
        properties[key] = ToolHandler.sanitizeSchema(properties[key]);
      });
    }

    // A `required` entry does not need a matching property declaration in the
    // same schema node. Composition branches commonly declare only `required`
    // while their properties live on an enclosing schema, so preserve all valid
    // names independently of local `properties`.
    if (Array.isArray(result.required)) {
      result.required = (result.required as unknown[]).filter(
        (k): k is string => typeof k === 'string' && k.length > 0
      );
      if (result.required.length === 0) {
        delete result.required;
      }
    }
    
    // Process array items
    if (result.items) {
      result.items = ToolHandler.sanitizeSchema(result.items);
    }
    
    // Process oneOf, anyOf, allOf
    if (Array.isArray(result.oneOf)) result.oneOf = result.oneOf.map((item) => ToolHandler.sanitizeSchema(item));
    if (Array.isArray(result.anyOf)) result.anyOf = result.anyOf.map((item) => ToolHandler.sanitizeSchema(item));
    if (Array.isArray(result.allOf)) result.allOf = result.allOf.map((item) => ToolHandler.sanitizeSchema(item));
    
    return result;
  }
  /**
   * Prepare tools for model - pure function
   * 
   * Note: This method is a pure function that formats tools for the model without reconnecting to servers.
   * It only validates and transforms the tools into the format expected by the OpenAI API.
   */
  static prepareTools(input: ToolPreparationInput): Result<ToolPreparationResult> {
    const { availableTools } = input;
    
    // Add verbose logging of the input
    log.verbose('prepareTools input', JSON.stringify(input));
    
    if (!availableTools || availableTools.length === 0) {
      const emptyResult: Result<ToolPreparationResult> = {
        success: true,
        value: { tools: [] }
      };
      
      // Add verbose logging of the empty result
      log.verbose('prepareTools empty result', JSON.stringify(emptyResult));
      
      return emptyResult;
    }
    
    try {
      // Validate tools
      for (const tool of availableTools) {
        if (!tool.name) {
          return {
            success: false,
            error: createToolError(
              'invalid_tool',
              `Tool missing required 'name' property`,
              'unknown'
            )
          };
        }
        
        if (!tool.inputSchema) {
          return {
            success: false,
            error: createToolError(
              'invalid_tool',
              `Tool '${tool.name}' missing required 'inputSchema' property`,
              tool.name
            )
          };
        }
      }
      
      // Deterministic tool ordering (#89). The serialized tool block is a large,
      // fixed prefix re-sent on every stateless Chat Completions turn. Providers
      // auto-cache long identical prefixes and bill the re-read at a discount,
      // but that prefix cache only keeps hitting if the bytes are byte-identical
      // turn-to-turn. Tool order otherwise derives from MCP-node iteration order
      // plus each server's tool-listing order, which is NOT guaranteed stable
      // across reconnects / re-listing. Sort by the (namespaced, unique) tool
      // name with a locale-independent comparison so the serialized block is
      // identical every turn and keeps landing on the provider's prefix cache.
      // Purely a byte-stability change: the model receives the same tools.
      // Providers refuse a request that names a tool twice, so only the first
      // definition of each name is sent.
      const orderedTools = uniqueToolNames(availableTools).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      );

      // Map tools to OpenAI format with sanitized schemas
      const tools: OpenAI.ChatCompletionFunctionTool[] = orderedTools.map(tool => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description || `Tool: ${tool.name}`,
          parameters: ToolHandler.sanitizeSchema(tool.inputSchema)
        }
      }));
      
      const result: Result<ToolPreparationResult> = {
        success: true,
        value: { tools }
      };
      
      // Add verbose logging of the successful result
      log.verbose('prepareTools success result', JSON.stringify(result));
      
      return result;
    } catch (error) {
      const errorResult: Result<ToolPreparationResult> = {
        success: false,
        error: createToolError(
          'tool_preparation_failed',
          error instanceof Error ? error.message : String(error),
          'unknown'
        )
      };
      
      // Add verbose logging of the error result
      log.verbose('prepareTools error result', JSON.stringify(errorResult));
      
      return errorResult;
    }
  }
  
  /**
   * Process MCP nodes - pure function
   * 
   * Note: This method connects to MCP servers and fetches tools for each MCP node.
   * It should only be called when necessary, as it creates network connections.
   * If tools are already available in shared state, prefer to use those instead.
   */
  static async processMCPNodes(
    input: MCPNodeProcessingInput
  ): Promise<Result<MCPNodeProcessingResult>> {
    let { mcpNodes } = input;
    const assertCurrent = async () => {
      if (input.executionExtensionContext) {
        await assertExecutionExtensionCurrent(input.executionExtensionContext);
      }
    };
    
    // Add verbose logging of the input
    if (!input.executionExtensionContext) log.verbose('processMCPNodes input', JSON.stringify(input));
    
    if (!mcpNodes || mcpNodes.length === 0) {
      const emptyResult: Result<MCPNodeProcessingResult> = {
        success: true,
        value: { availableTools: [], missingApps: [] }
      };
      
      // Add verbose logging of the empty result
      log.verbose('processMCPNodes empty result', JSON.stringify(emptyResult));
      
      return emptyResult;
    }
    
    let appInHand = '';
    try {
      await assertCurrent();
      const allTools: ToolDefinition[] = [];
      const missingApps: MissingApp[] = [];
      let serverConfigs: MCPServerConfig[] | undefined;
      try {
        const loadedConfigs = await mcpService.loadServerConfigs?.();
        if (Array.isArray(loadedConfigs)) serverConfigs = loadedConfigs;
      } catch (error) {
        // Listing/using tools remains available if config storage has a
        // transient read failure; only server-wide presets are unavailable.
        log.warn('Could not load server-wide tool parameter presets', error);
      }
      
      // Process each MCP node
      for (const mcpNode of mcpNodes) {
        const properties = mcpNode.properties;
        
        if (properties && properties.boundServer) {
          await assertCurrent();
          const boundServer = properties.boundServer;
          appInHand = boundServer;
          if (input.executionExtensionContext
            && boundServer !== executionExtensionProtectedServer(input.executionExtensionContext)) {
            throw new ExecutionExtensionError('execution_mcp_server_forbidden');
          }
          const toolTimeout = properties.toolTimeout;
          const serverConfig = serverConfigInUse(serverConfigs ?? [], boundServer);

          const goesOnWithout = !input.executionExtensionContext && !isProtectedExecutionServer(boundServer);
          const missing = goesOnWithout && await missingWithoutStart(boundServer, serverConfig, serverConfigs !== undefined, input);
          if (missing) {
            missingApps.push(missing);
            continue;
          }

          const browser = input.executionExtensionContext ? 'unavailable' : await offerBrowser(serverConfig, input.conversationId, input.signal);
          if (browser === 'declined') continue;

          // Node-level roots (issue 46): register this node's workspace-folder overlay
          // BEFORE connecting, so roots/list answers with the union of server-level and
          // node-level roots from the first request on. Roots never rebuild the client
          // (the capability is always declared); an already-connected server is told via
          // notifications/roots/list_changed. An empty list clears this node's overlay.
          if (!input.executionExtensionContext) {
            mcpService.setNodeRoots(boundServer, mcpNode.id, properties.roots);
          }

          if (!await untilAppIsReady(async () => serverConfig ?? null, input)) input.signal?.throwIfAborted();

          // Ensure the server is connected. connectServer recreates a client whose config
          // changed; listServerTools below additionally self-heals a dead transport by
          // reconnecting and retrying. We deliberately do NOT gate this on getServerStatus:
          // that only reports map presence, not liveness, so it cannot detect a stale session.
          const connect = () => mcpService.connectServer(boundServer, input.executionExtensionContext);
          let connectResult = await connect();
          if (!connectResult.success && goesOnWithout && await isBackSoon(boundServer, input)) connectResult = await connect();
          await assertCurrent();

          if (!connectResult.success) {
            if (goesOnWithout) {
              log.warn(`The step goes on without ${boundServer}: ${connectResult.error}`);
              missingApps.push(await missingAfterStart(boundServer, serverConfig, connectResult));
              continue;
            }
            return {
              success: false,
              error: createMCPError(
                'server_connection_failed',
                `Failed to connect to MCP server '${boundServer}': ${connectResult.error}`,
                boundServer,
                'connect'
              )
            };
          }

          // List server tools
          const list = () => mcpService.listServerTools(boundServer, 'model', input.executionExtensionContext);
          let toolsResult = await list();
          if (toolsResult.error && goesOnWithout && await isBackSoon(boundServer, input)) toolsResult = await list();
          await assertCurrent();

          if (toolsResult.error) {
            if (goesOnWithout) {
              log.warn(`The step goes on without ${boundServer}, which does not answer: ${toolsResult.error}`);
              missingApps.push(await missingAfterStart(boundServer, serverConfig));
              continue;
            }
            return {
              success: false,
              error: createMCPError(
                'list_tools_failed',
                `Failed to list tools for MCP server '${boundServer}': ${toolsResult.error}`,
                boundServer,
                'listTools'
              )
            };
          }

          // An empty list with no error is valid (server exposes none / none are enabled).
          // Filter and format tools
          const serverTools = (toolsResult.tools || [])
            .filter(tool => mayUseTool(properties.enabledTools, tool.name))
            .map(tool => {
              const presetArgs = mergeToolParameterPresets(
                serverConfig?.toolParameterPresets,
                properties.toolParameterPresets,
                tool.name,
              );
              if (input.executionExtensionContext && Object.keys(presetArgs).length > 0) {
                throw new ExecutionExtensionError('execution_tool_presets_forbidden');
              }
              // Issue #255: capture the tool's identity at advertise time so a
              // later dispatch can detect that the server reconnected or the
              // schema changed. Record the current schema hash as the advertised
              // one so the dispatch-time comparison has a baseline.
              const schemaHash = hashSchema(tool.inputSchema);
              mcpService.setToolSchemaHash(boundServer, tool.name, schemaHash);
              return {
                originalName: tool.name,
                server: boundServer,
                nodeId: mcpNode.id,
                name: encodeToolName(boundServer, tool.name),
                timeout: toolTimeoutFor(tool.name, serverConfig, toolTimeout),
                description: tool.description,
                inputSchema: hidePresetParameters(tool.inputSchema as Record<string, unknown>, presetArgs),
                ...(Object.keys(presetArgs).length > 0 ? { presetArgs } : {}),
                annotations: tool.annotations,
                clientGeneration: mcpService.getClientGeneration(boundServer),
                schemaHash,
                uiResourceUri: extractUiResourceUri(tool._meta),
              };
            });

          // Add unique tools
          for (const tool of serverTools) {
            if (!allTools.some(t => t.name === tool.name)) {
              allTools.push(tool);
            }
          }
        }
      }
      
      appInHand = '';

      // Build the list_mcp_resources synthetic tool (issue #239).
      // This is additive (read-only); a listing failure logs a warning but does
      // NOT abort the step — tool availability must not be blocked by resources.
      await assertCurrent();
      if (!input.executionExtensionContext) {
        mcpNodes = mcpNodes.filter(({ properties }) => !missingApps.some(({ name }) => name === properties?.boundServer));
        try {
          const resourceTools = await buildMCPResourceTools(mcpNodes);
          for (const rt of resourceTools) {
            if (!allTools.some((t) => t.name === rt.name)) {
              allTools.push(rt);
            }
          }
        } catch (resourceErr) {
          log.warn('processMCPNodes: buildMCPResourceTools failed, skipping resource tool', { resourceErr });
        }
        // Skills over MCP: the skill catalog of bound servers, loaded on demand.
        try {
          for (const skillTool of await buildMcpSkillTools(mcpNodes, input.contextWindow, input.signal)) {
            if (!allTools.some((t) => t.name === skillTool.name)) allTools.push(skillTool);
          }
        } catch (skillErr) {
          log.warn('processMCPNodes: buildMcpSkillTools failed, skipping the skill tool', { skillErr });
        }
      }

      const result: Result<MCPNodeProcessingResult> = {
        success: true,
        value: { availableTools: allTools, missingApps }
      };
      
      // Add verbose logging of the successful result
      log.verbose('processMCPNodes success result', JSON.stringify(result));
      
      return result;
    } catch (error) {
      if (input.executionExtensionContext) throw error;
      const errorResult: Result<MCPNodeProcessingResult> = {
        success: false,
        error: createMCPError(
          'mcp_processing_failed',
          error instanceof Error ? error.message : String(error),
          appInHand,
          'processMCPNodes'
        )
      };
      
      // Add verbose logging of the error result
      log.verbose('processMCPNodes error result', JSON.stringify(errorResult));
      
      return errorResult;
    }
  }
}
