import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import type { MCPServiceResponse } from '@/shared/types/mcp';
import { McpIsolationError } from '../security/isolatedMcp';
import { TrustedHostMcpError } from '../security/trustedHostMcp';
import { fillsGlobalVariables, type ToolCallSource } from './appsProtocol';
import { executionApprovalFailure } from './executionApproval';
import { assertIsolatedMcpArguments, assertMcpIsolationDispatch, getManagedMcpIsolation } from './isolation';
import { getManagedTrustedHost } from './trustedHost';

/**
 * A resource address or prompt arguments as they go to a server. `${global:NAME}` is filled in for
 * FLUJO's own calls only: an MCP App or another program would get the secret, and the approval of an isolated or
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
  return value === undefined || !fillsGlobalVariables(source) ? value : await resolveGlobalVars(value) as T;
}

const PROTECTED_VALUE_REFUSED = 'This protected server does not get FLUJO’s global variables. Write the value itself instead of '
  + '${global:…}. If the server’s settings changed, renew its approval.';

/** The answer when the approval of an isolated or trusted server does not cover a call. */
export function approvalRefusal(error: unknown): MCPServiceResponse<never> | undefined {
  const refusal = executionApprovalFailure(error);
  if (!refusal) return undefined;
  const policy = refusal.errorCode === 'HOST_POLICY_INVALID' || refusal.errorCode === 'ISOLATION_POLICY_INVALID';
  return {
    success: false,
    error: policy ? PROTECTED_VALUE_REFUSED : refusal.error,
    errorCode: refusal.errorCode,
    errorType: error instanceof McpIsolationError ? 'mcp-isolation' : 'mcp-host-consent',
    statusCode: refusal.errorCode === 'ISOLATION_UNAVAILABLE' ? 503 : 403,
  };
}
