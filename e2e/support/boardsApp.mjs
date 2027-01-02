import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const MODES = ['inline', 'pip', 'fullscreen'];
const VIEWS = {
  'ui://boards/board': { name: 'Board', description: 'All cards of this week in columns.' },
  'ui://boards/chart': { name: 'Chart', description: 'Draws how a number changed.' },
  'ui://boards/notes': { name: 'Notes', description: 'A page to write on.' },
};
const topic = { type: 'string', title: 'Topic' };
const TOOLS = [
  { name: 'show_board', title: 'Show the board', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { topic } }, view: 'ui://boards/board' },
  { name: 'add_card', title: 'Add a card', inputSchema: { type: 'object', required: ['topic'], properties: { topic } }, view: 'ui://boards/board' },
  { name: 'draw_chart', title: 'Draw a chart', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', required: ['weeks'], properties: { weeks: { type: 'integer' } } }, view: 'ui://boards/chart' },
  { name: 'board_moved', title: 'A card moved', isOfView: true, inputSchema: { type: 'object', required: ['topic'], properties: { topic } }, view: 'ui://boards/board' },
].map(({ view, isOfView, ...tool }) => ({ ...tool, _meta: { ui: { resourceUri: view, ...(isOfView ? { visibility: ['app'] } : {}) } } }));

/** A page somebody works in: it counts clicks, holds words, and says what it was told. Only a page that goes on keeps them. */
const pageOf = ({ name }, origin) => `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title>
<style>
body{box-sizing:border-box;min-height:300px;margin:0;padding:14px;font:15px system-ui;background:#fff;color:#1b1f24}
button,input{min-height:34px;margin:0 6px 8px 0;font:inherit}h1{margin:0 0 10px;font-size:19px}p{margin:6px 0}
</style>
<h1>${name}</h1>
<button id="count">Clicked 0 times</button><label>Words <input id="words"></label>
<p>Shows: <output id="shows">nothing</output></p><p>Place: <output id="place">unknown</output></p>
<button id="say">Say it in the chat</button><button id="tell">Tell it with the next message</button>
${MODES.map(mode => `<button data-mode="${mode}">Ask for ${mode}</button>`).join('')}
<script>
const life = crypto.randomUUID();
const ask = new Map();
const byId = id => document.getElementById(id);
const post = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const request = (method, params) => new Promise(resolve => { const id = crypto.randomUUID(); ask.set(id, resolve); post({ id, method, params }); });
const note = event => fetch('${origin}/note', { method: 'POST', body: JSON.stringify({ life, name: '${name}', event }), keepalive: true });
const text = words => ({ content: [{ type: 'text', text: words }] });
let clicks = 0;
byId('count').onclick = () => { clicks += 1; byId('count').textContent = 'Clicked ' + clicks + ' times'; };
byId('say').onclick = () => request('ui/message', { role: 'user', ...text('${name} says: ' + byId('words').value) });
byId('tell').onclick = () => request('ui/update-model-context', text('${name} knows: ' + byId('words').value));
for (const button of document.querySelectorAll('[data-mode]')) {
  button.onclick = () => request('ui/request-display-mode', { mode: button.dataset.mode });
}
const placeIs = context => { if (context?.displayMode) byId('place').textContent = context.displayMode; };
addEventListener('message', ({ source, data }) => {
  if (source !== parent || data?.jsonrpc !== '2.0') return;
  if (ask.has(data.id)) { ask.get(data.id)(data.result); ask.delete(data.id); return; }
  if (data.method === 'ui/notifications/tool-result') byId('shows').textContent = data.params.content[0].text;
  if (data.method === 'ui/notifications/host-context-changed') placeIs(data.params);
  if (data.method === 'ping') post({ id: data.id, result: {} });
  if (data.method === 'ui/resource-teardown') note('ended').then(() => post({ id: data.id, result: {} }));
});
note('began');
request('ui/initialize', {
  appInfo: { name: '${name}', version: '1.0.0' }, protocolVersion: '2026-01-26',
  appCapabilities: { availableDisplayModes: ${JSON.stringify(MODES)} },
}).then(({ hostContext }) => {
  placeIs(hostContext);
  post({ method: 'ui/notifications/initialized', params: {} });
  post({ method: 'ui/notifications/size-changed', params: { height: 320 } });
});
</script></html>`;

/** An app with three views. `calls` are the calls of its tools, `lives` the pages it has running, by the name of the view. */
export async function startBoardsApp(port = 0) {
  const calls = [];
  const lives = new Map();
  let origin;
  let refusal;
  const serverFor = () => {
    const server = new Server({ name: 'boards', version: '1.0.0' }, {
      capabilities: { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
    });
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));
    server.setRequestHandler(ListResourcesRequestSchema, () => ({
      resources: Object.entries(VIEWS).map(([uri, view]) => ({ uri, ...view, mimeType: 'text/html;profile=mcp-app' })),
    }));
    server.setRequestHandler(ReadResourceRequestSchema, ({ params: { uri } }) => ({
      contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: pageOf(VIEWS[uri], origin), _meta: { ui: { csp: { connectDomains: [origin] } } } }],
    }));
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      calls.push(params);
      if (refusal) throw new Error(refusal);
      const { topic: asked, weeks } = params.arguments ?? {};
      const what = asked ?? (weeks ? `${weeks} weeks` : 'everything');
      return { content: [{ type: 'text', text: `${what}, number ${calls.length}` }] };
    });
    return server;
  };
  const http = createServer(async (request, response) => {
    response.setHeader('access-control-allow-origin', '*');
    if (request.url === '/note') {
      const { life, name, event } = await json(request);
      if (event === 'began') lives.set(life, name);
      else lives.delete(life);
      response.end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = serverFor();
    response.once('close', () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(request, response, await json(request));
  });
  await new Promise(resolve => { http.listen(port, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${http.address().port}`;
  return {
    url: `${origin}/mcp`,
    calls,
    lives,
    /** Its tools say no with these words until the returned function is called. */
    refuse(words) {
      refusal = words;
      return () => { refusal = undefined; };
    },
    async close() {
      http.closeAllConnections();
      await new Promise(resolve => { http.close(resolve); });
    },
  };
}
