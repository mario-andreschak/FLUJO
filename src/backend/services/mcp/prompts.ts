import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { assertBundledFlujoWorkloadEffectCurrent, BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { McpIsolationError } from '../security/isolatedMcp';
import { TrustedHostMcpError } from '../security/trustedHostMcp';
import type { ToolCallSource } from './appsProtocol';
import { listPromptPages } from './catalogPagination';
import { assertIsolatedMcpArguments, assertMcpIsolationDispatch, getManagedMcpIsolation } from './isolation';
import { mcpProtocolError, mcpErrorStatus } from './protocolErrors';
import { getManagedTrustedHost } from './trustedHost';
import { isProtectedExecutionServer } from '@/backend/execution/extensions';
import { createLogger } from '@/utils/logger';
import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import {
  MCPPrompt,
  MCPGetPromptResult,
  MCPServiceResponse,
} from '@/shared/types/mcp';

const log = createLogger('backend/services/mcp/prompts');

export interface PromptCallOptions {
  source?: ToolCallSource;
}

/**
 * List the prompt templates a server publishes (prompts/list).
 *
 * Mirrors listServerResources: a missing client yields an empty list + `error`; a server
 * that doesn't implement prompts answers method-not-found, which we surface as an empty
 * list rather than a hard failure.
 */
export async function listServerPrompts(
  client: Client | undefined,
  serverName: string
): Promise<{ prompts: MCPPrompt[]; error?: string }> {
  log.debug('Entering listServerPrompts method');
  if (!client) {
    log.warn(`Server ${serverName} not connected`);
    return { prompts: [], error: 'Server not connected' };
  }

  try {
    if (client.transport !== undefined || isProtectedExecutionServer(serverName)) {
      await assertMcpIsolationDispatch(client, serverName);
      await assertBundledFlujoWorkloadEffectCurrent();
    }
    log.info(`Listing prompts for server ${serverName}`);
    const response = await listPromptPages(client);
    const prompts = (response.prompts || []) as MCPPrompt[];
    return { prompts };
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    if (error instanceof TrustedHostMcpError) return { prompts: [], error: error.code };
    if (error instanceof McpIsolationError) return { prompts: [], error: error.code };
    if (mcpProtocolError(error)?.code === -32601) {
      log.debug(`Server ${serverName} does not support prompts/list`);
      return { prompts: [] };
    }
    log.warn(`Failed to list prompts for server ${serverName}:`, error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return {
      prompts: [],
      error: errorMessage.includes('Connection timeout')
        ? errorMessage
        : `Failed to list prompts: ${errorMessage}`,
    };
  }
}

/**
 * Fetch a prompt template, expanded with the given arguments (prompts/get).
 *
 * Argument values may contain global-variable references (a prompt bound to flow variables
 * at design time), so they are resolved through resolveGlobalVars first — matching callTool.
 */
export async function getPrompt(
  client: Client | undefined,
  serverName: string,
  promptName: string,
  args?: Record<string, string>,
  options?: PromptCallOptions,
): Promise<MCPServiceResponse<MCPGetPromptResult>> {
  log.debug('Entering getPrompt method');
  if (!client) {
    log.warn(`Server ${serverName} not found`);
    return { success: false, error: `Server ${serverName} not found`, statusCode: 404 };
  }

  const isolated = Boolean(getManagedMcpIsolation(client.transport));
  const trustedHost = Boolean(getManagedTrustedHost(client.transport));
  const checkIsolation = client.transport !== undefined || isProtectedExecutionServer(serverName);

  try {
    if (checkIsolation) await assertMcpIsolationDispatch(client, serverName);
    if (isolated) assertIsolatedMcpArguments(args);
    if (trustedHost) {
      try { assertIsolatedMcpArguments(args); }
      catch { throw new TrustedHostMcpError('HOST_POLICY_INVALID'); }
    }
    let resolvedArgs: Record<string, string> | undefined;
    if (args && Object.keys(args).length > 0) {
      const skipInterpolation = isolated || trustedHost || options?.source === 'app';
      const resolved = skipInterpolation ? args : await resolveGlobalVars(args);
      resolvedArgs =
        typeof resolved === 'object' && resolved !== null
          ? (resolved as Record<string, string>)
          : undefined;
    }

    if (checkIsolation) {
      await assertMcpIsolationDispatch(client, serverName);
      await assertBundledFlujoWorkloadEffectCurrent();
    }
    if (!isolated && !trustedHost) {
      log.info(`Getting prompt ${promptName} from server ${serverName}`);
    }
    const response = await client.getPrompt({
      name: promptName,
      arguments: resolvedArgs,
    });
    return { success: true, data: response as MCPGetPromptResult };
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
      return { success: false, error: 'TRUSTED_HOST_PROMPT_FAILED', errorType: 'mcp-host-consent', statusCode: 502 };
    }
    if (isolated) {
      return { success: false, error: 'ISOLATED_PROMPT_FAILED', errorType: 'mcp-isolation', statusCode: 502 };
    }
    log.warn(`Failed to get prompt ${promptName} on server ${serverName}:`, error);
    let errorMessage = error instanceof Error ? error.message : 'Unknown error';
    let statusCode = 500;

    const protocolError = mcpProtocolError(error);
    if (protocolError) {
      errorMessage = `Failed to get prompt: ${errorMessage} (Code: ${protocolError.code})`;
      if (protocolError.code === -32601) statusCode = 404; // Method not found
      else if (protocolError.code === -32602) statusCode = 400; // Invalid params
    } else {
      errorMessage = `Failed to get prompt: ${errorMessage}`;
    }

    return { success: false, error: errorMessage, statusCode: protocolError ? mcpErrorStatus(protocolError.code) : statusCode, ...(protocolError ? { protocolError } : {}) };
  }
}
