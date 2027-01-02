jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));
jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  ensureWorkspaceDirs: async () => undefined,
}));

import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolRequest } from '@modelcontextprotocol/sdk/types.js';
import { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { proxy } from '@/proxy';
import { currentActor, runForAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { attachRunSigns, RUN_SIGN_HEADER } from '@/backend/services/accounts/runSign';
import { issueAccountToken } from '@/backend/services/accounts/tokens';
import { accountsFilePath, mutateAccounts, resetAccountsStoreCache } from '@/backend/services/accounts/store';
import type { AccountPrincipal, AccountsFile } from '@/shared/types/accounts';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { askerHeaders, RUN_SIGN_HEADER as SERVER_RUN_SIGN_HEADER, withAsker } from '../../mcp-servers/flujo/src/client';
import { accountsFixture, ids, session, token } from './fixtures';
import { useTemporaryDataDir } from './helpers';

const HOST = '127.0.0.1:4200';
const FLUJO = { name: 'flujo', transport: 'stdio', command: 'node', args: [], disabled: false,
  source: { type: 'marketplace', id: '@mario.andreschak/mcp-flujo' } } as unknown as MCPServerConfig;

let restore: () => Promise<void>;
let clients: Client[];
/** What the app shows of a request, kept so that a test can use it again later. */
let shown: Record<string, string>;
const mode = process.env.FLUJO_EXPOSURE_MODE;

beforeEach(async () => {
  const place = await useTemporaryDataDir();
  restore = place.restore;
  for (const name of ['default-workspace', 'anna-ws', 'sales-ws', 'admin-ws']) await fs.mkdir(path.join(place.dir, 'workspaces', name), { recursive: true });
  await mutateAccounts(() => accountsFixture());
  process.env.FLUJO_EXPOSURE_MODE = 'network';
  clients = [];
});
afterEach(async () => {
  await Promise.all(clients.map(client => client.close()));
  if (mode === undefined) delete process.env.FLUJO_EXPOSURE_MODE; else process.env.FLUJO_EXPOSURE_MODE = mode;
  await restore();
});

const answered = withWorkspaceRoute(async (request: Request) => Response.json({
  workspace: getCurrentWorkspace(), actor: currentActor(), counts: assertLocalRequest(request, { strictLoopback: true }) === null,
}));

async function callFlujo(route: string, workspace: string, headers: Record<string, string>, method = 'GET') {
  const request = () => new NextRequest(`http://${HOST}${route}`, { method, headers: { host: HOST, 'x-flujo-workspace': workspace, ...headers } });
  const first = await proxy(request());
  const response = first.status === 200 ? await answered(request()) : first;
  return { status: response.status, ...(await response.json()) };
}

/** The app `flujo` in FLUJO's hands: the tool named after a route asks FLUJO for that route and says what came back. */
async function connect(config = FLUJO, onRequest?: (connection: InMemoryTransport) => Promise<void>): Promise<Client> {
  const [here, there] = InMemoryTransport.createLinkedPair();
  attachRunSigns(here, config);
  const server = new Server({ name: 'flujo', version: '1' }, { capabilities: { tools: {} } });
  const ask = ({ params }: Pick<CallToolRequest, 'params'>) => withAsker(params._meta, async () => {
    shown = askerHeaders();
    await onRequest?.(here);
    const { workspace, method } = params.arguments as { workspace: string; method?: string };
    return { content: [{ type: 'text' as const, text: JSON.stringify(await callFlujo(params.name, workspace, askerHeaders(), method)) }] };
  });
  server.setRequestHandler(CallToolRequestSchema, ask);
  server.setRequestHandler(ListToolsRequestSchema, async ({ params }) => {
    const { content } = await ask({ params: { name: '/api/mcp/flujo/tools', arguments: { workspace: 'anna-ws' }, _meta: params?._meta } });
    return { tools: [{ name: JSON.parse(content[0].text).status === 200 ? 'list_flows' : 'refused', inputSchema: { type: 'object' as const } }] };
  });
  const client = new Client({ name: 'FLUJO', version: '1' });
  clients.push(client);
  await server.connect(there);
  await client.connect(here);
  return client;
}

async function use(client: Client, workspace: string, route = '/api/mcp/flujo/flows', { from = workspace, method }: { from?: string; method?: string } = {}) {
  const result = await runWithWorkspace(from, () => client.callTool({ name: route, arguments: { workspace, method } }));
  return JSON.parse((result.content as Array<{ text: string }>)[0].text);
}
const as = <T>(principal: AccountPrincipal, work: () => Promise<T>) => runWithAccountPrincipal(principal, work);
const change = (edit: (accounts: AccountsFile) => Partial<AccountsFile>) => mutateAccounts(current => ({ ...current!, ...edit(current!) }));

const anna = session(ids.anna, 2);
const admin = session(ids.admin, 1);

describe('the app FLUJO, when people sign in', () => {
  it('both sides use the same name for the sign', () => expect(SERVER_RUN_SIGN_HEADER).toBe(RUN_SIGN_HEADER));

  it('works as the person whose chat uses it, in that workspace', async () => {
    const client = await connect();
    expect(await as(anna, () => use(client, 'anna-ws'))).toEqual({ status: 200, workspace: 'anna-ws', actor: anna, counts: true });
    expect(await as(anna, () => use(client, 'sales-ws', '/api/mcp/flujo/flows', { from: 'anna-ws' }))).toMatchObject({ status: 404 });
    expect((await as(anna, () => runWithWorkspace('anna-ws', () => client.listTools()))).tools[0].name).toBe('list_flows');
  });

  it('may do no more than that person: machines are for admins, and somebody who only looks changes nothing', async () => {
    const client = await connect();
    expect(await as(anna, () => use(client, 'anna-ws', '/api/fleet/directory'))).toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    expect(await as(admin, () => use(client, 'admin-ws', '/api/fleet/directory'))).toMatchObject({ status: 200 });
    await change(({ teams }) => ({ teams: teams.map(team => team.id !== ids.sales ? team : {
      ...team, members: team.members.map(member => member.userId === ids.ben ? { ...member, role: 'viewer' } : member),
    }) }));
    const ben = session(ids.ben, 1);
    expect(await as(ben, () => use(client, 'sales-ws'))).toMatchObject({ status: 200 });
    expect(await as(ben, () => use(client, 'sales-ws', '/api/mcp/flujo/flows', { method: 'POST' }))).toMatchObject({ status: 403, code: 'TEAM_VIEW_ONLY' });
  });

  it('works for a program that talks to an agent with the API token of that person, also one that may only use agents', async () => {
    const client = await connect();
    const { record } = issueAccountToken({ userId: ids.anna, scopes: ['openai:execute', 'mcp:access'] });
    await change(({ apiTokens }) => ({ apiTokens: [...apiTokens, record] }));
    const program = token(ids.anna, record.id, record.scopes);
    expect(await as(program, () => use(client, 'anna-ws', '/api/mcp/flujo/flows', { method: 'POST' }))).toMatchObject({ status: 200 });
    expect(await as(program, () => use(client, 'anna-ws', '/api/fleet/directory'))).toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
  });

  it('stops when that person loses their rights while the chat goes on', async () => {
    const client = await connect();
    await as(anna, async () => {
      expect(await use(client, 'sales-ws')).toMatchObject({ status: 200 });
      await change(({ teams }) => ({ teams: teams.map(team => ({
        ...team, members: team.members.map(member => member.userId === ids.anna ? { ...member, state: 'removed' as const } : member),
      })) }));
      expect(await use(client, 'sales-ws')).toMatchObject({ status: 404 });
      await change(({ users }) => ({ users: users.map(user => user.id === ids.anna ? { ...user, disabled: true } : user) }));
      expect(await use(client, 'anna-ws')).toMatchObject({ status: 401 });
    });
  });

  it('goes on with the work that runs while the list of people is gone, and nobody else gets in', async () => {
    const client = await connect();
    expect(await as(anna, () => use(client, 'anna-ws'))).toMatchObject({ status: 200 });
    await fs.rm(path.dirname(accountsFilePath()), { recursive: true, maxRetries: 10, retryDelay: 100 });
    expect(await as(anna, () => use(client, 'anna-ws'))).toMatchObject({ status: 200 });
    expect(await as(anna, () => use(client, 'admin-ws'))).toMatchObject({ status: 404 });
    expect(await callFlujo('/api/mcp/flujo/flows', 'anna-ws', {})).toMatchObject({ status: 503, code: 'ACCOUNTS_DAMAGED' });
    resetAccountsStoreCache();
    expect(await as(anna, () => use(client, 'anna-ws'))).toMatchObject({ status: 503 });
  });

  it('works in an automation for whoever set it up, else for the owner of the workspace', async () => {
    const client = await connect();
    const automation = <T>(startedBy: string | undefined, work: () => Promise<T>) => runForAutomationStarter(startedBy, work);
    expect(await automation(ids.ben, () => use(client, 'sales-ws'))).toEqual({
      status: 200, workspace: 'sales-ws', actor: { kind: 'background', startedBy: ids.ben }, counts: true,
    });
    expect(await automation(ids.ben, () => use(client, 'anna-ws'))).toMatchObject({ status: 403, code: 'STARTER_LOST_ACCESS' });
    expect(await automation(ids.ben, () => use(client, 'sales-ws', '/api/fleet/directory'))).toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    expect(await use(client, 'anna-ws')).toMatchObject({ status: 200, actor: { kind: 'background' } });
    expect(await use(client, 'anna-ws', '/api/fleet/directory')).toMatchObject({ status: 403 });
    expect(await use(client, 'admin-ws', '/api/fleet/directory')).toMatchObject({ status: 200 });
  });

  it('has a sign that is worth nothing after the answer, on other pages of FLUJO, or when made up', async () => {
    const client = await connect();
    expect(await as(anna, () => use(client, 'anna-ws', '/api/flow'))).toMatchObject({ status: 401 });
    expect(await as(admin, () => use(client, 'admin-ws', '/api/accounts/users'))).toMatchObject({ status: 401 });
    await as(anna, () => use(client, 'anna-ws'));
    expect(shown[RUN_SIGN_HEADER]).toMatch(/^[\w-]{43}$/);
    expect(await callFlujo('/api/mcp/flujo/flows', 'anna-ws', shown)).toMatchObject({ status: 401 });
    expect(await callFlujo('/api/mcp/flujo/flows', 'anna-ws', { [RUN_SIGN_HEADER]: 'a'.repeat(43) })).toMatchObject({ status: 401 });
  });

  it('has a sign that is worth nothing once its program ended by itself', async () => {
    const client = await connect(FLUJO, async connection => {
      expect(await callFlujo('/api/mcp/flujo/flows', 'anna-ws', shown)).toMatchObject({ status: 200 });
      connection.onclose?.();
    });
    await expect(as(anna, () => use(client, 'anna-ws'))).rejects.toThrow('Connection closed');
    expect(await callFlujo('/api/mcp/flujo/flows', 'anna-ws', shown)).toMatchObject({ status: 401 });
  });

  it('is the only app that gets one', async () => {
    const client = await connect({ ...FLUJO, name: 'files', source: undefined, command: 'files' } as unknown as MCPServerConfig);
    expect(await as(anna, () => use(client, 'anna-ws'))).toMatchObject({ status: 401 });
    expect(shown).toEqual({});
  });
});
