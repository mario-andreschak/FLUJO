import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { loadServerConfigs, saveConfig } from '@/backend/services/mcp/config';
import { appCalled } from '@/backend/services/mcp/appNames';
import { withServerConfigTurn } from '@/backend/services/mcp/serverConfigTurn';
import { MCPStreamableConfig } from '@/shared/types/mcp';
import { mcpService } from '@/backend/services/mcp';
import { revokeOAuthGrant } from '@/backend/services/mcp/oauth';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('api/oauth/reset');

/**
 * Reset OAuth tokens for an MCP server
 * This endpoint clears stored OAuth tokens and forces re-authentication
 */
async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const { serverName } = jsonBody.value;

    if (!serverName) {
      return NextResponse.json(
        { error: 'Server name is required' },
        { status: 400 }
      );
    }

    log.info(`Resetting OAuth tokens for server: ${serverName}`);

    // Load server configurations
    const configsResult = await loadServerConfigs();
    if (!Array.isArray(configsResult)) {
      log.error('Failed to load server configs', configsResult);
      return NextResponse.json(
        { error: 'Failed to load server configuration' },
        { status: 500 }
      );
    }

    // Find the server configuration
    const serverConfig = appCalled(configsResult, serverName) as MCPStreamableConfig;
    if (!serverConfig || serverConfig.transport !== 'streamable') {
      log.error('Server configuration not found or not streamable', { serverName });
      return NextResponse.json(
        { error: 'Server configuration not found or not streamable' },
        { status: 404 }
      );
    }
    const targetName = serverConfig.name;

    // Check if the server has OAuth tokens to reset
    if (!serverConfig.oauthTokens && !serverConfig.oauthClientInformation) {
      log.warn(`No OAuth tokens found for server ${targetName}`);
      return NextResponse.json(
        { error: 'No OAuth tokens found for this server' },
        { status: 400 }
      );
    }

    // End the grant at the provider first, so the forgotten refresh token stays unusable.
    const revokedAtProvider = await revokeOAuthGrant(serverConfig);

    const saveResult = await withServerConfigTurn(async (turn) => {
      const configs = await loadServerConfigs();
      if (!Array.isArray(configs)) return configs;
      const latest = appCalled(configs, targetName);
      if (!latest || latest.transport !== 'streamable') return { success: false, error: 'Server configuration not found or not streamable', statusCode: 404 };
      const cleared: MCPStreamableConfig = {
        ...latest,
        oauthTokens: undefined,
        oauthCodeVerifier: undefined,
        oauthState: undefined,
        oauthStateWorkspace: undefined,
        oauthStateCreatedAt: undefined,
        oauthStateDiscovery: undefined,
      };
      return saveConfig(new Map(configs.map(config => [config.name, config.name === latest.name ? cleared : config])), turn);
    });
    if (saveResult.statusCode === 404) {
      return NextResponse.json(refusalOf(saveResult), { status: 404 });
    }
    if (!saveResult.success) {
      log.error('Failed to save updated configuration', saveResult);
      return NextResponse.json(
        { error: 'Failed to save configuration after token reset' },
        { status: 500 }
      );
    }

    // Disconnect the server to force re-authentication on next connection
    try {
      const disconnectResult = await mcpService.disconnectServer(targetName);
      if (!disconnectResult.success) {
        log.warn(`Failed to disconnect server ${serverName} after token reset:`, disconnectResult.error);
        // Don't fail the entire operation if disconnect fails
      } else {
        log.info(`Successfully disconnected server ${serverName} after token reset`);
      }
    } catch (error) {
      log.warn(`Error disconnecting server ${serverName} after token reset:`, error);
      // Don't fail the entire operation if disconnect fails
    }

    log.info(`Successfully reset OAuth tokens for server ${serverName}`);

    return NextResponse.json({
      success: true,
      revokedAtProvider,
      message: `OAuth tokens reset for ${serverName}. The server will require re-authentication on next connection.`
    });

  } catch (error) {
    log.error('Unexpected error in OAuth token reset', error);
    return NextResponse.json(
      { error: 'Unexpected server error' },
      { status: 500 }
    );
  }
}

export const POST = withWorkspaceRoute(POST_handler);
