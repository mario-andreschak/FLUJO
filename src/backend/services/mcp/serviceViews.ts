// What the views of an app do through the MCP service: they run its tools and read what it holds.
import { refusalOf } from '@/shared/refusal';
import type { MCPReadResourceResult, MCPServiceResponse } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import type { ToolCallSource } from './appsProtocol';
import type { ToolCallProgress } from './tools';

const log = createLogger('backend/services/mcp/serviceViews');

/** What the functions for views use from the MCP service. */
export interface McpViewsHost {
  isMcpAppAccessEnabled(serverName: string): Promise<boolean>;
  forceReconnect(serverName: string): Promise<MCPServiceResponse>;
  callTool(
    serverName: string, toolName: string, args: Record<string, unknown>, timeout?: number, onProgress?: (progress: ToolCallProgress) => void,
    callerNodeId?: string, signal?: AbortSignal, source?: ToolCallSource, ownerScope?: string,
  ): Promise<MCPServiceResponse>;
  readResource(serverName: string, uri: string, source?: ToolCallSource): Promise<MCPServiceResponse<MCPReadResourceResult>>;
}

/** A call of a view. It names only the tool and its values: the app is the one whose frame it stands in. */
export interface CallOfView {
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
  timeout?: number;
  signal?: AbortSignal;
  ownerScope?: string;
  onProgress?: (progress: ToolCallProgress) => void;
}

/** A view stands in its chat for good, so the switch for views is looked at again each time it wants something. */
async function whyNot(host: McpViewsHost, serverName: string): Promise<{ success: false; error: string; statusCode: number } | undefined> {
  if (await host.isMcpAppAccessEnabled(serverName)) return undefined;
  const error = `MCP Apps are not enabled for server '${serverName}'. Enable them on the MCP page before opening or using this app.`;
  log.warn(`MCP App access denied: ${error}`);
  return { success: false, error, statusCode: 403 };
}

/**
 * Which tools views may run is read from the connection right before the call. When that list cannot be read, the tool
 * has not run yet, so the call is made once more with a new connection.
 */
export async function callToolFromApp(host: McpViewsHost, call: CallOfView): Promise<MCPServiceResponse> {
  const { serverName, toolName, args, timeout, signal, ownerScope, onProgress } = call;
  const refusal = await whyNot(host, serverName);
  if (refusal) return refusal;
  const run = () => host.callTool(serverName, toolName, args, timeout, onProgress, undefined, signal, 'app', ownerScope);

  const result = await run();
  if (result.errorType !== 'tool-authorization-list') return result;
  log.warn(`callToolFromApp: visibility lookup failed for ${serverName}/${toolName}; reconnecting and retrying once before dispatch`);
  const reconnect = await host.forceReconnect(serverName);
  if (!reconnect.success) return { success: false, ...refusalOf(reconnect, result.error), statusCode: result.statusCode };
  return run();
}

/** Reads a resource for a view. */
export async function readResourceFromApp(host: McpViewsHost, serverName: string, uri: string): Promise<MCPServiceResponse<MCPReadResourceResult>> {
  return await whyNot(host, serverName) ?? host.readResource(serverName, uri, 'app');
}
