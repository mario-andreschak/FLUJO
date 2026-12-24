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
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { simpleGit } from 'simple-git';
import type { ResolvedNode } from '@/backend/execution/flow/engine/FlowEngine';
import type { SharedState } from '@/backend/execution/flow/types';
import { captureAfterAndEmit, captureBefore } from '@/backend/services/snapshot/snapshotHook';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { callTool } from '@/backend/services/mcp/tools';
import { modelService } from '@/backend/services/model';
import { updatePersonaSettings } from '@/backend/services/enduringAgents/personaAdmin';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { shadowRepoService } from '@/backend/services/snapshot/ShadowRepoService';
import { actingAsPerson, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { describeMachineChange, keepMachineChange, undoMachineChange } from '@/backend/services/fleet/machineChangeActions';
import { listMachineChanges } from '@/backend/services/fleet/machineChanges';
import { snapshotStore } from '@/backend/services/snapshot/SnapshotStore';
import { watchStepFiles } from '@/backend/services/snapshot/toolCallFiles';
import { DEFAULT_SNAPSHOT_RETENTION_POLICY } from '@/shared/types/snapshot';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';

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
    const shared = (name: string, extra: Partial<Model> = {}) => model({ displayName: name, fleet: { machineId: STUDIO, shownAs: name }, ...extra } as Partial<Model>);
    await modelService.addModel(shared('GPT on Studio'));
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
    await mcpService.updateServerConfig('search', app());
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
    await mcpService.updateServerConfig('search', app());
    await asStudio(() => mcpService.updateServerConfig('search', { serverUrl: 'https://other.example/mcp' } as Partial<MCPServerConfig>));
    await mcpService.updateServerConfig('search', { oauthTokens: { access_token: 'renewed', token_type: 'Bearer' } } as Partial<MCPServerConfig>);
    expect(await listMachineChanges()).toHaveLength(1);
  }));

  it('comes back after their work deleted it, and goes away after their work added it', inWorkspace(async () => {
    await mcpService.updateServerConfig('search', app());
    await asStudio(() => mcpService.deleteServerConfig('search'));
    await undoMachineChange((await listMachineChanges())[0].id);
    expect(await stored('search')).toMatchObject({ serverUrl: 'https://search.example/mcp', disabled: true });

    await asStudio(() => mcpService.updateServerConfig('extra', app({ name: 'extra' })));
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
  let folder: string;
  const write = (name: string, text: string) => fs.writeFile(path.join(folder, name), text);
  const read = (name: string) => fs.readFile(path.join(folder, name), 'utf8').catch(() => null);

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-machine-files-'));
    await simpleGit(folder).init();
  });
  afterEach(() => fs.rm(folder, { recursive: true, force: true }));

  async function step(change: () => Promise<unknown>): Promise<void> {
    const end = await watchStepFiles([folder]);
    await change();
    await end?.();
  }

  const lookRefs = async () => (await fs.readdir(snapshotStore.rootPath())).filter(name => /^[a-f0-9]{16}$/.test(name)).map(async (id) =>
    (await simpleGit().raw([`--git-dir=${path.join(snapshotStore.rootPath(), id, 'git')}`, 'for-each-ref', '--format=%(refname)', 'refs/flujo/looks'])).split('\n').filter(Boolean));

  it('go back to how they were, whatever their names, and files of the person stay as they are', inWorkspace(async () => {
    await write('Übersicht [neu].md', 'mine\n');
    await write('old.txt', 'a long enough text to be recognised as moved\n');
    await write('person.txt', 'one\n');
    await asStudio(() => step(async () => {
      await write('Übersicht [neu].md', 'theirs\n');
      await fs.rename(path.join(folder, 'old.txt'), path.join(folder, 'moved.txt'));
    }));
    await step(() => write('person.txt', 'two\n'));
    await asStudio(() => step(() => write('added.txt', 'theirs\n')));

    const changes = await listMachineChanges();
    expect(changes).toMatchObject([{ kind: 'files', itemId: folder, what: 'changed', name: path.basename(folder) }]);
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
  }), 60_000);

  it('that the person wrote or changed between two changes of that work stay as the person left them', inWorkspace(async () => {
    await write('page.txt', 'one\n');
    await asStudio(() => step(async () => { await write('a.txt', 'theirs\n'); await write('page.txt', 'theirs\n'); }));
    await write('report.txt', 'a day of teh person\n');
    await write('page.txt', 'two, by the person\n');
    await asStudio(() => step(async () => { await write('report.txt', 'a day of the person\n'); await write('page.txt', 'theirs again\n'); }));

    await undoMachineChange((await listMachineChanges())[0].id);
    expect(await read('a.txt')).toBeNull();
    expect(await read('report.txt')).toBe('a day of teh person\n');
    expect(await read('page.txt')).toBe('two, by the person\n');
  }), 60_000);

  it('leave no note when that work puts them back itself', inWorkspace(async () => {
    await write('page.txt', 'mine\n');
    await asStudio(() => step(async () => { await write('page.txt', 'theirs\n'); await write('b.txt', 'theirs\n'); }));
    await asStudio(() => step(async () => { await write('page.txt', 'mine\n'); await fs.rm(path.join(folder, 'b.txt')); }));
    expect(await listMachineChanges()).toEqual([]);
  }), 60_000);

  it('can go back however many states are made after the first change, which take no place of the person\'s own', inWorkspace(async () => {
    await snapshotStore.updatePolicy({ ...DEFAULT_SNAPSHOT_RETENTION_POLICY, maxCapturesPerRoot: 2 });
    await write('page.txt', 'mine\n');
    const own = await shadowRepoService.capture(folder);
    for (let turn = 1; turn <= 5; turn += 1) {
      await asStudio(() => step(async () => { await write('page.txt', `theirs ${turn}\n`); await write(`theirs-${turn}.txt`, 'theirs\n'); }));
      await asStudio(() => step(async () => undefined));
    }
    expect((await Promise.all(await lookRefs())).flat()).toHaveLength(1);
    expect(await shadowRepoService.isAvailable(folder, own!)).toBe(true);
    for (let turn = 1; turn <= 4; turn += 1) await shadowRepoService.capture(folder);
    expect(await shadowRepoService.isAvailable(folder, own!)).toBe(false);

    const [change] = await listMachineChanges();
    expect(await describeMachineChange(change.id)).toMatchObject({ canUndo: true, patch: expect.stringContaining('theirs 5') });
    await undoMachineChange(change.id);
    expect(await read('page.txt')).toBe('mine\n');
    expect(await read('theirs-1.txt')).toBeNull();
    await shadowRepoService.capture(folder);
    expect((await Promise.all(await lookRefs())).flat()).toEqual([]);
  }), 120_000);

  it('are noted for a call FLUJO makes between two steps, also in a project inside a wider allowed folder; reading saves nothing', inWorkspace(async () => {
    const rootsBefore = process.env.FLUJO_FS_ROOTS;
    process.env.FLUJO_FS_ROOTS = path.dirname(folder);
    const capture = jest.spyOn(shadowRepoService, 'look');
    try {
      await mcpService.updateServerConfig('files', {
        name: 'files', transport: 'streamable', serverUrl: 'https://files.example.test/mcp', disabled: false, rootPath: '',
        hostPathAccess: { environmentRootVariables: ['FLUJO_FS_ROOTS'], snapshots: true },
      } as unknown as Partial<MCPServerConfig>);
      const inputSchema = { type: 'object' };
      const client = {
        listTools: async () => ({ tools: [{ name: 'write_file', inputSchema }, { name: 'read_file', inputSchema, annotations: { readOnlyHint: true } }] }),
        callTool: async (call: { name: string; arguments: { path: string; content?: string } }) => {
          if (call.name === 'write_file') await fs.writeFile(call.arguments.path, call.arguments.content ?? '');
          return { content: [], ...(call.name === 'start' ? { _meta: { flujo: { running: true } } } : {}) };
        },
      } as unknown as Client;
      const page = path.join(folder, 'page.txt');
      const writePage = (content: string) => callTool(client, 'files', 'write_file', { path: page, content });

      expect(await writePage('mine\n')).toMatchObject({ success: true });
      expect(await asStudio(() => callTool(client, 'files', 'read_file', { path: page }))).toMatchObject({ success: true });
      expect(capture).not.toHaveBeenCalled();

      await asStudio(() => writePage('theirs / still theirs\n'));
      const [change] = await listMachineChanges();
      expect(change).toMatchObject({ kind: 'files', itemId: folder, by: [{ machineId: STUDIO }] });
      await undoMachineChange(change.id);
      expect(await read('page.txt')).toBe('mine\n');

      await asStudio(async () => {
        await callTool(client, 'files', 'status', { path: page });
        await write('person.txt', 'the person writes between two calls\n');
        await callTool(client, 'files', 'start', { path: page });
        await write('built.txt', 'written by the command that goes on\n');
        await callTool(client, 'files', 'status', { path: page });
      });
      const [later] = await listMachineChanges();
      expect((await describeMachineChange(later.id)).patch).toContain('built.txt');
      await undoMachineChange(later.id);
      expect([await read('built.txt'), await read('person.txt')]).toEqual([null, 'the person writes between two calls\n']);
    } finally {
      capture.mockRestore();
      if (rootsBefore === undefined) delete process.env.FLUJO_FS_ROOTS;
      else process.env.FLUJO_FS_ROOTS = rootsBefore;
    }
  }), 60_000);

  it('are noted for a step of a run that keeps no chat, as another machine\'s questions are; the person\'s own such run saves nothing', inWorkspace(async () => {
    const rootsBefore = process.env.FLUJO_FS_ROOTS;
    process.env.FLUJO_FS_ROOTS = folder;
    try {
      await mcpService.updateServerConfig('files', {
        name: 'files', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true, rootPath: '',
        hostPathAccess: { environmentRootVariables: ['FLUJO_FS_ROOTS'], snapshots: true },
      } as unknown as Partial<MCPServerConfig>);
      const node = {
        id: 'p', type: 'process', name: 'Write', handle: { node_params: { properties: { mcpNodes: [{ id: 'm', properties: { boundServer: 'files' } }] } } },
      } as unknown as ResolvedNode;
      const state = { ephemeral: true, conversationId: 'asked' } as unknown as SharedState;
      const run = async (text: string) => {
        const before = await captureBefore(node, state);
        await write('page.txt', text);
        await before?.noteChanges?.();
        await captureAfterAndEmit(node, before, state);
        return before;
      };
      expect(await run('mine\n')).toBeNull();
      await runForLinkedMachine(actingAsPerson(STUDIO), () => run('theirs\n'));
      const [change] = await listMachineChanges();
      expect(change).toMatchObject({ kind: 'files', itemId: folder });
      await undoMachineChange(change.id);
      expect(await read('page.txt')).toBe('mine\n');
    } finally {
      if (rootsBefore === undefined) delete process.env.FLUJO_FS_ROOTS;
      else process.env.FLUJO_FS_ROOTS = rootsBefore;
    }
  }), 60_000);

  it('say so when their earlier state is no longer stored, and can still be kept', inWorkspace(async () => {
    await asStudio(() => step(() => write('lost.txt', 'theirs\n')));
    await snapshotStore.deleteAll();
    const [change] = await listMachineChanges();
    expect(await describeMachineChange(change.id)).toMatchObject({ canUndo: false, patch: '' });
    await expect(undoMachineChange(change.id)).rejects.toThrow('no longer stored');
    await keepMachineChange(change.id);
    expect(await listMachineChanges()).toEqual([]);
  }), 60_000);
});
