// Stand-ins for the eval: an MCP server that only lists the case set's tools (a comparison
// answers every MCP call from the case, so none reaches it), and, for the dry run, a model
// that knows each case and does exactly what passes it. The dry run therefore checks the
// runner, the flows and the case set, never a model.
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export const STUB_KEY = 'harness-eval-stub-key';

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return server.address().port;
}

async function body(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  const raw = Buffer.concat(parts);
  return raw.length ? JSON.parse(raw.toString('utf8')) : undefined;
}

export async function startStubMcp(tools) {
  const sessions = new Map();
  let calls = 0;
  const server = http.createServer(async (request, response) => {
    try {
      const message = await body(request);
      let session = sessions.get(request.headers['mcp-session-id']);
      if (!session && message?.method === 'initialize') {
        const mcp = new Server({ name: 'harness-eval', version: '1.0.0' }, { capabilities: { tools: {} } });
        mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
        mcp.setRequestHandler(CallToolRequestSchema, () => {
          calls++;
          return { content: [{ type: 'text', text: 'The eval server never runs tools.' }], isError: true };
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, enableJsonResponse: true });
        await mcp.connect(transport);
        session = { mcp, transport };
      }
      if (!session) {
        response.writeHead(request.method === 'GET' ? 405 : 404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }));
        return;
      }
      await session.transport.handleRequest(request, response, message);
      if (session.transport.sessionId) sessions.set(session.transport.sessionId, session);
    } catch {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    /** Calls that reached the server: always 0 when comparisons answer from the case. */
    calls: () => calls,
    close: async () => {
      for (const session of sessions.values()) await session.transport.close().catch(() => undefined);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const text = (content) => (typeof content === 'string' ? content : Array.isArray(content)
  ? content.map((part) => part?.text ?? '').join('') : '');

/**
 * The offered name of a tool: its own name, FLUJO's `mcp_<tool>_<hash>` spelling, or the
 * `<server>_<tool>` name a provider gets on the wire.
 */
function offered(tools, wanted) {
  return tools.find((name) => name === wanted || new RegExp(`^mcp_${wanted}_[a-z0-9]+$`).test(name)
    || new RegExp(`^[a-z0-9-]+_${wanted}$`).test(name));
}

function argumentsFor(tool, schema, item, messages) {
  if (tool === 'search_tools') return {};
  if (tool === 'read_resource') {
    const uri = messages.map((message) => text(message.content)).join('\n').match(/flujo:\/\/run\/[^\s"'`)\]]+/)?.[0];
    return { uri };
  }
  if (tool.startsWith('handoff_to_') || tool.startsWith('call_subflow_') || tool.startsWith('start_subflow_')) {
    return { prompt: item.input, task: item.input };
  }
  const args = {};
  for (const [name, spec] of Object.entries(schema?.properties ?? {})) {
    if ((schema.required ?? []).includes(name)) args[name] = spec.enum?.[0] ?? (spec.type === 'number' ? 1 : spec.type === 'boolean' ? true : 'x');
  }
  return args;
}

/**
 * Plays each case perfectly: calls its expected tools in order (a tool search first finds
 * the next one), then answers with every required phrase. A step that cannot see the case
 * (the isolated writer) gets its brief, which holds those phrases, and repeats it.
 */
export function oracleTurn(cases, request) {
  const messages = request.messages ?? [];
  const tools = (request.tools ?? []).map((tool) => tool.function?.name).filter(Boolean);
  const schemas = Object.fromEntries((request.tools ?? []).map((tool) => [tool.function?.name, tool.function?.parameters]));
  const users = messages.filter((message) => message.role === 'user').map((message) => text(message.content));
  const item = cases.find((candidate) => users.some((said) => said.includes(candidate.input)));
  const done = messages.flatMap((message) => message.tool_calls ?? []).map((call) => call.function?.name);
  if (!item) {
    const brief = users.at(-1) ?? '';
    return { say: /reply with the word ready/i.test(brief) ? 'ready' : brief };
  }
  const expected = item.expectedTools ?? [];
  const called = (wanted) => done.some((name) => name && offered([name], wanted));
  const search = (wanted) => ({ call: { name: 'search_tools', args: { query: wanted.replaceAll('_', ' ') } } });
  for (let index = 0; index < expected.length; index++) {
    const wanted = expected[index];
    if (called(wanted)) continue;
    if (wanted === 'search_tools') {
      if (tools.includes('search_tools')) return search(expected[index + 1] ?? '');
      continue;
    }
    const name = offered(tools, wanted);
    if (name) return { call: { name, args: argumentsFor(wanted, schemas[name], item, messages) } };
    if (tools.includes('search_tools') && done.at(-1) !== 'search_tools') return search(wanted);
  }
  return { say: (item.required ?? []).join(' ') || 'Done.' };
}

export async function startOracleModel(cases) {
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    try {
      const message = await body(request);
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ object: 'list', data: [{ id: 'oracle', object: 'model' }] }));
        return;
      }
      requests++;
      const turn = oracleTurn(cases, message);
      const calls = turn.call ? [{ id: `call_${requests}`, type: 'function', function: { name: turn.call.name, arguments: JSON.stringify(turn.call.args) } }] : undefined;
      const prompt = Math.ceil(JSON.stringify(message.messages ?? []).length / 4);
      const completion = {
        id: `oracle-${requests}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: message.model,
        choices: [{ index: 0, finish_reason: calls ? 'tool_calls' : 'stop', logprobs: null,
          message: { role: 'assistant', content: calls ? null : turn.say, refusal: null, ...(calls ? { tool_calls: calls } : {}) } }],
        usage: { prompt_tokens: prompt, completion_tokens: 10, total_tokens: prompt + 10 },
      };
      if (message.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const delta = calls ? { role: 'assistant', tool_calls: calls.map((call, index) => ({ index, ...call })) } : { role: 'assistant', content: turn.say };
        response.write(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: completion.choices[0].finish_reason }] })}\n\n`);
        response.end('data: [DONE]\n\n');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(completion));
    } catch {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'The dry-run model could not answer this request.' } }));
    }
  });
  const port = await listen(server);
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests: () => requests,
    close: async () => { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); },
  };
}
