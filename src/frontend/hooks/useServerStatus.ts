import { useCallback, useEffect, useState } from 'react';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig, MCPStdioOAuthStatus } from '@/shared/types';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';

/** What an app starts or where it is, in one line. */
const pathOf = (config: MCPServerConfig): string => {
  if (config.transport === 'stdio') return config.args?.[0] || config.command || '';
  return (config.transport === 'websocket' ? config.websocketUrl : config.serverUrl) || '';
};

type WithStatus<T extends MCPServerConfig> = T extends MCPServerConfig ? T & {
  status: 'connected' | 'disconnected' | 'error' | 'connecting' | 'starting' | 'initialization' | 'requires_authentication';
  path: string;
  error?: string;
  stderrOutput?: string;
  stdioOAuth?: MCPStdioOAuthStatus;
} : never;

export type ServerState = WithStatus<MCPServerConfig>;

const withStatus = <T extends MCPServerConfig>(config: T, statuses: AppStatuses): ServerState => {
  const found = statuses[config.name];
  return {
    ...config,
    path: pathOf(config),
    status: found?.status ?? 'disconnected',
    error: found?.message || undefined,
    stderrOutput: found?.stderrOutput || undefined,
    stdioOAuth: found?.stdioOAuth,
  } as ServerState;
};

/** The saved apps and how each of them is doing, for pages that let a person pick one. */
export function useServerStatus() {
  const [servers, setServers] = useState<ServerState[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadServers = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    const [configs, statuses] = await Promise.all([mcpService.loadServerConfigs(), mcpService.loadStatuses()]);
    if (Array.isArray(configs)) setServers(configs.map(config => withStatus(config, statuses ?? {})));
    else setLoadError(configs?.error || 'Failed to load server configurations');
    setIsLoading(false);
  }, []);

  const refreshStatuses = useCallback(async () => {
    const statuses = await mcpService.loadStatuses();
    if (statuses) setServers(before => before.map(server => withStatus(server, statuses)));
  }, []);

  useEffect(() => {
    void Promise.resolve().then(loadServers);
  }, [loadServers]);

  return { servers, isLoading, loadError, loadServers, refreshStatuses };
}
