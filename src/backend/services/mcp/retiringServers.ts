import type { MCPServerConfig } from '@/shared/types/mcp';
import { runtimeKey } from './lifecycleCoordinator';

declare global {
  var __flujo_mcp_retiring_servers: Map<string, MCPServerConfig> | undefined;
}

const retiring = (): Map<string, MCPServerConfig> => (global.__flujo_mcp_retiring_servers ??= new Map());

/** The settings of a deleted app that work begun before still uses. */
export function retiringServerConfig(serverName: string): MCPServerConfig | undefined {
  return retiring().get(runtimeKey(serverName));
}

export function keepRetiringServer(config: MCPServerConfig): void {
  retiring().set(runtimeKey(config.name), config);
}

export function forgetRetiringServer(serverName: string): void {
  retiring().delete(runtimeKey(serverName));
}

/** The settings a call to an app uses: the saved ones, or those of a deleted app that is still at work. */
export function serverConfigInUse(saved: readonly MCPServerConfig[], serverName: string): MCPServerConfig | undefined {
  return saved.find((config) => config.name === serverName) ?? retiringServerConfig(serverName);
}
