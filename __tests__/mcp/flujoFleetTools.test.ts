/**
 * Fleet tools of the built-in FLUJO tool server (#1890): each tool calls this FLUJO's `/api/fleet/*` routes,
 * finds a machine by name or id, and every failure comes back as readable text with what to do.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  FLEET_TOOL_NAMES, POWER_WAIT_MS, callFleetTool, fleetToolDefinitions, isFleetTool, setFleetFetchForTests,
} from '../../mcp-servers/flujo/src/fleetTools';
import { a2aToolDefinitions, callA2ATool } from '../../mcp-servers/flujo/src/a2aTools';
import { patientFetch } from '../../mcp-servers/flujo/src/patientFetch';
import { fleetToolsEnabled, withAsker } from '../../mcp-servers/flujo/src/client';
import { FLEET_TOOL_NAMES as GUARDED_TOOL_NAMES, FLEET_TOOL_SECONDS, toolTimeoutFor } from '@/backend/services/fleet/fleetCaller';
import { SHIPPED_MCP_SERVERS, createShippedServerConfig } from '@/backend/services/mcp/shippedServers';
import { fleetActionLimitMs } from '@/shared/types/fleet';
import type { MCPServerConfig } from '@/shared/types/mcp';

describe('how long a fleet tool may wait', () => {
  it('fleet_power waits longer than FLUJO works on a wake or sleep, and FLUJO lets the tool call run longer still', () => {
    expect(POWER_WAIT_MS).toBeGreaterThan(fleetActionLimitMs('wake'));
    expect(POWER_WAIT_MS).toBeGreaterThan(fleetActionLimitMs('sleep'));
    expect((FLEET_TOOL_SECONDS.fleet_power ?? 0) * 1000).toBeGreaterThan(POWER_WAIT_MS);
  });

  it('knows the same fleet tools on both sides, so none is open to work another machine started', () => {
    expect([...FLEET_TOOL_NAMES]).toEqual([...GUARDED_TOOL_NAMES]);
  });

  it('raises only the fleet tools of FLUJO\'s own tool server, and keeps a longer or switched-off limit', () => {
    const builtIn = createShippedServerConfig(SHIPPED_MCP_SERVERS.find((server) => server.packageDirectory === 'flujo')!) as MCPServerConfig;
    const other = { ...builtIn, name: 'other', source: { type: 'marketplace', id: '@someone/flujo-lookalike' } } as unknown as MCPServerConfig;
    expect(toolTimeoutFor('fleet_power', builtIn, undefined)).toBeUndefined();
    expect(toolTimeoutFor('fleet_power', builtIn, 60)).toBe(FLEET_TOOL_SECONDS.fleet_power);
    expect(toolTimeoutFor('fleet_power', builtIn, 99_999)).toBe(99_999);
    expect(toolTimeoutFor('fleet_power', builtIn, -1)).toBe(-1);
    expect(toolTimeoutFor('fleet_ask', builtIn, 60)).toBe(0);
    expect(toolTimeoutFor('fleet_machines', builtIn, undefined)).toBeUndefined();
    expect(toolTimeoutFor('a2a_invoke', builtIn, 60)).toBe(0);
    expect(toolTimeoutFor('fleet_copy', builtIn, 60)).toBe(0);
    expect(toolTimeoutFor('a2a_invoke', other, 60)).toBe(60);
    expect(toolTimeoutFor('fleet_ask', other, undefined)).toBeUndefined();
  });

  it('waits for FLUJO\'s answer over a plain request, sends the body, and stops when the wait is over', async () => {
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        if (request.url === '/never') return;
        setTimeout(() => {
          response.writeHead(202, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ method: request.method, owner: request.headers['x-flujo-owner-action'], body: JSON.parse(body) }));
        }, 200);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const answer = await patientFetch(`${base}/slow`, {
        method: 'POST', headers: { 'x-flujo-owner-action': '1', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'wake' }),
        signal: AbortSignal.timeout(10_000),
      });
      expect(answer).toMatchObject({ ok: true, status: 202 });
      expect(JSON.parse(await answer.text())).toEqual({ method: 'POST', owner: '1', body: { action: 'wake' } });
      await expect(patientFetch(`${base}/never`, { method: 'POST', headers: {}, body: '{}', signal: AbortSignal.timeout(300) })).rejects.toThrow();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const OTHER = 'm_zyxwvutsrqponmlkjihgfedcba';

const DIRECTORY = {
  machines: [
    {
      machineId: MACHINE, name: 'GPU Box', kind: 'runpod', isThis: false, state: 'online', scopesHeld: ['read', 'chat'],
      offers: {
        models: [{ id: 'q', name: 'Qwen', callAs: 'model-Qwen' }],
        agents: [{ id: 'default-agent', name: 'FLUJO', callAs: 'flow-FLUJO', isDefault: true }],
        tools: [{ name: 'github', enabled: true }, { name: 'off', enabled: false }],
      },
    },
    {
      machineId: OTHER, name: 'Laptop', kind: 'desktop', isThis: false, state: 'offline', scopesHeld: ['read'],
      problem: { code: 'PEER_UNREACHABLE', message: 'Laptop is not reachable.', action: 'Start FLUJO on it.' },
    },
  ],
};

type Call = { url: string; method: string; body?: unknown; workspace: string | null; owner: string | null; caller: string | null };
let calls: Call[];
let answers: Record<string, () => { status: number; body: unknown }>;

function answer(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

beforeEach(() => {
  calls = [];
  answers = {
    'GET /api/fleet/directory': () => ({ status: 200, body: DIRECTORY }),
  };
  setFleetFetchForTests(jest.fn(async (input: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const path = new URL(url).pathname;
    const headers = new Headers(init?.headers);
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined, workspace: headers.get('x-flujo-workspace'), owner: headers.get('x-flujo-owner-action'), caller: headers.get('x-flujo-fleet-caller') });
    const make = answers[`${method} ${path}`];
    if (!make) return answer(404, { error: `no route ${method} ${path}` });
    const { status, body } = make();
    return answer(status, body);
  }));
  process.env.FLUJO_BASE_URL = 'http://127.0.0.1:4317';
});

afterEach(() => {
  delete process.env.FLUJO_BASE_URL;
  setFleetFetchForTests(undefined);
  jest.restoreAllMocks();
});

const textOf = (result: { content: Array<{ type: string; text?: string }> }) => result.content[0].text ?? '';

describe('fleet tool definitions', () => {
  it('defines the five tools with object schemas and descriptions an agent can follow', () => {
    const tools = fleetToolDefinitions();
    expect(tools.map(tool => tool.name)).toEqual([...FLEET_TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.description!.length).toBeGreaterThan(80);
    }
    expect(tools.find(tool => tool.name === 'fleet_ask')!.inputSchema.required).toEqual(['machine', 'message']);
    expect(isFleetTool('fleet_ask')).toBe(true);
    expect(isFleetTool('flujo_list_flows')).toBe(false);
  });

  it('are not offered to a bundled workload credential, whose reviewed tool list does not include them', () => {
    const saved = { token: process.env.FLUJO_MCP_WORKLOAD_TOKEN, audience: process.env.FLUJO_MCP_WORKLOAD_AUDIENCE, workspace: process.env.FLUJO_WORKSPACE };
    process.env.FLUJO_MCP_WORKLOAD_TOKEN = `flo_mcp1_${'a'.repeat(43)}`;
    process.env.FLUJO_MCP_WORKLOAD_AUDIENCE = 'http://127.0.0.1:4317';
    process.env.FLUJO_WORKSPACE = 'default';
    try {
      jest.isolateModules(() => {
        const isolated = jest.requireActual('../../mcp-servers/flujo/src/client') as typeof import('../../mcp-servers/flujo/src/client');
        expect(isolated.fleetToolsEnabled({ NODE_ENV: 'test' })).toBe(false);
      });
    } finally {
      for (const [name, value] of [['FLUJO_MCP_WORKLOAD_TOKEN', saved.token], ['FLUJO_MCP_WORKLOAD_AUDIENCE', saved.audience], ['FLUJO_WORKSPACE', saved.workspace]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('are offered only outside worker mode', () => {
    expect(fleetToolsEnabled({ NODE_ENV: 'test' })).toBe(true);
    expect(fleetToolsEnabled({ NODE_ENV: 'test', FLUJO_WORKER_MODE: '1' })).toBe(false);
  });
});

describe('fleet_machines', () => {
  it('lists machines with what they offer and why one is not reachable', async () => {
    const result = await callFleetTool('fleet_machines', {});
    expect(result.isError).toBeUndefined();
    const listed = JSON.parse(textOf(result));
    expect(listed.machines).toEqual([
      { machine: 'GPU Box', id: MACHINE, kind: 'runpod', state: 'online', agents: ['FLUJO (default)'], models: ['Qwen'], toolServers: ['github'] },
      { machine: 'Laptop', id: OTHER, kind: 'desktop', state: 'offline', problem: 'Laptop is not reachable. What to do: Start FLUJO on it.' },
    ]);
    expect(calls[0].url).toBe('http://127.0.0.1:4317/api/fleet/directory');
    expect(calls[0].workspace).toBeTruthy();
  });

  it('says how to connect a machine when there is none', async () => {
    answers['GET /api/fleet/directory'] = () => ({ status: 200, body: { machines: [] } });
    expect(textOf(await callFleetTool('fleet_machines', {}))).toMatch(/page Machines/);
  });
});

describe('fleet_ask', () => {
  it('finds the machine by name and returns the answer with its conversation', async () => {
    answers[`POST /api/fleet/machines/${MACHINE}/ask`] = () => ({ status: 200, body: { machineId: MACHINE, asked: 'flow-FLUJO', answer: 'All done.', conversationId: 'c-1' } });
    const result = await callFleetTool('fleet_ask', { machine: 'gpu box', message: 'Run the tests', timeoutSeconds: 120 });
    expect(JSON.parse(textOf(result))).toEqual({ machine: 'GPU Box', asked: 'flow-FLUJO', answer: 'All done.', conversationId: 'c-1' });
    expect(calls[1].body).toEqual({ message: 'Run the tests', timeoutSeconds: 120 });
  });

  it('accepts a machine id and passes agent, model and conversation on', async () => {
    answers[`POST /api/fleet/machines/${MACHINE}/ask`] = () => ({ status: 200, body: { asked: 'model-Qwen', answer: 'ok' } });
    await callFleetTool('fleet_ask', { machine: MACHINE, message: 'hi', model: 'Qwen', conversationId: 'c-1' });
    expect(calls[1].body).toEqual({ message: 'hi', model: 'Qwen', conversationId: 'c-1' });
  });

  it('names its own call, so a chat that was closed meanwhile takes the answer over', async () => {
    answers[`POST /api/fleet/machines/${MACHINE}/ask`] = () => ({ status: 200, body: { asked: 'flow-FLUJO', answer: 'ok' } });
    await withAsker({ flujo: { ownerScope: 'run:1', toolCallId: 'call_1' } }, () => callFleetTool('fleet_ask', { machine: MACHINE, message: 'hi' }));
    expect(calls[1].body).toEqual({ message: 'hi', call: { run: 'run:1', toolCallId: 'call_1' } });
  });

  it('turns a refusal into readable text with what to do', async () => {
    answers[`POST /api/fleet/machines/${MACHINE}/ask`] = () => ({
      status: 502,
      body: { error: 'GPU Box could not answer.', problem: { code: 'PEER_REFUSED', message: 'GPU Box could not answer.', detail: 'Model quota exceeded', action: 'Read the reason, fix it on that machine, then ask again.' } },
    });
    const result = await callFleetTool('fleet_ask', { machine: 'GPU Box', message: 'hi' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('GPU Box could not answer. (Model quota exceeded) What to do: Read the reason, fix it on that machine, then ask again.');
  });

  it('names the linked machines when the one asked for does not exist', async () => {
    const result = await callFleetTool('fleet_ask', { machine: 'Toaster', message: 'hi' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('There is no connected machine called "Toaster"');
    expect(textOf(result)).toContain('"Laptop"');
    expect(textOf(await callFleetTool('fleet_ask', { machine: 'GPU Box' }))).toBe('Say what to ask (message).');
  });

  it('says so when FLUJO itself cannot be reached', async () => {
    setFleetFetchForTests(jest.fn(async () => { throw new TypeError('fetch failed'); }));
    const result = await callFleetTool('fleet_machines', {});
    expect(result).toMatchObject({ isError: true });
    expect(textOf(result)).toBe('fetch failed');
  });
});

describe('teams and power', () => {
  const TEAM = 'team-abc123-0123abcd';

  it('starts a team and points at fleet_team', async () => {
    answers[`POST /api/fleet/machines/${MACHINE}/teams`] = () => ({ status: 201, body: { machineId: MACHINE, teamId: TEAM, conversationId: 'c-9' } });
    const members = [{ name: 'boss', role: 'lead' }, { name: 'ada', role: 'builder', instructions: 'Write the tests.' }, { name: 'rita', role: 'reviewer' }];
    const result = JSON.parse(textOf(await callFleetTool('fleet_start_team', { machine: 'GPU Box', goal: 'Ship', members, checklist: ['green'], folder: '/work/site' })));
    expect(result).toMatchObject({ machine: 'GPU Box', teamId: TEAM, conversationId: 'c-9', next: expect.stringContaining('fleet_team') });
    expect(calls[1].body).toEqual({ goal: 'Ship', members, checklist: ['green'], folder: '/work/site' });
  });

  it('reads a team and sends it changes', async () => {
    answers[`GET /api/fleet/machines/${MACHINE}/teams/${TEAM}`] = () => ({ status: 200, body: { team: { status: 'running' } } });
    answers[`PATCH /api/fleet/machines/${MACHINE}/teams/${TEAM}`] = () => ({ status: 200, body: { team: { status: 'paused' } } });
    expect(JSON.parse(textOf(await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'status' }))).team).toEqual({ status: 'running' });
    await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'message', text: 'Focus' });
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { action: 'message', text: 'Focus' } });
    await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'pause' });
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { action: 'pause' } });
    expect(textOf(await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'explode' }))).toMatch(/must be one of: status, message/);
  });

  it('sends the owner\'s mark with every change and never with a read', async () => {
    answers[`GET /api/fleet/machines/${MACHINE}/teams/${TEAM}`] = () => ({ status: 200, body: { team: {} } });
    answers[`PATCH /api/fleet/machines/${MACHINE}/teams/${TEAM}`] = () => ({ status: 200, body: { team: {} } });
    answers[`POST /api/fleet/machines/${MACHINE}/actions`] = () => ({ status: 200, body: {} });
    await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'status' });
    await callFleetTool('fleet_team', { machine: MACHINE, teamId: TEAM, action: 'resume' });
    await callFleetTool('fleet_power', { machine: MACHINE, action: 'sleep' });
    expect(calls.map(call => [call.method, call.owner])).toEqual([
      ['GET', null], ['GET', null], ['GET', null], ['PATCH', '1'], ['GET', null], ['POST', '1'],
    ]);
  });

  it('names the linked machine whose work called the tool on every call, so FLUJO can refuse it (#1894)', async () => {
    answers[`POST /api/fleet/machines/${MACHINE}/actions`] = () => ({ status: 200, body: {} });
    await withAsker({ flujo: { fleetCaller: OTHER } }, () => callFleetTool('fleet_power', { machine: MACHINE, action: 'sleep' }));
    await withAsker({ flujo: { fleetCaller: 'not a machine' } }, () => callFleetTool('fleet_power', { machine: MACHINE, action: 'sleep' }));
    expect(calls.map(call => [call.method, call.caller])).toEqual([['GET', OTHER], ['POST', OTHER], ['GET', null], ['POST', null]]);
  });

  it('tells the agent what a team needs: one lead, one reviewer and builders, each with its own instructions', () => {
    const start = fleetToolDefinitions().find(tool => tool.name === 'fleet_start_team')!;
    const members = (start.inputSchema.properties as Record<string, { minItems: number; items: { properties: Record<string, { enum?: string[] }> } }>).members;
    expect(members.minItems).toBe(3);
    expect(members.items.properties.role.enum).toEqual(['lead', 'builder', 'reviewer']);
    expect(members.items.properties.instructions).toBeDefined();
    expect(start.description).toMatch(/exactly one lead.*exactly one reviewer.*at least one builder/);
  });

  it('wakes or puts a machine to sleep', async () => {
    answers[`POST /api/fleet/machines/${MACHINE}/actions`] = () => ({ status: 200, body: { state: 'online' } });
    const result = JSON.parse(textOf(await callFleetTool('fleet_power', { machine: 'GPU Box', action: 'wake' })));
    expect(result).toEqual({ machine: 'GPU Box', action: 'wake', result: { state: 'online' } });
    expect(calls.at(-1)!.body).toEqual({ action: 'wake' });
    expect(textOf(await callFleetTool('fleet_power', { machine: 'GPU Box', action: 'reboot' }))).toBe('The action must be wake or sleep.');
  });
});

describe('outside agents', () => {
  const agents = [
    { id: 'peer-1', name: 'Research', url: 'https://agents.example.com', card: { description: 'Reads papers', skills: [{ id: 'read', name: 'Read a paper' }] } },
  ];
  beforeEach(() => { answers['GET /api/a2a/peers'] = () => ({ status: 200, body: { peers: agents } }); });

  it('are listed with what they can do, and one is asked by its name for as long as it works', async () => {
    expect(a2aToolDefinitions().map((tool) => tool.name)).toEqual(['a2a_agents', 'a2a_invoke']);
    expect(textOf(await callA2ATool('a2a_agents', {}))).toContain('Read a paper');
    answers['POST /api/a2a/peers/peer-1/invoke'] = () => ({ status: 200, body: { text: 'Done.' } });
    const result = await callA2ATool('a2a_invoke', { peer: 'research', message: 'Read this' });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('Done.');
    expect(calls.at(-1)!.body).toEqual({ message: 'Read this' });
  });

  it('an unknown name and a refusal come back as text that says what to do', async () => {
    expect(textOf(await callA2ATool('a2a_invoke', { peer: 'Nobody', message: 'Hi' }))).toContain('a2a_agents lists them');
    answers['POST /api/a2a/peers/peer-1/invoke'] = () => ({ status: 502, body: { error: 'Research cannot be reached.' } });
    const refused = await callA2ATool('a2a_invoke', { peer: 'peer-1', message: 'Hi' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('Research cannot be reached.');
  });
});
