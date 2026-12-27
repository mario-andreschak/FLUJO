import { createMcpHandler, type McpHttpHandler, type McpServerFactory } from '@modelcontextprotocol/server';
import { answerAndClose } from './answerEnd';

interface ModernAnswerOptions {
  maxRequestBodySize: number;
  answer?: (handler: McpHttpHandler) => Promise<Response>;
}

/** Whether a 2026-07-28 request calls a tool. The SDK refuses a routing header that disagrees with the body. */
export function callsModernTool(request: Request): boolean {
  return request.headers.get('mcp-method')?.trim() === 'tools/call';
}

/**
 * Serves one 2026-07-28 request with a server of its own. A tool call is answered as an event stream, for the reason
 * that statelessHttpTransport.ts gives for older clients.
 */
export async function answerModernRequest(
  request: Request,
  factory: McpServerFactory,
  { maxRequestBodySize, answer = handler => handler.fetch(request) }: ModernAnswerOptions,
): Promise<Response> {
  const isToolCall = callsModernTool(request);
  const handler = createMcpHandler(factory, {
    legacy: 'reject', maxRequestBodySize, responseMode: isToolCall ? 'sse' : 'auto',
  });
  return answerAndClose(isToolCall, () => answer(handler), () => handler.close());
}
