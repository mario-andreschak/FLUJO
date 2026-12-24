// Inspecting MCP transports: the innermost transport behind wrappers, and stdout lines that are not MCP messages.

import { inspect } from 'node:util';
import { createLogger } from '@/utils/logger';
import { formatErrorChain } from '@/utils/mcp/utils';

const log = createLogger('backend/services/mcp/index');

/** The innermost transport behind FLUJO's wrappers, which host checks inspect. */
export function transportForHostInspection(transport: unknown): unknown {
  let current = transport;
  const seen = new Set<unknown>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const inner = (current as { __flujoInnerTransport?: unknown })
      .__flujoInnerTransport;
    if (!inner) break;
    current = inner;
  }
  return current;
}


/**
 * Whether a stdio transport error means "this stdout line was not an MCP message". The
 * SDK reports a line it cannot parse this way and keeps reading the stream.
 */
export function isUnparsableStdioLine(error: Error): boolean {
  return error instanceof SyntaxError || error?.name === "ZodError" || error?.name === "$ZodError";
}

/** Everything a broken connection says about its cause. The SDK folds the cause into the message, so the chain is walked. */
export function logTransportError(serverName: string, error: unknown): void {
  log.error(`connectServer: Transport error for server ${serverName}:`);
  if (!(error instanceof Error)) {
    log.error(`Error value: ${inspect(error)} (type: ${typeof error})`);
    return;
  }
  log.error(`Error name: ${error.name}`);
  log.error(`Error message: ${error.message}`);
  log.error(`Error stack: ${error.stack}`);
  const { code } = error as { code?: unknown };
  if (code !== undefined) log.error(`Error code: ${code}`);
  log.error(`Error chain: ${formatErrorChain(error)}`);
}
