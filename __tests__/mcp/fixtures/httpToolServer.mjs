// A real MCP server that is started here but answers over HTTP, as registry packages of the kind
// "start it here, connect over HTTP" do. It listens on --port or PORT, 127.0.0.1 only.
//   --sse              the older HTTP kind (GET /sse, POST /messages)
//   START_DELAY_MS     waits before it listens, like a program that is still being downloaded
//   PID_FILE           its pid and the pid of the helper program it starts, one per line
//   NEEDED_HEADER_KEY  refuses requests without `Authorization: Bearer <value>`
//   MORE_TOOLS         names of further tools, separated by commas
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const args = process.argv.slice(2);
const port = Number(args.includes('--port') ? args[args.indexOf('--port') + 1] : process.env.PORT);
const sessions = new Map();

if (process.env.PID_FILE) {
  const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  appendFileSync(process.env.PID_FILE, `${process.pid}\n${helper.pid}\n`);
}

function toolServer() {
  const server = new Server({ name: 'http-tool-fixture', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [
    { name: 'where', description: 'Says where this server runs', inputSchema: { type: 'object', properties: {} } },
    { name: 'quit', description: 'Ends this server', inputSchema: { type: 'object', properties: {} } },
    { name: 'drop', description: 'Cuts every open connection to this server', inputSchema: { type: 'object', properties: {} } },
    ...(process.env.MORE_TOOLS ?? '').split(',').filter(Boolean).map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
  ] }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name === 'quit') process.exit(3);
    if (request.params.name === 'drop') http.closeAllConnections();
    await server.sendToolListChanged();
    return { content: [{ type: 'text', text: `port ${port}` }] };
  });
  return server;
}

async function body(request) {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text ? JSON.parse(text) : undefined;
}

const http = createServer(async (request, response) => {
  if (process.env.NEEDED_HEADER_KEY && request.headers.authorization !== `Bearer ${process.env.NEEDED_HEADER_KEY}`) {
    response.writeHead(401).end('no key');
    return;
  }
  const url = new URL(request.url, 'http://127.0.0.1');
  if (args.includes('--sse')) {
    if (url.pathname === '/sse') {
      const transport = new SSEServerTransport('/messages', response);
      sessions.set(transport.sessionId, transport);
      await toolServer().connect(transport);
    } else await sessions.get(url.searchParams.get('sessionId')).handlePostMessage(request, response);
    return;
  }
  const message = request.method === 'POST' ? await body(request) : undefined;
  let transport = sessions.get(request.headers['mcp-session-id']);
  if (!transport && message?.method === 'initialize') {
    transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (id) => { sessions.set(id, transport); } });
    await toolServer().connect(transport);
  }
  if (transport) await transport.handleRequest(request, response, message);
  else response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'No valid session' } }));
});
setTimeout(() => http.listen(port, '127.0.0.1'), Number(process.env.START_DELAY_MS ?? 0));
