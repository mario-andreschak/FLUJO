import type { MCPServerConfig, MCPServiceResponse, MCPStdioConfig } from '@/shared/types/mcp';
import { HostAccessRequiredError, mayStartHostProgram } from '../accounts/hostAccess';
import { stdioConfigKey } from './connection';
import { receivedEnvironment } from './serverConfigSave';

const launchKey = async (config: MCPStdioConfig) => stdioConfigKey({ ...config, env: await receivedEnvironment(config.env) });

/**
 * What a local app starts is a choice for people who may start programs on the
 * server: FLUJO later starts the saved app for others too, also by itself.
 * Every other change to it stays open to everybody who may edit the workspace.
 */
export async function launchChangeRefused(before: MCPServerConfig | undefined, after: MCPServerConfig): Promise<MCPServiceResponse | null> {
  if (after.transport !== 'stdio' || after.isolation !== undefined || await mayStartHostProgram()) return null;
  if (before?.transport === 'stdio' && await launchKey(before) === await launchKey(after)) return null;
  const refusal = new HostAccessRequiredError('local-mcp-server-launch');
  return { success: false, error: refusal.message, errorCode: refusal.code, statusCode: refusal.status };
}
