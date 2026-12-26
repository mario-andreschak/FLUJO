import type { MCPToolResponse } from '@/shared/types/mcp';
import { isToolVisibleTo, type ToolAudience } from '@/shared/utils/toolAudience';

/** Stable MCP Apps extension identifier (spec revision 2026-01-26). */
export const MCP_APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/** HTML resource type FLUJO can render for an opted-in MCP Apps server. */
export const MCP_APP_RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';

export type ToolListAudience = ToolAudience | 'all';
/**
 * Origin of a tool invocation. Host/manual automation is not an MCP visibility audience, and neither
 * is a call another program or linked FLUJO passes on ('relay'): that side checked it already.
 */
export type ToolCallSource = ToolAudience | 'host' | 'relay';

/**
 * Whether `${global:NAME}` is filled in: only for what this FLUJO and its models send. A relayed call
 * may come from an MCP App on the other side, and the other side has its own variables.
 */
export function fillsGlobalVariables(source: ToolCallSource): boolean {
  return source === 'host' || source === 'model';
}

type ToolWithMeta = Pick<MCPToolResponse, 'name' | '_meta'>;

/** Preserve raw definitions for `all`; otherwise enforce the requested audience. */
export function filterToolsForAudience<T extends Pick<ToolWithMeta, '_meta'>>(
  tools: T[],
  audience: ToolListAudience
): T[] {
  return audience === 'all' ? tools : tools.filter((tool) => isToolVisibleTo(tool, audience));
}

export type ToolVisibilityCheck =
  | { allowed: true }
  | { allowed: false; error: string; statusCode: 403 | 404 };

/**
 * Authorize a named call against the definitions returned by the same server.
 * The caller supplies definitions from the connection it is about to call, so
 * an app can never authorize against one server and dispatch to another.
 */
export function checkToolCallVisibility(
  tools: ToolWithMeta[],
  serverName: string,
  toolName: string,
  audience: ToolAudience
): ToolVisibilityCheck {
  const tool = tools.find((candidate) => candidate.name === toolName);
  if (!tool) {
    return {
      allowed: false,
      error: `Tool '${toolName}' was not found on MCP server '${serverName}'.`,
      statusCode: 404,
    };
  }

  if (!isToolVisibleTo(tool, audience)) {
    return {
      allowed: false,
      error: `Tool '${toolName}' on MCP server '${serverName}' is not callable by ${audience === 'app' ? 'MCP Apps' : 'the model'}.`,
      statusCode: 403,
    };
  }

  return { allowed: true };
}
