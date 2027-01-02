'use client';

import type { Resource, ResourceTemplate, Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  MCPServerConfig,
  type McpGetSkillResult,
  type McpLoadedSkill,
  type McpSkillApproval,
  type McpServerSkillsResult,
} from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import type { DeletedSummary } from '@/shared/types/trash';
import type { AppForPeopleAnswer } from '@/shared/types/mcp/appUse';
import type { AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import type { WhereUsed } from '@/utils/shared/whereUsed';
import { namedInWords } from '@/frontend/utils/shippedApps';
import { knownApps } from './knownApps';
import { isNoAnswer } from '@/frontend/chat/store/asking';

export type McpServerDeleteResult =
  | { status: 'deleted'; deleted?: DeletedSummary }
  | { status: 'failed'; error: string };

/** Nothing was saved. Without `isRefused` FLUJO did not answer, and the same may work a moment later. */
export interface SaveRefusal {
  success: false;
  error: string;
  isRefused: boolean;
  /** The app is not there any more. */
  isGone: boolean;
  hostAccessRequired: boolean;
}
/** An app is not updated or installed. */
export type InstallationRefusal = Pick<SaveRefusal, 'error' | 'hostAccessRequired'>;

const installationOf = (serverName: string) => `/api/mcp/servers/${encodeURIComponent(serverName)}/installation`;

async function askInstallation(address: string, method: 'POST' | 'DELETE', body?: object): Promise<{ name: string } | InstallationRefusal> {
  try {
    const response = await fetch(address, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const answer = await response.json() as { name?: string; code?: string };
    return response.ok ? { name: answer.name ?? '' } : { error: new RequestError(answer, response.status).message, hostAccessRequired: answer.code === 'HOST_ACCESS_REQUIRED' };
  } catch {
    return { error: '', hostAccessRequired: false };
  }
}

const NOT_SAVED: SaveRefusal = { success: false, error: '', isRefused: false, isGone: false, hostAccessRequired: false };

import {
  callStreamingTool,
  type StreamingToolCallOptions,
  type StreamingToolResult,
} from './streamingToolCall';
import { reasonOf, RequestError } from '@/frontend/utils/request';

// Create a logger instance for this file
const log = createLogger('frontend/services/mcp/index');

/**
 * Simplified MCP Service
 * 
 * This service provides a clean interface to interact with MCP servers
 * through the backend API.
 */
class MCPService {
  // private clients: Map<string, Client> = new Map(); // Store connected clients for direct access
  
  // Cache for tools to improve performance and reduce API calls
  private toolsCache: Map<string, { tools: Tool[], timestamp: number }> = new Map();
  // #15: parallel caches for resources/prompts listings (same TTL/eviction as tools).
  private resourcesCache: Map<string, { data: ServerResourcesResult, timestamp: number }> = new Map();
  private promptsCache: Map<string, { prompts: unknown[], timestamp: number }> = new Map();
  private skillsCache: Map<string, { data: McpServerSkillsResult, timestamp: number }> = new Map();
  private CACHE_TTL = 60000; // 1 minute cache TTL

  /**
   * Load server configurations from the backend
   */
  async loadServerConfigs(): Promise<MCPServerConfig[] | { error: string; failure: unknown }> {
    try {
      const response = await fetch('/api/mcp/servers');
      const data = await response.json();

      if (!response.ok || (data && data.error)) {
        const failure = new RequestError(data, response.status);
        log.warn('Failed to load server configs:', failure.words);
        return { error: failure.message, failure };
      }

      // GET /api/mcp/servers returns the configs array directly.
      const apps: MCPServerConfig[] = data.map(namedInWords);
      knownApps.setState({ apps });
      return apps;
    } catch (error) {
      log.warn('Failed to load server configs:', error);
      return { error: reasonOf(error), failure: error };
    }
  }

  // The connectServer method has been removed as part of the design to prevent
  // frontend from explicitly starting MCP servers. Servers are now automatically
  // connected when their configuration is updated with disabled=false.

  /**
   * List tools available from an MCP server with caching
   */
  /** The events a server can report. `error` says that it could not be asked. */
  async listServerEvents(serverName: string): Promise<{ supported: boolean; channel: boolean; events: McpEventEntry[]; error?: string }> {
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/events`);
      const data = await response.json() as { supported?: boolean; channel?: boolean; events?: McpEventEntry[]; error?: unknown };
      return { supported: data.supported === true, channel: data.channel === true, events: data.events ?? [], ...(data.error ? { error: new RequestError(data, response.status).message } : {}) };
    } catch (error) {
      log.warn(`Failed to list events for ${serverName}`, error);
      return { supported: false, channel: false, events: [], error: reasonOf(error) };
    }
  }

  async listServerTools(serverName: string): Promise<{ tools: Tool[]; error?: string }> {
    try {
      // Check cache first
      const cachedData = this.toolsCache.get(serverName);
      const now = Date.now();
      
      if (cachedData && (now - cachedData.timestamp < this.CACHE_TTL)) {
        log.debug(`Using cached tools for server ${serverName}`);
        return { tools: cachedData.tools };
      }
      
      // Cache miss or expired, fetch from server
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/tools`);
      const data: unknown = await response.json();
      const responseBody = data && typeof data === 'object'
        ? data as Record<string, unknown>
        : {};
      
      if (responseBody.error) {
        log.warn(`Error listing tools for server ${serverName}:`, responseBody.error);
        return { tools: [], error: new RequestError(data, response.status).message };
      }
      
      // Ensure tools is always an array
      const tools = Array.isArray(responseBody.tools)
        ? responseBody.tools.filter((tool): tool is Tool => (
            !!tool &&
            typeof tool === 'object' &&
            typeof (tool as Record<string, unknown>).name === 'string' &&
            !!(tool as Record<string, unknown>).inputSchema &&
            typeof (tool as Record<string, unknown>).inputSchema === 'object'
          ))
        : [];
      
      // Update cache
      this.toolsCache.set(serverName, { tools, timestamp: now });
      
      return { tools };
    } catch (error) {
      log.warn(`Failed to list tools for server ${serverName}:`, error);
      return { 
        tools: [], 
        error: reasonOf(error)
      };
    }
  }
  
  /**
   * Clear the tools cache for a specific server or all servers
   */
  clearToolsCache(serverName?: string) {
    if (serverName) {
      this.toolsCache.delete(serverName);
      log.debug(`Cleared tools cache for server ${serverName}`);
    } else {
      this.toolsCache.clear();
      log.debug('Cleared all tools cache');
    }
  }

  /**
   * List resources and resource templates published by an MCP server (#15), with caching.
   * Returns `{ resources, resourceTemplates, error? }`. With a chat, the answer is what that
   * chat is offered now, so it is asked for each time.
   */
  async listServerResources(serverName: string, conversationId?: string | null): Promise<ServerResourcesResult> {
    try {
      const cached = conversationId ? undefined : this.resourcesCache.get(serverName);
      const now = Date.now();
      if (cached && now - cached.timestamp < this.CACHE_TTL) {
        log.debug(`Using cached resources for server ${serverName}`);
        return cached.data;
      }

      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/resources${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''}`);
      const data: unknown = await response.json();
      const responseBody = data && typeof data === 'object'
        ? data as Record<string, unknown>
        : {};

      const result = {
        resources: Array.isArray(responseBody.resources)
          ? responseBody.resources.filter((resource): resource is Resource => (
              !!resource &&
              typeof resource === 'object' &&
              typeof (resource as Record<string, unknown>).uri === 'string'
            ))
          : [],
        resourceTemplates: Array.isArray(responseBody.resourceTemplates)
          ? responseBody.resourceTemplates.filter((template): template is ResourceTemplate => (
              !!template &&
              typeof template === 'object' &&
              typeof (template as Record<string, unknown>).uriTemplate === 'string'
            ))
          : [],
        error: responseBody.error === undefined ? undefined : new RequestError(data, response.status).message,
      };

      if (!result.error && !conversationId) {
        this.resourcesCache.set(serverName, { data: result, timestamp: now });
      }
      return result;
    } catch (error) {
      log.warn(`Failed to list resources for server ${serverName}:`, error);
      return {
        resources: [],
        resourceTemplates: [],
        error: reasonOf(error),
      };
    }
  }

  /**
   * Read a single resource's contents from an MCP server (#15).
   */
  async readResource(serverName: string, uri: string) {
    try {
      const response = await fetch(
        `/api/mcp/servers/${encodeURIComponent(serverName)}/resources/read?uri=${encodeURIComponent(uri)}`
      );
      return await response.json();
    } catch (error) {
      log.warn(`Failed to read resource ${uri} on server ${serverName}:`, error);
      return { success: false, error: reasonOf(error) };
    }
  }

  async listServerSkills(serverName: string, cursor?: string, signal?: AbortSignal): Promise<McpServerSkillsResult> {
    const now = Date.now();
    const cached = cursor === undefined ? this.skillsCache.get(serverName) : undefined;
    if (cached && now - cached.timestamp < this.CACHE_TTL) return cached.data;

    try {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const response = await fetch(
        `/api/mcp/servers/${encodeURIComponent(serverName)}/skills${query}`,
        { signal },
      );
      const data = await response.json() as McpServerSkillsResult;
      if (!response.ok) {
        return {
          resultType: 'complete',
          skills: [],
          serverName,
          availability: 'available',
          error: new RequestError(data, response.status).message,
        };
      }
      if (cursor === undefined && !data.error) {
        this.skillsCache.set(serverName, { data, timestamp: now });
      }
      return data;
    } catch (error) {
      return {
        resultType: 'complete',
        skills: [],
        serverName,
        availability: 'available',
        error: reasonOf(error),
      };
    }
  }

  async getServerSkill(
    serverName: string,
    uri: string,
  ): Promise<{ success: boolean; data?: McpGetSkillResult; error?: string }> {
    const response = await fetch(
      `/api/mcp/servers/${encodeURIComponent(serverName)}/skills/get`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uri }),
      },
    );
    return response.json();
  }

  async approveServerSkill(
    serverName: string,
    conversationId: string,
    uri: string,
  ): Promise<{ success: boolean; data?: McpSkillApproval; error?: string }> {
    const response = await fetch(
      `/api/mcp/servers/${encodeURIComponent(serverName)}/skills/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, uri }),
      },
    );
    return response.json();
  }

  async loadServerSkill(
    serverName: string,
    conversationId: string,
    uri: string,
  ): Promise<{ success: boolean; data?: McpLoadedSkill; error?: string }> {
    const response = await fetch(
      `/api/mcp/servers/${encodeURIComponent(serverName)}/skills/load`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, uri }),
      },
    );
    return response.json();
  }

  clearSkillsCache(serverName?: string): void {
    if (serverName) this.skillsCache.delete(serverName);
    else this.skillsCache.clear();
  }

  /**
   * List prompt templates published by an MCP server (#15), with caching.
   */
  async listServerPrompts(serverName: string) {
    try {
      const cached = this.promptsCache.get(serverName);
      const now = Date.now();
      if (cached && now - cached.timestamp < this.CACHE_TTL) {
        log.debug(`Using cached prompts for server ${serverName}`);
        return { prompts: cached.prompts };
      }

      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/prompts`);
      const data = await response.json();

      if (data.error) {
        log.warn(`Error listing prompts for server ${serverName}:`, data.error);
        return { prompts: [], error: new RequestError(data, response.status).message };
      }

      const prompts = Array.isArray(data.prompts) ? data.prompts : [];
      this.promptsCache.set(serverName, { prompts, timestamp: now });
      return { prompts };
    } catch (error) {
      log.warn(`Failed to list prompts for server ${serverName}:`, error);
      return {
        prompts: [],
        error: reasonOf(error),
      };
    }
  }

  /**
   * Fetch a prompt template expanded with arguments from an MCP server (#15).
   */
  async getPrompt(serverName: string, promptName: string, args?: Record<string, string>) {
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/prompts/get`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: promptName, arguments: args }),
      });
      return await response.json();
    } catch (error) {
      log.warn(`Failed to get prompt ${promptName} on server ${serverName}:`, error);
      return { success: false, error: `Failed to get prompt` };
    }
  }

  /**
   * Clear the resources/prompts caches for a specific server or all servers.
   */
  clearCapabilitiesCache(serverName?: string) {
    if (serverName) {
      this.resourcesCache.delete(serverName);
      this.promptsCache.delete(serverName);
      this.skillsCache.delete(serverName);
    } else {
      this.resourcesCache.clear();
      this.promptsCache.clear();
      this.skillsCache.clear();
    }
  }

  /**
   * Call a tool on an MCP server
   */
  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    timeout?: number,
    signal?: AbortSignal,
    onProgress?: StreamingToolCallOptions['onProgress'],
  ): Promise<StreamingToolResult> {
    try {
      return await this.callToolStream(serverName, toolName, args, {
        timeout,
        signal,
        source: 'host',
        onProgress,
      });
    } catch (error) {
      log.warn(`Failed to call tool ${toolName} on server ${serverName}:`, error);
      const cancelled = Boolean(signal?.aborted)
        || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError');
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof TypeError ? { statusCode: 503 } : {}),
        errorType: cancelled ? 'cancelled' : undefined,
      };
    }
  }

  /**
   * Stream progress and the JSON result over a backpressure-aware response.
   * Result parsing happens in a worker, outside React's main thread.
   */
  async callToolStream(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    options: StreamingToolCallOptions = {},
  ): Promise<StreamingToolResult> {
    return callStreamingTool(serverName, toolName, args, options);
  }

  /**
   * Read from an MCP App View. The app source marker selects the backend's
   * live enableMcpApps authorization gate; ordinary host resource browsing is
   * intentionally kept on readResource().
   */
  async readResourceFromApp(serverName: string, uri: string, signal?: AbortSignal) {
    try {
      const response = await fetch(
        `/api/mcp/servers/${encodeURIComponent(serverName)}/resources/read?uri=${encodeURIComponent(uri)}&source=app`,
        { signal },
      );
      const data = await response.json();
      return { ...data, httpStatus: response.status };
    } catch (error) {
      log.warn(`MCP App failed to read resource ${uri} on server ${serverName}:`, error);
      return { success: false, error: 'Failed to read MCP App resource' };
    }
  }

  /**
   * Call a tool from an MCP App hosted for `serverName`.
   *
   * The backend treats the URL's server segment as authoritative and verifies
   * the tool definition grants `_meta.ui.visibility: "app"` (omission defaults
   * to allowed) before dispatching on that same server connection.
   */
  async callToolFromApp(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    timeout?: number,
    signal?: AbortSignal,
    ownerScope?: string,
    onProgress?: StreamingToolCallOptions['onProgress'],
  ): Promise<StreamingToolResult> {
    try {
      return await this.callToolStream(serverName, toolName, args, {
        timeout,
        signal,
        source: 'app',
        ownerScope,
        onProgress,
      });
    } catch (error) {
      log.warn(`Failed to call MCP App tool ${toolName} on server ${serverName}:`, error);
      const cancelled = Boolean(signal?.aborted)
        || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError');
      return {
        success: false,
        error: cancelled ? 'MCP App tool call cancelled' : 'Failed to call MCP App tool',
        errorType: cancelled ? 'cancelled' : undefined,
      };
    }
  }

  /**
   * Update an MCP server configuration
   * 
   * This function updates the server configuration in the backend.
   * The update is considered successful if the config is saved correctly,
   * regardless of whether the server can connect with the new configuration.
   */
  async updateServerConfig(serverName: string, updates: Partial<MCPServerConfig>): Promise<{ success: true; data: MCPServerConfig } | SaveRefusal> {
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(updates),
      });

      // PUT /api/mcp/{name} returns the updated config on success, or { error } on failure.
      const data = await response.json();

      if (response.ok) {
        log.info(`Successfully updated server config for ${serverName}`);
        this.clearToolsCache(serverName);
        this.clearCapabilitiesCache(serverName);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('flujo:mcp-server-config-changed', {
            detail: { serverName, config: { ...data, ...updates, name: data.name } },
          }));
        }
        return { success: true, data };
      }

      // An error of FLUJO itself can still mean the switch was saved and only connecting failed.
      if (updates.disabled !== undefined && response.status === 500) {
        const configs: unknown = await this.loadServerConfigs();
        const saved = Array.isArray(configs) ? (configs as MCPServerConfig[]).find(({ name }) => name === serverName) : undefined;
        if (saved && Boolean(saved.disabled) === updates.disabled) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('flujo:mcp-server-config-changed', { detail: { serverName, config: saved } }));
          }
          return { success: true, data: saved };
        }
      }

      log.warn(`Failed to update server config for ${serverName}:`, data.error);
      return {
        success: false,
        error: new RequestError(data, response.status).message,
        isRefused: isNoAnswer({ status: response.status }),
        isGone: response.status === 404,
        hostAccessRequired: data.code === 'HOST_ACCESS_REQUIRED',
      };
    } catch (error) {
      log.warn(`Failed to update server config for ${serverName}:`, error);
      return NOT_SAVED;
    }
  }

  /**
   * Save a NEW server. Never touches an existing one, where saving through
   * `updateServerConfig` would merge into the server that has the name. The
   * answer holds the name it is saved under, which differs when that was in use.
   */
  async createServerConfig(config: MCPServerConfig): Promise<
    { success: true; data: MCPServerConfig } | { success: false; hostAccessRequired?: boolean; error?: string }
  > {
    try {
      const response = await fetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        log.warn(`Failed to create server config for ${config.name}:`, data.error);
        return { success: false, hostAccessRequired: data.code === 'HOST_ACCESS_REQUIRED', error: new RequestError(data, response.status).message };
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('flujo:mcp-server-config-changed', {
          detail: { serverName: data.name, config: { ...data, ...config, name: data.name } },
        }));
      }
      return { success: true, data };
    } catch (error) {
      log.warn(`Failed to create server config for ${config.name}:`, error);
      return { success: false };
    }
  }

  /**
   * Test a connection to an MCP server through the backend.
   *
   * This runs the real MCP handshake in the Next.js server process rather than the
   * browser, so it can reach servers behind custom CAs (system CA trust) and send the
   * configured custom headers (Authorization, X-SAP-*), which a browser fetch cannot.
   */
  async testConnection(config: MCPServerConfig, storedName?: string): Promise<{
    success: boolean;
    error?: string;
    requiresAuthentication?: boolean;
    oauthCapable?: boolean;
    data?: { toolCount?: number };
  }> {
    try {
      const response = await fetch('/api/mcp/test-connection', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        // storedName rides alongside the config so the backend can hydrate masked secret
        // headers from the saved config, even after a rename (#137).
        body: JSON.stringify({ ...config, storedName }),
      });

      return await response.json();
    } catch (error) {
      log.warn(`Failed to test connection for ${config.name}:`, error);
      return {
        success: false,
        error: reasonOf(error),
      };
    }
  }

  /**
   * Get the current server status
   */
  async getServerStatus(serverName: string) {
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/status`, {
        headers: {
          'Accept': 'application/json',
        },
      });
      
      const data = await response.json();
      
      if (data.error) {
        log.warn(`Error getting status for server ${serverName}:`, data.error);
        return { status: 'error', message: data.error };
      }
      
      return data;
    } catch (error) {
      log.warn(`Failed to get status for server ${serverName}:`, error);
      return { 
        status: 'error', 
        message: reasonOf(error)
      };
    }
  }

  /**
   * Move an MCP server configuration to the trash. `deleted` says what that did.
   */
  async deleteServerConfig(serverName: string): Promise<McpServerDeleteResult> {
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}`, {
        method: 'DELETE',
      });
      const body = await response.json().catch(() => ({})) as { deleted?: DeletedSummary };
      if (response.ok) return { status: 'deleted', deleted: body.deleted };
      return { status: 'failed', error: new RequestError(body, response.status).message };
    } catch (error) {
      log.warn(`Failed to delete server config for ${serverName}:`, error);
      return { status: 'failed', error: reasonOf(error) };
    }
  }

  /**
   * Retry connecting to a server by refreshing its status
   * This could potentially make the backend connect to a server if it's not already connected
   */
  async retryServer(serverName: string) {
    log.debug(`Retrying server status for: ${serverName}`);
    return this.getServerStatus(serverName);
  }

  /** An admin opens an app that reaches the whole computer for everybody here, takes that back, or puts a question away. */
  async answerForPeople(serverName: string, answer: AppForPeopleAnswer): Promise<boolean> {
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/people`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer }),
      });
      return response.ok;
    } catch (error) {
      log.warn(`Could not change who may use ${serverName}:`, error);
      return false;
    }
  }

  /** Close the connection of an app and start it anew. */
  async restartServer(serverName: string): Promise<{ success: true } | { success?: undefined; error: string }> {
    this.clearToolsCache(serverName);
    this.clearCapabilitiesCache(serverName);
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverName)}/restart`, { method: 'POST' });
      const answer = await response.json() as { success?: boolean; error?: string };
      return answer.success ? { success: true } : { error: new RequestError(answer, response.status).message };
    } catch (error) {
      log.warn(`Failed to restart server ${serverName}:`, error);
      return { error: reasonOf(error) };
    }
  }

  /** Adds the app a link to GitHub leads to. FLUJO downloads, installs and starts it by itself. Gives its name. */
  installFromRepository(repositoryUrl: string): Promise<{ name: string } | InstallationRefusal> {
    return askInstallation('/api/mcp/installations', 'POST', { repositoryUrl });
  }

  /** Lets FLUJO update an app, or install and build it again. With `doesNotWait` calls that still run are interrupted. */
  async startInstallation(serverName: string, kind: AppInstallation['kind'], doesNotWait?: boolean): Promise<InstallationRefusal | undefined> {
    const answer = await askInstallation(installationOf(serverName), 'POST', { kind, doesNotWait });
    return 'error' in answer ? answer : undefined;
  }

  /** Stops it, or puts away what it says after it ended. */
  async endInstallation(serverName: string): Promise<InstallationRefusal | undefined> {
    const answer = await askInstallation(installationOf(serverName), 'DELETE');
    return 'error' in answer ? answer : undefined;
  }

  /** What the programs wrote after the first `from` bytes. */
  async readInstallationLog(serverName: string, from: number): Promise<{ text: string; next: number } | undefined> {
    try {
      const response = await fetch(`${installationOf(serverName)}?from=${from}`);
      return response.ok ? await response.json() as { text: string; next: number } : undefined;
    } catch {
      return undefined;
    }
  }

  /** How every app is doing, by name. */
  async loadStatuses(): Promise<AppStatuses | undefined> {
    try {
      const response = await fetch('/api/mcp/status');
      return response.ok ? await response.json() as AppStatuses : undefined;
    } catch {
      return undefined;
    }
  }

  /** Which agents and automations use each app, by its name. */
  async loadUsage(): Promise<WhereUsed | undefined> {
    try {
      const response = await fetch('/api/mcp/usage');
      return response.ok ? await response.json() as WhereUsed : undefined;
    } catch {
      return undefined;
    }
  }

  /** The app a pasted address, GitHub link, command or config stands for. Nothing is started or saved. */
  async resolveSource(source: string): Promise<ResolvedSource> {
    try {
      const response = await fetch('/api/mcp/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      });
      return await response.json() as ResolvedSource;
    } catch (error) {
      return { error: reasonOf(error) };
    }
  }

  // Server events functionality has been removed
}

export interface ResolvedSource {
  /** Missing for a repository that must be downloaded first. */
  config?: Partial<MCPServerConfig>;
  missingInputs?: string[];
  error?: string;
}

interface ServerResourcesResult {
  resources: Resource[];
  resourceTemplates: ResourceTemplate[];
  error?: string;
}

export interface McpEventEntry {
  name: string;
  description?: string;
  delivery?: string[];
  inputSchema?: Record<string, unknown>;
}

export const mcpService = new MCPService();
