// Stdio MCP server whose `fleet_ask` asks the FLUJO at FLUJO_ADDRESS to ask a linked machine, as the FLUJO tool server does.
import { createInterface } from 'node:readline';

const { FLUJO_ADDRESS, MACHINE } = process.env;
const write = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

async function ask({ arguments: { message }, _meta: { flujo: { ownerScope, toolCallId } } }) {
  const answer = await fetch(new URL(`/api/fleet/machines/${MACHINE}/ask`, FLUJO_ADDRESS), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-flujo-owner-action': '1' },
    body: JSON.stringify({ message, agent: 'flow-Agent', call: { run: ownerScope, toolCallId } }),
  });
  const { answer: text, problem } = await answer.json();
  return { content: [{ type: 'text', text: text ?? problem.message }], ...(text === undefined ? { isError: true } : {}) };
}

createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    write({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fleet-ask', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    write({ id, result: { tools: [{ name: 'fleet_ask', inputSchema: { type: 'object', properties: { message: { type: 'string' } } } }] } });
  } else if (method === 'tools/call') {
    write({ id, result: await ask(params) });
  } else if (id !== undefined) {
    write(method === 'ping' ? { id, result: {} } : { id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
