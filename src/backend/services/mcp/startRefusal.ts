import { HostAccessRequiredError, mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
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
