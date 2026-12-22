import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ListResourcesResult } from '@modelcontextprotocol/sdk/types.js';
import { assertBundledFlujoWorkloadEffectCurrent, BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { McpIsolationError } from '../security/isolatedMcp';
import { TrustedHostMcpError } from '../security/trustedHostMcp';
import type { ToolCallSource } from './appsProtocol';
import { collectCatalogPages, listResourcePages, listResourceTemplatePages } from './catalogPagination';
import { McpRuntimeAuthorityRetirementError } from './connection';
import { assertIsolatedMcpArguments, assertMcpIsolationDispatch, getManagedMcpIsolation } from './isolation';
import { getLocalHostLaunch } from './localHost';
import { mcpProtocolError, mcpErrorStatus } from './protocolErrors';
import { foldersForToolCall, type ToolCallFolders } from './roots';
import { getManagedTrustedHost } from './trustedHost';
import { isProtectedExecutionServer } from '@/backend/execution/extensions';
import { createLogger } from '@/utils/logger';
import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import {
  MCPResource,
  MCPResourceTemplate,
  MCPReadResourceResult,
  MCPServerConfig,
  MCPServiceResponse,
} from '@/shared/types/mcp';

const log = createLogger('backend/services/mcp/resources');

export interface ResourceCallOptions {
  source?: ToolCallSource;
  callerNodeId?: string;
  folders?: ToolCallFolders;
}

export type ScopedResourceCallInput = ResourceCallOptions & { conversationId?: string };

export function resourceSnapshotKey(
  serverName: string,
  uri: string,
  options?: ScopedResourceCallInput,
): string {
  if (!options) return JSON.stringify([serverName, uri]);
  return JSON.stringify([
    serverName,
    uri,
    options.source ?? 'host',
    options.callerNodeId ?? null,
    options.conversationId ?? null,
    options.folders ?? null,
  ]);
}

export async function resolveScopedResourceCall(
  serverName: string,
  getConfig: (name: string) => Promise<MCPServerConfig | null>,
  options?: ScopedResourceCallInput,
): Promise<{ callOptions?: ResourceCallOptions; scoped: boolean }> {
  if (!options) return { scoped: false };
  const resolvedFolders = options.folders ?? (
    options.conversationId
      ? await foldersForToolCall(await getConfig(serverName), options.conversationId)
      : undefined
  );
  const callOptions: ResourceCallOptions = {
    source: options.source,
    callerNodeId: options.callerNodeId,
    folders: resolvedFolders,
  };
  const scoped = Boolean(callOptions.callerNodeId || callOptions.folders?.cwd || callOptions.folders?.roots);
  return { callOptions, scoped };
}

export async function verifyCapabilityDispatch<T>(
  client: Client,
  serverName: string,
  config: MCPServerConfig | null,
  valueToInspect?: unknown,
): Promise<MCPServiceResponse<T> | null> {
  const isolated = Boolean(getManagedMcpIsolation(client.transport)) || config?.isolation !== undefined;
  const trustedHost = Boolean(getManagedTrustedHost(client.transport)) || config?.trustedHost !== undefined;
  const requiresDispatchCheck = !config
    || config.disabled
    || isolated
    || trustedHost
    || Boolean(getLocalHostLaunch(client.transport));
  try {
    if (requiresDispatchCheck) {
      await assertMcpIsolationDispatch(client, serverName, config);
    }
    if (isolated && valueToInspect !== undefined) assertIsolatedMcpArguments(valueToInspect);
    if (trustedHost && valueToInspect !== undefined) {
      try { assertIsolatedMcpArguments(valueToInspect); }
      catch { throw new TrustedHostMcpError('HOST_POLICY_INVALID'); }
    }
    await assertBundledFlujoWorkloadEffectCurrent();
    return null;
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError) throw error;
    if (error instanceof TrustedHostMcpError) {
      return { success: false, error: error.code, errorType: 'mcp-host-consent', statusCode: 403 };
    }
    return {
      success: false,
      error: error instanceof McpIsolationError ? error.code : 'ISOLATION_UNAVAILABLE',
      errorType: 'mcp-isolation',
      statusCode: error instanceof McpIsolationError && error.code !== 'ISOLATION_UNAVAILABLE' ? 403 : 503,
    };
  }
}

function buildResourceRequestMeta(
  options: ResourceCallOptions | undefined,
  isolated: boolean,
  trustedHost: boolean,
): { flujo: Record<string, unknown> } | undefined {
  if (!options) return undefined;
  const flujo: Record<string, unknown> = {
    ...(options.callerNodeId ? { callerNodeId: options.callerNodeId } : {}),
    ...(options.folders?.cwd && !isolated && !trustedHost ? { cwd: options.folders.cwd } : {}),
    ...(options.folders?.roots && !isolated && !trustedHost ? { roots: options.folders.roots } : {}),
  };
  return Object.keys(flujo).length > 0 ? { flujo } : undefined;
}

/**
 * List the static resources a server publishes (resources/list).
 *
 * Mirrors listServerTools: a missing client yields an empty list + an `error` string
 * rather than throwing, so a disconnected server degrades gracefully instead of stripping
 * a node's bound resources. Servers that don't advertise the resources capability answer
 * with a "Method not found" error, which we surface as an empty list (not a hard failure).
 */
export async function listServerResources(
  client: Client | undefined,
  serverName: string,
  cursor?: string,
  options?: ResourceCallOptions,
): Promise<{ resources: MCPResource[]; nextCursor?: string; error?: string }> {
  log.debug('Entering listServerResources method');
  if (!client) {
    log.warn(`Server ${serverName} not connected`);
    return { resources: [], error: 'Server not connected' };
  }

  const isolated = Boolean(getManagedMcpIsolation(client.transport));
  const trustedHost = Boolean(getManagedTrustedHost(client.transport));

  try {
    if (client.transport !== undefined || isProtectedExecutionServer(serverName)) {
      await assertMcpIsolationDispatch(client, serverName);
      await assertBundledFlujoWorkloadEffectCurrent();
    }
    log.info(`Listing resources for server ${serverName}`);
    const requestOptions = trustedHost ? { timeout: 180_000 } : undefined;
    const meta = buildResourceRequestMeta(options, isolated, trustedHost);
    const response: ListResourcesResult = meta
      ? cursor !== undefined
        ? await client.listResources({ cursor, _meta: meta }, requestOptions)
        : await (async (): Promise<ListResourcesResult> => {
            const { firstPage, entries } = await collectCatalogPages(
              next => client.listResources({ ...(next === undefined ? {} : { cursor: next }), _meta: meta }, requestOptions),
              page => page.resources,
            );
            const { nextCursor: _cursor, ...rest } = firstPage;
            return { ...rest, resources: entries };
          })()
      : await listResourcePages(client, cursor, requestOptions);
    const resources = (response.resources || []) as MCPResource[];
    log.verbose('Processed resources:', resources);
    return { resources, ...(response.nextCursor === undefined ? {} : { nextCursor: response.nextCursor }) };
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    if (error instanceof TrustedHostMcpError) return { resources: [], error: error.code };
    if (error instanceof McpIsolationError) return { resources: [], error: error.code };
    // A server that doesn't implement resources answers with method-not-found (-32601).
    // That's not an error condition for FLUJO — the server simply has no resources.
    if (mcpProtocolError(error)?.code === -32601) {
      log.debug(`Server ${serverName} does not support resources/list`);
      return { resources: [] };
    }
    log.warn(`Failed to list resources for server ${serverName}:`, error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return {
      resources: [],
      error: errorMessage.includes('Connection timeout')
        ? errorMessage
        : `Failed to list resources: ${errorMessage}`,
    };
  }
}

/**
 * List the resource templates a server publishes (resources/templates/list).
 * Templates are parameterized URIs (RFC 6570) the caller fills in at read time.
 */
export async function listServerResourceTemplates(
  client: Client | undefined,
  serverName: string,
  cursor?: string,
): Promise<{ resourceTemplates: MCPResourceTemplate[]; nextCursor?: string; error?: string }> {
  log.debug('Entering listServerResourceTemplates method');
  if (!client) {
    log.warn(`Server ${serverName} not connected`);
    return { resourceTemplates: [], error: 'Server not connected' };
  }

  try {
    if (client.transport !== undefined || isProtectedExecutionServer(serverName)) {
      await assertMcpIsolationDispatch(client, serverName);
      await assertBundledFlujoWorkloadEffectCurrent();
    }
    log.info(`Listing resource templates for server ${serverName}`);
    const response = await listResourceTemplatePages(client, cursor, getManagedTrustedHost(client.transport) ? { timeout: 180_000 } : undefined);
    const resourceTemplates = (response.resourceTemplates || []) as MCPResourceTemplate[];
    return { resourceTemplates, ...(response.nextCursor === undefined ? {} : { nextCursor: response.nextCursor }) };
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    if (error instanceof TrustedHostMcpError) return { resourceTemplates: [], error: error.code };
    if (error instanceof McpIsolationError) return { resourceTemplates: [], error: error.code };
    if (mcpProtocolError(error)?.code === -32601) {
      log.debug(`Server ${serverName} does not support resources/templates/list`);
      return { resourceTemplates: [] };
    }
    log.warn(`Failed to list resource templates for server ${serverName}:`, error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return {
      resourceTemplates: [],
      error: errorMessage.includes('Connection timeout')
        ? errorMessage
        : `Failed to list resource templates: ${errorMessage}`,
    };
  }
}

/**
 * Read a resource's contents (resources/read).
 *
 * `uri` may contain global-variable references (e.g. for a template URI bound to a flow
 * variable at design time), so it is resolved through resolveGlobalVars first — matching
 * how callTool resolves variables in its arguments.
 */
export async function readResource(
  client: Client | undefined,
  serverName: string,
  uri: string,
  options?: ResourceCallOptions,
): Promise<MCPServiceResponse<MCPReadResourceResult>> {
  log.debug('Entering readResource method');
  if (!client) {
    log.warn(`Server ${serverName} not found`);
    return { success: false, error: `Server ${serverName} not found`, statusCode: 404 };
  }

  const isolated = Boolean(getManagedMcpIsolation(client.transport));
  const trustedHost = Boolean(getManagedTrustedHost(client.transport));
  const checkIsolation = client.transport !== undefined || isProtectedExecutionServer(serverName);

  try {
    if (checkIsolation) await assertMcpIsolationDispatch(client, serverName);
    if (isolated) assertIsolatedMcpArguments(uri);
    if (trustedHost) {
      try { assertIsolatedMcpArguments(uri); }
      catch { throw new TrustedHostMcpError('HOST_POLICY_INVALID'); }
    }
    const skipInterpolation = isolated || trustedHost || options?.source === 'app';
    const resolvedUri = skipInterpolation ? uri : (await resolveGlobalVars(uri)) as string;
    const meta = buildResourceRequestMeta(options, isolated, trustedHost);
    if (checkIsolation) {
      await assertMcpIsolationDispatch(client, serverName);
      await assertBundledFlujoWorkloadEffectCurrent();
    }
    if (!isolated && !trustedHost) {
      log.info(`Reading resource ${resolvedUri} from server ${serverName}`);
    }
    const response = await client.readResource(meta ? { uri: resolvedUri, _meta: meta } : { uri: resolvedUri });
    return { success: true, data: response as MCPReadResourceResult };
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    if (error instanceof TrustedHostMcpError) {
      return { success: false, error: error.code, errorType: 'mcp-host-consent', statusCode: 403 };
    }
    if (error instanceof McpIsolationError) {
      return {
        success: false,
        error: error.code,
        errorType: 'mcp-isolation',
        statusCode: error.code === 'ISOLATION_UNAVAILABLE' ? 503 : 403,
      };
    }
    if (trustedHost) {
      return { success: false, error: 'TRUSTED_HOST_RESOURCE_FAILED', errorType: 'mcp-host-consent', statusCode: 502 };
    }
    if (isolated) {
      return { success: false, error: 'ISOLATED_RESOURCE_FAILED', errorType: 'mcp-isolation', statusCode: 502 };
    }
    log.warn(`Failed to read resource ${uri} on server ${serverName}:`, error);
    let errorMessage = error instanceof Error ? error.message : 'Unknown error';
    let statusCode = 500;

    const protocolError = mcpProtocolError(error);
    if (protocolError) {
      errorMessage = `Failed to read resource: ${errorMessage} (Code: ${protocolError.code})`;
      if (protocolError.code === -32601) statusCode = 404; // Method not found
      else if (protocolError.code === -32602) statusCode = 400; // Invalid params
    } else {
      errorMessage = `Failed to read resource: ${errorMessage}`;
    }

    return { success: false, error: errorMessage, statusCode: protocolError ? mcpErrorStatus(protocolError.code) : statusCode, ...(protocolError ? { protocolError } : {}) };
  }
}
