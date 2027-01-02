/** @jest-environment node */
/** Programs such as Claude Desktop, Cursor or a script that use FLUJO where people sign in: their real client libraries, with the API token of a person. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Client as NewClient, StreamableHTTPClientTransport as NewTransport } from '@modelcontextprotocol/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TOKEN_SCOPES_FOR_EVERYTHING } from '@/shared/types/accountRules';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { RealChatServer } from '../helpers/realChatServer';

const ECHO = `
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } } });
  else if (method === 'tools/list') send({ id, result: { tools: [{ name: 'say', inputSchema: { type: 'object', properties: { word: { type: 'string' } } } }] } });
  else if (method === 'tools/call') send({ id, result: { content: [{ type: 'text', text: 'echo: ' + params.arguments.word }] } });
  else if (id !== undefined) send({ id, result: {} });
}).on('close', () => process.exit(0));
`;
const PASSWORD = 'seven wet stones in the river';

jest.setTimeout(180_000);
let flujo: RealChatServer;
let owner: (method: string, address: string, body?: unknown) => Promise<Response>;
let signIn: (name: string) => Promise<typeof owner>;

beforeAll(async () => {
  flujo = await RealChatServer.start();
  const folder = flujo.inDb('..', 'mcp-servers', 'echo');
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'echo.mjs');
  await fs.writeFile(program, ECHO);
  await flujo.withApps(async apps => {
    await apps.updateServerConfig('echo', {
      name: 'echo', transport: 'stdio', command: process.execPath, args: [program], rootPath: folder, disabled: false, exposeAsMcpServer: true,
    } as unknown as MCPServerConfig, { add: true });
    await apps.updateServerConfig('flujo', { exposeAsMcpServer: true });
  });
  const ask = (method: string, address: string, body?: unknown, headers: Record<string, string> = {}) => fetch(`${flujo.address}${address}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  signIn = async name => {
    const Cookie = (await ask('POST', '/api/accounts/session', { name, password: PASSWORD })).headers.get('set-cookie')!.split(';')[0];
    return (method, address, body) => ask(method, address, body, { Cookie });
  };
  await ask('POST', '/api/accounts/mode', { enabled: true, name: 'owner', password: PASSWORD });
  owner = await signIn('owner');
});
afterAll(() => flujo.close());

const tokenOf = async (person: typeof owner, scopes?: readonly string[]) => (await (await person('POST', '/api/accounts/tokens', { label: 'Cursor', scopes })).json()) as { token: string; record: { id: string } };

const PROGRAMS = {
  'a program of today': (address: URL, headers: Record<string, string>) => {
    const client = new Client({ name: 'cursor', version: '1' });
    return client.connect(new StreamableHTTPClientTransport(address, { requestInit: { headers } })).then(() => client);
  },
  'a program with the newest protocol': (address: URL, headers: Record<string, string>) => {
    const client = new NewClient({ name: 'cursor', version: '2' }, { versionNegotiation: { mode: { pin: '2026-07-28' } }, capabilities: {} });
    return client.connect(new NewTransport(address, { requestInit: { headers } })).then(() => client);
  },
};

describe.each(Object.entries(PROGRAMS))('where people sign in, %s', (_program, connect) => {
  const open: { close(): Promise<void> }[] = [];
  const at = async (address: string, token?: string) => {
    const client = await connect(new URL(address, flujo.address), token ? { Authorization: `Bearer ${token}` } : {});
    open.push(client);
    const { tools } = await client.listTools();
    return {
      tools: tools.map(({ name }) => name),
      use: async (name: string, args: Record<string, unknown>) => {
        const { content, isError = false } = await client.callTool({ name, arguments: args });
        return { says: JSON.stringify(content), isError };
      },
    };
  };
  afterEach(async () => { await Promise.all(open.splice(0).map(client => client.close().catch(() => undefined))); });

  it('uses the agents and the apps that are open for programs, and nothing that changes FLUJO', async () => {
    const { token, record } = await tokenOf(owner);
    const agents = await at('/mcp-flows', token);
    expect(agents.tools).toContain('agent');
    expect(agents.tools).not.toContain('create_flow');
    expect(await agents.use('agent', { input: 'Say that you are done.' })).toEqual({ says: expect.stringContaining('Done.'), isError: false });
    expect(await agents.use('create_flow', { name: 'Mine' })).toEqual({ says: expect.stringContaining('may not change FLUJO'), isError: true });
    const app = await at('/mcp-proxy/echo', token);
    expect(await app.use('say', { word: 'hello' })).toEqual({ says: expect.stringContaining('echo: hello'), isError: false });
    await expect(at('/mcp-proxy/flujo', token)).rejects.toThrow();

    await owner('DELETE', '/api/accounts/tokens', { id: record.id });
    for (const address of ['/mcp-flows', '/mcp-proxy/echo']) await expect(at(address, token)).rejects.toThrow();
  });

  it('does everything its person may do once its token says so', async () => {
    const { token } = await tokenOf(owner, TOKEN_SCOPES_FOR_EVERYTHING);
    const agents = await at('/mcp-flows', token);
    expect(agents.tools).toEqual(expect.arrayContaining(['agent', 'create_flow']));
    expect(await agents.use('list_flow_building_blocks', {})).toMatchObject({ isError: false });
  });

  it('gets in with nothing but a token, and reaches only the workspaces of its person', async () => {
    await expect(at('/mcp-flows')).rejects.toThrow();
    const name = `anna-${open.length}-${Object.values(PROGRAMS).indexOf(connect)}`;
    await owner('POST', '/api/accounts/users', { name, displayName: name, password: PASSWORD });
    const { token } = await tokenOf(await signIn(name), TOKEN_SCOPES_FOR_EVERYTHING);
    expect((await at('/mcp-flows', token)).tools).not.toContain('agent');
    for (const address of ['/mcp-flows', '/mcp-proxy/echo']) await expect(at(`${address}?workspace=default-workspace`, token)).rejects.toThrow();
  });
});

it('says in one sentence why a program may not change FLUJO', async () => {
  const { token } = await tokenOf(owner);
  const answer = await fetch(`${flujo.address}/mcp-proxy/flujo`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
  expect(answer.status).toBe(403);
  expect(await answer.json()).toEqual({ code: 'TOKEN_SCOPE_MISSING', error: expect.stringContaining('may not change FLUJO') });
});
