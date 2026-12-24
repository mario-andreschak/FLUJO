import { useCallback, useMemo, useState } from 'react';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig, MCPStdioOAuthStatus } from '@/shared/types';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import { useUpToDate } from './useUpToDate';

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
    status: found?.status ?? (config.disabled ? 'disconnected' : 'connecting'),
    error: found?.message || undefined,
    stderrOutput: found?.stderrOutput || undefined,
    stdioOAuth: found?.stdioOAuth,
  } as ServerState;
};

/** The saved apps and how each of them is doing, for pages that let a person pick one. No app has to answer first. */
export function useServerStatus() {
  const [configs, setConfigs] = useState<readonly MCPServerConfig[]>([]);
  const [statuses, setStatuses] = useState<AppStatuses>({});
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshStatuses = useCallback(async () => {
    const found = await mcpService.loadStatuses();
    if (found) setStatuses(found);
    return found !== undefined;
  }, []);

  const loadServers = useCallback(async () => {
    const loaded = await mcpService.loadServerConfigs();
    const isRead = Array.isArray(loaded);
    if (isRead) setConfigs(loaded);
    setLoadError(isRead ? null : loaded?.error || 'Failed to load server configurations');
    setIsLoading(false);
    return isRead && refreshStatuses();
  }, [refreshStatuses]);

  useUpToDate(['servers'], loadServers);

  const servers = useMemo(() => configs.map(config => withStatus(config, statuses)), [configs, statuses]);
  return { servers, isLoading, loadError, loadServers, refreshStatuses };
}
