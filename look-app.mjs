import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const ways = { 'as it is': {}, 'channel default': { FLUJO_BROWSER_CHANNEL: 'default' }, 'headed': { FLUJO_BROWSER_HEADED: 'true' } };
const line = (value) => JSON.stringify(value).slice(0, 420);
for (const [name, env] of Object.entries(ways)) for (const round of [1, 2]) {
  const client = new Client({ name: 'look', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['mcp-servers/browser/dist/index.js'], env: { ...process.env, FLUJO_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'look-')), ...env }, stderr: 'inherit' }));
    const call = (tool, args = {}) => client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300000 });
    const opened = await call('browser_open'); const first = opened.structuredContent.sessionId;
    console.log(`LOOK ${name} ${round} | opened ${line(opened.structuredContent)}`);
    for (const wait of round === 2 ? [0, 3000] : [0]) {
      await new Promise((r) => setTimeout(r, wait));
      const one = await call('browser_screenshot', { timeoutMs: 60000 });
      console.log(`LOOK ${name} ${round} | alone after ${wait} | ${one.isError ? line(one.structuredContent) : `PICTURE ${one.structuredContent.bytes}`}`);
    }
    await call('browser_open');
    for (const sessionId of [undefined, first]) for (let n = 1; n <= 6; n++) {
      const at = Date.now();
      const shot = await call('browser_screenshot', { timeoutMs: 60000, ...(sessionId ? { sessionId } : {}) });
      console.log(`LOOK ${name} ${round} | ${sessionId ? 'first' : 'second'} | try ${n} | ${Date.now() - at} ms | ${shot.isError ? line(shot.structuredContent) : `PICTURE ${shot.structuredContent.bytes}`}`);
      if (!shot.isError) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (round === 1) console.log(`LOOK ${name} | ${line((await call('browser_diagnostics')).structuredContent)}`);
  } catch (error) { console.log(`LOOK ${name} ${round} | ${String(error.message).slice(0, 300)}`); }
  finally { await client.close().catch(() => {}); }
}
