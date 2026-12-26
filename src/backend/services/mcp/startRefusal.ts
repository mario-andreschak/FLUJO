import { HostAccessRequiredError, mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import {
  assertExecutionExtensionCurrent, ExecutionExtensionError, executionExtensionProtectedServer, isProtectedExecutionServer,
  type ExecutionExtensionContext,
} from '@/backend/execution/extensions';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';

/**
 * Why the person of now may not start this app, asked before anything of it begins: their refusal is no failure of
 * the app, so nobody else finds it broken afterwards.
 */
export async function startRefusal(config: MCPServerConfig | null): Promise<MCPServiceResponse | undefined> {
  if (config?.transport !== 'stdio' || config.disabled || config.isolation !== undefined || await mayStartHostProgram()) return undefined;
  const { message, code, status } = new HostAccessRequiredError('local-mcp-server');
  return { success: false, error: message, errorCode: code, statusCode: status };
}

/** Why this run may not use this server: one that belongs to an execution is only for that execution, and an execution reaches no other. */
export async function executionRefusal(serverName: string, context?: ExecutionExtensionContext): Promise<MCPServiceResponse | undefined> {
  try {
    if (context) {
      await assertExecutionExtensionCurrent(context);
      if (serverName !== executionExtensionProtectedServer(context)) throw new ExecutionExtensionError('execution_mcp_server_forbidden');
    } else if (isProtectedExecutionServer(serverName)) {
      throw new ExecutionExtensionError('trusted_execution_context_required');
    }
    return undefined;
  } catch (error) {
    const isKnown = error instanceof ExecutionExtensionError;
    return {
      success: false, error: isKnown ? error.code : 'execution_authorization_unavailable',
      statusCode: isKnown ? error.status : 503, errorType: 'execution-authorization',
    };
  }
}
