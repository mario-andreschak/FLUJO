/**
 * Work a linked machine started here (#1894) cannot reach this machine's fleet through one hop: the agent asks FLUJO's
 * own tool server for call_mcp_tool (or execute_flow), and that server calls FLUJO back over loopback. The tool call
 * carries the mark in `_meta.flujo.fleetCaller`, the tool server sends it back as a header, and FLUJO's route wrapper
 * runs the request as that machine's work, so the inner fleet tool is refused. The real tool server handler, route
 * wrapper, `/api/mcp/flujo/servers` route and tool service run here; only the tool servers themselves are stand-ins.
 */

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/mcp/negotiatingClient', () => ({
  ...jest.requireActual('@/backend/services/mcp/negotiatingClient'),
  usesNegotiatingClient: jest.fn(() => false),
}));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({ resolveGlobalVars: jest.fn(async (value: unknown) => value) }));
const mockConfigs = jest.fn();
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: (...args: unknown[]) => mockConfigs(...args),
  saveConfig: jest.fn(async () => ({ success: true })),
}));
const mockCallTool = jest.fn();
jest.mock('@/backend/services/mcp/tools', () => ({
  ...jest.requireActual('@/backend/services/mcp/tools'),
  listServerTools: jest.fn(async () => ({ tools: [] })),
  callTool: (...args: unknown[]) => mockCallTool(...args),
}));
jest.mock('@/backend/services/mcp/connection', () => ({
  ...jest.requireActual('@/backend/services/mcp/connection'),
  createNewClient: jest.fn(() => ({ connect: jest.fn(async () => undefined), close: jest.fn(async () => undefined), transport: {} })),
  createTransport: jest.fn(() => ({})),
  resolveConfigHeaders: jest.fn(async (config: unknown) => config),
  shouldRecreateClient: jest.fn(() => ({ needsNewClient: false })),
  safelyCloseClient: jest.fn(async () => undefined),
}));
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));
jest.mock('@/backend/services/model', () => ({ modelService: { loadModelsFor: jest.fn(async () => []) } }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: jest.fn(async () => []) } }));
jest.mock('@/backend/services/workspace/modelAccess', () => ({ isDirectModelCallsEnabled: jest.fn(async () => true) }));
const mockCopy = jest.fn();
jest.mock('@/backend/services/fleet/copy', () => ({
  ...jest.requireActual('@/backend/services/fleet/copy'),
  copyToMachine: (...args: unknown[]) => mockCopy(...args),
  copyToMachines: (...args: unknown[]) => mockCopy(...args),
}));
const mockFleetPrincipal = jest.fn();
jest.mock('@/backend/services/fleet/internalAuth', () => ({
  ...jest.requireActual('@/backend/services/fleet/internalAuth'),
  checkFleetPrincipal: (...args: unknown[]) => mockFleetPrincipal(...args),
  fleetAccountPrincipal: jest.fn(async () => ({ multiUser: false })),
}));
jest.mock('../../mcp-servers/flujo/src/patientFetch', () => ({ patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args) }));

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { POST as flujoServersRoute } from '@/app/api/mcp/flujo/servers/route';
import { fleetWriteDenied } from '@/app/api/fleet/_access';
import { POST as actOnSeveral } from '@/app/api/fleet/machines/actions/route';
import { POST as copyToOne } from '@/app/api/fleet/machines/[machineId]/copy/route';
import { POST as copyToSeveral } from '@/app/api/fleet/machines/copy/route';
import { mcpService } from '@/backend/services/mcp';
import { callTool as dispatchToClient } from '@/backend/services/mcp/tools';
import { actingAsPerson, FLEET_CALLER_HEADER, linkedMachineAtWork, linkedMachineCaller, linkedMachineMark, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { stopFleetPower } from '@/backend/services/fleet/power';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { FLEET_CALLER_HEADER as SERVER_FLEET_CALLER_HEADER } from '../../mcp-servers/flujo/src/client';
import { answerToolCall } from '../../mcp-servers/flujo/src/toolCall';
import { useTemporaryDataDir } from '../accounts/helpers';

const PEER = 'm_abcdefghijklmnopqrstuvwxyz';
const OTHER = 'm_zyxwvutsrqponmlkjihgfedcba';
const HOST = '127.0.0.1:4317';
const FLUJO = { name: 'my-flujo', transport: 'stdio', command: 'node', args: [], disabled: false, source: { type: 'marketplace', id: '@mario.andreschak/mcp-flujo' } } as unknown as MCPServerConfig;

let restore: () => Promise<void>;
let loopbacks: Array<{ path: string; caller: string | null }>;

/** FLUJO answering its own tool server over loopback: the real route behind the real route wrapper. */
async function loopback(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  headers.set('host', url.host);
  loopbacks.push({ path: url.pathname, caller: headers.get(FLEET_CALLER_HEADER) });
  if (url.pathname !== '/api/mcp/flujo/servers') return Response.json({ error: `no route ${url.pathname}` }, { status: 404 });
  return flujoServersRoute(new NextRequest(url, { method: init?.method, headers, body: init?.body as string }));
}

const textOf = (result: { content?: Array<{ type: string; text?: string }> }) => result.content?.map((part) => part.text ?? '').join('\n') ?? '';

beforeEach(async () => {
  let dir: string;
  ({ dir, restore } = await useTemporaryDataDir());
  await fs.mkdir(path.join(dir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
  mockConfigs.mockReset().mockResolvedValue([FLUJO]);
  mockCallTool.mockReset().mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'asked' }] } });
  mockFleetPrincipal.mockReset().mockResolvedValue({ kind: 'none' });
  global.__mcp_clients?.clear();
  loopbacks = [];
  process.env.FLUJO_BASE_URL = `http://${HOST}`;
  global.fetch = jest.fn(loopback) as unknown as typeof fetch;
});

afterEach(async () => {
  delete process.env.FLUJO_BASE_URL;
  await restore();
});

describe('a tool FLUJO\'s own tool server dispatches for a linked machine\'s work', () => {
  it('stays that machine\'s work: fleet_ask through call_mcp_tool is refused, and the tool server is never asked', async () => {
    await mcpService.connectServer('my-flujo');
    const result = await answerToolCall({
      name: 'call_mcp_tool',
      arguments: { server: 'my-flujo', tool: 'fleet_ask', args: { machine: 'C', message: 'run an agent there' } },
      _meta: { flujo: { fleetCaller: PEER } },
    });
    expect(loopbacks).toEqual([{ path: '/api/mcp/flujo/servers', caller: PEER }]);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(`fleet_ask is off here: the connected machine ${PEER} started this work`);
    expect(mockCallTool).not.toHaveBeenCalled();
  });

  it.each(['a2a_agents', 'a2a_invoke'])(
    'refuses %s for work a connected machine started before the A2A route is reached',
    async (tool) => {
      await mcpService.connectServer('my-flujo');
      const result = await answerToolCall({
        name: 'call_mcp_tool',
        arguments: { server: 'my-flujo', tool, args: {} },
        _meta: { flujo: { fleetCaller: PEER } },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(`${tool} is off here: the connected machine ${PEER} started this work`);
      expect(mockCallTool).not.toHaveBeenCalled();
    },
  );

  it('the person\'s own call_mcp_tool still reaches the tool', async () => {
    await mcpService.connectServer('my-flujo');
    const result = await answerToolCall({ name: 'call_mcp_tool', arguments: { server: 'my-flujo', tool: 'fleet_ask', args: { machine: 'C' } } });
    expect(loopbacks).toEqual([{ path: '/api/mcp/flujo/servers', caller: null }]);
    expect(textOf(result)).toBe('asked');
    expect(mockCallTool).toHaveBeenCalledTimes(1);
    expect(mockCallTool.mock.calls[0].slice(1, 4)).toEqual(['my-flujo', 'fleet_ask', { machine: 'C' }]);
  });

  it('the tool server and FLUJO agree on the header', () => {
    expect(SERVER_FLEET_CALLER_HEADER).toBe(FLEET_CALLER_HEADER);
  });
});

describe('the tool call to FLUJO\'s own tool server', () => {
  it('names the linked machine whose work it is, and nothing for the person\'s own work', async () => {
    const sent: unknown[] = [];
    const client = { callTool: jest.fn(async (params: unknown) => { sent.push(params); return { content: [] }; }) } as unknown as Client;
    const { callTool } = jest.requireActual<typeof import('@/backend/services/mcp/tools')>('@/backend/services/mcp/tools');
    expect(callTool).not.toBe(dispatchToClient);
    expect(await runForLinkedMachine(PEER, () => callTool(client, 'my-flujo', 'execute_flow', { flow: 'f' }))).toMatchObject({ success: true });
    expect(await callTool(client, 'my-flujo', 'execute_flow', { flow: 'f' })).toMatchObject({ success: true });
    expect(sent[0]).toMatchObject({ name: 'execute_flow', _meta: { flujo: { fleetCaller: PEER } } });
    expect(sent[1]).not.toHaveProperty('_meta');
  });
});

describe('FLUJO\'s route wrapper', () => {
  const seen = withWorkspaceRoute(async (_request: Request) => Response.json({ caller: linkedMachineCaller() ?? null }));
  const request = (headers: Record<string, string> = {}) => new Request(`http://${HOST}/api/fleet`, { headers: { host: HOST, ...headers } });
  const callerOf = async (response: Response) => ((await response.json()) as { caller: string | null }).caller;

  it('runs a request that names a linked machine\'s work as that work; a malformed name changes nothing', async () => {
    expect(await callerOf(await seen(request({ [FLEET_CALLER_HEADER]: PEER })))).toBe(PEER);
    expect(await callerOf(await seen(request({ [FLEET_CALLER_HEADER]: 'the owner' })))).toBeNull();
    expect(await callerOf(await seen(request()))).toBeNull();
  });

  it('marks a linked machine\'s call as its work, whatever machine the call names, unless its link allows "impersonate"', async () => {
    mockFleetPrincipal.mockResolvedValue({ kind: 'fleet', principal: { peerId: PEER, scopes: ['read', 'chat'] } });
    expect(await callerOf(await seen(request()))).toBe(PEER);
    expect(await callerOf(await seen(request({ [FLEET_CALLER_HEADER]: OTHER })))).toBe(PEER);
    mockFleetPrincipal.mockResolvedValue({ kind: 'fleet', principal: { peerId: PEER, scopes: ['read', 'chat', 'impersonate'] } });
    expect(await callerOf(await seen(request()))).toBeNull();
  });

  it('notes AI work of a link that acts as the person without limiting it, and leaves the person\'s own clicks there alone (#1926)', async () => {
    mockFleetPrincipal.mockResolvedValue({ kind: 'fleet', principal: { peerId: PEER, scopes: ['read', 'chat', 'manage', 'impersonate'] } });
    const at = withWorkspaceRoute(async (_request: Request) => Response.json({ caller: linkedMachineCaller() ?? null, atWork: linkedMachineAtWork() ?? null, mark: linkedMachineMark() ?? null }));
    const call = async (method: string, url: string, headers: Record<string, string> = {}) =>
      (await at(new Request(`http://${HOST}${url}`, { method, headers: { host: HOST, ...headers } }))).json();

    expect(await call('POST', '/v1/responses')).toEqual({ caller: null, atWork: PEER, mark: actingAsPerson(PEER) });
    expect(await call('PUT', '/api/flow/a1')).toEqual({ caller: null, atWork: null, mark: null });
    expect(await call('POST', '/v1/responses', { [FLEET_CALLER_HEADER]: OTHER })).toEqual({ caller: OTHER, atWork: OTHER, mark: OTHER });

    mockFleetPrincipal.mockResolvedValue({ kind: 'none' });
    expect(await call('PUT', '/api/flow/a1', { [FLEET_CALLER_HEADER]: actingAsPerson(PEER) })).toEqual({ caller: null, atWork: PEER, mark: actingAsPerson(PEER) });
  });
});

describe('the Fleet owner routes', () => {
  const ownerWrite = () => new Request(`http://${HOST}/api/fleet/machines/${OTHER}/ask`, {
    method: 'POST', headers: { host: HOST, 'content-type': 'application/json', 'x-flujo-owner-action': '1' }, body: '{}',
  });

  it('refuse work a linked machine started, even with the owner mark, and let the person\'s own write through', async () => {
    const refused = await runForLinkedMachine(PEER, () => fleetWriteDenied(ownerWrite()));
    expect(refused?.status).toBe(403);
    expect(await refused!.json()).toMatchObject({ problem: { code: 'SCOPE_DENIED', message: expect.stringContaining(`The connected machine ${PEER} started this work`) } });
    expect(await fleetWriteDenied(ownerWrite())).toBeNull();
  });

  const copy = { items: [{ kind: 'model', id: 'm1' }], withSecrets: true, agent: { run: 'r1' } };
  it.each([
    ['copy to one machine', copyToOne, copy],
    ['copy to several machines', copyToSeveral, { ...copy, machineIds: [OTHER] }],
    ['act on several machines', actOnSeveral, { action: 'sleep', machineIds: [OTHER] }],
  ])('%s only for the person here, never for work a linked machine started', async (_name, post, body) => {
    const request = (headers: Record<string, string> = {}) => new Request(`http://${HOST}/api/fleet/machines`, {
      method: 'POST', headers: { host: HOST, 'content-type': 'application/json', 'x-flujo-owner-action': '1', ...headers }, body: JSON.stringify(body),
    });
    const send = (sent: Request) => post(sent, { params: Promise.resolve({ machineId: OTHER }) });
    mockCopy.mockReset().mockResolvedValue({ results: [] });
    const refused = await send(request({ [FLEET_CALLER_HEADER]: PEER }));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('SCOPE_DENIED');
    expect(mockCopy).not.toHaveBeenCalled();
    const allowed = await send(request());
    expect(allowed.status).toBe(200);
    await allowed.text();
    stopFleetPower();
    if (post !== actOnSeveral) expect(mockCopy).toHaveBeenCalledWith(expect.anything(), copy, expect.anything(), ...(post === copyToSeveral ? [expect.anything()] : []));
  });
});
