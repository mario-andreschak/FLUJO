// The status the MCP page shows for one server: connected, connecting, needs approval or sign-in, or why it failed.
import { BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createLogger } from "@/utils/logger";
import { MCPServerConfig, MCPStreamableConfig, MCPServiceResponse, MCPStdioOAuthStatus } from "@/shared/types/mcp";
import { hasOAuthIssuer, matchesOAuthState } from "./oauth";
import { getCurrentWorkspace } from "@/utils/workspace";
import { readOAuthTokens } from './oauthCredentialStorage';
import { serverSupportsExternalAuthorization } from "./externalAuthorization";
import { peekRuntime } from "./lifecycleCoordinator";
import { startRefusal } from './startRefusal';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import { valuesAppWaitsFor } from './valuesAppWaitsFor';

const log = createLogger('backend/services/mcp/serverStatus');

/** An enabled server that is not running starts again on its next use. */
export const NOT_RUNNING_MESSAGE = "Not running. It starts when it is next used.";

/** What the status report reads from the MCP service. Registries are read when used. */
export type ServerStatusHost = {
  getServerConfig(serverName: string): Promise<MCPServerConfig | null>;
  getClient(serverName: string): Client | undefined;
  isStartingUp(): boolean;
  namedFailures(): Map<string, MCPServiceResponse>;
  stderrLogs(): Map<string, string[]>;
  lastConnectionError(): Map<string, string>;
  connectingServers(): Set<string>;
  /** Whether a running app is signed in where it has to be; nothing when that is not known yet. */
  externalAuthorization(client: Client | undefined, serverName: string): Promise<MCPStdioOAuthStatus | undefined>;
};

/** How one app is doing. One that cannot start without a value nobody entered yet says which, whatever it wrote itself. */
export async function readServerStatus(host: ServerStatusHost, serverName: string): Promise<AppStatus> {
  const config = await host.getServerConfig(serverName);
  const status = await statusOf(host, serverName, config);
  if (!config || host.getClient(serverName) || !['error', 'requires_authentication'].includes(status.status)) return status;
  const waitsFor = await valuesAppWaitsFor(config);
  if (waitsFor.length === 0) return status;
  return {
    status: "requires_authentication",
    message: `It did not start. It asks for ${waitsFor.join(", ")}. Enter it on the Apps page.`,
    stderrOutput: status.stderrOutput ?? (status.status === 'error' ? status.message : undefined),
    waitsFor,
  };
}

/** A tool asked for a sign-in nobody finished yet. */
const isSignInOpen = (config: MCPServerConfig): boolean => config.transport === 'streamable'
  && Boolean(config.oauthState && matchesOAuthState(config, config.oauthState, getCurrentWorkspace()));

async function statusOf(host: ServerStatusHost, serverName: string, config: MCPServerConfig | null): Promise<AppStatus> {
  if (!config) {
    log.warn(`getServerStatus: Server ${serverName} not found`);
    return {
      status: "error",
      message: `Server ${serverName} configuration not found. The server may have been deleted or not properly configured.`,
    };
  }

  if (config.disabled) {
    log.debug(`getServerStatus: Server ${serverName} is disabled`);
    return { status: "disconnected" };
  }

  // A live client is authoritative: a server may be connected with a static
  // Authorization header even when an earlier OAuth-capability probe persisted
  // oauthScopes. In that mixed state, missing FLUJO-managed OAuth tokens must not
  // override the proven working connection with a stale auth-required badge.
  const hasLiveClient = !!host.getClient(serverName);
  const failure = host.namedFailures().get(serverName);
  if (!hasLiveClient && failure) {
    const { error: message, errorCode, away } = failure;
    return away ? { status: 'error', message, errorCode, away } : { status: 'requires_approval', message, errorCode, requiresApproval: true };
  }

  // Check if this is a disconnected streamable server that requires OAuth but has no tokens
  if (config.transport === "streamable") {
    const streamableConfig = config as MCPStreamableConfig;
    if (
      !hasLiveClient &&
      streamableConfig.oauthScopes &&
      streamableConfig.oauthScopes.length > 0
    ) {
      // This server requires OAuth authentication
      // A sign-in nobody can read any more, such as one from the backup of another computer, is like none.
      const tokens = await readOAuthTokens(streamableConfig).catch(() => undefined);
      if (
        !tokens ||
        !hasOAuthIssuer(tokens) ||
        !tokens.access_token
      ) {
        log.info(
          `getServerStatus: Server ${serverName} requires OAuth authentication but has no valid tokens`,
        );
        return {
          status: "requires_authentication",
          message:
            "OAuth authentication required. Click the authenticate button to complete the OAuth flow.",
        };
      }

      // An expired access token only means "re-authenticate" when there is no refresh
      // token to renew it with. With a refresh_token stored, the next connection attempt
      // refreshes silently (see MCPOAuthClientProvider.tokens), so fall through to the
      // real connection state instead of flashing the auth badge after every restart.
      const issuedAt = (tokens as typeof tokens & { issued_at?: number }).issued_at;
      if (
        !tokens.refresh_token &&
        tokens.expires_in &&
        issuedAt
      ) {
        const expiresIn = tokens.expires_in;
        const currentTime = Math.floor(Date.now() / 1000);
        const expirationTime = issuedAt + expiresIn;

        if (currentTime >= expirationTime) {
          log.info(
            `getServerStatus: OAuth tokens for ${serverName} have expired and no refresh token is available`,
          );
          return {
            status: "requires_authentication",
            message: "OAuth tokens have expired. Please re-authenticate.",
          };
        }
      }
    }
  }

  // Get any stderr logs for this server
  const stderrLogs = host.stderrLogs().get(serverName) || [];
  const stderrOutput = stderrLogs.join("\n").trim();
  // The last persisted connection failure (survives the per-attempt stderr buffer reset).
  const persistedError = host.lastConnectionError().get(serverName);
  let stdioOAuth: MCPStdioOAuthStatus | undefined;

  if (hasLiveClient) {
    const client = host.getClient(serverName);
    if (serverSupportsExternalAuthorization(client)) {
      try {
        stdioOAuth = await host.externalAuthorization(client, serverName);
        if (stdioOAuth?.blockingAuthorization) {
          const requiredAuthorization = stdioOAuth.blockingAuthorization;
          return {
            status: "requires_authentication",
            message:
              requiredAuthorization.message ||
              `${requiredAuthorization.label} authorization is required before this server can be used by unattended flows.`,
            stderrOutput: stderrOutput || undefined,
            stdioOAuth,
          };
        }
      } catch (authorizationError) {
        if (authorizationError instanceof BundledFlujoWorkloadError) throw authorizationError;
        const detail =
          authorizationError instanceof Error
            ? authorizationError.message
            : String(authorizationError);
        return {
          status: "error",
          message: `Connected, but the mcp-stdio-oauth readiness check failed: ${detail}`,
          errorCode: 'sign_in_check',
          stderrOutput: stderrOutput || undefined,
        };
      }
    }
  }

  // Check if the client exists — via getClient so a closed/aborted connection reads
  // as "not connected" instead of lying "connected" until something trips over it.
  // The map itself is shared across module instances, so a client connected by the
  // startup instance is visible here without any adoption step.
  const clientExists = hasLiveClient || !!host.getClient(serverName);

  if (clientExists) {
    log.info(`getServerStatus: Server ${serverName} is connected`);
    return {
      status: "connected",
      stderrOutput: stderrOutput || undefined,
      ...(stdioOAuth ? { stdioOAuth } : {}),
      ...(isSignInOpen(config) ? { asksForMoreRights: true as const } : {}),
    };
  } else {
    // The backend may still be bringing this server up - either an attempt is
    // in flight right now, or the initial startup sweep hasn't reached it yet
    // (it's still queued). Report a transient "connecting" state so the MCP page
    // shows a spinner and keeps polling, instead of the misleading
    // "configured but not connected" error the user would otherwise see for the
    // first few seconds after launch. A server that has already recorded a real
    // connection failure falls through to that error even during startup.
    const startupPending =
      host.isStartingUp() && !host.lastConnectionError().has(serverName);
    if (host.connectingServers().has(serverName) || startupPending) {
      log.info(`getServerStatus: Server ${serverName} is still connecting`);
      return {
        status: "connecting",
        message: "Server is starting up. This may take a few moments.",
      };
    }

    const refusal = await startRefusal(config);
    if (refusal) return { status: 'error', message: refusal.error, errorCode: refusal.errorCode };

    // Check if stderr contains OAuth authentication errors
    if (
      stderrOutput &&
      (stderrOutput.includes("OAuth authentication required") ||
        stderrOutput.includes("invalid_token"))
    ) {
      log.info(
        `getServerStatus: OAuth authentication error detected for ${serverName}`,
      );
      return {
        status: "requires_authentication",
        message:
          "OAuth authentication required. Please complete the OAuth flow.",
        stderrOutput: stderrOutput,
      };
    }

    // Closed for being unused, or not started yet: it starts on its next use, which
    // is no failure. A crash leaves the runtime warm and a failed start leaves it in
    // error, so both still report why below.
    const runtime = peekRuntime(serverName);
    if (!persistedError && (!runtime || runtime.state === "cold")) {
      return { status: "disconnected", message: NOT_RUNNING_MESSAGE };
    }

    // Use the live stderr output if present, otherwise the last persisted connection
    // error. HTTP transports fail inside connect() and produce no live stderr, so the
    // persisted error is what makes the real reason visible here.
    const effectiveError = stderrOutput || persistedError;
    if (effectiveError) {
      log.info(
        `getServerStatus: Using ${stderrOutput ? "stderr output" : "persisted connection error"} as error message for ${serverName}`,
      );
      return {
        status: "error",
        message: effectiveError,
        stderrOutput: stderrOutput || undefined,
      };
    }

    // No stderr and no persisted error. We deliberately do NOT spawn the server process
    // here to "capture an error" — that direct-execution probe ran with a 5s timeout PER
    // disconnected stdio server and was the dominant cost of loading the /mcp page (N
    // servers x up to 5s). The connection itself (and its real error) is established by
    // connectServer / the on-demand reconnect in listServerTools & callTool, which is
    // where errors get persisted. Just report the generic state instantly.
    log.info(
      `getServerStatus: No specific error details available for ${serverName}`,
    );
    return {
      status: "error",
      message: `Server ${serverName} is configured but not connected. The server process may have crashed or been terminated.`,
      errorCode: 'stopped',
      stderrOutput: undefined,
    };
  }
}
