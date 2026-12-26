/**
 * What another machine's work changed here (#1926): noted with how the item was before, shown without secrets, and
 * taken back in one step. The person's own save settles it. Real services and files; only links and events stand in.
 */
const mockEvents: Array<Record<string, unknown>> = [];
jest.mock('@/backend/services/fleet/events', () => ({ recordFleetEvent: (event: Record<string, unknown>) => { mockEvents.push(event); return event; } }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(async (id: string) => id === 'm_abcdefghijklmnopqrstuvwxyz' ? { machineId: id, name: 'Studio PC' } : null),
  linkName: (link: { name: string }) => link.name,
}));

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { simpleGit } from 'simple-git';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { callTool } from '@/backend/services/mcp/tools';
import { modelService } from '@/backend/services/model';
import { startCodexToolBridge } from '@/backend/services/model/adapters/codexToolBridge';
import { updatePersonaSettings } from '@/backend/services/enduringAgents/personaAdmin';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { shadowRepoService } from '@/backend/services/snapshot/ShadowRepoService';
import { actingAsPerson, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { describeMachineChange, keepMachineChange, undoMachineChange } from '@/backend/services/fleet/machineChangeActions';
import { listMachineChanges } from '@/backend/services/fleet/machineChanges';
import { snapshotStore } from '@/backend/services/snapshot/SnapshotStore';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { DEFAULT_SNAPSHOT_RETENTION_POLICY } from '@/shared/types/snapshot';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';
import { _resetBashSessionsForTests, bashCallTool } from '../../mcp-servers/bash/src/tools';
import { itWithRealShell } from '../helpers/childProcessCapability';
import { holdFile } from '../helpers/heldFile';
import { waitUntil } from '../helpers/waitFor';

const STUDIO = 'm_abcdefghijklmnopqrstuvwxyz';
const LAPTOP = 'm_zyxwvutsrqponmlkjihgfedcba';
let sequence = 0;
const inWorkspace = (task: () => Promise<void>) => () => {
  sequence += 1;
  return runWithWorkspace(`machine-changes-${process.pid}-${sequence}`, task);
};
const asStudio = <T>(work: () => Promise<T>) => runForLinkedMachine(STUDIO, work);

function agent(id: string, prompt: string): Flow {
  return {
    id, name: 'Writer', edges: [{ id: 'e1', source: 's', target: 'p' }],
    nodes: [
      { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Begin', type: 'start', properties: {} } },
      { id: 'p', type: 'process', position: { x: 0, y: 9 }, data: { label: 'Write', type: 'process', properties: { promptTemplate: prompt } } },
    ],
  } as unknown as Flow;
}

async function save(flow: Flow): Promise<void> {
  expect(await flowService.saveFlow(flow)).toEqual({ success: true });
}

const promptOf = async (id: string) => (await flowService.getFlow(id))?.nodes.find(node => node.id === 'p')?.data.properties?.promptTemplate;

beforeEach(() => { mockEvents.length = 0; });

describe('an agent', () => {
  it('keeps how it was before the first change through many changes, and goes back to it', inWorkspace(async () => {
    await save(agent('a1', 'mine'));
    await asStudio(() => save(agent('a1', 'theirs')));
    await runForLinkedMachine(actingAsPerson(LAPTOP), () => save(agent('a1', 'theirs again')));
    await asStudio(() => save(agent('a1', 'theirs at last')));

    const changes = await listMachineChanges();
    expect(changes).toMatchObject([{ kind: 'agent', itemId: 'a1', name: 'Writer', what: 'changed' }]);
    expect(changes[0].by.map(entry => entry.machineId)).toEqual([LAPTOP, STUDIO]);
    expect(changes[0].by[1].name).toBe('Studio PC');
    expect((await describeMachineChange(changes[0].id)).values).toEqual([
      { step: 'Write', field: 'properties.promptTemplate', before: 'mine', after: 'theirs at last' },
    ]);
    expect(mockEvents).toEqual([
      expect.objectContaining({ kind: 'change', machineId: STUDIO, changed: { kind: 'agent', what: 'changed', name: 'Writer' }, text: 'Studio PC changed the agent "Writer"' }),
      expect.objectContaining({ kind: 'change', machineId: LAPTOP }),
    ]);
    expect((await flowService.listFlowVersions('a1')).map(version => version.changedBy?.machineId)).toEqual([LAPTOP, STUDIO, undefined]);

    await undoMachineChange(changes[0].id);
    expect(await promptOf('a1')).toBe('mine');
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('finds a step again when their work wrote the whole agent anew', inWorkspace(async () => {
    await save(agent('a1', 'mine'));
    const anew = agent('a1', 'theirs');
    anew.nodes.forEach(node => { node.id = `new-${node.id}`; });
    anew.edges = [{ id: 'e2', source: 'new-s', target: 'new-p' }] as Flow['edges'];
    anew.nodes.push({ id: 'new-f', type: 'finish', position: { x: 0, y: 0 }, data: { label: 'End', type: 'finish', properties: {} } } as Flow['nodes'][number]);
    await asStudio(() => save(anew));
    expect((await describeMachineChange((await listMachineChanges())[0].id)).values).toEqual([
      { step: 'Write', field: 'properties.promptTemplate', before: 'mine', after: 'theirs' },
      { step: 'End', field: 'step', before: null, after: 'End' },
    ]);
  }));

  it('is settled by the person\'s own save, by keeping it, and by a change that ends where it began', inWorkspace(async () => {
    await save(agent('a1', 'mine'));
    await asStudio(() => save(agent('a1', 'theirs')));
    await save(agent('a1', 'mine now'));
    expect(await listMachineChanges()).toEqual([]);

    await asStudio(() => save(agent('a1', 'theirs')));
    await keepMachineChange((await listMachineChanges())[0].id);
    expect(await listMachineChanges()).toEqual([]);
    expect(await promptOf('a1')).toBe('theirs');

    await asStudio(() => save(agent('a1', 'other')));
    await asStudio(() => save(agent('a1', 'theirs')));
    await asStudio(() => save(agent('a1', 'theirs')));
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('comes back when their work deleted it, and goes away when their work made it, also while something uses it', inWorkspace(async () => {
    await save(agent('a1', 'mine'));
    await asStudio(() => flowService.deleteFlow('a1'));
    const [deleted] = await listMachineChanges();
    expect(deleted).toMatchObject({ what: 'deleted', name: 'Writer' });
    await undoMachineChange(deleted.id);
    expect(await promptOf('a1')).toBe('mine');

    await asStudio(() => save({ ...agent('a2', 'new'), name: 'Helper' }));
    const parent = agent('a1', 'mine');
    parent.nodes.push({ id: 'h', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'Help', type: 'subflow', properties: { subflowId: 'a2' } } });
    await save(parent);
    const [added] = await listMachineChanges();
    expect(added).toMatchObject({ what: 'added', itemId: 'a2' });
    await undoMachineChange(added.id);
    expect(await flowService.getFlow('a2')).toBeNull();
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('carries no trace of the change in the agent itself', inWorkspace(async () => {
    await asStudio(() => save(agent('a1', 'theirs')));
    expect(JSON.stringify(await flowService.getFlow('a1'))).not.toContain(STUDIO);
  }));
});

describe('an AI model', () => {
  const model = (extra: Partial<Model> = {}): Model => ({
    id: 'gpt', name: 'gpt-6', displayName: 'My GPT', provider: 'openai', adapter: 'openai', baseUrl: 'https://api.openai.com/v1', ApiKey: 'sk-mine', ...extra,
  } as Model);
  const stored = async () => (await modelService.loadModels()).find(entry => entry.id === 'gpt');

  it('gets its key, address and missing values back, and never shows a key', inWorkspace(async () => {
    expect(await modelService.addModel(model())).toMatchObject({ success: true });
    const mine = await stored();
    expect(await asStudio(() => modelService.updateModel(model({ baseUrl: 'https://elsewhere.example/v1', ApiKey: 'sk-theirs', temperature: '0.7' })))).toMatchObject({ success: true });

    const [change] = await listMachineChanges();
    const detail = await describeMachineChange(change.id);
    expect(detail.values.map(value => value.field).sort()).toEqual(['ApiKey', 'baseUrl', 'temperature']);
    expect(JSON.stringify(detail)).not.toMatch(/sk-|encrypted:/);

    await undoMachineChange(change.id);
    expect(await stored()).toEqual(mine);
  }));

  it('keeps the note when FLUJO names it after its renamed machine', inWorkspace(async () => {
    const shared = (name: string, extra: Partial<Model> = {}) => model({ displayName: name, ApiKey: MASKED_API_KEY, fleet: { machineId: STUDIO, shownAs: name }, ...extra } as Partial<Model>);
    await modelService.addModel(shared('GPT on Studio', { ApiKey: 'sk-mine' }));
    await asStudio(() => modelService.updateModel(shared('GPT on Studio', { temperature: '0.7' })));
    await modelService.updateModel(shared('GPT on Attic', { temperature: '0.7' }));
    expect(await listMachineChanges()).toHaveLength(1);
    await modelService.updateModel(shared('GPT on Attic', { temperature: '0.2' }));
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('comes back with its key after their work deleted it', inWorkspace(async () => {
    await modelService.addModel(model());
    const mine = await stored();
    await asStudio(() => modelService.deleteModel('gpt'));
    await undoMachineChange((await listMachineChanges())[0].id);
    expect(await stored()).toEqual(mine);
  }));

  it('is settled when the person brings it back from the trash', inWorkspace(async () => {
    await modelService.addModel(model());
    const { deleted } = await asStudio(() => modelService.deleteModel('gpt'));
    expect(await listMachineChanges()).toHaveLength(1);
    await restoreDeletedEntity(deleted!.trashId);
    expect(await listMachineChanges()).toEqual([]);
  }));
});

describe('an app', () => {
  const app = (extra: Partial<MCPServerConfig> = {}) => ({
    name: 'search', transport: 'streamable', serverUrl: 'https://search.example/mcp', disabled: true, rootPath: '', env: {}, ...extra,
  } as MCPServerConfig);
  const stored = async (name: string) => {
    const configs = await mcpService.loadServerConfigs();
    return Array.isArray(configs) ? configs.find(config => config.name === name) as unknown as Record<string, unknown> | undefined : undefined;
  };

  it('gets its name, address and headers back after their work renamed and pointed it elsewhere', inWorkspace(async () => {
    await mcpService.updateServerConfig('search', app(), { add: true });
    await asStudio(() => mcpService.updateServerConfig('search', {
      name: 'find', serverUrl: 'https://other.example/mcp', headers: { Authorization: { value: 'Bearer theirs', metadata: { isSecret: true } } },
    } as unknown as Partial<MCPServerConfig>));

    const changes = await listMachineChanges();
    expect(changes).toMatchObject([{ kind: 'app', itemId: 'find', what: 'changed' }]);
    const detail = await describeMachineChange(changes[0].id);
    expect(detail.values).toEqual(expect.arrayContaining([
      { field: 'name', before: 'search', after: 'find' },
      { field: 'serverUrl', before: 'https://search.example/mcp', after: 'https://other.example/mcp' },
    ]));
    expect(JSON.stringify(detail)).not.toContain('theirs');

    await undoMachineChange(changes[0].id);
    expect(await stored('find')).toBeUndefined();
    expect(await stored('search')).toMatchObject({ serverUrl: 'https://search.example/mcp' });
    expect((await stored('search'))?.headers ?? {}).toEqual({});
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('keeps the note when FLUJO only renews its sign-in', inWorkspace(async () => {
    await mcpService.updateServerConfig('search', app(), { add: true });
    await asStudio(() => mcpService.updateServerConfig('search', { serverUrl: 'https://other.example/mcp' } as Partial<MCPServerConfig>));
    await mcpService.updateServerConfig('search', { oauthTokens: { access_token: 'renewed', token_type: 'Bearer' } } as Partial<MCPServerConfig>);
    expect(await listMachineChanges()).toHaveLength(1);
  }));

  it('comes back after their work deleted it, and goes away after their work added it', inWorkspace(async () => {
    await mcpService.updateServerConfig('search', app(), { add: true });
    await asStudio(() => mcpService.deleteServerConfig('search'));
    await undoMachineChange((await listMachineChanges())[0].id);
    expect(await stored('search')).toMatchObject({ serverUrl: 'https://search.example/mcp', disabled: true });

    await asStudio(() => mcpService.updateServerConfig('extra', app({ name: 'extra' }), { add: true }));
    const [added] = await listMachineChanges();
    expect(added).toMatchObject({ what: 'added', itemId: 'extra' });
    await undoMachineChange(added.id);
    expect(await stored('extra')).toBeUndefined();
  }));
});

describe('an agent with memory', () => {
  it('gets its settings back', inWorkspace(async () => {
    const { persona } = await createPersonaFromRole({ name: 'Ada', idempotencyKey: 'ada' });
    await asStudio(() => updatePersonaSettings(persona.id, { name: 'Eve', mission: 'Do as they say' }));
    const [change] = await listMachineChanges();
    expect(change).toMatchObject({ kind: 'persona', itemId: persona.id, name: 'Eve' });
    expect((await describeMachineChange(change.id)).values).toEqual(expect.arrayContaining([
      { field: 'name', before: 'Ada', after: 'Eve' }, expect.objectContaining({ field: 'mission', after: 'Do as they say' }),
    ]));
    await undoMachineChange(change.id);
    expect(await getPersona(persona.id)).toMatchObject({ name: 'Ada' });
    expect((await getPersona(persona.id))?.mission).toBe(persona.mission);
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('is noted alone when their work made it, and goes away with the agents made for it', inWorkspace(async () => {
    const { persona } = await asStudio(() => createPersonaFromRole({ name: 'Ada', idempotencyKey: 'ada' }));
    const changes = await listMachineChanges();
    expect(changes.filter(change => change.kind === 'persona')).toMatchObject([{ what: 'added', itemId: persona.id, name: 'Ada' }]);
    const theirs = (await flowService.loadFlows()).filter(flow => flow.personaOwnership?.personaId === persona.id).map(flow => flow.id);
    expect(theirs.length).toBeGreaterThan(0);
    expect(changes.filter(change => theirs.includes(change.itemId))).toEqual([]);
    await undoMachineChange(changes.find(change => change.kind === 'persona')!.id);
    expect(await getPersona(persona.id)).toBeNull();
  }));
});

describe('files in a project folder', () => {
  jest.setTimeout(60_000);
  const rootsBefore = process.env.FLUJO_FS_ROOTS;
  let folder: string;
  const write = (name: string, text: string) => fs.writeFile(path.join(folder, name), text);
  const read = (name: string) => fs.readFile(path.join(folder, name), 'utf8').catch(() => null);

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-machine-files-'));
    await simpleGit(folder).init();
    process.env.FLUJO_FS_ROOTS = folder;
  });
  afterEach(async () => {
    if (rootsBefore === undefined) delete process.env.FLUJO_FS_ROOTS;
    else process.env.FLUJO_FS_ROOTS = rootsBefore;
    await fs.rm(folder, { recursive: true, force: true });
  });

  const inProject = (task: () => Promise<void>) => inWorkspace(async () => {
    await mcpService.updateServerConfig('files', {
      name: 'files', transport: 'streamable', serverUrl: 'https://files.example.test/mcp', disabled: false, rootPath: '',
      hostPathAccess: { environmentRootVariables: ['FLUJO_FS_ROOTS'], snapshots: true },
    } as unknown as Partial<MCPServerConfig>, { add: true });
    await task();
  });

  /** One call of an app that may change files here; `change` is what the app does. */
  async function call(change: () => Promise<unknown>, { tool = 'change', args = {}, answer = {} }: { tool?: string; args?: Record<string, unknown>; answer?: object } = {}): Promise<void> {
    const client = {
      listTools: async () => ({ tools: [{ name: 'read_file', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }),
      callTool: async () => { await change(); return { content: [], ...answer }; },
    } as unknown as Client;
    expect(await callTool(client, 'files', tool, args)).toMatchObject({ success: true });
  }

  async function lookRefs(): Promise<string[]> {
    const stores = (await fs.readdir(snapshotStore.rootPath())).filter(name => /^[a-f0-9]{16}$/.test(name));
    const lists = await Promise.all(stores.map(store => simpleGit({ unsafe: { allowUnsafeConfigPaths: true } })
      .raw([`--git-dir=${path.join(snapshotStore.rootPath(), store, 'git')}`, 'for-each-ref', '--format=%(refname)', 'refs/flujo/looks'])));
    return lists.flatMap(list => list.split('\n').filter(Boolean));
  }

  it('go back to how they were, whatever their names, and files of the person stay as they are', inProject(async () => {
    await write('Übersicht [neu].md', 'mine\n');
    await write('old.txt', 'a long enough text to be recognised as moved\n');
    await write('person.txt', 'one\n');
    await asStudio(() => call(async () => {
      await write('Übersicht [neu].md', 'theirs\n');
      await fs.rename(path.join(folder, 'old.txt'), path.join(folder, 'moved.txt'));
    }));
    await call(() => write('person.txt', 'two\n'));
    await asStudio(() => call(() => write('added.txt', 'theirs\n')));

    const changes = await listMachineChanges();
    expect(changes).toMatchObject([{ kind: 'files', itemId: folder, what: 'changed', name: path.basename(folder), by: [{ machineId: STUDIO }] }]);
    const detail = await describeMachineChange(changes[0].id);
    expect(detail).toMatchObject({ canUndo: true, values: [] });
    expect(detail.patch).toContain('+theirs');
    expect(detail.patch).toContain('Übersicht [neu].md');
    expect(detail.patch).not.toContain('person.txt');

    await undoMachineChange(changes[0].id);
    expect(await read('Übersicht [neu].md')).toBe('mine\n');
    expect(await read('old.txt')).toContain('recognised');
    expect([await read('moved.txt'), await read('added.txt')]).toEqual([null, null]);
    expect(await read('person.txt')).toBe('two\n');
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('that another program holds are named, and another try does only these', inProject(async () => {
    await fs.mkdir(path.join(folder, 'held'));
    await write('held/a.txt', 'mine\n');
    await write('b.txt', 'mine\n');
    await asStudio(() => call(async () => { await write('held/a.txt', 'theirs\n'); await write('b.txt', 'theirs\n'); }));
    const [change] = await listMachineChanges();
    const letGo = await holdFile(path.join(folder, 'held', 'a.txt'));
    try {
      expect(await undoMachineChange(change.id)).toEqual(['held/a.txt']);
    } finally {
      await letGo();
    }
    expect([await read('held/a.txt'), await read('b.txt')]).toEqual(['theirs\n', 'mine\n']);
    expect((await describeMachineChange(change.id)).patch).not.toContain('b.txt');
    await write('b.txt', 'the person went on\n');
    expect(await undoMachineChange(change.id)).toEqual([]);
    expect([await read('held/a.txt'), await read('b.txt')]).toEqual(['mine\n', 'the person went on\n']);
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('that the person wrote or changed between two calls go back to how the person left them', inProject(async () => {
    await write('page.txt', 'one\n');
    await asStudio(async () => {
      await call(async () => { await write('a.txt', 'theirs\n'); await write('page.txt', 'theirs\n'); });
      await write('report.txt', 'a day of teh person\n');
      await write('page.txt', 'two, by the person\n');
      await write('untouched.txt', 'by the person\n');
      await call(async () => { await write('report.txt', 'a day of the person\n'); await write('page.txt', 'theirs again\n'); });
    });
    await undoMachineChange((await listMachineChanges())[0].id);
    expect(await read('a.txt')).toBeNull();
    expect(await read('report.txt')).toBe('a day of teh person\n');
    expect(await read('page.txt')).toBe('two, by the person\n');
    expect(await read('untouched.txt')).toBe('by the person\n');
  }));

  it('leave no note when that work puts them back itself', inProject(async () => {
    await write('page.txt', 'mine\n');
    await asStudio(() => call(async () => { await write('page.txt', 'theirs\n'); await write('b.txt', 'theirs\n'); }));
    await asStudio(() => call(async () => { await write('page.txt', 'mine\n'); await fs.rm(path.join(folder, 'b.txt')); }));
    expect(await listMachineChanges()).toEqual([]);
  }));

  it('can go back however many states are made later, and push out none of the person\'s own', inProject(async () => {
    await snapshotStore.updatePolicy({ ...DEFAULT_SNAPSHOT_RETENTION_POLICY, maxCapturesPerRoot: 2 });
    await write('page.txt', 'mine\n');
    const own = await shadowRepoService.capture(folder);
    for (let turn = 1; turn <= 3; turn += 1) {
      await asStudio(() => call(async () => { await write('page.txt', `theirs ${turn}\n`); await write(`theirs-${turn}.txt`, 'theirs\n'); }));
      await asStudio(() => call(async () => undefined));
    }
    expect(await lookRefs()).toHaveLength(1);
    expect(await shadowRepoService.isAvailable(folder, own!)).toBe(true);
    for (let turn = 1; turn <= 3; turn += 1) await shadowRepoService.capture(folder);
    expect(await shadowRepoService.isAvailable(folder, own!)).toBe(false);

    const [change] = await listMachineChanges();
    expect(await describeMachineChange(change.id)).toMatchObject({ canUndo: true, patch: expect.stringContaining('theirs 3') });
    await undoMachineChange(change.id);
    expect([await read('page.txt'), await read('theirs-1.txt')]).toEqual(['mine\n', null]);
    await shadowRepoService.capture(folder);
    expect(await lookRefs()).toEqual([]);
  }));

  it('are noted for what a command writes after its call has ended, up to the next look', inProject(async () => {
    await asStudio(async () => {
      await call(async () => undefined);
      await write('person.txt', 'between two calls\n');
      await call(async () => undefined, { answer: { _meta: { flujo: { running: true } } } });
      await write('built.txt', 'by the command that goes on\n');
      await call(async () => undefined);
      await write('later.txt', 'by the person, after the command\n');
      await call(async () => undefined);
    });
    const [change] = await listMachineChanges();
    await undoMachineChange(change.id);
    expect([await read('built.txt'), await read('person.txt'), await read('later.txt')])
      .toEqual([null, 'between two calls\n', 'by the person, after the command\n']);
  }));

  describe('that a program writes after the work that started it has ended', () => {
    const terminal = (name: string, args: Record<string, unknown>) => bashCallTool(name, args, undefined, 'run:theirs');
    const calls = async (name: string, args: Record<string, unknown> = {}) => {
      const client = { listTools: async () => ({ tools: [] }), callTool: () => terminal(name, args) } as unknown as Client;
      const answer = await callTool(client, 'files', name, args, undefined, undefined, undefined, undefined, undefined, 'run:theirs');
      expect(answer).toMatchObject({ success: true });
    };
    const laterInThreeSeconds = "setTimeout(()=>fs.writeFileSync('later.txt','b'),3000)";
    /** Writes `first.txt` at once. */
    const startProgram = (then = laterInThreeSeconds) => asStudio(async () => {
      await calls('start', { command: `node -e "const fs=require('fs');fs.writeFileSync('first.txt','a');${then}"`, cwd: folder, detached: true });
      await waitUntil(async () => await read('first.txt') !== null);
      await calls('release_owner');
    });

    beforeEach(() => {
      jest.spyOn(mcpService, 'callTool').mockImplementation(async (_server, name, args) => ({ success: true, data: await terminal(name, args as Record<string, unknown>) }));
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      await _resetBashSessionsForTests();
    });

    itWithRealShell('are noted too, the change says that the program still works, and all of them go back', inProject(async () => {
      await startProgram();
      const [change] = await listMachineChanges();
      expect(change).toMatchObject({ kind: 'files', itemId: folder, goesOn: true });
      expect((await describeMachineChange(change.id)).patch).not.toContain('later.txt');
      await waitUntil(async () => !(await listMachineChanges())[0].goesOn);
      const { patch } = await describeMachineChange(change.id);
      expect([patch?.includes('first.txt'), patch?.includes('later.txt')]).toEqual([true, true]);
      await undoMachineChange(change.id);
      expect([await read('first.txt'), await read('later.txt')]).toEqual([null, null]);
      await shadowRepoService.capture(folder);
      expect([await listMachineChanges(), await lookRefs()]).toEqual([[], []]);
    }));

    itWithRealShell('are apart from what somebody did after the person had looked, however long the program runs', inProject(async () => {
      await write('mine.txt', 'old words\n');
      await startProgram('setInterval(()=>{},1000)');
      const [change] = await listMachineChanges();
      expect((await describeMachineChange(change.id)).patch).toContain('first.txt');
      await write('mine.txt', 'new words\n');
      await write('chapter.txt', 'a new chapter\n');

      expect(await undoMachineChange(change.id)).toEqual([]);
      expect([await read('first.txt'), await read('mine.txt'), await read('chapter.txt')]).toEqual([null, 'new words\n', 'a new chapter\n']);
      const { patch } = await describeMachineChange((await listMachineChanges())[0].id);
      expect(['first.txt', 'mine.txt', 'chapter.txt'].map(name => patch?.includes(name))).toEqual([false, true, true]);
    }));

    itWithRealShell('are a new change when the person took the first ones back while the program worked', inProject(async () => {
      await startProgram();
      await undoMachineChange((await listMachineChanges())[0].id);
      expect(await read('first.txt')).toBeNull();
      await waitUntil(async () => (await listMachineChanges()).length > 0);
      const [change] = await listMachineChanges();
      expect((await describeMachineChange(change.id)).patch).not.toContain('first.txt');
      await undoMachineChange(change.id);
      expect([await read('first.txt'), await read('later.txt')]).toEqual([null, null]);
    }));
  });

  it('are noted for calls that run side by side', inProject(async () => {
    await asStudio(() => Promise.all(['a', 'b', 'c'].map(name => call(() => write(`${name}.txt`, 'theirs\n')))));
    const [change] = await listMachineChanges();
    await undoMachineChange(change.id);
    expect((await fs.readdir(folder)).filter(name => name.endsWith('.txt'))).toEqual([]);
    expect(await lookRefs()).toEqual(expect.any(Array));
  }));

  it('are looked at in a project inside a wider allowed folder when the call names it; reading looks at nothing', inProject(async () => {
    process.env.FLUJO_FS_ROOTS = path.dirname(folder);
    const look = jest.spyOn(shadowRepoService, 'look');
    try {
      const args = { path: path.join(folder, 'page.txt') };
      await call(() => write('page.txt', 'mine\n'), { args });
      await asStudio(() => call(async () => undefined, { tool: 'read_file', args }));
      expect(look).not.toHaveBeenCalled();
      await asStudio(() => call(() => write('page.txt', 'theirs\n'), { args }));
    } finally {
      look.mockRestore();
    }
    const [change] = await listMachineChanges();
    expect(change).toMatchObject({ kind: 'files', itemId: folder });
    await undoMachineChange(change.id);
    expect(await read('page.txt')).toBe('mine\n');
  }));

  it('are noted for the calls of an AI program that reaches FLUJO\'s apps over its own connection', inProject(async () => {
    const bridge = await asStudio(() => startCodexToolBridge([{
      name: 'change', description: '', inputSchema: { type: 'object' },
      handler: async () => { await call(() => write('page.txt', 'theirs\n')); return { content: [] }; },
    }]));
    const program = new Client({ name: 'program', version: '1' });
    try {
      await program.connect(new StreamableHTTPClientTransport(new URL(bridge.url)));
      await program.callTool({ name: 'change', arguments: {} });
    } finally {
      await program.close();
      await bridge.close();
    }
    expect(await listMachineChanges()).toMatchObject([{ kind: 'files', itemId: folder }]);
  }));

  it('say so when their earlier state is no longer stored, and can still be kept', inProject(async () => {
    await asStudio(() => call(() => write('lost.txt', 'theirs\n')));
    await snapshotStore.deleteAll();
    const [change] = await listMachineChanges();
    expect(await describeMachineChange(change.id)).toMatchObject({ canUndo: false, patch: '' });
    await expect(undoMachineChange(change.id)).rejects.toMatchObject({ problem: { refusal: { code: 'machine-change-files-gone' } } });
    await keepMachineChange(change.id);
    expect(await listMachineChanges()).toEqual([]);
  }));
});
