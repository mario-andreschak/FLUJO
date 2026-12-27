/**
 * Work a linked machine set going here (#1894) never gets this machine's fleet tools: an agent run behind
 * `/v1/chat/completions`, a team member's turn, or a team that machine started. The fleet tools act with this
 * machine's own links, so a machine with only "models" or "chat" could otherwise reach this machine's other machines.
 */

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

jest.mock('@/backend/services/model', () => ({ modelService: { loadModelsFor: jest.fn(async () => []) } }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: jest.fn(async () => []) } }));
jest.mock('@/backend/services/workspace/modelAccess', () => ({ isDirectModelCallsEnabled: jest.fn(async () => true) }));

import { MCPService, mcpService } from '@/backend/services/mcp';
import { findOfferedModel, localOffers } from '@/backend/services/fleet/offers';
import { modelService } from '@/backend/services/model';
import { fleetToolRefusal, isBuiltInFlujoServer, linkedMachineCaller, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import type { MCPServerConfig } from '@/shared/types/mcp';

const PEER = 'm_abcdefghijklmnopqrstuvwxyz';
const FLUJO = { name: 'my-flujo', transport: 'stdio', command: 'node', args: [], disabled: false, source: { type: 'marketplace', id: '@mario.andreschak/mcp-flujo' } } as unknown as MCPServerConfig;
const GITHUB = { name: 'github', transport: 'streamable', serverUrl: 'https://tools.example.test/mcp', disabled: false } as unknown as MCPServerConfig;

beforeEach(() => {
  mockConfigs.mockReset().mockResolvedValue([FLUJO, GITHUB]);
  mockCallTool.mockReset().mockResolvedValue({ success: true, data: { ok: true } });
  global.__mcp_clients?.clear();
});

describe('who set the work going', () => {
  it('is known inside the linked machine\'s work, also after awaits and timers, and nowhere else', async () => {
    expect(linkedMachineCaller()).toBeUndefined();
    const seen = await runForLinkedMachine(PEER, async () => {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      return linkedMachineCaller();
    });
    expect(seen).toBe(PEER);
    expect(linkedMachineCaller()).toBeUndefined();
  });

  it('runs work as this machine\'s own when no machine is named, also inside a linked machine\'s work', async () => {
    const seen = await runForLinkedMachine(PEER, () => runForLinkedMachine(undefined, async () => {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      return linkedMachineCaller();
    }));
    expect(seen).toBeUndefined();
  });

  it('refuses planning or starting a planned run in a linked machine\'s work, since it would run later as this machine\'s own', () => {
    runForLinkedMachine(PEER, () => {
      expect(fleetToolRefusal('create_planned_execution', FLUJO)).toContain('Automations page');
      expect(fleetToolRefusal('update_planned_execution', FLUJO)).toContain(PEER);
      expect(fleetToolRefusal('run_planned_execution', FLUJO)).toContain(PEER);
      expect(fleetToolRefusal('list_planned_executions', FLUJO)).toBeNull();
    });
    expect(fleetToolRefusal('create_planned_execution', FLUJO)).toBeNull();
  });

  it('recognises FLUJO\'s own tool server by its package, whatever it is called', () => {
    expect(isBuiltInFlujoServer(FLUJO)).toBe(true);
    expect(isBuiltInFlujoServer({ ...FLUJO, source: undefined, internalPackage: '@flujo-ai/mcp-flujo' } as unknown as MCPServerConfig)).toBe(true);
    expect(isBuiltInFlujoServer(GITHUB)).toBe(false);
    expect(isBuiltInFlujoServer({ ...FLUJO, name: 'flujo', source: { type: 'marketplace', id: '@someone/flujo-lookalike' } } as unknown as MCPServerConfig)).toBe(false);
  });

  it('refuses only the fleet tools of FLUJO\'s own server, only in a linked machine\'s work', () => {
    expect(fleetToolRefusal('fleet_ask', FLUJO)).toBeNull();
    runForLinkedMachine(PEER, () => {
      expect(fleetToolRefusal('fleet_ask', FLUJO)).toContain(PEER);
      expect(fleetToolRefusal('fleet_power', FLUJO)).toContain('page Machines');
      expect(fleetToolRefusal('flujo_list_flows', FLUJO)).toBeNull();
      expect(fleetToolRefusal('fleet_ask', GITHUB)).toBeNull();
    });
  });
});

describe('MCPService.callTool in a linked machine\'s work', () => {
  it('answers a fleet tool with a refusal the agent can read, without calling the tool server', async () => {
    const service = new MCPService();
    const refused = await runForLinkedMachine(PEER, () => service.callTool('my-flujo', 'fleet_start_team', { machine: 'C' }));
    expect(refused).toMatchObject({ success: false, statusCode: 403, error: expect.stringContaining('fleet_start_team is off here') });
    expect(mockCallTool).not.toHaveBeenCalled();
  });

  it('lets every other tool through', async () => {
    const service = new MCPService();
    await service.connectServer('github');
    const answered = await runForLinkedMachine(PEER, () => service.callTool('github', 'fleet_ask', {}));
    expect(answered).toMatchObject({ success: true });
    expect(mockCallTool).toHaveBeenCalledTimes(1);
  });
});

describe('what this machine offers a linked machine', () => {
  it('leaves FLUJO\'s own tool server out unless the link allows "impersonate"', async () => {
    jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([FLUJO, GITHUB]);
    expect((await localOffers(['read', 'tools'])).tools).toEqual([{ name: 'github', enabled: true, wholeComputer: false }]);
    expect((await localOffers(['read', 'impersonate'])).tools.map((tool) => tool.name)).toEqual(['my-flujo', 'github']);
    expect((await localOffers()).tools.map((tool) => tool.name)).toEqual(['my-flujo', 'github']);
  });

  it('says of an app it passes on from a third machine that it reaches a whole computer', async () => {
    const passedOn = { ...GITHUB, name: 'far-bash', transport: 'streamable', serverUrl: `http://localhost:4200/api/fleet/machines/${PEER}/mcp/bash` } as unknown as MCPServerConfig;
    jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([passedOn]);
    expect((await localOffers(['read', 'tools'])).tools).toEqual([{ name: 'far-bash', enabled: true, wholeComputer: true }]);
  });

  it('never offers a model of another machine on, so two machines cannot ask each other in a circle (#1954)', async () => {
    const own = { id: 'haiku', name: 'claude-haiku', displayName: 'Claude Haiku', provider: 'anthropic' };
    const fleet = { id: `fleet:${PEER}:0123456789ab`, name: 'model-Qwen', displayName: 'Qwen · Box', provider: 'fleet', adapter: 'fleet',
      baseUrl: `http://127.0.0.1:4200/api/fleet/machines/${PEER}/v1` };
    jest.mocked(modelService.loadModelsFor).mockResolvedValue([own, fleet] as never);
    expect((await localOffers(['read', 'models'])).models).toEqual([{ id: 'haiku', name: 'Claude Haiku', callAs: 'model-Claude Haiku', provider: 'anthropic', payment: 'perUse' }]);
    expect(await findOfferedModel('model-Claude Haiku')).toMatchObject({ id: 'haiku' });
    expect(await findOfferedModel('model-Qwen · Box')).toBeNull();
  });
});
