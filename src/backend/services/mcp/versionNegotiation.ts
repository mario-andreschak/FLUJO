import { SdkError, SdkErrorCode, type VersionNegotiationOptions } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';

/**
 * Protocol negotiation, as the 2026-07-28 specification asks: send
 * `server/discover` first, use the stateless protocol when the server answers
 * it, and fall back to the classic `initialize` on any other reply or silence.
 *
 * The SDK only falls back for some replies. Older servers also answer the
 * question with HTTP 500, with nothing, or by closing the connection, and some
 * local ones quit. FLUJO then connects once more at once with the classic
 * handshake and remembers the server when that works. The memory heals itself:
 * a classic connect that fails forgets the server, so the next one asks again.
 *
 * The SDK probes its own base stdio class on a hidden second process. That
 * process would skip FLUJO's isolation, host checks and process tracking, so
 * FLUJO hands the SDK a subclass, which the SDK probes in place.
 */

const log = createLogger('backend/services/mcp/versionNegotiation');

export class InPlaceProbeStdioClientTransport extends StdioClientTransport {}

/** Long enough for a first `npx` start; a silent old server costs this once per start. */
export const STDIO_PROBE_TIMEOUT_MS = 20_000;

/** Only bounds memory: a forgotten server is simply asked again on its next start. */
const MAX_REMEMBERED_CLASSIC_SERVERS = 512;

const classicServers = new Set<string>();
const pendingClassicRetries = new Set<string>();

type ServerIdentity = Pick<MCPServerConfig, 'name' | 'transport'>
  & { command?: string; args?: string[]; cwd?: string; rootPath?: string; serverUrl?: string };

function identity(config: ServerIdentity): string {
  return JSON.stringify([config.name, config.serverUrl ?? '', config.command ?? '', config.args ?? [], config.cwd ?? config.rootPath ?? '']);
}

export function versionNegotiation(config: ServerIdentity): VersionNegotiationOptions {
  if (classicServers.has(identity(config))) return { mode: 'legacy' };
  return config.transport === 'stdio' ? { mode: 'auto', probe: { timeoutMs: STDIO_PROBE_TIMEOUT_MS } } : { mode: 'auto' };
}

/** The question itself failed. A server that asks for a sign-in has answered it. */
function isProbeFailure(error: unknown): boolean {
  return SdkError.isInstance(error)
    && error.code !== SdkErrorCode.ClientHttpAuthentication
    && error.message.startsWith('Version negotiation');
}

/** The connection test gave up waiting; a server that says nothing to the question looks like this. */
export class ConnectionTestTimeoutError extends Error {}

/**
 * Record what a failed connect says about the server. One that failed on the
 * question is remembered and gets one immediate classic connect (see
 * {@link takeClassicHandshakeRetry}); a classic connect that failed is forgotten.
 */
export function noteConnectFailure(config: ServerIdentity, error: unknown): void {
  const key = identity(config);
  if (classicServers.delete(key)) return;
  const silent = error instanceof ConnectionTestTimeoutError && config.transport !== 'stdio';
  if (!silent && !isProbeFailure(error)) return;
  if (classicServers.size >= MAX_REMEMBERED_CLASSIC_SERVERS) {
    classicServers.delete(classicServers.values().next().value!);
  }
  classicServers.add(key);
  pendingClassicRetries.add(config.name);
  log.info(`MCP server ${config.name} did not answer server/discover; connecting again with the classic handshake`);
}

/** One-shot: true once after {@link noteConnectFailure} remembered this server. */
export function takeClassicHandshakeRetry(serverName: string): boolean {
  return pendingClassicRetries.delete(serverName);
}

export function forgetVersionNegotiationForTests(): void {
  classicServers.clear();
  pendingClassicRetries.clear();
}
