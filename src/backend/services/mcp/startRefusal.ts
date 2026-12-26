import { HostAccessRequiredError, mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import {
  assertExecutionExtensionCurrent, ExecutionExtensionError, executionExtensionProtectedServer, isProtectedExecutionServer,
  type ExecutionExtensionContext,
} from '@/backend/execution/extensions';
import { refusal } from '@/shared/refusal';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';

/** The files of the app are not here yet, and only they say which program it is. */
export const hasNoProgramYet = (config: MCPServerConfig): boolean =>
  config.transport === 'stdio' && !config.command?.trim() && !('launch' in config);

/**
 * Why this app does not start now, or not for this person, asked before anything of it begins: that is no failure of
 * the app, so nobody finds it broken afterwards.
 */
export async function startRefusal(config: MCPServerConfig | null): Promise<MCPServiceResponse | undefined> {
  if (config && !config.disabled && hasNoProgramYet(config)) {
    return { success: false, error: 'This app is not installed yet. Install it on the page Apps.', errorType: 'app-not-installed', statusCode: 409 };
  }
  if (config?.transport !== 'stdio' || config.disabled || config.isolation !== undefined || await mayStartHostProgram()) return undefined;
  const { message, code, status } = new HostAccessRequiredError('local-mcp-server');
  return { success: false, error: message, errorCode: code, statusCode: status };
}

export const refusalOfOffApp = (name: string) =>
  ({ success: false as const, ...refusal('app-off', `Server '${name}' is disabled. Enable it on the MCP page to use it.`, { name }) });

export const refusalOfGoneApp = (name: string) => ({ success: false as const, ...refusal('app-gone', `Server ${name} not found`) });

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
