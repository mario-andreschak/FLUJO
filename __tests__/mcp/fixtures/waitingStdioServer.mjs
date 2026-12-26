// Real stdio MCP server for an app that is at work. It writes its pid to PID_FILE when it starts.
// `wait` answers with that pid once the file in its argument `until` exists, `stop` ends the program without an answer.
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

appendFileSync(process.env.PID_FILE, `${process.pid}\n`);
const write = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const answer = (id, result) => write({ id, result });
const say = (id, text) => answer(id, { content: [{ type: 'text', text }] });

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') answer(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'waiting', version: '1.0.0' } });
  else if (method === 'tools/list') answer(id, { tools: ['wait', 'stop'].map(name => ({ name, inputSchema: { type: 'object', properties: { until: { type: 'string' } } } })) });
  else if (method === 'tools/call' && params.name === 'stop') process.exit(1);
  else if (method === 'tools/call') {
    const { until } = params.arguments ?? {};
    const look = () => { if (!until || existsSync(until)) say(id, String(process.pid)); else setTimeout(look, 20); };
    look();
  } else if (method === 'ping') answer(id, {});
  else if (id !== undefined) write({ id, error: { code: -32601, message: 'Method not found' } });
}).on('close', () => process.exit(0));
