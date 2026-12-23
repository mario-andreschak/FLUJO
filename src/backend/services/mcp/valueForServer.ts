import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import type { MCPServiceResponse } from '@/shared/types/mcp';
import { McpIsolationError } from '../security/isolatedMcp';
import { TrustedHostMcpError } from '../security/trustedHostMcp';
import type { ToolCallSource } from './appsProtocol';
import { assertIsolatedMcpArguments, assertMcpIsolationDispatch, getManagedMcpIsolation } from './isolation';
import { getManagedTrustedHost } from './trustedHost';

/**
 * A resource address or prompt arguments as they go to a server. `${global:NAME}` is filled in for
 * FLUJO's own calls only: an MCP App would get the secret, and the approval of an isolated or
 * trusted server, checked again here, does not cover FLUJO's variables.
 */
export async function valueForServer<T>(client: Client, serverName: string, value: T, source: ToolCallSource): Promise<T> {
  const trustedHost = getManagedTrustedHost(client.transport);
  if (trustedHost || getManagedMcpIsolation(client.transport)) {
    await assertMcpIsolationDispatch(client, serverName);
    try { assertIsolatedMcpArguments(value); }
    catch (error) { throw trustedHost ? new TrustedHostMcpError('HOST_POLICY_INVALID') : error; }
    return value;
  }
  return source === 'app' || value === undefined ? value : await resolveGlobalVars(value) as T;
}

/** The answer when the approval of an isolated or trusted server does not cover a call. */
export function approvalRefusal(error: unknown): MCPServiceResponse<never> | undefined {
  if (error instanceof TrustedHostMcpError) {
    return { success: false, error: error.code, errorType: 'mcp-host-consent', statusCode: 403 };
  }
  if (error instanceof McpIsolationError) {
    return { success: false, error: error.code, errorType: 'mcp-isolation',
      statusCode: error.code === 'ISOLATION_UNAVAILABLE' ? 503 : 403 };
  }
  return undefined;
}
