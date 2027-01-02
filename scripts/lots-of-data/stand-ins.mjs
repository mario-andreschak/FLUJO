#!/usr/bin/env node
// One small server that plays everything a seeded FLUJO talks to: the AI models of stub-model.mjs under /v1 and any
// number of connected apps under /apps/<name>, so 200 apps need no process of their own.
import { BOARD, askBoard } from '../documentation-fixture/cafe-board.mjs';
import { startStubModel, json, send } from '../first-journey/stub-model.mjs';

const tools = (app) => ['find', 'read', 'write', 'list', 'send'].map((verb) => ({
  name: `${verb}_${app.replaceAll('-', '_')}`,
  description: `Stand-in tool: ${verb}s things in ${app}.`,
  inputSchema: { type: 'object', properties: { what: { type: 'string', description: 'What to look for' } } },
}));

function answer(app, { method, params }) {
  const ofBoard = app === BOARD ? askBoard(method, params) : undefined;
  if (ofBoard) return ofBoard;
  switch (method) {
    case 'initialize':
      return { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: app, version: '1.0.0' } };
    case 'ping': return {};
    case 'tools/list': return { tools: tools(app) };
    case 'tools/call': return { content: [{ type: 'text', text: `${app} did "${params?.name}".` }] };
    default: return undefined;
  }
}

/** An app whose name starts with "sign-in" asks for a login, one that starts with "broken" answers with an error. */
export async function serveApps(url, request, response) {
  const app = /^\/apps\/([a-z0-9-]+)$/.exec(url.pathname)?.[1];
  if (!app) return false;
  if (app.startsWith('sign-in')) response.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
  else if (app.startsWith('broken')) send(response, 500, { error: 'This stand-in app is out of order, as asked.' });
  else if (request.method !== 'POST') response.writeHead(405, { Allow: 'POST' }).end();
  else {
    const message = await json(request);
    if (message?.id === undefined) response.writeHead(202).end();
    else {
      const result = answer(app, message);
      send(response, 200, {
        jsonrpc: '2.0', id: message.id, ...(result ? { result } : { error: { code: -32601, message: `Method not found: ${message.method}` } }),
      });
    }
  }
  return true;
}

export const startStandIns = (options) => startStubModel({ ...options, serve: serveApps });

if (import.meta.main ?? process.argv[1]?.endsWith('stand-ins.mjs')) {
  const { url } = await startStandIns({ port: Number(process.argv[2] ?? 0) });
  console.log(`Stand-ins ready at ${url}.`);
}
