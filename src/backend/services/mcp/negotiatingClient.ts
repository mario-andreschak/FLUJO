import { registerTaskInputHandler, dispatchTaskInputRequest } from './taskInputHandlers';
import { mcpAppsEnabled, mcpSkillsEnabled, mcpAppRuntimeBrokerEnabled } from '@/shared/utils/mcpClientFeatures';
import { getCurrentWorkspace, bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { registerTasksExtensionClient } from './tasksExtensionSession';
import { liveClient } from './serviceRegistries';
import { MCP_SKILLS_EXTENSION_ID } from '@/shared/types/mcp';
import { InputResponseV2Schema } from '@modelcontextprotocol/ext-tasks/core/v2';
import { getElicitationContext } from './elicitationContext';
import { prepareBundledFlujoWorkload, getPendingWorkloadEnvironment, revokePendingWorkload, type PendingBundledFlujoWorkload } from '../security/bundledFlujoWorkload';
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  Client as V2Client,
  StreamableHTTPClientTransport as V2StreamableHTTPClientTransport,
  SSEClientTransport as V2SSEClientTransport,
  type StreamableHTTPClientTransportOptions as V2StreamableOptions,
  type SSEClientTransportOptions as V2SseOptions,
  type OAuthClientProvider as V2OAuthClientProvider,
} from "@modelcontextprotocol/client";
import { StdioClientTransport as V2StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { createLogger } from "@/utils/logger";
import { InPlaceProbeStdioClientTransport, versionNegotiation } from "./versionNegotiation";
import { assertMcpTransport } from './transportAdmission';
import { MCPServerConfig, MCPStreamableConfig } from "@/shared/types/mcp";
import { MCPSSEConfig, MCPHeaderValue } from "@/shared/types/mcp/mcp";
import {
  flattenCustomHeaders,
  httpConfigKey,
  resolveStdioLaunch,
  McpRuntimeAuthorityRetirementError,
  settleMcpRuntimeAuthorityRetirement,
  retireMcpRuntimeAuthority,
  stdioConfigKey,
  capabilityKey,
  attachShippedWorkspaceReadiness,
  attachHostAccessCheck,
  type TransportCreationOptions,
} from "./connection";
import { isNegotiatingClient, markClient, markTransport, rememberConnectedTransport } from "./sdkMarks";
import { createOAuthClientProvider } from "./oauth";
import { rejectRepeatedToolCursors } from "./toolDiscovery";
import { McpIsolationError } from '../security/isolatedMcp';
import { attachMcpIsolation } from './isolation';
import { attachTrustedHost, trustedHostBrokerEnvironment } from './trustedHost';
import { attachRunSigns } from '@/backend/services/accounts/runSign';
import { attachLocalHostLaunch } from './localHost';
import { endsWithAnswer } from './answerOrBroken';
import { fetchFromThere } from './appsThere';
import { machineOfAppRelayUrl } from '@/shared/fleetModels';
import { attachWholeServerEnd } from './stdioProcess';
import { createRootsListHandler } from "./roots";
import { samplingEnabled, createSamplingHandler } from "./sampling";
import { elicitationCapability, createElicitationHandler, createElicitationCompleteHandler } from "./elicitation";
import {
  MCP_APPS_EXTENSION_ID,
  MCP_APP_RESOURCE_MIME_TYPE,
} from "./appsProtocol";
import {
  STDIO_OAUTH_EXTENSION_CAPABILITY,
  STDIO_OAUTH_EXTENSION_ID,
} from "mcp-stdio-oauth/protocol";
import type { StdioOAuthMrtrController } from "mcp-stdio-oauth/client";
import { StdioOAuthDeferredMrtrController } from "mcp-stdio-oauth/client/transport";
import {
  issueMcpAppRuntimeBrokerEnvironment,
  type RuntimeBrokerEnvironment,
  revokeMcpAppRuntimeBrokerLease,
} from '@/backend/mcpApps/runtimeBroker';

// ---------------------------------------------------------------------------
// Split SDK MCP protocol support (spec revision 2026-07-28).
//
// By default connections are built on `@modelcontextprotocol/client` (the
// stable v2 SDK, pinned in package.json) instead of `@modelcontextprotocol/sdk`
// v1. The v2 client asks each server `server/discover` and speaks the stateless
// 2026-07-28 protocol when the server supports it, falling back to the classic
// `initialize` handshake for older servers. What the SDK does not fall back for
// is caught in versionNegotiation.ts.
//
// The v2 Client answers every call FLUJO makes on a v1 Client (see
// STORED_CLIENT_CALLS), so once servesStoredClientCalls() has checked that,
// the instance lives in the shared connection map as a v1 Client and the rest
// of the MCP service stays untouched. The ONE deliberate signature difference
// is callTool (v1: (params, resultSchema?, options?); v2: (params, options?)):
// call sites branch on isNegotiatingClient() for it (see tools.ts). The marks recorded
// below (sdkMarks.ts) let shouldRecreateClient() and the call sites tell the
// generations apart.
// ---------------------------------------------------------------------------

const log = createLogger("backend/services/mcp/negotiatingClient");

/**
 * Whether a connection is built by the negotiating SDK. Every server is,
 * except protected execution servers and websocket ones (the newer SDK has no
 * websocket transport). Negotiation falls back to the classic handshake for
 * older servers by itself (#1449).
 */
export function usesNegotiatingClient(config: Pick<MCPServerConfig, 'transport'>, protectedServer: boolean): boolean {
  return !protectedServer && config.transport !== "websocket";
}

export { isNegotiatingClient };

/** Every call FLUJO makes on a client stored in the connection map. */
const STORED_CLIENT_CALLS = [
  'connect', 'close', 'ping', 'request', 'notification', 'setRequestHandler', 'setNotificationHandler',
  'getServerCapabilities', 'getServerVersion', 'listTools', 'callTool', 'listResources', 'readResource',
  'listResourceTemplates', 'subscribeResource', 'listPrompts', 'getPrompt', 'sendRootsListChanged',
] as const;

/** Checks that a client of either SDK answers every call FLUJO makes on a stored v1 Client. */
function servesStoredClientCalls(client: object): client is Client {
  return 'transport' in client && STORED_CLIENT_CALLS.every(call => typeof Reflect.get(client, call) === 'function');
}

/**
 * Create a v2 MCP client for a server config, mirroring
 * connection.ts#createNewClient: same client identity, same capability policy
 * (roots always declared, sampling/elicitation under their trust policies, MCP
 * Apps only under the server's explicit opt-in), and
 * the SAME live-resolving roots/sampling behaviour — the v2
 * `setRequestHandler` takes a method string instead of a schema, but the
 * handler bodies are shared with the v1 registration (roots.ts/sampling.ts).
 *
 * Returned as the v1 Client so it can live in the shared connection map, after
 * servesStoredClientCalls() has checked it answers every call made there.
 */
export function createNegotiatingClient(
  config: MCPServerConfig,
  onResourcesChanged?: () => void,
  onToolsChanged?: () => void,
  extensionNotifications: ExtensionNotificationHandlers = {},
): Client {
  const serverHasSampling = samplingEnabled(config);
  const elicitation = elicitationCapability(config);
  const serverHasElicitation = elicitation?.form !== undefined;
  const serverHasMcpApps = mcpAppsEnabled(config);
  const serverHasStdioOAuth = config.transport === "stdio" && config.isolation === undefined;
  const clientInfo = {
      name: `flujo-${config.name}-client`,
      version: "3.52.5",
  };
  const clientCapabilities = {
        roots: { listChanged: true },
        ...(serverHasSampling ? { sampling: {} } : {}),
        ...(elicitation ? { elicitation } : {}),
        extensions: {
          ...(mcpSkillsEnabled(config) ? { [MCP_SKILLS_EXTENSION_ID]: {} } : {}),
          ...(serverHasStdioOAuth
            ? { [STDIO_OAUTH_EXTENSION_ID]: STDIO_OAUTH_EXTENSION_CAPABILITY }
            : {}),
          ...(serverHasMcpApps
            ? {
                [MCP_APPS_EXTENSION_ID]: {
                  mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
                },
              }
            : {}),
        },
  };
  // A tools page that points back to itself must fail discovery, not shorten the list.
  const client = rejectRepeatedToolCursors(new V2Client(clientInfo, {
      capabilities: clientCapabilities,
      // The SDK opens modern listen streams, validates acknowledgment/correlation,
      // invalidates catalog caches, and closes streams with this generation.
      listChanged: {
        tools: { autoRefresh: false, onChanged: () => onToolsChanged?.() },
        prompts: { autoRefresh: false, onChanged: () => {} },
        resources: { autoRefresh: false, onChanged: () => onResourcesChanged?.() },
      },
      // Never 'pin': FLUJO must keep working against every existing server.
      versionNegotiation: versionNegotiation(config),
    },
  ));
  const stored: object = client;
  if (!servesStoredClientCalls(stored)) throw new Error('The MCP client package lacks a call FLUJO makes on every connection.');

  const rootsHandler = createRootsListHandler(config, client);
  const samplingHandler = serverHasSampling ? createSamplingHandler(config) : undefined;
  const elicitationHandler = elicitation ? createElicitationHandler(config) : undefined;
  registerTaskInputHandler(client, 'roots/list', rootsHandler);
  if (samplingHandler) registerTaskInputHandler(client, 'sampling/createMessage', samplingHandler);
  if (elicitationHandler) registerTaskInputHandler(client, 'elicitation/create', elicitationHandler);
  client.setRequestHandler("roots/list", async (_request, context) => {
    context.mcpReq.signal.throwIfAborted();
    const result = await rootsHandler();
    context.mcpReq.signal.throwIfAborted();
    return result;
  });
  if (serverHasSampling) {
    client.setRequestHandler("sampling/createMessage", async (request, context) =>
      samplingHandler!(request, { signal: context.mcpReq.signal }),
    );
  }
  if (elicitationHandler) {
    client.setRequestHandler("elicitation/create", async (request, context) =>
      elicitationHandler(request, { signal: context.mcpReq.signal }),
    );
    client.setNotificationHandler("notifications/elicitation/complete", createElicitationCompleteHandler(config.name));
  }
  registerExtensionNotifications(client, config.name, extensionNotifications);

  // Register the declared host identity before discovery. Only connections
  // that negotiated 2026-07-28 can later create the raw extension channel.
  const isAuthorityCurrent = bindToCurrentWorkspace(async () => liveClient(config.name) === stored);
  registerTasksExtensionClient(client, {
    endpointId: workspaceCacheKey(config.name), clientInfo, clientCapabilities,
    authorizeLateTaskCancellation: isAuthorityCurrent,
    isAuthorityCurrent,
    handleInputRequest: bindToCurrentWorkspace(async (request, signal, expectedConversationId) => {
      const assertCurrent = async () => {
        signal?.throwIfAborted();
        if (!await isAuthorityCurrent()) throw new Error('MCP Tasks input connection is no longer current');
        const context = getElicitationContext(config.name);
        if (expectedConversationId !== undefined && (!context || context.conversationId !== expectedConversationId || context.getUnattended())) {
          throw new Error('MCP Tasks input owner is no longer attended');
        }
      };
      await assertCurrent();
      if (request.method === 'elicitation/create' && !serverHasElicitation) throw new Error('The requested MCP Tasks input capability is disabled');
      const response = await dispatchTaskInputRequest(client, request, { signal, assertCurrent, expectedConversationId });
      await assertCurrent();
      return InputResponseV2Schema.parse(response);
    }),
  });

  // Same capability key the v1 factory records (see connection.ts capabilityKey):
  // shouldRecreateClient compares it before its v2 branch, so a v2 client
  // without it would be needlessly rebuilt on every connect once sampling is on.
  markClient(client, { __flujoNegotiating: true, __flujoCapKey: capabilityKey(config) });
  rememberConnectedTransport(client);
  log.info(
    `Created split-SDK MCP client for ${config.name} (version negotiation: ${versionNegotiation(config).mode})`,
  );
  return stored;
}

/** Handlers for notifications outside the core protocol, by method. */
export type ExtensionNotificationHandlers = Record<string, (params: unknown) => void>;

const ExtensionNotificationParams = z.object({}).passthrough();

/**
 * The newer client only takes a handler for a non-core notification together
 * with a schema; without one it throws while the connection is being built.
 */
export function registerExtensionNotifications(
  client: Pick<V2Client, 'setNotificationHandler'>,
  serverName: string,
  handlers: ExtensionNotificationHandlers,
): void {
  for (const [method, handler] of Object.entries(handlers)) {
    try {
      client.setNotificationHandler(method, { params: ExtensionNotificationParams }, params => handler(params));
    } catch (error) {
      log.warn(`Could not listen for ${method} from ${serverName}`, error);
    }
  }
}

/** Merge resolved custom headers into a RequestInit, like connection.ts does for v1. */
function v2RequestInit(config: {
  requestInit?: unknown;
  headers?: Record<string, MCPHeaderValue>;
}): RequestInit | undefined {
  let requestInit: RequestInit | undefined =
    config.requestInit && typeof config.requestInit === "object"
      ? (config.requestInit as RequestInit)
      : undefined;
  if (config.headers && typeof config.headers === "object") {
    const customHeaders = flattenCustomHeaders(config.headers);
    if (Object.keys(customHeaders).length > 0) {
      requestInit = {
        ...(requestInit || {}),
        headers: {
          ...((requestInit?.headers as Record<string, string>) || {}),
          ...customHeaders,
        },
      };
    }
  }
  return requestInit;
}

/**
 * Create a v2 transport for a server config, mirroring
 * connection.ts#createTransport: same resolved spawn parameters for stdio
 * (via resolveStdioLaunch), same header/OAuth/session material for HTTP, and
 * the same raw config keys stashed for shouldRecreateClient — plus the
 * __flujoKind marker its v2 branch compares against.
 *
 * Websocket is NOT supported by the v2 SDK; callers must route websocket
 * configs to the v1 path (see connectServer).
 */
export async function createNegotiatingTransport(
  config: MCPServerConfig,
  options?: TransportCreationOptions,
): Promise<
  | V2StdioClientTransport
  | V2StreamableHTTPClientTransport
  | V2SSEClientTransport
> {
  assertMcpTransport(config);
  if ((config.isolation !== undefined || config.trustedHost !== undefined) && config.transport !== 'stdio') throw new McpIsolationError('ISOLATION_POLICY_INVALID');
  if (config.transport === "websocket") {
    throw new Error(
      "The v2 MCP SDK has no websocket transport; use the v1 path",
    );
  }

  if (config.transport === "streamable") {
    const streamableConfig = config as MCPStreamableConfig;
    const options: V2StreamableOptions = {};
    const requestInit = v2RequestInit(streamableConfig);
    if (requestInit) options.requestInit = requestInit;
    if (
      streamableConfig.reconnectionOptions &&
      typeof streamableConfig.reconnectionOptions === "object"
    ) {
      options.reconnectionOptions = streamableConfig.reconnectionOptions;
    }
    if (
      typeof streamableConfig.sessionId === "string" &&
      streamableConfig.sessionId.length > 0
    ) {
      options.sessionId = streamableConfig.sessionId;
    }
    if (
      streamableConfig.oauthClientId ||
      streamableConfig.oauthClientInformation
    ) {
      // Both patched SDKs carry issuer on saved credentials. This provider keeps
      // one credential set and deliberately ignores v2's optional issuer context.
      const provider = createOAuthClientProvider(streamableConfig);
      options.fetch = provider.oauthFetch;
      options.authProvider = provider as V2OAuthClientProvider;
    } else if (machineOfAppRelayUrl(streamableConfig.serverUrl)) {
      options.fetch = fetchFromThere;
    }
    options.fetch = endsWithAnswer(options.fetch ?? fetch);
    const transport = new V2StreamableHTTPClientTransport(
      new URL(streamableConfig.serverUrl),
      options,
    );
    markTransport(transport, { __flujoHttpKey: httpConfigKey(config), __flujoKind: "streamable" });
    log.info(`Created v2 streamable transport for ${config.name}`);
    return transport;
  }

  if (config.transport === "sse") {
    const sseConfig = config as MCPSSEConfig;
    const options: V2SseOptions = {};
    const requestInit = v2RequestInit(sseConfig);
    if (requestInit) options.requestInit = requestInit;
    if (
      sseConfig.eventSourceInit &&
      typeof sseConfig.eventSourceInit === "object"
    ) {
      options.eventSourceInit = sseConfig.eventSourceInit;
    }
    const transport = new V2SSEClientTransport(
      new URL(sseConfig.serverUrl),
      options,
    );
    markTransport(transport, { __flujoHttpKey: httpConfigKey(config), __flujoKind: "sse" });
    log.info(`Created v2 SSE transport for ${config.name}`);
    return transport;
  }

  // Admission above leaves only explicit stdio after the remote branches.
  const { command, args, env, cwd, isolation } = await resolveStdioLaunch(config, options);
  let runtimeBroker: RuntimeBrokerEnvironment | undefined;
  let workload: PendingBundledFlujoWorkload | undefined;
  const workloadWorkspace = getCurrentWorkspace();
  const retireRuntimeAuthority = () => retireMcpRuntimeAuthority(config.name, workloadWorkspace, workload, runtimeBroker);
  let transport: V2StdioClientTransport;
  try {
    await settleMcpRuntimeAuthorityRetirement(config.name);
    workload = prepareBundledFlujoWorkload(config);
    runtimeBroker = options?.enableRuntimeBroker && mcpAppRuntimeBrokerEnabled(config)
      ? await issueMcpAppRuntimeBrokerEnvironment(config.name) : undefined;
    const workloadEnv = workload ? getPendingWorkloadEnvironment(config, workload) : {};
    const brokerEnv = runtimeBroker ? (config.trustedHost ? await trustedHostBrokerEnvironment(config, runtimeBroker.env) : runtimeBroker.env) : {};
    const parameters = {
      command,
      args,
      env: { ...env, ...brokerEnv, ...workloadEnv },
      cwd,
      stderr: isolation ? 'ignore' as const : 'pipe' as const,
      ...(isolation ? { maxBufferSize: 256 * 1024 } : {}),
    };
    if (!isolation) {
      Object.freeze(parameters.args);
      Object.freeze(parameters.env);
      Object.freeze(parameters);
    }
    transport = new InPlaceProbeStdioClientTransport(parameters);
    attachWholeServerEnd(transport);
    if (!isolation) attachHostAccessCheck(transport, config);
    if (isolation) attachMcpIsolation(transport, config, isolation, retireRuntimeAuthority);
    else if (config.trustedHost) await attachTrustedHost(transport, config, retireRuntimeAuthority, workload);
    else {
      attachShippedWorkspaceReadiness(transport, config, cwd);
      attachRunSigns(transport, config);
      attachLocalHostLaunch(transport, config, { isolateRuntimeHome: options?.isolateRuntimeHome === true });
    }
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    try { await isolation?.close(); } catch (cleanup) { cleanupErrors.push(cleanup); }
    try { await retireRuntimeAuthority(); } catch (cleanup) { cleanupErrors.push(cleanup); }
    if (cleanupErrors.length) throw new McpRuntimeAuthorityRetirementError([error, ...cleanupErrors], 'MCP transport creation and authority retirement failed.', { cause: error });
    throw error;
  }
  markTransport(transport, {
    __flujoRuntimeBrokerLeaseId: runtimeBroker?.leaseId,
    __flujoBundledWorkload: workload,
    __flujoRetireRuntimeAuthority: retireRuntimeAuthority,
    __flujoStdioKey: stdioConfigKey(config, options?.isolateRuntimeHome === true),
    __flujoKind: "stdio",
  });
  stdioOAuthControllers.set(transport, new StdioOAuthDeferredMrtrController());
  log.info(`Created v2 stdio transport for ${config.name}`);
  return transport;
}

const stdioOAuthControllers = new WeakMap<
  V2StdioClientTransport,
  StdioOAuthDeferredMrtrController
>();

/** Return the deferred MRTR controller for a v2 stdio transport. */
export function getStdioOAuthMrtrController(
  transport: unknown,
): StdioOAuthMrtrController | undefined {
  return stdioOAuthControllers.get(transport as V2StdioClientTransport);
}

/**
 * Attach the extension retry interceptor only after the SDK has completed era
 * negotiation and the MCP handshake, so the `server/discover` probe and the
 * classic fallback reach the plain transport. Only v2 stdio transports have
 * one; for any other transport this does nothing.
 */
export function activateStdioOAuthMrtrController(transport: unknown): void {
  const stdioTransport = transport as V2StdioClientTransport;
  stdioOAuthControllers.get(stdioTransport)?.attach(stdioTransport);
}

/**
 * The protocol version a v2 client actually negotiated (e.g. "2026-07-28"
 * for a modern server, "2025-11-25"/older for the legacy fallback), for
 * post-connect logging. Undefined for v1 clients or before connect.
 */
export function negotiatedProtocolVersion(client: Client): string | undefined {
  if (!isNegotiatingClient(client)) return undefined;
  const read: unknown = Reflect.get(client, 'getNegotiatedProtocolVersion');
  if (typeof read !== 'function') return undefined;
  try {
    const version: unknown = Reflect.apply(read, client, []);
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}
