/**
 * "Keep up to date there" (#1892) between two FLUJOs in one process: real stores, settings and change notes on both;
 * only the link and the call between them stand in.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FleetInStepRequest, FleetInStepResult, FleetKeepInStepView, FleetLinkRecord, FleetScope } from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { TestMachine } from './fleetMachines';

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

const mockDesk = 'm_desk5678901234567890123456';
const mockLaptop = 'm_laptop78901234567890123456';
const mockLinks = new Map<string, FleetLinkRecord>();
const mockCalls: Array<{ to: string; path: string; background?: boolean; request: FleetInStepRequest }> = [];
let mockDeliver: (to: string, path: string, request: FleetInStepRequest) => Promise<FleetInStepResult>;
let mockState: string | undefined;

jest.mock('@/backend/services/fleet/links', () => ({
  ...jest.requireActual('@/backend/services/fleet/links'),
  getLink: jest.fn(async (id: string) => mockLinks.get(id) ?? null),
}));
jest.mock('@/backend/services/fleet/machines', () => ({
  ...jest.requireActual('@/backend/services/fleet/machines'),
  describeManaged: jest.fn(async () => ({ state: mockState })),
}));
jest.mock('@/backend/services/fleet/client', () => ({
  ...jest.requireActual('@/backend/services/fleet/client'),
  fleetJson: jest.fn(async (to: string, path: string, init: { body: string; background?: boolean }) => {
    const request = JSON.parse(init.body) as FleetInStepRequest;
    mockCalls.push({ to, path, background: init.background, request });
    return mockDeliver(to, path, request);
  }),
}));

import { flowService } from '@/backend/services/flow';
import { adoptFirstModelForDefaultAgent, DEFAULT_FLUJO_AGENT_ID, ensureDefaultFlujoAgent } from '@/backend/services/flow/defaultAgent';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { decryptApiKey } from '@/backend/services/model/encryption';
import { noteIncomingCall } from '@/backend/services/fleet/activity';
import { FleetError } from '@/backend/services/fleet/errors';
import { recentFleetEvents, recordFleetEvent } from '@/backend/services/fleet/events';
import { changeKeepInStep, keepInStepView } from '@/backend/services/fleet/inStepChoices';
import { keepInStepNow, startKeepingInStep, stopKeepingInStep } from '@/backend/services/fleet/keepInStep';
import { describeMachineChange, keepMachineChange, undoMachineChange } from '@/backend/services/fleet/machineChangeActions';
import { readInStep } from '@/backend/services/fleet/inStepStore';
import { listMachineChanges } from '@/backend/services/fleet/machineChanges';
import { copyToMachine } from '@/backend/services/fleet/copy';
import { receiveItems } from '@/backend/services/fleet/receive';
import { receiveInStep } from '@/backend/services/fleet/receiveInStep';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { A2A_MODEL_PROVIDER } from '@/shared/a2aModels';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { currentDataDir, makeMachine, removeMachines } from './fleetMachines';

jest.mock('@/backend/services/fleet/programCheck', () => ({
  missingPrograms: jest.fn(async (config: { command?: string }) => config.command === 'uvx' ? ['the program "uvx"'] : []),
}));

const EVERYTHING: FleetScope[] = ['read', 'chat', 'models', 'tools', 'operate', 'manage', 'logins', 'impersonate'];
let desk: TestMachine;
let laptop: TestMachine;

/** Agents are cached once per process, so each machine gets a cache of its own. */
const agentCaches = new Map<string, Flow[] | null>();
Object.defineProperty(flowService, 'flowsCache', {
  get: () => agentCaches.get(currentDataDir()) ?? null, set: value => { agentCaches.set(currentDataDir(), value); },
});

const on = <T>(machine: TestMachine, work: () => Promise<T>): Promise<T> => machine.run(work);

const machineOf = (id: string) => id === mockDesk ? desk : laptop;
const other = (id: string) => id === mockDesk ? mockLaptop : mockDesk;
const deliver = (to: string, path: string, request: FleetInStepRequest) => on(machineOf(to), () =>
  (path.includes('in-step') ? receiveInStep : receiveItems)({ peerId: other(to), scopes: mockLinks.get(other(to))!.scopesGranted } as Parameters<typeof receiveInStep>[0], request));

const link = (machineId: string, name: string): FleetLinkRecord => ({
  machineId, card: { machineId, name }, addresses: [], scopesHeld: EVERYTHING, scopesGranted: EVERYTHING, pairedAt: '2026-12-01T00:00:00.000Z',
} as unknown as FleetLinkRecord);

function agent(prompt: string, extra: Partial<Flow> = {}): Flow {
  return {
    id: 'writer', name: 'Writer', edges: [{ id: 'e1', source: 's', target: 'p' }],
    nodes: [
      { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Begin', type: 'start', properties: {} } },
      { id: 'p', type: 'process', position: { x: 0, y: 9 }, data: { label: 'Write', type: 'process', properties: { promptTemplate: prompt } } },
    ], ...extra,
  } as unknown as Flow;
}
const model = (extra: Partial<Model> = {}): Model => ({
  id: 'gpt', name: 'gpt-6', displayName: 'My GPT', provider: 'openai', adapter: 'openai', baseUrl: 'https://api.openai.com/v1', ApiKey: 'sk-desk', ...extra,
} as Model);
const app = (extra: Partial<MCPServerConfig> = {}): MCPServerConfig => ({
  name: 'search', transport: 'streamable', serverUrl: 'https://search.example/mcp', disabled: true, rootPath: '', env: {}, ...extra,
} as MCPServerConfig);

const saveAgent = async (flow: Flow) => { expect(await flowService.saveFlow(flow)).toEqual({ success: true }); };
const promptOf = async (id = 'writer') => (await flowService.getFlow(id))?.nodes.find(node => node.id === 'p')?.data.properties?.promptTemplate;
const modelHere = async (id = 'gpt') => (await modelService.loadModels()).find(entry => entry.id === id);
const pass = (from = desk, to = mockLaptop) => on(from, () => keepInStepNow(DEFAULT_WORKSPACE, to));
const choose = (change: Record<string, unknown>, from = desk, to = mockLaptop) => on(from, async () => {
  await changeKeepInStep(to, change);
  await keepInStepNow(DEFAULT_WORKSPACE, to);
});
const view = (from = desk, to = mockLaptop): Promise<FleetKeepInStepView> => on(from, () => keepInStepView(to));
const sentIds = () => mockCalls.flatMap(call => call.request.items.map(item => `${item.item.kind}:${item.item.id}`));
const problems = () => recentFleetEvents(500).filter(event => event.kind === 'problem').map(event => event.text);
const keyThere = () => on(laptop, async () => {
  const stored = await modelHere();
  return stored?.ApiKey ? decryptApiKey(stored.ApiKey) : '';
});
const activity = () => recentFleetEvents(500).filter(event => event.kind === 'in-step').map(event => event.text);

beforeEach(async () => {
  mockCalls.length = 0;
  mockDeliver = deliver;
  mockState = undefined;
  mockLinks.clear();
  mockLinks.set(mockDesk, link(mockDesk, 'Desk'));
  mockLinks.set(mockLaptop, link(mockLaptop, 'Laptop'));
  agentCaches.clear();
  desk = await makeMachine('desk');
  laptop = await makeMachine('laptop');
});

afterEach(async () => {
  desk.run(stopKeepingInStep);
  laptop.run(stopKeepingInStep);
  jest.useRealTimers();
  await fleetSavesSettled();
  await removeMachines();
});

/** The call gets there and is done; only the answer is lost. */
const answerLost = async (...args: Parameters<typeof deliver>): Promise<never> => { await deliver(...args); return away(); };
const away = async (): Promise<never> => { throw FleetError.of('PEER_UNREACHABLE', 'Laptop cannot be reached right now.'); };

describe('what is changed here', () => {
  it('goes over once after a burst of saves, in its newest state', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    expect(await on(laptop, () => promptOf())).toBe('one');
    mockCalls.length = 0;

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'performance', 'hrtime'] });
    const steps = async (ms: number) => {
      await on(desk, () => jest.advanceTimersByTimeAsync(ms));
      for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setImmediate(resolve));
    };
    const until = async (done: () => boolean) => {
      while (!done()) await new Promise(resolve => setImmediate(resolve));
    };
    await on(desk, async () => { startKeepingInStep(); });
    await steps(10_000);
    expect(mockCalls).toHaveLength(0);

    for (let save = 0; save < 12; save += 1) {
      await on(desk, () => saveAgent(agent(`draft ${save}`)));
      await steps(500);
    }
    expect(mockCalls).toHaveLength(0);
    let arrived = 0;
    mockDeliver = async (...args) => { const result = await deliver(...args); arrived += 1; return result; };
    await on(desk, () => jest.advanceTimersByTimeAsync(10_000));
    await until(() => arrived > 0);
    await steps(60_000);

    expect(mockCalls).toHaveLength(1);
    expect(mockCalls[0]).toMatchObject({ to: mockLaptop, path: '/api/fleet/receive/in-step?keys=none', background: true });
    jest.useRealTimers();
    expect(await on(laptop, () => promptOf())).toBe('draft 11');
  });

  it('leaves the agent that comes with FLUJO alone until the person edits it', async () => {
    for (const machine of [desk, laptop]) await on(machine, ensureDefaultFlujoAgent);
    await on(desk, () => adoptFirstModelForDefaultAgent({ id: 'gpt' }));
    await choose({ kinds: ['flow'] });
    expect(mockCalls).toHaveLength(0);
    expect((await view()).leftAlone).toEqual([]);

    await on(desk, async () => {
      const shipped = (await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID))!;
      await saveAgent({ ...shipped, nodes: shipped.nodes.map(node => node.type === 'process'
        ? { ...node, data: { ...node.data, properties: { ...node.data.properties, promptTemplate: 'Answer in rhymes.' } } } : node) });
    });
    await pass();
    expect((await view()).leftAlone).toMatchObject([{ item: { id: DEFAULT_FLUJO_AGENT_ID }, why: 'different' }]);
  });

  it('is only what differs, of the kinds that were chosen, and says so once in the activity', async () => {
    await on(desk, async () => {
      await saveAgent(agent('one'));
      await saveAgent(agent('two', { id: 'reader', name: 'Reader' }));
      await modelService.addModel(model());
    });
    const before = activity().length;
    await choose({ kinds: ['flow'] });
    expect(sentIds().sort()).toEqual(['flow:reader', 'flow:writer']);
    await pass();
    expect(mockCalls).toHaveLength(1);

    await on(desk, () => saveAgent(agent('one again')));
    await pass();
    expect(mockCalls).toHaveLength(2);
    expect(mockCalls[1].request.items.map(item => item.item.id)).toEqual(['writer']);
    expect(activity().slice(before)).toEqual(['Brought 2 things up to date on Laptop.', 'Brought the agent "Writer" up to date on Laptop.']);
    expect(await view()).toMatchObject({ kinds: ['flow'], waiting: 0, leftAlone: [], failed: [] });
  });

  it('loses there what it lost here, and an app stays switched on or off as it is there', async () => {
    await on(desk, () => mcpService.updateServerConfig('search', app({ folder: 'Web', headers: { 'X-Team': 'red' } } as Partial<MCPServerConfig>), { add: true }));
    await choose({ kinds: ['mcp-server'] });
    await on(laptop, async () => {
      const stored = await loadItem<Record<string, MCPServerConfig>>(StorageKey.MCP_SERVERS, {});
      expect(stored.search).toMatchObject({ folder: 'Web', disabled: true });
      await saveItem(StorageKey.MCP_SERVERS, { search: { ...stored.search, disabled: false, transport: 'streamable' } });
    });
    await on(desk, async () => {
      const stored = await loadItem<Record<string, MCPServerConfig & { headers?: unknown }>>(StorageKey.MCP_SERVERS, {});
      const { folder: _folder, headers: _headers, ...rest } = stored.search;
      await saveItem(StorageKey.MCP_SERVERS, { search: rest });
    });
    await pass();
    const there = await on(laptop, () => loadItem<Record<string, MCPServerConfig & { headers?: object }>>(StorageKey.MCP_SERVERS, {}));
    expect(there.search.folder).toBeUndefined();
    expect(there.search.headers ?? {}).toEqual({});
    expect(there.search.disabled).toBe(false);
    expect((await view()).leftAlone).toEqual([]);
  });

  it('brings an AI model an agent needs when it is missing there, and leaves one that is there', async () => {
    const needing = agent('one');
    needing.nodes[1].data.properties!.boundModel = 'gpt';
    await on(desk, async () => {
      await modelService.addModel(model());
      await saveAgent(needing);
    });
    await choose({ kinds: ['flow'] });
    expect(sentIds()).toEqual(['model:gpt', 'flow:writer']);
    expect(await on(laptop, () => modelHere())).toMatchObject({ displayName: 'My GPT', ApiKey: '' });

    await on(laptop, () => modelService.updateModel(model({ displayName: 'Laptop GPT', ApiKey: 'sk-laptop' })));
    needing.nodes[1].data.properties!.promptTemplate = 'two';
    await on(desk, () => saveAgent(needing));
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('two');
    expect((await on(laptop, () => modelHere()))?.displayName).toBe('Laptop GPT');
  });
});

describe('what is different there', () => {
  it('stays when it was changed on both, until the person replaces it, and can be taken back there', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    await on(laptop, () => saveAgent(agent('mine on the laptop')));
    await on(desk, () => saveAgent(agent('two')));
    const before = activity().length;
    await pass();
    await pass();

    expect(await on(laptop, () => promptOf())).toBe('mine on the laptop');
    expect((await view()).leftAlone).toEqual([{ item: { kind: 'flow', id: 'writer' }, name: 'Writer', why: 'changed' }]);
    expect(activity().slice(before)).toEqual(['Did not replace the agent "Writer" on Laptop: it is different there.']);
    expect(mockCalls).toHaveLength(2);

    await choose({ replace: [{ kind: 'flow', id: 'writer' }] });
    expect(await on(laptop, () => promptOf())).toBe('two');
    expect((await view()).leftAlone).toEqual([]);

    await on(laptop, async () => {
      const [change] = await listMachineChanges();
      expect(change).toMatchObject({ kind: 'agent', what: 'changed', by: [{ machineId: mockDesk }] });
      await undoMachineChange(change.id);
      expect(await promptOf()).toBe('mine on the laptop');
    });
  });

  it('stays when it was there before, and is recognised when it is the same', async () => {
    await on(laptop, async () => {
      await saveAgent(agent('mine'));
      await saveAgent(agent('same', { id: 'reader', name: 'Reader' }));
    });
    await on(desk, async () => {
      await saveAgent(agent('one'));
      await saveAgent(agent('same', { id: 'reader', name: 'Reader' }));
    });
    await choose({ kinds: ['flow'] });
    expect((await view()).leftAlone).toMatchObject([{ item: { id: 'writer' }, why: 'different' }]);
    expect(await on(laptop, () => listMachineChanges())).toEqual([]);

    await on(desk, () => saveAgent(agent('better', { id: 'reader', name: 'Reader' })));
    await pass();
    expect(await on(laptop, () => promptOf('reader'))).toBe('better');
  });

  it('is not deleted when it is deleted here, and does not come back when it was deleted there', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    await on(desk, () => flowService.deleteFlow('writer'));
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('one');

    await on(laptop, () => flowService.deleteFlow('writer'));
    await on(desk, () => saveAgent(agent('two')));
    await pass();
    expect(await on(laptop, () => promptOf())).toBeUndefined();
    expect((await view()).leftAlone).toMatchObject([{ why: 'deleted' }]);
    await choose({ replace: [{ kind: 'flow', id: 'writer' }] });
    expect(await on(laptop, () => promptOf())).toBe('two');
  });
});

describe('a machine that is away', () => {
  it('gets one copy of the newest state after a day, without ever being woken', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    mockDeliver = away;
    for (let hour = 0; hour < 24; hour += 1) {
      await on(desk, () => saveAgent(agent(`hour ${hour}`)));
      await pass();
    }
    expect(await view()).toMatchObject({ waiting: 1, leftAlone: [], failed: [] });
    expect(mockCalls.every(call => call.background)).toBe(true);

    mockCalls.length = 0;
    mockDeliver = deliver;
    await pass();
    expect(mockCalls).toHaveLength(1);
    expect(await on(laptop, () => promptOf())).toBe('hour 23');
    expect((await view()).problem).toBeUndefined();
  });

  it('is not called at all while it sleeps, and gets everything as soon as it is heard of again', async () => {
    mockLinks.set(mockLaptop, { ...link(mockLaptop, 'Laptop'), managed: { provider: 'fly' } } as unknown as FleetLinkRecord);
    mockState = 'sleeping';
    await on(desk, () => saveAgent(agent('one')));
    await on(desk, async () => { startKeepingInStep(); });
    await choose({ kinds: ['flow'] });
    expect(mockCalls).toHaveLength(0);
    expect(await view()).toMatchObject({ waiting: 1, away: true });

    mockState = 'online';
    const arrived = new Promise<void>(resolve => {
      mockDeliver = async (...args) => { const result = await deliver(...args); resolve(); return result; };
    });
    desk.run(() => noteIncomingCall(mockLaptop));
    await arrived;
    expect(await on(laptop, () => promptOf())).toBe('one');
  });

  it('is forgotten when its link is removed', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    mockLinks.delete(mockLaptop);
    await pass();
    mockLinks.set(mockLaptop, link(mockLaptop, 'Laptop'));
    expect((await view()).kinds).toEqual([]);
  });

  it('says that an older FLUJO there has to be updated', async () => {
    await on(desk, () => saveAgent(agent('one')));
    mockDeliver = async () => { throw FleetError.of('PEER_REFUSED', 'The other machine refused the request.', { detail: '404: Not found' }); };
    await choose({ kinds: ['flow'] });
    expect(await view()).toMatchObject({ waiting: 1, problem: { code: 'VERSION_MISMATCH' } });
    const told = () => recentFleetEvents(500).filter(event => event.problem?.code === 'VERSION_MISMATCH').length;
    const once = told();
    await pass();
    expect(told()).toBe(once);
  });
});

describe('two machines that keep each other up to date', () => {
  it('do not send the same thing back and forth, and pass on what each changed', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow', 'model', 'mcp-server', 'setting'] });
    await choose({ kinds: ['flow', 'model', 'mcp-server', 'setting'] }, laptop, mockDesk);
    mockCalls.length = 0;

    await on(desk, () => saveAgent(agent('two')));
    for (let round = 0; round < 3; round += 1) {
      await pass();
      await pass(laptop, mockDesk);
    }
    expect(mockCalls.map(call => call.to)).toEqual([mockLaptop]);

    await on(laptop, () => saveAgent(agent('three')));
    for (let round = 0; round < 3; round += 1) {
      await pass(laptop, mockDesk);
      await pass();
    }
    expect(mockCalls.map(call => call.to)).toEqual([mockLaptop, mockDesk]);
    expect(await on(desk, () => promptOf())).toBe('three');
    expect((await view()).leftAlone).toEqual([]);
    expect((await view(laptop, mockDesk)).leftAlone).toEqual([]);

    await on(desk, () => saveAgent(agent('four')));
    await pass();
    await on(laptop, () => saveAgent(agent('three')));
    await pass(laptop, mockDesk);
    await on(desk, () => saveAgent(agent('five')));
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('five');
    expect((await view()).leftAlone).toEqual([]);
  });
});

describe('an app that gets another name here', () => {
  const add = (extra: Partial<MCPServerConfig> = {}) => mcpService.updateServerConfig(extra.name ?? 'search', app(extra), { add: true });
  const rename = (from: string, to: string, extra: Partial<MCPServerConfig> = {}) => mcpService.updateServerConfig(from, { name: to, ...extra });
  const appsOn = (machine: TestMachine) => on(machine, async () => (await mcpService.loadServerConfigs() as MCPServerConfig[]).map(({ name }) => name).sort());
  const uses = (name: string, words = 'Look with') => agent(`${words} ${'$'}{tool:${name}__find}`);

  it('gets it there too, with what else changed, and the agents there go on using it', async () => {
    await on(desk, async () => { await add(); await saveAgent(uses('search')); });
    await choose({ kinds: ['mcp-server', 'flow'] });
    expect(await appsOn(laptop)).toEqual(['search']);

    await on(desk, async () => { await rename('search', 'lookup', { folder: 'Web' }); await saveAgent(uses('lookup', 'Please look with')); });
    await pass();
    expect(await appsOn(laptop)).toEqual(['lookup']);
    expect(await on(laptop, async () => (await loadItem<Record<string, MCPServerConfig>>(StorageKey.MCP_SERVERS, {})).lookup.folder)).toBe('Web');
    expect(await on(laptop, () => promptOf())).toBe('Please look with ${tool:lookup__find}');
    expect((await view()).leftAlone).toEqual([]);

    await on(desk, async () => { await rename('lookup', 'finder'); await rename('finder', 'web'); });
    await pass();
    expect(await appsOn(laptop)).toEqual(['web']);
    mockCalls.length = 0;
    await pass();
    expect(mockCalls).toEqual([]);
  });

  it('gets it while another app takes the old name', async () => {
    await on(desk, () => add());
    await choose({ kinds: ['mcp-server'] });
    await on(desk, async () => { await rename('search', 'lookup'); await add({ serverUrl: 'https://another.example/mcp' } as Partial<MCPServerConfig>); });
    await pass();
    expect(await on(laptop, async () => Object.fromEntries((await mcpService.loadServerConfigs() as MCPServerConfig[])
      .map(config => [config.name, 'serverUrl' in config && config.serverUrl]))))
      .toEqual({ lookup: 'https://search.example/mcp', search: 'https://another.example/mcp' });
    expect((await view()).leftAlone).toEqual([]);
  });

  it('gets it on both machines that keep each other up to date, whoever it came from', async () => {
    await on(desk, () => add());
    await choose({ kinds: ['mcp-server'] });
    await choose({ kinds: ['mcp-server'] }, laptop, mockDesk);
    await on(laptop, () => rename('search', 'lookup'));
    for (let round = 0; round < 3; round += 1) { await pass(laptop, mockDesk); await pass(); }
    expect([await appsOn(desk), await appsOn(laptop)]).toEqual([['lookup'], ['lookup']]);
    await on(desk, () => rename('lookup', 'web'));
    for (let round = 0; round < 3; round += 1) { await pass(); await pass(laptop, mockDesk); }
    expect([await appsOn(desk), await appsOn(laptop)]).toEqual([['web'], ['web']]);
    expect([(await view()).leftAlone, (await view(laptop, mockDesk)).leftAlone]).toEqual([[], []]);
  });

  it('keeps its old one there when it was changed there, until the person replaces it', async () => {
    await on(desk, () => add());
    await choose({ kinds: ['mcp-server'] });
    await on(laptop, () => mcpService.updateServerConfig('search', { folder: 'Mine' }));
    await on(desk, () => rename('search', 'lookup'));
    await pass();
    expect(await appsOn(laptop)).toEqual(['search']);
    expect((await view()).leftAlone).toEqual([{ item: { kind: 'mcp-server', id: 'lookup' }, name: 'lookup', why: 'changed' }]);
    await choose({ replace: [{ kind: 'mcp-server', id: 'lookup' }] });
    expect(await appsOn(laptop)).toEqual(['lookup']);

    const [change] = await on(laptop, listMachineChanges);
    await on(laptop, () => undoMachineChange(change.id));
    expect(await appsOn(laptop)).toEqual(['search']);
  });

  it('gets it there when only the agents are kept up to date, but never takes the name of an app that belongs there', async () => {
    const step = { id: 'a', type: 'mcp', position: { x: 0, y: 0 }, data: { label: 'App', type: 'mcp', properties: { boundServer: 'search' } } };
    const written = agent('Look');
    await on(desk, async () => { await add(); await saveAgent({ ...written, nodes: [...written.nodes, step] } as Flow); });
    const appOfAgentThere = () => on(laptop, async () => (await flowService.getFlow('writer'))?.nodes.find(node => node.id === 'a')?.data.properties?.boundServer);
    await choose({ kinds: ['flow'] });
    expect(await appsOn(laptop)).toEqual(['search']);
    await on(desk, () => rename('search', 'lookup'));
    await pass();
    expect(await appOfAgentThere()).toBe('lookup');
    expect(await appsOn(laptop)).toEqual(['lookup']);

    await on(laptop, () => mcpService.updateServerConfig('lookup', { folder: 'Mine' }));
    await on(desk, () => rename('lookup', 'web'));
    await pass();
    expect(await appsOn(laptop)).toEqual(['lookup', 'web']);
    expect(await appOfAgentThere()).toBe('web');
  });
});

describe('keys', () => {
  it('stay here until the person sends them along, and never replace a key that was changed there', async () => {
    await on(desk, () => modelService.addModel(model()));
    await choose({ kinds: ['model'] });
    expect(JSON.stringify(mockCalls)).not.toContain('sk-desk');
    expect(await keyThere()).toBe('');

    await choose({ withKeys: true });
    expect(mockCalls.at(-1)!.path).toBe('/api/fleet/receive/in-step');
    expect(await keyThere()).toBe('sk-desk');

    await on(desk, () => modelService.updateModel(model({ ApiKey: 'sk-newer' })));
    await pass();
    expect(await keyThere()).toBe('sk-newer');

    await on(laptop, () => modelService.updateModel(model({ ApiKey: 'sk-laptop' })));
    await on(desk, () => modelService.updateModel(model({ ApiKey: 'sk-newest' })));
    await pass();
    expect(await keyThere()).toBe('sk-laptop');
    expect((await view()).leftAlone).toMatchObject([{ why: 'changed' }]);
  });

  it('that the person typed in there after a copy without keys stay, until they are replaced', async () => {
    await on(desk, () => modelService.addModel(model()));
    await choose({ kinds: ['model'] });
    await on(laptop, () => modelService.updateModel(model({ ApiKey: 'sk-laptop' })));
    await choose({ withKeys: true });
    expect(await keyThere()).toBe('sk-laptop');
    expect((await view()).leftAlone).toMatchObject([{ item: { id: 'gpt' }, why: 'changed' }]);

    await choose({ replace: [{ kind: 'model', id: 'gpt' }] });
    expect(await keyThere()).toBe('sk-desk');
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [] });
  });

  it('of something that was there before stay, whether this machine has another key or none', async () => {
    await on(laptop, async () => {
      await modelService.addModel(model({ ApiKey: 'sk-laptop' }));
      await mcpService.updateServerConfig('search', app({ env: { SEARCH_TOKEN: { value: 'mine', metadata: { isSecret: true } } } }), { add: true });
    });
    await on(desk, async () => {
      await modelService.addModel(model());
      await mcpService.updateServerConfig('search', app({ env: { SEARCH_TOKEN: { value: '', metadata: { isSecret: true } } } }), { add: true });
    });
    await choose({ kinds: ['model', 'mcp-server'], withKeys: true });
    expect(await keyThere()).toBe('sk-laptop');
    const token = await on(laptop, async () => (await loadItem<Record<string, MCPServerConfig>>(StorageKey.MCP_SERVERS, {})).search.env.SEARCH_TOKEN as { value: string });
    expect(await on(laptop, () => decryptApiKey(token.value))).toBe('mine');
    expect((await view()).leftAlone).toMatchObject([{ item: { id: 'gpt' }, why: 'different' }, { item: { id: 'search' }, why: 'different' }]);
  });

  it('fill in what is empty there, and a key removed here is removed there too', async () => {
    await on(laptop, () => modelService.addModel(model({ ApiKey: '' })));
    await on(desk, () => modelService.addModel(model()));
    await choose({ kinds: ['model'], withKeys: true });
    expect(await keyThere()).toBe('sk-desk');

    await on(desk, () => modelService.updateModel(model({ ApiKey: '' })));
    await pass();
    expect(await keyThere()).toBe('');
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [] });
  });

  const reference = '${global:TEAM_KEY}';
  const secret = (value: string) => ({ value, metadata: { isSecret: true } });
  const appThere = () => on(laptop, async () => {
    const stored = (await loadItem<Record<string, MCPServerConfig & { headers?: Record<string, { value: string }>; oauthClientSecret?: string }>>(StorageKey.MCP_SERVERS, {})).search;
    const open = async (value?: { value: string }) => value && decryptApiKey(value.value);
    return { url: 'serverUrl' in stored ? stored.serverUrl : '', token: await open(stored.env.SEARCH_TOKEN as { value: string }), header: await open(stored.headers?.Authorization) };
  });
  const saveApp = (extra: Partial<MCPServerConfig>) => mcpService.updateServerConfig('search', app(extra), { add: true });
  const byHand = (kind: 'model' | 'mcp-server', id: string, replace = false) => on(desk, () =>
    copyToMachine(mockLaptop, { items: [{ kind, id }], withSecrets: false, ...(replace ? { replace } : {}) }));

  it('that were typed in there stay when this machine changes to a shared value or another address', async () => {
    await on(desk, async () => {
      await modelService.addModel(model());
      await saveApp({ env: { SEARCH_TOKEN: secret('desk') }, headers: { Authorization: secret('desk') } } as Partial<MCPServerConfig>);
    });
    await choose({ kinds: ['model', 'mcp-server'] });
    await on(laptop, async () => {
      await modelService.updateModel(model({ ApiKey: 'sk-laptop' }));
      await saveApp({ env: { SEARCH_TOKEN: secret('laptop') }, headers: { Authorization: secret('laptop') } } as Partial<MCPServerConfig>);
    });
    await on(desk, async () => {
      await modelService.updateModel(model({ displayName: 'Better GPT' }));
      await saveApp({ env: { SEARCH_TOKEN: secret('desk'), MODE: 'fast' }, headers: { Authorization: secret('desk') } } as Partial<MCPServerConfig>);
    });
    await pass();
    expect((await view()).leftAlone).toEqual([]);
    expect(await on(laptop, () => modelHere())).toMatchObject({ displayName: 'Better GPT' });
    expect([await keyThere(), await appThere()]).toEqual(['sk-laptop', { url: 'https://search.example/mcp', token: 'laptop', header: 'laptop' }]);

    await on(desk, async () => {
      await modelService.updateModel({ ...model({ ApiKey: reference }), keyChosenHere: true } as Model);
      await saveApp({ env: { SEARCH_TOKEN: secret('desk') }, headers: { Authorization: secret(reference) } } as Partial<MCPServerConfig>);
    });
    await pass();
    expect((await view()).leftAlone).toMatchObject([{ item: { id: 'gpt' }, why: 'changed' }, { item: { id: 'search' }, why: 'changed' }]);
    await on(desk, async () => {
      await modelService.updateModel(model({ ApiKey: 'sk-desk', baseUrl: 'https://other.example/v1' }));
      await saveApp({ serverUrl: 'https://other.example/mcp', env: {}, headers: {} } as Partial<MCPServerConfig>);
    });
    await pass();
    expect((await view()).leftAlone).toHaveLength(2);
    expect([await keyThere(), await appThere()]).toEqual(['sk-laptop', { url: 'https://search.example/mcp', token: 'laptop', header: 'laptop' }]);

    await choose({ replace: [{ kind: 'model', id: 'gpt' }, { kind: 'mcp-server', id: 'search' }] });
    expect([await keyThere(), await appThere()]).toEqual(['', { url: 'https://other.example/mcp', token: undefined, header: undefined }]);
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [], failed: [] });
  });

  it('that were typed in there also stay when something is copied by hand, until the person replaces it', async () => {
    await on(laptop, async () => {
      await modelService.addModel(model({ ApiKey: 'sk-laptop' }));
      await saveApp({ headers: { Authorization: secret('laptop') } } as Partial<MCPServerConfig>);
    });
    await on(desk, async () => {
      await modelService.addModel(model({ displayName: 'Better GPT' }));
      await saveApp({ env: { MODE: 'fast' } });
    });
    for (const [kind, id] of [['model', 'gpt'], ['mcp-server', 'search']] as const) expect((await byHand(kind, id)).results).toMatchObject([{ ok: true }]);
    expect(await on(laptop, () => modelHere())).toMatchObject({ displayName: 'Better GPT' });
    expect([await keyThere(), (await appThere()).header]).toEqual(['sk-laptop', 'laptop']);

    await on(desk, async () => {
      await modelService.updateModel({ ...model({ ApiKey: reference }), keyChosenHere: true } as Model);
      await saveApp({ serverUrl: 'https://other.example/mcp' } as Partial<MCPServerConfig>);
    });
    for (const [kind, id] of [['model', 'gpt'], ['mcp-server', 'search']] as const) {
      expect((await byHand(kind, id)).results).toMatchObject([{ ok: false, problem: { code: 'KEY_STAYS' } }]);
    }
    expect([await keyThere(), await appThere()]).toMatchObject(['sk-laptop', { url: 'https://search.example/mcp', header: 'laptop' }]);

    for (const [kind, id] of [['model', 'gpt'], ['mcp-server', 'search']] as const) expect((await byHand(kind, id, true)).results).toMatchObject([{ ok: true }]);
    expect(await on(laptop, () => modelHere())).toMatchObject({ ApiKey: reference });
    expect(await appThere()).toMatchObject({ url: 'https://other.example/mcp', header: undefined });
  });

  it('go along again only after another yes once nothing with keys is kept in step any more', async () => {
    await choose({ kinds: ['model', 'setting'], withKeys: true });
    await choose({ kinds: ['setting'] });
    expect(await choose({ kinds: ['model'] }).then(() => view())).toMatchObject({ withKeys: false });
  });

  it('are refused without the right to send them', async () => {
    mockLinks.set(mockLaptop, { ...link(mockLaptop, 'Laptop'), scopesHeld: ['read', 'manage'] });
    await expect(on(desk, () => changeKeepInStep(mockLaptop, { kinds: ['model'], withKeys: true }))).rejects.toMatchObject({ problem: { code: 'SCOPE_DENIED' } });
    expect(await view()).toMatchObject({ kinds: [], withKeys: false });
  });
});

describe('settings', () => {
  it('that were replaced are listed there, and go back with one click; the person\'s own choice settles it', async () => {
    await on(laptop, () => saveItem(StorageKey.THEME, 'light'));
    await on(desk, () => saveItem(StorageKey.THEME, 'dark'));
    await choose({ kinds: ['setting'] });
    expect(await on(laptop, () => loadItem(StorageKey.THEME, null))).toBe('light');
    await choose({ replace: [{ kind: 'setting', id: 'theme' }] });

    await on(laptop, async () => {
      expect(await loadItem(StorageKey.THEME, null)).toBe('dark');
      const [change] = await listMachineChanges();
      expect(change).toMatchObject({ kind: 'setting', itemId: 'theme', what: 'changed' });
      expect((await describeMachineChange(change.id)).values).toEqual([{ field: 'value', before: 'light', after: 'dark' }]);
      await undoMachineChange(change.id);
      expect(await loadItem(StorageKey.THEME, null)).toBe('light');
      expect(await listMachineChanges()).toEqual([]);
    });
  });

  const general = (enabled: boolean) => ({ speech: { enabled }, context: { compactionKeepTokens: 9000 } });
  const save = (machine: TestMachine, enabled: boolean) => on(machine, () => saveItem(StorageKey.SPEECH_SETTINGS, general(enabled)));

  it('like the general ones go over once, and are recognised when they are the same', async () => {
    await save(desk, true);
    await choose({ kinds: ['setting'] });
    await pass();
    expect(mockCalls).toHaveLength(1);
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [] });

    await save(laptop, false);
    await save(desk, false);
    const before = activity().length;
    await pass();
    expect(activity()).toHaveLength(before);
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [] });
  });

  it('like the general ones are listed when they are different there, and can be replaced', async () => {
    await save(desk, true);
    await save(laptop, false);
    await choose({ kinds: ['setting'] });
    await pass();
    expect(mockCalls).toHaveLength(1);
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [{ item: { id: StorageKey.SPEECH_SETTINGS }, why: 'different' }] });

    await choose({ replace: [{ kind: 'setting', id: StorageKey.SPEECH_SETTINGS }] });
    expect(await on(laptop, () => loadItem(StorageKey.SPEECH_SETTINGS, null))).toMatchObject({ speech: { enabled: true } });
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [] });
  });

  it('stay listed as changed there when FLUJO saves them again as they are', async () => {
    await on(desk, () => saveItem(StorageKey.THEME, 'dark'));
    await choose({ kinds: ['setting'] });
    await on(laptop, async () => {
      startKeepingInStep();
      const settled = async (count: number) => {
        while ((await listMachineChanges()).length !== count) await new Promise(resolve => setImmediate(resolve));
      };
      await saveItem(StorageKey.THEME, 'dark');
      for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setImmediate(resolve));
      await settled(1);
      await saveItem(StorageKey.THEME, 'light');
      await settled(0);
    });
  });
});

describe('an answer that gets lost', () => {
  it('does not make what was stored there look changed by the person', async () => {
    await on(desk, () => saveAgent(agent('one')));
    mockDeliver = answerLost;
    await choose({ kinds: ['flow'] });
    await on(desk, () => saveAgent(agent('two')));
    await pass();
    await on(desk, () => saveAgent(agent('three')));
    mockDeliver = deliver;
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('three');
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [] });
  });

  it('does not hide that the old state has to go back there', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    await on(desk, () => saveAgent(agent('two')));
    mockDeliver = answerLost;
    await pass();
    await on(desk, () => saveAgent(agent('one')));
    mockDeliver = deliver;
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('one');
  });

  const undoOnLaptop = () => on(laptop, async () => { await undoMachineChange((await listMachineChanges())[0].id); });

  it('does not bring back what the person took back there', async () => {
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    await on(laptop, async () => { await keepMachineChange((await listMachineChanges())[0].id); });
    await on(desk, () => saveAgent(agent('two')));
    mockDeliver = answerLost;
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('two');
    await undoOnLaptop();
    mockDeliver = deliver;
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('one');
    expect((await view()).leftAlone).toMatchObject([{ item: { id: 'writer' }, why: 'changed' }]);
  });

  it('is no second choice to replace what the person took back there', async () => {
    await on(laptop, () => saveAgent(agent('mine')));
    await on(desk, () => saveAgent(agent('one')));
    await choose({ kinds: ['flow'] });
    mockDeliver = answerLost;
    await choose({ replace: [{ kind: 'flow', id: 'writer' }] });
    expect(await on(laptop, () => promptOf())).toBe('one');
    await undoOnLaptop();
    mockDeliver = deliver;
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('mine');
    expect((await view()).leftAlone).toMatchObject([{ why: 'changed' }]);

    await choose({ replace: [{ kind: 'flow', id: 'writer' }] });
    expect(await on(laptop, () => promptOf())).toBe('one');
  });

  it('still leaves alone what the person changed there afterwards', async () => {
    await on(desk, () => saveAgent(agent('one')));
    mockDeliver = answerLost;
    await choose({ kinds: ['flow'] });
    await on(laptop, () => saveAgent(agent('mine')));
    mockDeliver = deliver;
    await on(desk, () => saveAgent(agent('two')));
    await pass();
    expect(await on(laptop, () => promptOf())).toBe('mine');
    expect((await view()).leftAlone).toMatchObject([{ why: 'changed' }]);
  });
});

describe('what cannot be stored there', () => {
  const localApp = { name: 'search', transport: 'stdio', command: 'uvx', args: ['search'], disabled: true, rootPath: '', env: {} } as unknown as MCPServerConfig;

  it('is told once, also when an agent needs it, and the choice to replace it stays', async () => {
    await on(laptop, () => mcpService.updateServerConfig('search', { ...localApp, command: 'node' } as Partial<MCPServerConfig>, { add: true }));
    await on(desk, () => mcpService.updateServerConfig('search', localApp, { add: true }));
    await choose({ kinds: ['mcp-server'] });
    expect((await view()).leftAlone).toMatchObject([{ why: 'different' }]);

    const before = problems().length;
    await choose({ replace: [{ kind: 'mcp-server', id: 'search' }] });
    expect(await view()).toMatchObject({ waiting: 0, leftAlone: [], failed: [{ item: { id: 'search' }, problem: { code: 'APP_PROGRAM_MISSING' } }] });
    const now = jest.spyOn(Date, 'now');
    const start = Date.now();
    for (let hour = 1; hour <= 3; hour += 1) {
      now.mockReturnValue(start + hour * 61 * 60_000);
      await pass();
    }
    now.mockRestore();
    expect(mockCalls.at(-1)!.request.items[0].replace).toEqual(expect.any(String));
    expect(problems().slice(before)).toHaveLength(1);
  });

  it('writes one line, not one an hour, for an AI model an agent needs', async () => {
    const needing = agent('one');
    needing.nodes[1].data.properties!.boundModel = 'gpt';
    await on(desk, async () => {
      await modelService.addModel(model());
      await saveAgent(needing);
    });
    const failing = jest.spyOn(modelService, 'addModel').mockResolvedValue({ success: false, error: 'No room.' });
    const before = problems().length;
    await choose({ kinds: ['flow'] });
    const now = jest.spyOn(Date, 'now');
    const start = Date.now();
    for (let hour = 1; hour <= 3; hour += 1) {
      now.mockReturnValue(start + hour * 61 * 60_000);
      await pass();
    }
    now.mockRestore();
    failing.mockRestore();
    expect(sentIds().filter(id => id === 'model:gpt')).toHaveLength(4);
    expect(problems().slice(before)).toHaveLength(1);
  });
});

it('leaves out an outside agent connected here, which no other machine can reach', async () => {
  await on(desk, () => modelService.addModel(model({ id: 'helper', displayName: 'Helper', provider: A2A_MODEL_PROVIDER as Model['provider'], a2a: { peerId: 'peer' } } as Partial<Model>)));
  await choose({ kinds: ['model'] });
  expect(mockCalls).toHaveLength(0);
});

describe('the file that says what is kept in step', () => {
  const file = (machine: TestMachine) => path.join(machine.dir, 'fleet', 'keep-in-step.json');

  it('goes on without a kind that only a later FLUJO knows', async () => {
    await choose({ kinds: ['flow'] });
    const saved = JSON.parse(await fs.readFile(file(desk), 'utf8'));
    saved.kept[0].kinds.push('persona');
    await fs.writeFile(file(desk), JSON.stringify(saved));
    expect((await view()).kinds).toEqual(['flow']);
  });

  it('is kept beside the new one when it is damaged, and the activity says so', async () => {
    await choose({ kinds: ['flow'] });
    for (const name of [file(desk), `${file(desk)}.bak`]) await fs.writeFile(name, '{ broken');
    const before = problems().length;
    expect((await view()).kinds).toEqual([]);
    await choose({ kinds: ['model'] });
    expect(await fs.readFile(`${file(desk)}.damaged`, 'utf8')).toBe('{ broken');
    expect(problems().slice(before)).toEqual([expect.stringContaining('Switch it on again')]);
  });

  it('forgets a workspace that was deleted while FLUJO stopped', async () => {
    await desk.run(() => runWithWorkspace('gone', () => changeKeepInStep(mockLaptop, { kinds: ['flow'] })));
    await on(desk, async () => {
      stopKeepingInStep();
      startKeepingInStep();
      while ((await readInStep()).kept.length > 0) await new Promise(resolve => setImmediate(resolve));
    });
  });
});

it('follows a machine that says it is back', async () => {
  await on(desk, () => saveAgent(agent('one')));
  mockDeliver = away;
  await on(desk, async () => { startKeepingInStep(); });
  await choose({ kinds: ['flow'] });
  const arrived = new Promise<void>(resolve => {
    mockDeliver = async (...args) => { const result = await deliver(...args); resolve(); return result; };
  });
  desk.run(() => recordFleetEvent({ kind: 'machine.reachable', machineId: mockLaptop, text: 'Laptop can be reached again.' }));
  await arrived;
  expect(await on(laptop, () => promptOf())).toBe('one');
});
