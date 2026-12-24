'use strict';
// A tool server that writes down everything it does. What it did not write down when its FLUJO ends never happens.
const fs = require('node:fs');
const readline = require('node:readline');

const file = process.env.EFFECTS;
const slow = Number(process.env.TOOL_MS);
const schema = { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] };
const tools = [
  { name: 'read_it', description: 'Reads.', inputSchema: schema, annotations: { readOnlyHint: true } },
  { name: 'send_it', description: 'Sends.', inputSchema: schema, annotations: { readOnlyHint: false } },
];
// eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- a tool takes its time, so that a kill can meet it before and after its effect
const pause = () => new Promise((resolve) => setTimeout(resolve, Math.random() * slow));
const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

async function call({ name, arguments: { key } }) {
  await pause();
  fs.appendFileSync(file, `${name} ${key}\n`);
  await pause();
  return { content: [{ type: 'text', text: `${name === 'send_it' ? 'sent' : 'read'} ${key}` }] };
}

const lines = readline.createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    say({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'effects', version: '1.0.0' } } });
  } else if (method === 'tools/list') say({ id, result: { tools } });
  else if (method === 'tools/call') say({ id, result: await call(params) });
  else if (id !== undefined) say({ id, result: {} });
});
lines.on('close', () => process.exit(0));
