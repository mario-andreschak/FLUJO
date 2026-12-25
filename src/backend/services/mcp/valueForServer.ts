import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import { GLOBAL_VARIABLE_NOT_SENT, type MCPServiceResponse } from '@/shared/types/mcp';
import { McpIsolationError } from '../security/isolatedMcp';
import { fillsGlobalVariables, type ToolCallSource } from './appsProtocol';
import { executionApprovalFailure } from './executionApproval';
import { assertMcpIsolationDispatch, getManagedMcpIsolation } from './isolation';
import { getManagedTrustedHost } from './trustedHost';

export class GlobalVariableNotSentError extends Error {
  constructor(readonly errorType: 'mcp-isolation' | 'mcp-host-consent') {
    super('This protected app does not get FLUJO’s global variables. Write the value itself instead of ${global:…}.');
  }
}

function namesGlobalVariable(value: unknown): boolean {
  const seen = new Set([value]);
  for (const item of seen) {
    if (typeof item === 'string' && item.includes('${global:')) return true;
    if (item && typeof item === 'object') for (const child of Object.values(item)) seen.add(child);
  }
  return false;
}

/** The approval of an isolated or trusted server covers what it was reviewed with, not FLUJO's variables. */
export function refuseGlobalVariables(client: Client, value: unknown): void {
  if (namesGlobalVariable(value)) {
    throw new GlobalVariableNotSentError(getManagedTrustedHost(client.transport) ? 'mcp-host-consent' : 'mcp-isolation');
  }
}

/**
 * A resource address or prompt arguments as they go to a server. `${global:NAME}` is filled in for
 * FLUJO's own calls only: an MCP App or another program would get the secret, and the approval of an isolated or
 * trusted server, checked again here, does not cover FLUJO's variables.
 */
export async function valueForServer<T>(client: Client, serverName: string, value: T, source: ToolCallSource): Promise<T> {
  if (getManagedTrustedHost(client.transport) || getManagedMcpIsolation(client.transport)) {
    await assertMcpIsolationDispatch(client, serverName);
    refuseGlobalVariables(client, value);
    return value;
  }
  return value === undefined || !fillsGlobalVariables(source) ? value : await resolveGlobalVars(value) as T;
}

/** The answer when the approval of an isolated or trusted server does not cover a call. */
export function approvalRefusal(error: unknown): MCPServiceResponse<never> | undefined {
  if (error instanceof GlobalVariableNotSentError) {
    return { success: false, error: error.message, errorCode: GLOBAL_VARIABLE_NOT_SENT, errorType: error.errorType, statusCode: 403 };
  }
  const refusal = executionApprovalFailure(error);
  if (!refusal) return undefined;
  return {
    success: false,
    error: refusal.error,
    errorCode: refusal.errorCode,
    errorType: error instanceof McpIsolationError ? 'mcp-isolation' : 'mcp-host-consent',
    statusCode: refusal.errorCode === 'ISOLATION_UNAVAILABLE' ? 503 : 403,
  };
}
