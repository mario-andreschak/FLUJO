import { bundledFlujoWorkloadJsonResponse } from '@/backend/services/security/bundledFlujoWorkload';
import { mcpService } from '@/backend/services/mcp';
import { MCPServerConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { maskServerHeaders } from '@/utils/mcp/headers';
import { MCP_SIGN_IN_FIELDS } from '@/backend/services/sharedItems/secrets';
import { refusalOf } from '@/shared/refusal';

/**
 * Shared helpers for the MCP REST routes.
 *
 * These are intentionally NOT named `route.ts`, so Next.js treats this file as a
 * plain module rather than a route handler.
 */

/**
 * Build a JSON Response with the given status code.
 */
export function json(body: unknown, status = 200): Response {
  return bundledFlujoWorkloadJsonResponse(body, status);
}

/**
 * Validate a server name for use as a URL path segment (servers are addressed at
 * `/api/mcp/servers/{name}`). We only reject what genuinely breaks routing — `/`, `\`,
 * control characters, the dot-segments `.`/`..`, empty, and absurdly long names. Spaces
 * and unicode are allowed: they survive `encodeURIComponent` round-trips fine.
 *
 * Returns an error message when invalid, or `null` when the name is acceptable.
 */
export function validateServerName(name: unknown): string | null {
  if (typeof name !== 'string' || name.length === 0) {
    return 'A non-empty server name is required';
  }
  if (name.length > 200) {
    return 'Server name must be 200 characters or fewer';
  }
  if (name === '.' || name === '..') {
    return 'Server name cannot be "." or ".."';
  }
  if (/[/\\\x00-\x1f]/.test(name)) {
    return 'Server name cannot contain "/", "\\", or control characters';
  }
  return null;
}

/** A server config without its saved sign-in. The browser never gets the sign-in, so it cannot save an old one back. */
export function withoutSignIn<T extends Partial<MCPServerConfig>>(config: T): T {
  const copy = { ...config };
  for (const field of MCP_SIGN_IN_FIELDS) Reflect.deleteProperty(copy, field);
  return copy;
}

/**
 * Never let a stored OAuth client secret or sign-in reach the browser. `oauthTokens` only says
 * that somebody signed in. The client secret mirrors how model API keys are masked: a saved
 * secret is replaced with MASKED_API_KEY (which the save path interprets as "keep the existing
 * secret"), while a "${global:VAR}" binding is left intact so the edit UI can show that it's bound.
 */
export function redactServerConfig(config: MCPServerConfig): MCPServerConfig {
  if (config.transport !== 'streamable' && config.transport !== 'sse') {
    return config;
  }
  const streamable = config as MCPStreamableConfig;
  // Mask any secret custom headers (#84) — a saved secret header value never reaches the
  // browser; global-variable bindings are left intact so the editor can show "bound".
  const redacted = {
    ...withoutSignIn(streamable),
    ...(streamable.oauthTokens === undefined ? {} : { oauthTokens: { format: 'flujo-oauth-v1', ciphertext: MASKED_API_KEY } }),
    headers: maskServerHeaders(streamable.headers),
  } as MCPStreamableConfig;
  const secret = redacted.oauthClientSecret;
  if (secret && !secret.startsWith('${global:')) {
    redacted.oauthClientSecret = MASKED_API_KEY;
  }
  return redacted as MCPServerConfig;
}

/**
 * Look up a single server configuration by name.
 *
 * Returns `{ config }` when found, `{ config: undefined }` when the server does not
 * exist, or `{ error }` when the underlying config store could not be read.
 */
export async function getServerConfigByName(
  name: string
): Promise<{ config?: MCPServerConfig; error?: string }> {
  const configs = await mcpService.loadServerConfigs();

  if (!Array.isArray(configs)) {
    return refusalOf(configs, 'Failed to load server configs');
  }

  return { config: configs.find((c) => c.name === name) };
}
