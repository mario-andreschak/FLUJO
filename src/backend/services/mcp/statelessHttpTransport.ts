import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { answerAndClose } from './answerEnd';

/**
 * Handle one request with a fresh stateless MCP transport.
 *
 * Next route handlers already use Web Request/Response objects, so using the
 * SDK's Web-standard transport avoids a Web -> Node -> Web conversion. Besides
 * being redundant, fetch-to-node's response bridge can emit `finish` after its
 * ReadableStream has been cancelled and throw ERR_INVALID_STATE from a late
 * controller.close() callback.
 *
 * A tool call is answered as an event stream: an agent or a slow app may take
 * minutes, and callers give up on a line that stays silent for so long. The
 * stream opens at once, stays alive and carries the progress of the tool.
 */
export async function handleStatelessMcpRequest(server: Server, request: Request): Promise<Response> {
  const parsedBody: unknown = await request.clone().json().catch(() => undefined);
  const isToolCall = [parsedBody].flat().some(callsTool);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: !isToolCall,
  });

  return answerAndClose(isToolCall, async () => {
    await server.connect(transport);
    return transport.handleRequest(request, parsedBody === undefined ? undefined : { parsedBody });
  },
  // Server owns the transport after connect(), so this is the only close call
  // needed. The Web transport guards cancellation/close races internally.
  () => server.close().catch(() => undefined));
}

function callsTool(message: unknown): boolean {
  return typeof message === 'object' && message !== null && 'method' in message && message.method === 'tools/call';
}
