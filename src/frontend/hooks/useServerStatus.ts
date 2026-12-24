import { nameWithDetail } from '@/shared/apiNames';
import { useState, useEffect, useCallback } from 'react';
import { mcpService, type McpServerDeleteResult } from '@/frontend/services/mcp';
import type { DeletePlan } from '@/shared/types/deletePlan';
import { MCPServerConfig, MCPStdioConfig, MCPWebSocketConfig, EnvVarValue, MCPStdioOAuthStatus } from '@/shared/types';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/hooks/useServerStatus');

// Type guard to check if a config is a StdioConfig
function isStdioConfig(config: MCPServerConfig): config is MCPStdioConfig {
  return config.transport === 'stdio';
}

// Type guard to check if a config is a WebSocketConfig
function isWebSocketConfig(config: MCPServerConfig): config is MCPWebSocketConfig {
  return config.transport === 'websocket';
}

// Resolve a display path for any server config based on its transport
function getServerPath(config: MCPServerConfig): string {
  if (isStdioConfig(config)) {
    return config.args && config.args.length > 0 ? config.args[0] : 'Unknown path';
  }
  if (isWebSocketConfig(config)) {
    return config.websocketUrl || 'Unknown URL';
  }
  // SSE and Streamable configs
  return config.serverUrl || 'Unknown URL';
}

// Define ServerState as an intersection type instead of extending MCPServerConfig 
// but with the updated environment variable type
type WithServerState<T extends MCPServerConfig> = T extends MCPServerConfig ? Omit<T, 'env'> & {
  status: 'connected' | 'disconnected' | 'error' | 'connecting' | 'starting' | 'initialization' | 'requires_authentication';
  path: string;
  error?: string;
  stderrOutput?: string;
  stdioOAuth?: MCPStdioOAuthStatus;
  env: Record<string, EnvVarValue>;
} : never;

export type ServerState = WithServerState<MCPServerConfig>;

/**
 * How saving a server ended. `savedAs`: the name it has for agents and other programs.
 * `hostAccessRequired`: this person may not choose what starts on the server
 * computer (multi-user mode); nothing was saved.
 */
export type SaveServerResult =
  | { readonly ok: true; readonly savedAs: string }
  | { readonly ok: false; readonly hostAccessRequired?: boolean; readonly error?: string };

const namesOf = ({ name, givenName }: MCPServerConfig) =>
  ({ name, givenName, shownName: givenName && nameWithDetail(givenName, name) });

/**
 * Custom hook for managing server status
 * 
 * This simplified version focuses on providing a clean interface for server management
 * without complex state management or caching.
 */
export function useServerStatus() {
  const [servers, setServers] = useState<ServerState[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectingServers, setConnectingServers] = useState<Set<string>>(new Set());

  /**
   * Load server configurations from the service
   */
  const loadServers = useCallback(async () => {
    log.debug('Loading servers');
    setIsLoading(true);
    setLoadError(null);
    
    try {
      // Step 1: Load server configurations
      const configs = await mcpService.loadServerConfigs();

      if (!configs || 'error' in configs) {
        log.warn('Failed to load server configurations:', configs?.error);
        setLoadError(configs?.error || 'Failed to load server configurations');
        setIsLoading(false);
        return;
      }

      // Step 2: Get the current status of all servers
      const serverStates = await Promise.all(
        configs.map(async (config: MCPServerConfig) => {
          log.debug(`Getting status for server: ${config.name}`);
          const statusData = await mcpService.getServerStatus(config.name);
          const status = typeof statusData === 'string' ? statusData : statusData.status;
          const errorMessage = typeof statusData === 'object' && statusData.message ? statusData.message : undefined;
          const stderrOutput = typeof statusData === 'object' && statusData.stderrOutput ? statusData.stderrOutput : undefined;
          const stdioOAuth = typeof statusData === 'object' ? statusData.stdioOAuth : undefined;

          // Get the path based on the server type
          const path = getServerPath(config);
            
          return {
            ...config,
            path,
            status: status as 'connected' | 'disconnected' | 'error' | 'connecting' | 'starting',
            error: errorMessage,
            stderrOutput,
            stdioOAuth,
          };
        })
      );

      log.debug('Final server states:', serverStates);
      setServers(serverStates);
      setIsLoading(false);
    } catch (error) {
      log.warn('Failed to load servers:', error);
      setLoadError('Failed to load servers');
      setIsLoading(false);
    }
  }, []);

  /**
   * Toggle server enabled/disabled state
   */
  const toggleServer = useCallback(async (serverName: string, enabled: boolean) => {
    log.debug(`Toggling server ${serverName} to ${enabled ? 'enabled' : 'disabled'}`);
    try {
      const server = servers.find((s) => s.name === serverName);
      if (!server) {
        log.warn(`Server not found: ${serverName}`);
        return false;
      }
      
      log.debug(`Found server ${serverName}, current disabled state: ${server.disabled}`);
      
      // Update the server config in the backend
      const updateResult = await mcpService.updateServerConfig(serverName, { disabled: !enabled });
      if (updateResult.error) {
        log.warn('Failed to update server config:', [ updateResult.error, serverName ]);
        return false;
      }
      
      // Config update was successful, update the UI immediately
      log.debug(`Updating server ${serverName} state in UI, new disabled state: ${!enabled}`);
      setServers((prev) =>
        prev.map((s) =>
          s.name === serverName
            ? { 
                ...s, 
                disabled: !enabled
              }
            : s
        )
      );
      
      log.info(`Successfully toggled server ${serverName} to ${enabled ? 'enabled' : 'disabled'}`);
      
      // Get the updated status separately - this doesn't affect toggle success
      try {
        const statusData = await mcpService.getServerStatus(serverName);
        const status = typeof statusData === 'string' ? statusData : statusData.status;
        const errorMessage = typeof statusData === 'object' && statusData.message ? statusData.message : undefined;
        const stderrOutput = typeof statusData === 'object' && statusData.stderrOutput ? statusData.stderrOutput : undefined;
        const stdioOAuth = typeof statusData === 'object' ? statusData.stdioOAuth : undefined;

        // Update the UI with the new status
        setServers((prev) =>
          prev.map((s) =>
            s.name === serverName
              ? { 
                  ...s, 
                  status: status as 'connected' | 'disconnected' | 'error' | 'connecting' | 'starting', 
                  error: errorMessage,
                  stderrOutput,
                  stdioOAuth,
                }
              : s
          )
        );
      } catch (statusError) {
        // Even if getting status fails, the toggle was still successful
        log.warn(`Failed to get status for server ${serverName} after toggle:`, statusError);
      }
      
      return true;
    } catch (error) {
      log.warn('Failed to toggle server:', error);
      return false;
    }
  }, [servers]);

  /**
   * Delete a server. The list drops it only after the server confirmed the
   * delete; while something still uses it, the result lists those places.
   */
  const deleteServer = useCallback(async (serverName: string, plan?: DeletePlan): Promise<McpServerDeleteResult> => {
    log.debug(`Deleting server: ${serverName}`);
    const result = await mcpService.deleteServerConfig(serverName, plan);
    if (result.status === 'deleted') {
      setServers((prev) => prev.filter((server) => server.name !== serverName));
    } else if (result.status === 'failed') {
      log.warn('Failed to delete server config:', result.error);
    }
    return result;
  }, []);

  /**
   * Add a new server. It is saved first and shown only once saved, so a
   * refused save (a broken config) never leaves a card behind.
   */
  const addServer = useCallback(async (config: MCPServerConfig): Promise<SaveServerResult> => {
    log.debug('Adding server:', config);
    const created = await mcpService.createServerConfig(config);
    if (!created.success) {
      log.warn(`Could not add server ${config.name}:`, created.error);
      return { ok: false, hostAccessRequired: created.hostAccessRequired, error: created.error };
    }
    const { name } = created.data;
    log.info(`Successfully added server ${name}`);
    setServers((prev) => [...prev, {
      ...config,
      ...namesOf(created.data),
      path: getServerPath(config),
      status: 'connecting' as const,
      tools: [],
      env: config.env || {},
    }]);
    setConnectingServers(prev => new Set(prev).add(name));
    // The status is read separately: the server is added even when it cannot connect yet.
    try {
      const statusData = await mcpService.getServerStatus(name);
      const status = typeof statusData === 'string' ? statusData : statusData.status;
      const errorMessage = typeof statusData === 'object' && statusData.message ? statusData.message : undefined;
      const stderrOutput = typeof statusData === 'object' && statusData.stderrOutput ? statusData.stderrOutput : undefined;
      const stdioOAuth = typeof statusData === 'object' ? statusData.stdioOAuth : undefined;
      setServers((prev) =>
        prev.map((s) =>
          s.name === name
            ? {
                ...s,
                status: status as 'connected' | 'disconnected' | 'error' | 'connecting' | 'starting',
                error: errorMessage,
                stderrOutput,
                stdioOAuth,
              }
            : s
        )
      );
    } catch (statusError) {
      log.warn(`Failed to get status for server ${name} after adding:`, statusError);
    } finally {
      setConnectingServers(prev => {
        const next = new Set(prev);
        next.delete(name);
        return next;
      });
    }
    return { ok: true, savedAs: name };
  }, []);

  /**
   * Update a server configuration
   */
  const updateServer = useCallback(async (config: MCPServerConfig, originalName?: string): Promise<SaveServerResult> => {
    // `originalName` is the name the server is CURRENTLY stored under. On a rename it
    // differs from config.name and is what the backend must be addressed by (PUT /{old}) —
    // otherwise the backend can't find the server and creates a duplicate under the new
    // name. It's also the key for the existing UI row, so the card updates in place, under
    // the new name at once; the answer holds the name it is really saved under.
    const targetName = originalName ?? config.name;
    const isRename = targetName !== config.name;
    const before = servers.find((server) => server.name === targetName);
    log.debug('Updating server:', config);
    try {
      // First, update the UI with the new configuration immediately
      setServers((prev) =>
        prev.map((server) =>
          server.name === targetName
            ? {
                ...config,
                name: targetName,
                shownName: isRename ? config.name : config.shownName,
                path: getServerPath(config),
                status: server.status, // Keep current status until we know more
                error: server.error, // Keep current error until we know more
                stderrOutput: server.stderrOutput
              }
            : server
        )
      );

      // Now update the server config in the backend, addressed by its current name.
      const updateResult = await mcpService.updateServerConfig(targetName, config);
      if (updateResult.error) {
        log.warn('Failed to update server config:', updateResult.error);
        const failed: SaveServerResult = {
          ok: false,
          hostAccessRequired: 'hostAccessRequired' in updateResult && updateResult.hostAccessRequired === true,
          error: updateResult.error,
        };
        if (failed.hostAccessRequired && before) {
          setServers((prev) => prev.map((server) => (server.name === targetName ? before : server)));
          return failed;
        }
        // A failed RENAME leaves the optimistic row carrying the new name while storage
        // still holds the old one — reload to resync the list to backend truth.
        if (isRename) {
          await loadServers();
          return failed;
        }
        // Update the UI to show the error
        setServers((prev) =>
          prev.map((server) =>
            server.name === targetName
              ? { ...server, status: 'error', error: updateResult.error }
              : server
          )
        );
        return failed;
      }
      
      // Config update was successful, regardless of connection status
      const saved = updateResult.data as MCPServerConfig;
      const savedAs = saved.name ?? targetName;
      log.info(`Successfully updated config for server ${savedAs}`);
      if (isRename) {
        setServers((prev) => prev.map((server) => (server.name === targetName ? { ...server, ...namesOf(saved) } : server)));
      }
      
      // Get the updated status separately - this doesn't affect config update success
      try {
        const statusData = await mcpService.getServerStatus(savedAs);
        const status = typeof statusData === 'string' ? statusData : statusData.status;
        const errorMessage = typeof statusData === 'object' && statusData.message ? statusData.message : undefined;
        const stderrOutput = typeof statusData === 'object' && statusData.stderrOutput ? statusData.stderrOutput : undefined;
        const stdioOAuth = typeof statusData === 'object' ? statusData.stdioOAuth : undefined;
  
        // Update the UI with the new status
        setServers((prev) =>
          prev.map((server) =>
            server.name === savedAs
              ? { 
                  ...server, 
                  status: status as 'connected' | 'disconnected' | 'error' | 'connecting' | 'starting', 
                  error: errorMessage,
                  stderrOutput,
                  stdioOAuth,
                }
              : server
          )
        );
      } catch (statusError) {
        // Even if getting status fails, the config update was still successful
        log.warn(`Failed to get status for server ${savedAs} after config update:`, statusError);
      }
      
      return { ok: true, savedAs };
    } catch (error) {
      log.warn('Failed to update server:', error);
      // See the rename note above — resync from backend on a failed rename so the UI
      // never shows a phantom row under the new name.
      if (isRename) {
        await loadServers();
        return { ok: false };
      }
      // Update the UI to show the error
      const errorMessage = error instanceof Error ? error.message : 'Unknown error during update';
      setServers((prev) =>
        prev.map((server) =>
          server.name === targetName
            ? { ...server, status: 'error', error: errorMessage }
            : server
        )
      );
      return { ok: false, error: errorMessage };
    }
  }, [loadServers, servers]);

  /**
   * Assign (or clear) a server's organizing folder (#71). This is a cosmetic,
   * frontend-only field, so it goes through a lightweight partial config update
   * and patches local state in place rather than re-fetching status.
   */
  const setServerFolder = useCallback(async (serverName: string, folder?: string) => {
    const normalized = folder && folder.trim() ? folder.trim() : '';
    log.debug(`Setting folder for server ${serverName} to ${normalized || '(none)'}`);
    try {
      const result = await mcpService.updateServerConfig(serverName, { folder: normalized });
      if ('error' in result && result.error) {
        log.warn('Failed to update server folder:', result.error);
        return false;
      }
      setServers((prev) =>
        prev.map((s) => (s.name === serverName ? { ...s, folder: normalized || undefined } : s))
      );
      return true;
    } catch (error) {
      log.warn('Failed to set server folder:', error);
      return false;
    }
  }, []);

  /**
   * Toggle (or set) a server's favorite flag (#146). Like {@link setServerFolder}
   * this is a cosmetic, frontend-only field persisted through a lightweight
   * partial config update, patching local state in place rather than re-fetching
   * status. Missing/false reads as "not a favorite".
   */
  const setServerFavorite = useCallback(async (serverName: string, favorite: boolean) => {
    log.debug(`Setting favorite for server ${serverName} to ${favorite}`);
    try {
      const result = await mcpService.updateServerConfig(serverName, { favorite });
      if ('error' in result && result.error) {
        log.warn('Failed to update server favorite:', result.error);
        return false;
      }
      setServers((prev) =>
        prev.map((s) => (s.name === serverName ? { ...s, favorite } : s))
      );
      return true;
    } catch (error) {
      log.warn('Failed to set server favorite:', error);
      return false;
    }
  }, []);

  /**
   * Save environment variables for a server
   */
  const saveEnv = useCallback(async (
    serverName: string, 
    env: Record<string, { value: string, metadata: { isSecret: boolean } } | string>
  ): Promise<SaveServerResult> => {
    log.debug(`Saving environment variables for server: ${serverName}`, { variableNames: Object.keys(env) });
    try {
      const server = servers.find((s) => s.name === serverName);
      if (!server) {
        log.warn(`Server not found: ${serverName}`);
        return { ok: false };
      }
      
      const updateResult = await mcpService.updateServerConfig(serverName, { env });
      if(updateResult.error){
        log.warn('Failed to update server config:', updateResult.error);
        return {
          ok: false,
          hostAccessRequired: 'hostAccessRequired' in updateResult && updateResult.hostAccessRequired === true,
          error: updateResult.error,
        };
      }
      
      log.debug(`Updating environment variables in UI for server: ${serverName}`);
      setServers((prev) =>
        prev.map((server) => (server.name === serverName ? { ...server, env } : server))
      );
      
      log.info(`Successfully saved environment variables for server: ${serverName}`);
      return { ok: true, savedAs: serverName };
    } catch (error) {
      log.warn('Failed to save environment variables:', error);
      return { ok: false };
    }
  }, [servers]);

  // Load servers when the hook is first used
  useEffect(() => {
    void Promise.resolve().then(loadServers);
  }, [loadServers]);

  /**
   * Retry getting server status
   */
  const retryServer = useCallback(async (serverName: string) => {
    log.debug(`Retrying server status for: ${serverName}`);
    try {
      const statusData = await mcpService.getServerStatus(serverName);
      const status = typeof statusData === 'string' ? statusData : statusData.status;
      const errorMessage = typeof statusData === 'object' && statusData.message ? statusData.message : undefined;
      const stderrOutput = typeof statusData === 'object' && statusData.stderrOutput ? statusData.stderrOutput : undefined;
      const stdioOAuth = typeof statusData === 'object' ? statusData.stdioOAuth : undefined;
      
      setServers((prev) =>
        prev.map((s) =>
          s.name === serverName
            ? { 
                ...s, 
                status: status as 'connected' | 'disconnected' | 'error' | 'connecting' | 'starting', 
                error: errorMessage,
                stderrOutput,
                stdioOAuth,
              }
            : s
        )
      );
      return true;
    } catch (error) {
      log.warn('Failed to retry server status:', error);
      return false;
    }
  }, []);

  return {
    servers,
    isLoading,
    loadError,
    connectingServers,
    loadServers,
    toggleServer,
    retryServer,
    deleteServer,
    addServer,
    updateServer,
    setServerFolder,
    setServerFavorite,
    saveEnv
  };
}
