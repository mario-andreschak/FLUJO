/**
 * An agent changes things on another machine (#1917): `fleet_copy` and `fleet_remove` of the FLUJO tool server, through
 * the owner routes, to the stores of the other machine. Both machines are real here, each in its own workspace; only the
 * signed call between them is short-circuited to the receiving service.
 */
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(), listLinks: jest.fn(async () => []), updateLink: jest.fn(), linkName: (link: { card: { name: string } }) => link.card.name,
}));

import type { SharedState } from '@/backend/execution/flow/types';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { fleetJson } from '@/backend/services/fleet/client';
import { FleetError } from '@/backend/services/fleet/errors';
import { getLink } from '@/backend/services/fleet/links';
import { listMachineChanges } from '@/backend/services/fleet/machineChanges';
import { undoMachineChange } from '@/backend/services/fleet/machineChangeActions';
import { receiveItems } from '@/backend/services/fleet/receive';
import { removeHere, validateRemoveRequest } from '@/backend/services/fleet/remove';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { getSchedulerService } from '@/backend/services/scheduler';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { listTrash } from '@/backend/services/trash';
import { decryptApiKey } from '@/backend/services/model/encryption';
import * as copyRoute from '@/app/api/fleet/machines/[machineId]/copy/route';
import * as removeRoute from '@/app/api/fleet/machines/[machineId]/remove/route';
import type { FleetScope } from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { withToolCallInFlight, withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { waitUntil } from '../helpers/waitFor';
import { setFleetFetchForTests } from '../../mcp-servers/flujo/src/fleetTools';
import { answerToolCall } from '../../mcp-servers/flujo/src/toolCall';

const LAPTOP = 'm_zyxwvutsrqponmlkjihgfedcba';
const STUDIO = 'm_abcdefghijklmnopqrstuvwxyz';
const SCOPES: FleetScope[] = ['read', 'manage', 'logins'];
const saved = { ...process.env };
let sequence = 0;
let laptop = '';
let scopes: FleetScope[] = SCOPES;

const onLaptop = <T>(work: () => T) => runWithWorkspace(laptop, work);
const onStudio = <T>(work: () => T) => runWithWorkspace(DEFAULT_WORKSPACE, work);

function agent(id: string, name: string, properties: Record<string, unknown> = {}): Flow {
  return {
    id, name, edges: [],
    nodes: [
      { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Begin', type: 'start', properties: {} } },
      { id: 'p', type: 'process', position: { x: 0, y: 9 }, data: { label: 'Write', type: 'process', properties } },
    ],
  } as unknown as Flow;
}

const gpt = (extra: Partial<Model> = {}) => ({
  id: 'gpt', name: 'gpt-6', displayName: 'My GPT', provider: 'openai', adapter: 'openai', baseUrl: 'https://api.openai.com/v1', ApiKey: 'sk-mine', ...extra,
}) as Model;

async function tool(name: string, args: Record<string, unknown>, run?: string) {
  const result = await onLaptop(() => answerToolCall({ name, arguments: { machine: 'Studio PC', ...args }, _meta: { flujo: run ? { ownerScope: run } : {} } }));
  const text = (result.content[0] as { text: string }).text;
  return { failed: result.isError === true, text, body: () => JSON.parse(text) };
}

beforeEach(async () => {
  laptop = `agent-changes-${process.pid}-${++sequence}`;
  scopes = SCOPES;
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  process.env.FLUJO_BASE_URL = 'http://127.0.0.1:4317';
  await onStudio(async () => {
    for (const flow of await flowService.loadFlows()) await flowService.deleteFlow(flow.id);
    for (const model of await modelService.loadModels()) await modelService.deleteModel(model.id);
  });
  jest.mocked(getLink).mockImplementation(async (id: string) => ({
    machineId: id, card: { name: id === STUDIO ? 'Studio PC' : 'Laptop' }, scopesHeld: scopes, scopesGranted: scopes,
  }) as never);
  jest.mocked(fleetJson).mockReset().mockImplementation(async (_machine, path, init) => {
    const body = JSON.parse(init!.body as string);
    const principal = { peerId: LAPTOP, scopes };
    return path.startsWith('/api/fleet/remove') ? removeHere(principal, validateRemoveRequest(body)) : receiveItems(principal, body);
  });
  setFleetFetchForTests(async (url, init) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/fleet/directory') return Response.json({ machines: [{ machineId: STUDIO, name: 'Studio PC', kind: 'desktop', state: 'online' }] });
    const route = pathname.endsWith('/copy') ? copyRoute : removeRoute;
    const request = new Request(url, { method: init.method, headers: { ...init.headers, host: '127.0.0.1:4317' }, body: init.body });
    return route.POST(request as never, { params: Promise.resolve({ machineId: STUDIO }) } as never);
  });
  await onLaptop(async () => {
    await modelService.addModel(gpt());
    await flowService.saveFlow(agent('writer', 'Writer', { boundModel: 'gpt', promptTemplate: 'first' }));
  });
});

afterEach(() => {
  process.env = { ...saved };
  setFleetFetchForTests(undefined);
});

/** Copies the model with its key from a run at work in a chat on the laptop, up to the card that asks the person. */
async function copyWithKeysUpToTheCard() {
  onLaptop(() => getConversationStates().set('chat-1', { conversationId: 'chat-1', logicalRunId: 'run-1' } as SharedState));
  const copied = tool.bind(null, 'fleet_copy', { items: [{ kind: 'model', name: 'My GPT' }], with_keys: true }, 'run:run-1');
  let done!: ReturnType<typeof tool>;
  void onLaptop(() => withToolCallOfRun({ toolCallId: 'copy-1', conversationId: 'chat-1', runId: 'run-1' }, () =>
    withToolCallInFlight('flujo', { toolName: 'fleet_copy', timeout: 60 }, async () => {
      done = copied();
      return { success: true, data: await done };
    })));
  const cards = () => onLaptop(() => listPendingToolCalls('chat-1'));
  await waitUntil(() => cards().length === 1);
  const [card] = cards();
  return {
    card: { name: card.function.name, args: JSON.parse(card.function.arguments) },
    answer: (yes: boolean) => { onLaptop(() => resolvePendingApproval('chat-1', card.id, { approved: yes })); return done; },
  };
}

describe('fleet_copy', () => {
  it('creates an agent there with the model it needs, says which key stayed, and changes it with the next copy', async () => {
    const first = await tool('fleet_copy', { items: [{ kind: 'agent', name: 'writer' }] });
    expect(first.failed).toBe(false);
    expect(first.body()).toEqual({
      machine: 'Studio PC',
      items: [
        { kind: 'model', name: 'My GPT', result: 'copied', goesWith: 'Writer', leftOut: ['API key'] },
        { kind: 'agent', name: 'Writer', result: 'copied' },
      ],
    });
    await onLaptop(() => flowService.saveFlow(agent('writer', 'Writer', { boundModel: 'gpt', promptTemplate: 'second' })));
    await tool('fleet_copy', { items: [{ kind: 'agent', name: 'Writer' }] });
    const there = await onStudio(() => flowService.loadFlows());
    expect(there.map(flow => [flow.id, flow.nodes[1].data.properties?.promptTemplate])).toEqual([['writer', 'second']]);
  });

  it('shows on the other machine as a change of this one, also when the link lets it act as the person, and can be taken back', async () => {
    scopes = [...SCOPES, 'impersonate'];
    await tool('fleet_copy', { items: [{ kind: 'agent', name: 'Writer' }] });
    const changes = await onStudio(listMachineChanges);
    expect(changes.map(change => [change.kind, change.name, change.what, change.by[0].machineId]).sort()).toEqual([
      ['agent', 'Writer', 'added', LAPTOP], ['model', 'My GPT', 'added', LAPTOP],
    ]);
    await onStudio(() => undoMachineChange(changes.find(change => change.kind === 'agent')!.id));
    expect(await onStudio(() => flowService.loadFlows())).toEqual([]);
  });

  it('brings an agent whose list of stand-in AI models lost a member, with the ones that are left', async () => {
    await onLaptop(async () => {
      await modelService.addModel(gpt({ id: 'spare', displayName: 'Spare' }));
      await modelService.addModel({ id: 'list', name: 'policy/both', displayName: 'Both', ApiKey: '', fallbackPolicy: { modelIds: ['gpt', 'spare'] } } as unknown as Model);
      await modelService.deleteModel('spare');
      await flowService.saveFlow(agent('writer', 'Writer', { boundModel: 'list' }));
    });
    for (const _again of [1, 2]) {
      const copy = await tool('fleet_copy', { items: [{ kind: 'agent', name: 'Writer' }] });
      expect(copy.body().items.map((item: { name: string; result: string }) => [item.name, item.result])).toEqual([['My GPT', 'copied'], ['Both', 'copied'], ['Writer', 'copied']]);
    }
    expect((await onStudio(() => modelService.loadModels())).find(model => model.id === 'list')?.fallbackPolicy?.modelIds).toEqual(['gpt', 'spare']);
  });

  it('says so when the FLUJO there is too old to keep a list of the changes', async () => {
    jest.mocked(fleetJson).mockImplementationOnce(async () => ({ results: [{ item: { kind: 'model', id: 'gpt' }, name: 'My GPT', ok: true }] }));
    expect((await tool('fleet_copy', { items: [{ kind: 'model', name: 'My GPT' }] })).body().note).toContain('cannot be taken back there');
  });

  it('sends keys only after the person said yes in the chat, and names every key', async () => {
    const { card, answer } = await copyWithKeysUpToTheCard();
    expect(card).toEqual({ name: 'send_keys', args: { machine: 'Studio PC', keys: [{ of: 'My GPT', key: 'API key' }] } });
    expect(fleetJson).not.toHaveBeenCalled();
    expect((await answer(true)).body().items).toEqual([{ kind: 'model', name: 'My GPT', result: 'copied' }]);
    expect(await onStudio(async () => decryptApiKey((await modelService.loadModels())[0].ApiKey!))).toBe('sk-mine');
  });

  it('keeps the question about keys with the call that asked it, so its answer counts after a restart', async () => {
    const { answer } = await copyWithKeysUpToTheCard();
    expect(onLaptop(() => getConversationStates().get('chat-1')?.pendingInputs)).toEqual([
      expect.objectContaining({ kind: 'approval', text: 'send_keys', toolCallId: 'copy-1' }),
    ]);
    await answer(true);
  });

  it('sends nothing after a no, and nothing when nobody can be asked', async () => {
    const { answer } = await copyWithKeysUpToTheCard();
    expect((await answer(false)).text).toContain('The person did not allow these keys to go to Studio PC');
    const alone = await tool('fleet_copy', { items: [{ kind: 'model', name: 'My GPT' }], with_keys: true }, 'run:gone');
    expect(alone.text).toContain('nobody can be asked here');
    expect(fleetJson).not.toHaveBeenCalled();
  });

  it('asks nobody when no key would travel', async () => {
    await onLaptop(() => modelService.updateModel(gpt({ ApiKey: '' })));
    expect((await tool('fleet_copy', { items: [{ kind: 'model', name: 'My GPT' }], with_keys: true })).failed).toBe(false);
  });

  it('says what there is when a name does not fit, and stops at what the link allows', async () => {
    expect((await tool('fleet_copy', { items: [{ kind: 'agent', name: 'Poet' }] })).text).toContain('There is no agent called "Poet". What to do: Pick one of these: "Writer" (writer).');
    expect((await tool('fleet_copy', { items: [{ kind: 'login', name: 'codex' }] })).text).toBe('"kind" must be one of: agent, model, app, agent_with_memory.');
    scopes = ['read'];
    expect((await tool('fleet_copy', { items: [{ kind: 'agent', name: 'Writer' }] })).text).toContain('allow "Change settings"');
    expect(await onStudio(() => flowService.loadFlows())).toEqual([]);
  });
});

describe('fleet_remove', () => {
  beforeEach(() => onStudio(async () => {
    await modelService.addModel(gpt());
    await flowService.saveFlow(agent('writer', 'Writer', { boundModel: 'gpt' }));
    const editor = agent('editor', 'Editor');
    editor.nodes.push({ id: 'h', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'Help', type: 'subflow', properties: { subflowId: 'writer' } } });
    editor.nodes.push({ id: 'm', type: 'mcp', position: { x: 0, y: 0 }, data: { label: 'Search', type: 'mcp', properties: { boundServer: 'search' } } });
    await flowService.saveFlow(editor);
    await mcpService.updateServerConfig('search', { name: 'search', transport: 'streamable', serverUrl: 'https://search.example/mcp', disabled: true, rootPath: '', env: {} } as unknown as MCPServerConfig, { add: true });
  }));

  it('deletes an agent, a model and an app that are in use, names what uses them, and taking it back brings all of it back', async () => {
    const scheduler = getSchedulerService();
    const trash = await onStudio(listTrash);
    const { execution } = await onStudio(() => scheduler.create({ name: 'Nightly', enabled: true, flowId: 'writer', prompt: 'Go', trigger: { type: 'schedule', cron: '0 3 * * *' } }));
    expect((await tool('fleet_remove', { kind: 'agent', name: 'Writer' })).body()).toMatchObject({ machine: 'Studio PC', deleted: 'Writer', usedBy: ['Nightly', 'Editor'] });
    expect(recentFleetEvents().at(-1)).toMatchObject({ kind: 'change', toMachineId: STUDIO, changed: { kind: 'agent', what: 'deleted', name: 'Writer' } });
    expect((await tool('fleet_remove', { kind: 'app', name: 'search' })).body()).toMatchObject({ deleted: 'search', usedBy: ['Editor'] });
    expect((await tool('fleet_remove', { kind: 'model', name: 'my gpt' })).body()).toEqual({ machine: 'Studio PC', deleted: 'My GPT' });
    await onStudio(async () => {
      expect((await flowService.loadFlows()).map(flow => flow.name)).toEqual(['Editor']);
      expect(await modelService.loadModels()).toEqual([]);
      const deleted = (await listMachineChanges()).filter(change => change.what === 'deleted');
      expect(deleted.map(change => change.name).sort()).toEqual(['My GPT', 'Writer', 'search']);
      for (const change of deleted) await undoMachineChange(change.id);
      expect((await flowService.loadFlows()).map(flow => flow.name).sort()).toEqual(['Editor', 'Writer']);
      expect(await modelService.loadModels()).toMatchObject([{ id: 'gpt' }]);
      expect((await flowService.getFlow('editor'))!.nodes.map(node => node.data.properties).slice(2)).toMatchObject([{ subflowId: 'writer' }, { boundServer: 'search' }]);
      expect(await scheduler.get(execution!.id)).toMatchObject({ enabled: true, flowId: 'writer' });
      expect(await listTrash()).toEqual(trash);
      await scheduler.delete(execution!.id);
    });
  });

  it('deletes a model that a fallback list names, and leaves the list as it is', async () => {
    await onStudio(async () => {
      await modelService.addModel(gpt({ id: 'spare', displayName: 'Spare' }));
      expect(await modelService.addModel({ id: 'list', name: 'policy/both', displayName: 'Both', ApiKey: '', fallbackPolicy: { modelIds: ['gpt', 'spare'] } } as unknown as Model)).toMatchObject({ success: true });
    });
    expect((await tool('fleet_remove', { kind: 'model', name: 'My GPT' })).body()).toMatchObject({ deleted: 'My GPT', usedBy: ['Both', 'Writer'] });
    expect((await onStudio(() => modelService.loadModels())).find(model => model.id === 'list')?.fallbackPolicy?.modelIds).toEqual(['gpt', 'spare']);
  });

  it('says so when the FLUJO there is too old to delete for another machine', async () => {
    jest.mocked(fleetJson).mockRejectedValueOnce(FleetError.of('SCOPE_DENIED', 'This connection does not allow "impersonate" on that machine.', { detail: 'POST /api/fleet/remove needs the "impersonate" scope.' }));
    expect((await tool('fleet_remove', { kind: 'model', name: 'My GPT' })).text).toContain('Update FLUJO on Studio PC');
  });
});
