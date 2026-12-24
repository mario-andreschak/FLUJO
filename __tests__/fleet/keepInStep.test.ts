/**
 * "Keep up to date there" (#1892) between two FLUJOs in one process: real stores, settings and change notes on both;
 * only the link and the call between them stand in.
 */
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
import { changeKeepInStep, keepInStepNow, keepInStepView, startKeepingInStep, stopKeepingInStep } from '@/backend/services/fleet/keepInStep';
import { describeMachineChange, undoMachineChange } from '@/backend/services/fleet/machineChangeActions';
import { listMachineChanges } from '@/backend/services/fleet/machineChanges';
import { receiveInStep } from '@/backend/services/fleet/receiveInStep';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { DEFAULT_WORKSPACE } from '@/utils/workspace';
import { makeMachine, removeMachines } from './fleetMachines';

const EVERYTHING: FleetScope[] = ['read', 'chat', 'models', 'tools', 'operate', 'manage', 'logins', 'impersonate'];
let desk: TestMachine;
let laptop: TestMachine;
let current: TestMachine | undefined;

/** Work on one machine. Agents are cached once per process, so the cache is dropped on every change of machine. */
function on<T>(machine: TestMachine, work: () => Promise<T>): Promise<T> {
  const before = current;
  const enter = (next: TestMachine | undefined) => {
    if (current !== next) global.__flujo_flowsCache = undefined;
    current = next;
  };
  return machine.run(async () => {
    enter(machine);
    try { return await work(); } finally { enter(before); }
  });
}

const machineOf = (id: string) => id === mockDesk ? desk : laptop;
const other = (id: string) => id === mockDesk ? mockLaptop : mockDesk;
const deliver = (to: string, _path: string, request: FleetInStepRequest) => on(machineOf(to), () =>
  receiveInStep({ peerId: other(to), scopes: mockLinks.get(other(to))!.scopesGranted } as Parameters<typeof receiveInStep>[0], request));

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
const activity = () => recentFleetEvents(500).filter(event => event.kind === 'in-step').map(event => event.text);

beforeEach(async () => {
  mockCalls.length = 0;
  mockDeliver = deliver;
  mockState = undefined;
  mockLinks.clear();
  mockLinks.set(mockDesk, link(mockDesk, 'Desk'));
  mockLinks.set(mockLaptop, link(mockLaptop, 'Laptop'));
  current = undefined;
  global.__flujo_flowsCache = undefined;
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
    await on(desk, () => mcpService.updateServerConfig('search', app({ folder: 'Web', headers: { 'X-Team': 'red' } } as Partial<MCPServerConfig>)));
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
  });
});

describe('keys', () => {
  const keyThere = async () => on(laptop, async () => {
    const stored = await modelHere();
    return stored?.ApiKey ? decryptApiKey(stored.ApiKey) : '';
  });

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
