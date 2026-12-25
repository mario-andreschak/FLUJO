import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { loadServerConfigs, saveConfig } from '@/backend/services/mcp/config';
import { withServerConfigTurn, type ServerConfigTurn } from '@/backend/services/mcp/serverConfigTurn';
import { MCPStreamableConfig } from '@/shared/types/mcp';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { createOAuthClientProvider, matchesOAuthState, oauthStateWorkspace } from '@/backend/services/mcp/oauth';
import { leaveOutUnreadableSignIn } from '@/backend/services/mcp/oauthCredentialStorage';
import { getCurrentWorkspace } from '@/utils/workspace';
import { requestOrigin } from '@/utils/http/requestOrigin';

const log = createLogger('api/oauth/callback');

interface CallbackParams {
  code: string | null;
  state: string | null;
  error: string | null;
  errorDescription: string | null;
  issuer: string | null;
}

interface CallbackBinding {
  serverName: string;
  workspace: string;
  config: MCPStreamableConfig;
  discovery: NonNullable<MCPStreamableConfig['oauthStateDiscovery']>;
}

function redirectToMcp(
  request: NextRequest,
  workspace: string | undefined,
  params: Record<string, string>,
): NextResponse {
  const url = new URL('/mcp', requestOrigin(request));
  if (workspace) url.searchParams.set('workspace', workspace);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return NextResponse.redirect(url);
}

/**
 * Handle an OAuth callback from an MCP server's authorization server.
 *
 * Exchanges the authorization code for tokens via the MCP SDK's `auth()` orchestrator
 * (through the same MCPOAuthClientProvider used to initiate the flow), instead of calling
 * the lower-level token-exchange functions directly - so this stays correct as the SDK's
 * auth implementation evolves, and reuses whatever discovery/client-registration state
 * /api/oauth/initiate already persisted for this server.
 */
async function handleCallback(
  request: NextRequest,
  params: CallbackParams,
  binding: CallbackBinding,
): Promise<NextResponse> {
  const { code, state, error, errorDescription } = params;

  log.info('OAuth callback received', { hasCode: !!code, hasState: !!state, hasError: !!error });

  if (error) {
    log.error('OAuth authorization error', { error, errorDescription });
    return redirectToMcp(request, binding.workspace, {
      oauth_error: error,
      error_description: errorDescription || '',
    });
  }

  if (!code || !state) {
    log.error('Missing required OAuth parameters', { code: !!code, state: !!state });
    return redirectToMcp(request, binding.workspace, {
      oauth_error: 'invalid_request',
      error_description: 'Missing authorization code or state',
    });
  }

  const { serverName, workspace, config: serverConfig } = binding;

  log.info(`Processing OAuth callback for server: ${serverName}`);

  const redirectUrl = new URL('/api/oauth/callback', requestOrigin(request));
  redirectUrl.searchParams.set('workspace', workspace);
  const redirectUri = redirectUrl.toString();

  try {
    await leaveOutUnreadableSignIn(serverConfig);
    const provider = createOAuthClientProvider(serverConfig, redirectUri, binding.discovery);
    const result = await auth(provider, { serverUrl: serverConfig.serverUrl, authorizationCode: code, fetchFn: provider.oauthFetch });
    if (result !== 'AUTHORIZED') {
      throw new Error(`Unexpected authorization result: ${result}`);
    }

    // The code verifier is single-use and no longer needed once the exchange succeeds.
    await provider.invalidateCredentials?.('verifier');

    log.info(`OAuth authentication completed successfully for ${serverName}`);
    return redirectToMcp(request, workspace, { oauth_success: serverName });
  } catch (exchangeError) {
    log.error('Failed to exchange authorization code', {
      serverName,
      error: exchangeError instanceof Error ? exchangeError.message : exchangeError
    });

    return redirectToMcp(request, workspace, {
      oauth_error: 'token_exchange_failed',
      error_description: exchangeError instanceof Error ? exchangeError.message : 'Token exchange failed',
    });
  }
}

async function handleWorkspaceCallback(
  request: NextRequest,
  params: CallbackParams,
): Promise<NextResponse> {
  const workspace = getCurrentWorkspace();
  const lock = await assertUnlocked();
  if (lock) return lock as NextResponse;

  const consumed = await withServerConfigTurn(turn => consumeState(request, params, workspace, turn));
  if (consumed instanceof NextResponse) return consumed;
  const { serverConfig, discovery } = consumed;

  return handleCallback(request, params, {
    serverName: serverConfig.name,
    workspace,
    config: serverConfig,
    discovery,
  });
}

/** Find the server this callback's state belongs to and consume the state, in one app list turn. */
async function consumeState(
  request: NextRequest,
  params: CallbackParams,
  workspace: string,
  turn: ServerConfigTurn,
): Promise<NextResponse | { serverConfig: MCPStreamableConfig; discovery: NonNullable<MCPStreamableConfig['oauthStateDiscovery']> }> {
  const configsResult = await loadServerConfigs();
  if (!Array.isArray(configsResult)) {
    log.error('Failed to load MCP server configs while validating OAuth state', configsResult);
    return redirectToMcp(request, workspace, {
      oauth_error: 'server_error',
      error_description: 'Failed to load server configuration',
    });
  }

  const state = params.state;
  const serverConfig = state
    ? configsResult.find((config): config is MCPStreamableConfig =>
        config.transport === 'streamable' && matchesOAuthState(config, state, workspace))
    : undefined;

  if (!serverConfig) {
    log.error('OAuth callback carried invalid, expired, or cross-workspace state');
    return redirectToMcp(request, workspace, {
      oauth_error: 'invalid_state',
      error_description: 'Invalid state parameter',
    });
  }

  const discovery = serverConfig.oauthStateDiscovery;
  const expectedIssuer = discovery?.authorizationServerMetadata?.issuer ?? discovery?.authorizationServerUrl;
  const requireIssuer = (discovery?.authorizationServerMetadata as { authorization_response_iss_parameter_supported?: unknown } | undefined)?.authorization_response_iss_parameter_supported === true;
  // Exact issuer comparison precedes provider error handling and every exchange.
  if (typeof expectedIssuer !== 'string' || !expectedIssuer
      || (params.issuer !== null && params.issuer !== expectedIssuer)
      || (requireIssuer && params.issuer === null)) {
    return redirectToMcp(request, workspace, {
      oauth_error: 'invalid_issuer',
      error_description: 'Authorization issuer could not be verified. Start authentication again.',
    });
  }

  // Consume before exchange. A failed/replayed callback must start a new flow.
  serverConfig.oauthState = undefined;
  serverConfig.oauthStateWorkspace = undefined;
  serverConfig.oauthStateCreatedAt = undefined;
  serverConfig.oauthStateDiscovery = undefined;
  const saveResult = await saveConfig(new Map(configsResult.map(config => [config.name, config])), turn);
  if (!saveResult.success) {
    log.error('Failed to consume OAuth callback state', saveResult);
    return redirectToMcp(request, workspace, {
      oauth_error: 'server_error',
      error_description: 'Failed to consume OAuth state',
    });
  }
  return { serverConfig, discovery: discovery! };
}

/** Select only an existing workspace; validation inside the route remains authoritative. */
function callbackRequest(request: NextRequest, state: string | null): NextRequest {
  const workspace = oauthStateWorkspace(state);
  if (!workspace || new URL(request.url).searchParams.has('workspace')
      || request.headers.has('x-flujo-workspace')) return request;
  const headers = new Headers(request.headers);
  headers.set('x-flujo-workspace', workspace);
  return new NextRequest(request, { headers });
}

/** GET callback - the form most authorization servers use. */
async function GET_handler(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    return await handleWorkspaceCallback(request, {
      code: searchParams.get('code'),
      state: searchParams.get('state'),
      error: searchParams.get('error'),
      errorDescription: searchParams.get('error_description'),
      issuer: searchParams.get('iss'),
    });
  } catch (error) {
    log.error('Unexpected error in OAuth callback', error);
    return redirectToMcp(request, undefined, {
      oauth_error: 'server_error',
      error_description: 'Unexpected server error',
    });
  }
}

/** POST callback - some authorization servers submit the result as form data instead. */
async function POST_handler(request: NextRequest) {
  try {
    const formData = await request.formData();
    return await handleWorkspaceCallback(request, {
      code: formData.get('code')?.toString() ?? null,
      state: formData.get('state')?.toString() ?? null,
      error: formData.get('error')?.toString() ?? null,
      errorDescription: formData.get('error_description')?.toString() ?? null,
      issuer: formData.get('iss')?.toString() ?? null,
    });
  } catch (error) {
    log.error('Unexpected error in OAuth callback POST', error);
    return redirectToMcp(request, undefined, {
      oauth_error: 'server_error',
      error_description: 'Unexpected server error',
    });
  }
}

const workspaceGET = withWorkspaceRoute(GET_handler);
const workspacePOST = withWorkspaceRoute(POST_handler);

export async function GET(request: NextRequest) {
  return workspaceGET(callbackRequest(request, new URL(request.url).searchParams.get('state')));
}

export async function POST(request: NextRequest) {
  // Read a clone so the guarded handler can still consume the original form.
  let state: string | null = null;
  try { state = (await request.clone().formData()).get('state')?.toString() ?? null; }
  catch { /* The existing handler returns the malformed-request response. */ }
  return workspacePOST(callbackRequest(request, state));
}
