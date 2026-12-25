import { Tool, Resource, ResourceTemplate, ReadResourceResult, Prompt, GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransportOptions } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransportOptions } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OAuthClientMetadata, OAuthClientInformation, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { MCPShutdownReceipt } from './shutdown';
import type { McpbUserConfigValue } from './mcpb';

// Constants
export const SERVER_DIR_PREFIX = 'mcp-servers';

/** No time limit is the default for an MCP tool call. */
export const TOOL_CALL_TIMEOUT_INFINITE = -1;
export const DEFAULT_TOOL_CALL_TIMEOUT_SECONDS = TOOL_CALL_TIMEOUT_INFINITE;

// Types
export type EnvVarValue = string | { 
  value: string; 
  metadata: { 
    isSecret: boolean 
  } 
};

/**
 * A custom HTTP header value on a remote (SSE / Streamable-HTTP) MCP server. Reuses the
 * env-var shape (#84): a plain string is the legacy/non-secret form; the object form carries
 * a per-header `isSecret` flag. Secret values are masked to the browser and encrypted at
 * rest, and any value may be a `${global:VAR}` binding resolved fresh at connect time.
 */
export type MCPHeaderValue = EnvVarValue;

/**
 * Parameters fixed by the user before an MCP tool is advertised to a model.
 * The outer key is the server tool name and the inner key is a top-level input
 * parameter. Values may be literals, `${global:NAME}`, or dynamic `@` refs.
 */
export type MCPToolParameterPresets = Record<string, Record<string, unknown>>;

/**
 * Which HOME/config/cache roots a local stdio MCP server inherits.
 *
 * `inherit` defers to the workspace-wide preference, `isolated` opts this
 * server into FLUJO's private workspace runtime home, and `host` explicitly
 * keeps the MCP SDK's normal host-home inheritance. A process environment
 * override may still take precedence over every persisted setting.
 */
export type MCPRuntimeHomeMode = 'inherit' | 'isolated' | 'host';

/**
 * How an MCP server was installed (#193). A machine-readable, discriminated
 * record of each server's install-origin, so downstream features (notably the
 * by-reference package export, #192) can serialize *installation instructions*
 * rather than files — and abort on `local` servers, which are not packageable.
 *
 *  - `github`      — cloned from a git repository (GitHub tab, Reference servers).
 *  - `registry`    — installed from registry.modelcontextprotocol.io (Marketplace,
 *                    Spotlight, headless registry install).
 *  - `marketplace` — installed from a curated marketplace entry (reserved).
 *  - `remote`      — a hosted sse/streamable endpoint (`serverUrl` is the reference).
 *  - `local`       — a hand-configured local server; explicitly NOT packageable.
 *  - `mcpb`        — unpacked from an MCP bundle file (#1230); a local file, so
 *                    NOT packageable. `userConfig` keeps the non-secret settings
 *                    and `secretEnv` names the env entry holding each secret, so
 *                    an upgrade can keep them. `signer` is the trusted signer of
 *                    the installed file, so an upgrade can say when it changes.
 */
export type MCPServerSource =
  | { type: 'github'; repositoryUrl: string; ref?: string; subdirectory?: string }
  | { type: 'registry'; registryName: string; version?: string }
  | { type: 'marketplace'; id: string }
  | { type: 'remote' }
  | { type: 'local' }
  | {
    type: 'mcpb';
    bundleName: string;
    version: string;
    digest: string;
    userConfig?: Record<string, McpbUserConfigValue>;
    secretEnv?: Record<string, string>;
    signer?: { name: string; fingerprint: string };
  };

/**
 * Optional host-path security contract for a persisted stdio server. It is
 * attached to the installed record and therefore survives rename operations;
 * runtime code never infers these privileges from the server display name.
 */
export type MCPHostPathAccessConfig = {
  environmentRootVariables: string[];
  snapshots: boolean;
};

/**
 * Presentation metadata for an MCP server. Registry installs retain the safe
 * http(s) icons published in server.json; FLUJO's bundled servers use trusted
 * same-origin SVG assets. The metadata is optional so existing configs remain
 * fully compatible.
 */
export type MCPServerIcon = {
  src: string;
  sizes?: string[];
  mimeType?: string;
  theme?: 'light' | 'dark';
};

export type MCPManagerConfig = {
  name: string;
  /** Worked out for the app list, never saved: the name a person sees when it is not `name`. */
  shownName?: string;
  /** The person's name for this server when another one already had it as `name`; set by FLUJO. */
  givenName?: string;
  /** What the app was called before, and until when: chats that kept a copy of their agent from that time still mean it. Set by FLUJO. */
  formerNames?: { name: string; until: number }[];
  /** Since when there is an app by this name; an older chat means another one. Set by FLUJO. */
  nameSince?: number;
  /** The key "Use here" gave an app of another machine; an app that still has it is shown with the machine's current name. */
  fleet?: { savedAs: string };
  disabled: boolean;
  rootPath: string;
  env: Record<string, EnvVarValue>
  /** Names of environment variables or headers the publisher says the app needs. Without them it is still tried. */
  requiredValues?: string[];
  _buildCommand: string;
  _installCommand: string;
  /**
   * Install-origin metadata (#193). Optional and additive: existing persisted
   * configs load unchanged, and `loadServerConfigs` best-effort backfills it on
   * read (git remote for clones under mcp-servers/, else `local`). Populated at
   * install time on every non-local path so package export can decide
   * packageable-vs-abort purely from `source.type`.
   */
  source?: MCPServerSource;
  /** An AI added this app without the person: when, the agent and the chat it worked in, and what for. */
  installedByItself?: { at: string; agent?: string; chat?: string; why?: string };
  /** Optional logo variants displayed by MCP management and picker cards. */
  icons?: MCPServerIcon[];
  /** Name-independent host-path security metadata supplied by an installer. */
  hostPathAccess?: MCPHostPathAccessConfig;
  /**
   * When true, FLUJO re-exposes this server's tools to external MCP clients at
   * `/mcp-proxy/<name>` (#17A). Opt-in per server; defaults to false/undefined.
   */
  exposeAsMcpServer?: boolean;
  /**
   * Keep this server running: started with FLUJO even when tool servers start
   * lazily, and never closed for being idle. For servers that hold a live
   * connection or collect data in the background.
   */
  alwaysOn?: boolean;
  /**
   * MCP Apps (SEP-1865 / #97): this server may render its interactive `ui://`
   * resources in chat or the docked canvas. On unless the person turned it off;
   * read it with `mcpAppsEnabled` (mcpClientFeatures.ts). Off is authoritative
   * server-side: FLUJO then never fetches or renders server-supplied HTML, the
   * `ui` link is not attached to a tool message, the UI extension is not
   * negotiated and the isolated AppBridge brokers nothing.
   */
  enableMcpApps?: boolean;
  /** Skills over MCP (SEP-2640). On unless the person turned it off; read it with `mcpSkillsEnabled`. */
  enableMcpSkills?: boolean;
  /**
   * Optional, user-assigned folder for organizing server cards in the MCP
   * manager (#71). Absent/empty means "Ungrouped". Frontend-only organization —
   * has no effect on the server connection.
   */
  folder?: string;
  /**
   * Optional favorite flag (#146, mirrors flows #120). When true the server floats
   * to the top of the MCP manager and of every server picker. Additive and
   * optional: absence reads as "not a favorite". Frontend-only organization —
   * has no effect on the server connection.
   */
  favorite?: boolean;
  /**
   * MCP roots (#15/#46): workspace folders this server is scoped to. Each entry is a
   * filesystem path or a `file://` URI (and may contain `${global:VAR}` references,
   * resolved fresh on every roots/list request). The roots capability is ALWAYS
   * declared; when this list is empty/undefined (and no FlowBuilder node contributes
   * roots), the server's own `rootPath` is served as its single default root. Changes
   * are announced via notifications/roots/list_changed — never a reconnect. Advisory
   * scoping, NOT a hard sandbox.
   */
  roots?: string[];
  /**
   * MCP sampling (#15): the design-time trust policy that lets this server ask FLUJO to
   * run LLM calls on its behalf (server -> client `sampling/createMessage`). The MCP spec
   * assumes a human approves each call, which can't happen in headless flows, so instead
   * the user grants standing permission here. Opt-in: when absent/disabled, FLUJO declares
   * NO sampling capability and rejects any request. Sampling terminates at FLUJO (never
   * forwarded onward). Enabling this lets the server spend your model's API budget.
   */
  sampling?: MCPSamplingPolicy;
  /**
   * MCP elicitation (#238): opt-in capability letting this server ask the user for
   * additional input during a tool call (server -> client `elicitation/create`, spec
   * revision 2026-07-28). Opt-in: when absent/disabled, FLUJO declares NO elicitation
   * form capability and rejects form requests. Unattended/scheduled runs auto-cancel
   * elicitation requests rather than blocking. URL-mode is separately available only
   * while the user is explicitly starting a negotiated mcp-stdio-oauth flow.
   */
  elicitation?: MCPElicitationPolicy;
  /**
   * Issue #252: optional cap on how many of this server's tool calls FLUJO runs
   * concurrently within a single model turn. A turn's tool calls are dispatched
   * in parallel (bounded), but each server is limited to this many in flight at
   * once so a server that tolerates little parallelism is never overwhelmed.
   * Absent / non-positive ⇒ the conservative module default
   * (DEFAULT_TOOL_CALL_CONCURRENCY). Set in the server's saved config.
   */
  maxConcurrency?: number;
  /** Server-wide tool argument defaults. A node may override individual keys. */
  toolParameterPresets?: MCPToolParameterPresets;
  /** Runtime-home policy for stdio servers. Missing means `inherit`. */
  runtimeHomeMode?: MCPRuntimeHomeMode;
  /** Strict Linux container policy; approval lives in a separate private operator file. */
  isolation?: unknown;
  /** Explicit host trust request; authority lives in a separate private owner grant. */
  trustedHost?: unknown;
}

export type MCPElicitationPolicy = {
  /** Master switch. When false/undefined, FLUJO does not advertise elicitation at all. */
  enabled: boolean;
};

export type MCPSamplingPolicy = {
  /** Master switch. When false/undefined, FLUJO does not advertise sampling at all. */
  enabled: boolean;
  /** Which FLUJO model answers sampling requests. Required when enabled. */
  modelId?: string;
  /** Hard cap on output tokens per call, regardless of what the server asks for. */
  maxTokens?: number;
  /** Max sampling calls allowed in a rolling 60s window (runaway-loop guard). */
  maxCallsPerMinute?: number;
};

export type MCPStdioConfig = Omit<StdioServerParameters, 'env'> & MCPManagerConfig & {
  transport: 'stdio';
  /** Set for a program that answers over HTTP instead of stdio; bin/http-tool-server.mjs speaks stdio for it. */
  http?: MCPProgramHttpEndpoint;
};

/**
 * Where a program FLUJO starts answers over HTTP. `${port}` is a port of its own on every start, `${env:NAME}` a
 * variable of its environment, so a key is only ever stored there.
 */
export type MCPProgramHttpEndpoint = {
  url: string;
  type: 'streamable' | 'sse';
  headers?: Record<string, string>;
};

/**
 * The program behind `serverUrl` that the person starts by hand. Only in configs saved before FLUJO could start such
 * a program itself (`MCPStdioConfig.http`); the app form offers to hand the start over.
 */
export type MCPLaunchSpec = {
  command: string;
  args?: string[];
  env?: Record<string, EnvVarValue>;
  cwd?: string;
};

export type MCPSSEConfig = SSEClientTransportOptions & MCPManagerConfig & {
  transport: 'sse';
  serverUrl: string;
  // Custom HTTP headers sent on every request (e.g. Authorization, X-SAP-System-Id).
  // Values may be secret (masked/encrypted) or bound to a global variable (#84).
  headers?: Record<string, MCPHeaderValue>;
  /** The program the person starts by hand behind this address (#392). */
  launch?: MCPLaunchSpec;
};

export type MCPEncryptedOAuthValue = { format: 'flujo-oauth-v1'; ciphertext: string };

export type MCPStreamableConfig = StreamableHTTPClientTransportOptions & MCPManagerConfig & {
  transport: 'streamable';
  serverUrl: string;
  // Custom HTTP headers sent on every request (e.g. Authorization, X-SAP-System-Id).
  // Values may be secret (masked/encrypted) or bound to a global variable (#84).
  headers?: Record<string, MCPHeaderValue>;
  // OAuth configuration fields
  oauthClientId?: string;
  oauthClientSecret?: string;
  /** Trusted authorization issuer for a pre-registered client, supplied by the operator. */
  oauthIssuer?: string;
  oauthScopes?: string[];
  // Stored OAuth data
  oauthClientMetadata?: OAuthClientMetadata;
  oauthClientInformation?: OAuthClientInformation | MCPEncryptedOAuthValue;
  oauthTokens?: OAuthTokens | MCPEncryptedOAuthValue;
  oauthCodeVerifier?: string | MCPEncryptedOAuthValue;
  /** Opaque, single-use callback binding for an in-flight OAuth authorization. */
  oauthState?: string;
  /** Workspace which created oauthState; defense-in-depth beyond workspace-local storage. */
  oauthStateWorkspace?: string;
  oauthStateCreatedAt?: number;
  /** Discovery snapshot for this single authorization transaction, cleared with its nonce. */
  oauthStateDiscovery?: import('@modelcontextprotocol/sdk/client/auth.js').OAuthDiscoveryState;
  authorizationUrl?: string; // OAuth authorization URL when authentication is required
  /** The program the person starts by hand behind this address (#392). */
  launch?: MCPLaunchSpec;
};

export type MCPWebSocketConfig = MCPManagerConfig & {
  transport: 'websocket';
  websocketUrl: string;
};

export type MCPServerConfig = MCPStdioConfig | MCPWebSocketConfig | MCPSSEConfig | MCPStreamableConfig;

// ---------------------------------------------------------------------------
// MCP Tasks extension (SEP-2663 / spec 2026-07-28)
// Servers that support the Tasks extension may respond to tools/call with a
// task handle instead of a CallToolResult. FLUJO detects this shape, enters a
// poll loop (tasks/get), and maps tasks/cancel onto its cancellation ancestry.
// ---------------------------------------------------------------------------

/** SEP-2663 task handle returned by tools/call instead of a CallToolResult */
export interface MCPTaskHandle {
  taskId: string;
  status: 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
  /** Server-suggested poll interval in ms */
  pollInterval?: number;
  /** Present when status === 'completed' */
  result?: unknown;
  /** Present when status === 'failed' */
  error?: string;
}

/** Top-level result shape from tools/call when the server returns a task */
export interface MCPTaskCallResponse {
  task: MCPTaskHandle;
}

/**
 * Type guard: distinguishes a task-handle response from a classic CallToolResult.
 * The discriminator is the presence of a `task` object with a string `taskId`.
 */
export function isTaskCallResponse(r: unknown): r is MCPTaskCallResponse {
  return (
    typeof r === 'object' &&
    r !== null &&
    'task' in r &&
    typeof (r as MCPTaskCallResponse).task?.taskId === 'string'
  );
}

/** `errorCode` when a protected server was asked with `${global:NAME}`, which it never gets. */
export const GLOBAL_VARIABLE_NOT_SENT = 'GLOBAL_VARIABLE_NOT_SENT';

export interface MCPServiceResponse<T = unknown> {
  success: boolean;
    /** Shutdown observation only; success alone never confirms process exit. */
    shutdownReceipt?: MCPShutdownReceipt;
  data?: T;
  error?: string;
  /** Validated modern Tasks failure; never persisted in the remote-task ledger. */
  taskError?: { code: number; message: string; data?: unknown };
  /** Original downstream JSON-RPC error; operational tool results still use isError. */
  protocolError?: { code: number; data?: unknown };
  statusCode?: number;
  progressToken?: string;
  errorType?: string;
  errorCode?: string;
  requiresApproval?: boolean;
  toolName?: string;
  timeout?: number;
  requiresAuthentication?: boolean;
  /** Set on a test/connect result: the server advertises OAuth (RFC 9728), so the UI can
   * offer to authenticate rather than only hinting at a static Authorization header. */
  oauthCapable?: boolean;
}

// Using the official type from MCP SDK (the SDK exports the inferred TS type directly,
// avoiding a cross-zod-version inference mismatch).
export type MCPToolResponse = Tool;

// #15 MCP capabilities — resources & prompts. Re-export the SDK's inferred types so the
// rest of FLUJO stays decoupled from the SDK import path (mirrors MCPToolResponse above).
export type MCPResource = Resource;
export type MCPResourceTemplate = ResourceTemplate;
export type MCPReadResourceResult = ReadResourceResult;
export type MCPPrompt = Prompt;
export type MCPGetPromptResult = GetPromptResult;

export interface MCPConnectionAttempt {
  requestId: string;
  timestamp: number;
  status: 'pending' | 'success' | 'failed';
  error?: string;
}

/** A downstream OAuth authorization reported by the mcp-stdio-oauth extension. */
export interface MCPStdioOAuthAuthorization {
  /** Stable, opaque identifier supplied back to the server when authorization starts. */
  id: string;
  /** Optional provider display hint. It must not be used for security decisions. */
  provider?: string;
  /** Human-readable account/provider name, for example "Google Workspace". */
  label: string;
  /** Extension-defined state. `ready` is the only universally non-blocking state. */
  state: string;
  /** Whether a headless flow must stop until this requirement is ready. */
  blocksUnattendedUse: boolean;
  /** Optional safe-to-display explanation from the server. */
  message?: string;
}

/** Negotiated mcp-stdio-oauth readiness included with an MCP server's status. */
export interface MCPStdioOAuthStatus {
  supported: boolean;
  authorizations: MCPStdioOAuthAuthorization[];
  /** The first authorization currently preventing unattended tool execution. */
  blockingAuthorization?: MCPStdioOAuthAuthorization;
}

type WithMCPServerState<T extends MCPServerConfig> = T extends MCPServerConfig ? Omit<T, 'env'> & {
  status: 'connected' | 'disconnected' | 'error' | 'connecting' | 'initialization' | 'requires_authentication' | 'requires_approval';
  tools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
  error?: string;
  stderrOutput?: string;
  authorizationUrl?: string; // OAuth authorization URL when authentication is required
  stdioOAuth?: MCPStdioOAuthStatus;
  env: Record<string, EnvVarValue>;
} : never;

export type MCPServerState = WithMCPServerState<MCPServerConfig>;
