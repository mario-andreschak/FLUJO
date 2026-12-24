/**
 * Proxy forwarding for FLUJO-as-an-MCP-server (#17A).
 *
 * This module is the actual "proxy brain": it forwards inbound MCP requests
 * (from an external client connected to `/mcp-proxy/<server>`) to the
 * corresponding downstream MCP server via `mcpService`. It is deliberately
 * transport-agnostic — the inbound HTTP/transport shell lives in the route
 * handler, so this logic stays small, pure-ish, and unit-testable.
 *
 * Two separate sessions are involved and never need correlating:
 *  - inbound: external client <-> FLUJO (handled by the route's MCP transport)
 *  - downstream: FLUJO <-> the real server (a persistent `mcpService` connection,
 *    keyed by server name and shared across all inbound clients).
 */
import { createLogger } from '@/utils/logger';
import { mcpService } from '@/backend/services/mcp';
import { isLocked } from '@/utils/encryption/lockGate';
import { isBuiltInFlujoServer } from '@/backend/services/fleet/fleetCaller';
import type { FleetScope } from '@/shared/types/fleet';
import type { Tool, CallToolResult, Resource, ResourceTemplate, ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { MCP_APPS_EXTENSION_ID } from './appsProtocol';
import type {
  McpGetSkillResult,
  McpListSkillsResult,
  McpReadSkillDirectoryResult,
  McpSkillsExtensionCapability,
} from '@/shared/types/mcp';

const log = createLogger('backend/services/mcp/proxyForward');

/**
 * Message surfaced downstream when FLUJO is locked (issue #77, Stage 2). Kept in
 * sync with the `encryption_locked` sentinel used by the HTTP route gate so an
 * external MCP client can detect the locked state.
 */
const LOCKED_MESSAGE = 'FLUJO encryption is locked (encryption_locked). Unlock FLUJO to continue.';

/**
 * Localhost guard (#17A, single-user/localhost posture). Re-exported from the
 * shared util (#131) so the command-executing `/api/*` routes can reuse the exact
 * same DNS-rebinding defense without importing from `backend/services/mcp`. This
 * module's original callers (`/mcp-flows`, `/mcp-proxy/[server]`, `/api/webhooks/[id]`)
 * keep importing it from here unchanged.
 */
export { isLocalRequest } from '@/utils/http/localRequest';

/**
 * Whether a server is opted in to being re-exposed. Requires the config to
 * exist, be enabled, and have `exposeAsMcpServer === true`. The route returns
 * 404 when this is false so non-exposed servers are indistinguishable from
 * unknown ones.
 *
 * `linkedMachine`: the caller is one of the person's own linked machines, with
 * the fleet scopes its link grants (#1884). With `tools` it may use every
 * enabled server, exposed or not, because the person granted it this machine's
 * tools; FLUJO's own tool server stays out unless the link allows
 * `impersonate`, because it acts with this machine's links and settings.
 */
export async function isServerExposed(serverName: string, access: { linkedMachine?: readonly FleetScope[] } = {}): Promise<boolean> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) {
    log.warn('isServerExposed: failed to load server configs', { error: configs.error });
    return false;
  }
  const cfg = configs.find((c) => c.name === serverName);
  if (!cfg || cfg.disabled) return false;
  const scopes = access.linkedMachine;
  if (!scopes) return cfg.exposeAsMcpServer === true;
  if (scopes.includes('impersonate')) return true;
  if (isBuiltInFlujoServer(cfg)) return false;
  return cfg.exposeAsMcpServer === true || scopes.includes('tools');
}

/**
 * Forward a `tools/list` to the downstream server. Ensures the server is
 * connected first (mirrors ToolHandler.processMCPNodes), then lists. Throws on
 * a genuine failure so the MCP SDK surfaces a proper JSON-RPC error.
 */
export async function proxyListTools(serverName: string, cursor?: string): Promise<{ tools: Tool[]; nextCursor?: string }> {
  if (await isLocked()) {
    throw new Error(LOCKED_MESSAGE);
  }
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    throw new Error(`Failed to connect to MCP server '${serverName}': ${connect.error}`);
  }
  // A transparent MCP relay must preserve app-only definitions. The outer
  // host owns model/app visibility enforcement for its own caller.
  const result = await mcpService.listServerTools(serverName, 'all', cursor);
  if (result.error) {
    throw new Error(`Failed to list tools for '${serverName}': ${result.error}`);
  }
  return { tools: (result.tools ?? []) as Tool[], ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }) };
}

/**
 * Forward a `tools/call` to the downstream server. `mcpService.callTool`'s
 * `data` is already the downstream `CallToolResult`, so a success passes
 * through unchanged; a failure is mapped to an MCP error result.
 */
export async function proxyCallTool(
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
  options?: { signal?: AbortSignal; onProgress?: (progress: { progress: number; total?: number; message?: string }) => void },
): Promise<CallToolResult> {
  if (await isLocked()) {
    return {
      content: [{ type: 'text', text: LOCKED_MESSAGE }],
      isError: true,
    };
  }
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    return {
      content: [{ type: 'text', text: `Error connecting to '${serverName}': ${connect.error}` }],
      isError: true,
    };
  }
  const result = await mcpService.callTool(
    serverName,
    toolName,
    args,
    undefined,
    options?.onProgress,
    undefined,
    options?.signal,
    // The proxy cannot infer whether an inbound tools/call came from the outer
    // host's model or its MCP App iframe. That host has already authorized the
    // call, so its tool visibility is not checked a second time, and this
    // machine's stored variables are never filled in.
    'relay',
  );
  if (result.success) {
    return result.data as CallToolResult;
  }
  if (options?.signal?.aborted) options.signal.throwIfAborted();
  if (result.protocolError) throw new McpError(result.protocolError.code, result.error ?? 'Downstream MCP request failed', result.protocolError.data);
  return {
    content: [{ type: 'text', text: `Error: ${result.error ?? 'Unknown error'}` }],
    isError: true,
  };
}

/**
 * Forward a `resources/list` to the downstream server (Tier 3: for the internal
 * "flujo" server this surfaces the run-scoped resources to external clients).
 * Same lock gate → connect → list → throw-on-error shape as proxyListTools.
 */
export async function proxyListResources(serverName: string, cursor?: string): Promise<{ resources: Resource[]; nextCursor?: string }> {
  if (await isLocked()) {
    throw new Error(LOCKED_MESSAGE);
  }
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    throw new Error(`Failed to connect to MCP server '${serverName}': ${connect.error}`);
  }
  const result = await mcpService.listServerResources(serverName, cursor);
  if (result.error) {
    throw new Error(`Failed to list resources for '${serverName}': ${result.error}`);
  }
  return { resources: (result.resources ?? []) as Resource[], ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }) };
}

/** Forward a `resources/templates/list` to the downstream server. */
export async function proxyListResourceTemplates(serverName: string, cursor?: string): Promise<{ resourceTemplates: ResourceTemplate[]; nextCursor?: string }> {
  if (await isLocked()) {
    throw new Error(LOCKED_MESSAGE);
  }
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    throw new Error(`Failed to connect to MCP server '${serverName}': ${connect.error}`);
  }
  const result = await mcpService.listServerResourceTemplates(serverName, cursor);
  if (result.error) {
    throw new Error(`Failed to list resource templates for '${serverName}': ${result.error}`);
  }
  return { resourceTemplates: (result.resourceTemplates ?? []) as ResourceTemplate[], ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }) };
}

/**
 * Forward a `resources/read` to the downstream server.
 *
 * Error mapping:
 * - Lock / connection failure → generic `Error` (SDK serialises as -32603 InternalError).
 * - Missing or invalid resource URI → `McpError(-32602 InvalidParams)` rather than the
 *   default -32603 InternalError. This matches the pattern already used in `resources.ts`
 *   and is closer to the MCP 2026-07-28 spec intent (which introduces -32002 ResourceNotFound;
 *   update when that code is exported by whichever SDK version is in use).
 */
export async function getProxyCapabilities(serverName: string): Promise<{
  skillsCapability?: McpSkillsExtensionCapability;
  appsCapability?: Record<string, unknown>;
}> {
  if (await isLocked()) return {};
  return mcpService.getServerProxyCapabilities(serverName);
}

export async function getProxySkillsCapability(
  serverName: string,
): Promise<McpSkillsExtensionCapability | undefined> {
  if (await isLocked()) return undefined;
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) return undefined;
  return mcpService.getServerSkillsCapability(serverName);
}

/** Preserve the downstream MCP Apps extension during proxy initialization. */
export async function getProxyAppsCapability(
  serverName: string,
): Promise<Record<string, unknown> | undefined> {
  if (await isLocked()) return undefined;
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) return undefined;
  const capabilities = mcpService.getClient(serverName)?.getServerCapabilities?.() as
    | { extensions?: Record<string, unknown> }
    | undefined;
  const capability = capabilities?.extensions?.[MCP_APPS_EXTENSION_ID];
  return capability && typeof capability === 'object' && !Array.isArray(capability)
    ? { ...(capability as Record<string, unknown>) }
    : undefined;
}

export async function proxyListSkills(
  serverName: string,
  cursor?: string,
): Promise<McpListSkillsResult> {
  if (await isLocked()) throw new Error(LOCKED_MESSAGE);
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    throw new Error(`Failed to connect to MCP server '${serverName}': ${connect.error}`);
  }
  const result = await mcpService.listServerSkills(serverName, cursor);
  if (result.availability !== 'available' || result.error) {
    throw new Error(
      result.error || `MCP Skills are unavailable for downstream server '${serverName}'.`,
    );
  }
  const { resultType, skills, nextCursor, ttlMs, cacheScope } = result;
  return {
    resultType,
    skills,
    ...(nextCursor === undefined ? {} : { nextCursor }),
    ...(ttlMs === undefined ? {} : { ttlMs }),
    ...(cacheScope === undefined ? {} : { cacheScope }),
  };
}

export async function proxyGetSkill(
  serverName: string,
  uri: string,
): Promise<McpGetSkillResult> {
  if (await isLocked()) throw new Error(LOCKED_MESSAGE);
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    throw new Error(`Failed to connect to MCP server '${serverName}': ${connect.error}`);
  }
  const result = await mcpService.getServerSkill(serverName, uri);
  if (!result.success || !result.data) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Skill not found: '${uri}' on server '${serverName}': ${result.error ?? 'unknown error'}`,
    );
  }
  return result.data;
}

export async function proxyReadSkillDirectory(
  serverName: string,
  uri: string,
  cursor?: string,
): Promise<McpReadSkillDirectoryResult> {
  if (await isLocked()) throw new Error(LOCKED_MESSAGE);
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    throw new Error(`Failed to connect to MCP server '${serverName}': ${connect.error}`);
  }
  const result = await mcpService.readServerSkillDirectory(serverName, uri, cursor);
  if (!result.success || !result.data) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Skill directory not found: '${uri}' on server '${serverName}': ${result.error ?? 'unknown error'}`,
    );
  }
  return result.data;
}

export async function proxyReadResource(serverName: string, uri: string): Promise<ReadResourceResult> {
  if (await isLocked()) {
    throw new Error(LOCKED_MESSAGE);
  }
  const connect = await mcpService.connectServer(serverName);
  if (!connect.success) {
    throw new Error(`Failed to connect to MCP server '${serverName}': ${connect.error}`);
  }
  const result = await mcpService.readResource(serverName, uri, 'relay');
  if (!result.success || !result.data) {
    // Use InvalidParams (-32602) rather than InternalError (-32603) for missing/invalid
    // resource URIs — this gives clients a recoverable, params-level signal.
    throw new McpError(
      ErrorCode.InvalidParams,
      `Resource not found: '${uri}' on server '${serverName}': ${result.error ?? 'unknown error'}`,
    );
  }
  return result.data as ReadResourceResult;
}
