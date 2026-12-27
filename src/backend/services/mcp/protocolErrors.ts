import { JsonRpcResponseError } from '@modelcontextprotocol/ext-tasks/client';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { ProtocolError, SdkError, SdkErrorCode } from '@modelcontextprotocol/client';

const DECLINED_CODES = new Set([-32601, -32602]);

/**
 * The answer of an HTTP server that declines one request ("method not found", "invalid params") with an
 * HTTP error status. The SDK reports it like a failed connection, but the connection works.
 */
function declinedOverHttp(error: unknown): { code: number; data?: unknown } | undefined {
  const text = error instanceof Error && /Error POSTing to endpoint[^:]*: (\{[\s\S]*\})\s*$/.exec(error.message)?.[1];
  if (!text) return undefined;
  try {
    const { jsonrpc, error: answer } = JSON.parse(text) as { jsonrpc?: string; error?: { code: number; data?: unknown } };
    return jsonrpc === '2.0' && answer && DECLINED_CODES.has(answer.code)
      ? { code: answer.code, ...(answer.data === undefined ? {} : { data: answer.data }) } : undefined;
  } catch {
    return undefined;
  }
}

/** Wire errors retain their numeric code/data across both supported SDK generations. */
export function mcpProtocolError(error: unknown): { code: number; data?: unknown } | undefined {
  return error instanceof McpError || error instanceof ProtocolError || error instanceof JsonRpcResponseError
    ? { code: error.code, ...(error.data === undefined ? {} : { data: error.data }) } : declinedOverHttp(error);
}

export function isMcpRequestTimeout(error: unknown): boolean {
  return (error instanceof McpError && error.code === ErrorCode.RequestTimeout)
    || (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout);
}

const BROKEN_ON_THE_WAY = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);

/** The connection broke while a request was on its way, so the server may have done what was asked. */
export function brokeDuringRequest(error: unknown): boolean {
  if (error instanceof SdkError) return error.code === SdkErrorCode.ConnectionClosed;
  // Servers use this code for errors of their own too; only the SDK says "Connection closed" with it.
  if (error instanceof McpError || error instanceof ProtocolError) return error.code === ErrorCode.ConnectionClosed && error.message.endsWith('Connection closed');
  return error instanceof TypeError && error.cause instanceof Error && BROKEN_ON_THE_WAY.has(String((error.cause as NodeJS.ErrnoException).code));
}

export function mcpErrorStatus(code: number): number {
  return code === -32601 ? 404 : code === -32602 || code === -32600 ? 400 : 500;
}
