import type { MCPServerConfig, MCPServiceResponse, MCPStdioConfig } from '@/shared/types/mcp';
import { HostAccessRequiredError, mayStartHostProgram } from '../accounts/hostAccess';
import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import { loadServerConfigs } from './config';
import { stdioConfigKey } from './connection';
import { stdioLaunchForm } from './launchForm';
import { receivedEnvironment } from './serverConfigSave';
import { shippedDescriptorForConfig } from './shippedServers';

/** What starts, and which app FLUJO takes it for: that decides who may use it (appUse.ts). */
const launchKey = async (config: MCPStdioConfig) => JSON.stringify([
  stdioConfigKey({ ...config, env: await receivedEnvironment(config.env) }), shippedDescriptorForConfig(config)?.packageId,
]);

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

/** The local apps that start with something else once these shared values are saved. Empty when the current person may change what they start. */
export async function appsKeepingSharedValues(before: SharedValues, after: SharedValues): Promise<string[]> {
  if (await mayStartHostProgram()) return [];
  const configs = await loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(configs.error ?? 'The list of apps could not be read');
  const startsWith = async (config: MCPStdioConfig, values: SharedValues) => stdioConfigKey(await stdioLaunchForm(config, values));
  const kept: string[] = [];
  for (const config of configs) {
    if (config.transport !== 'stdio' || config.isolation !== undefined) continue;
    if (await startsWith(config, before) !== await startsWith(config, after)) kept.push(config.name);
  }
  return kept;
}
