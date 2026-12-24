/**
 * An agent with memory (a Persona) goes to another machine (#1916). Both machines are real here, each in its own
 * workspace; only the signed call between them is short-circuited to the receiving service.
 */
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(async (id: string) => ({
    machineId: id, card: { name: id === 'm_zyxwvutsrqponmlkjihgfedcba' ? 'Laptop' : 'Studio PC' }, scopesHeld: ['read', 'manage'], scopesGranted: ['read', 'manage'],
  })),
  listLinks: jest.fn(async () => []), updateLink: jest.fn(), linkName: (link: { card: { name: string } }) => link.card.name,
}));

import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { forgetMemory } from '@/backend/services/enduringAgents/memoryKernel';
import { deletePersona, previewPersonaDeletion } from '@/backend/services/enduringAgents/personaDeletion';
import { grantPersonaAppAccess, replacePersonaAppAccess } from '@/backend/services/enduringAgents/personaAppGrants';
import { updatePersonaSettings } from '@/backend/services/enduringAgents/personaAdmin';
import { readPersonaComposition } from '@/backend/services/enduringAgents/personaComposition';
import { listVersions } from '@/backend/services/enduringAgents/personaVersions';
import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import {
  getPersona, listBehaviorBindings, listMemoryItems, listPersonaAppGrants, listPersonas, saveMemoryItem, saveMemoryItems,
} from '@/backend/services/enduringAgents/store';
import { fleetJson } from '@/backend/services/fleet/client';
import { itemByName } from '@/backend/services/fleet/byName';
import { copyToMachine } from '@/backend/services/fleet/copy';
import { deleteItem } from '@/backend/services/fleet/deleteItem';
import { recentFleetEvents } from '@/backend/services/fleet/events';
import { listMachineChanges } from '@/backend/services/fleet/machineChanges';
import { describeMachineChange, undoMachineChange } from '@/backend/services/fleet/machineChangeActions';
import { receiveItems } from '@/backend/services/fleet/receive';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import type { MemoryItem, Persona } from '@/shared/types/enduringAgent';
import type { FleetCopyRequest } from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';
import { writesDoNotWaitForTheDisk } from '../helpers/powerCut';

const LAPTOP = 'm_zyxwvutsrqponmlkjihgfedcba';
const STUDIO = 'm_abcdefghijklmnopqrstuvwxyz';
let sequence = 0;
let laptop = '';
let persona: Persona;

const onLaptop = <T>(work: () => T) => runWithWorkspace(laptop, work);
const onStudio = <T>(work: () => T) => runWithWorkspace(DEFAULT_WORKSPACE, work);

function agent(id: string, name: string, calls?: string): Flow {
  const node = (nodeId: string, type: string, properties: Record<string, unknown>, x: number) => (
    { id: nodeId, type, position: { x, y: 0 }, data: { label: nodeId, type, properties } });
  return {
    id, name, behaviorRules: [],
    nodes: [
      node('start', 'start', { promptTemplate: 'Go.' }, 0), node('work', 'process', { promptTemplate: `Do ${name}.`, boundModel: 'model-test' }, 200),
      ...(calls ? [node('ask', 'subflow', { subflowId: calls }, 400)] : []), node('end', 'finish', {}, 600),
    ],
    edges: [
      { id: 'a', source: 'start', target: 'work' },
      ...(calls ? [{ id: 'b', source: 'work', target: 'ask' }, { id: 'c', source: 'ask', target: 'end' }] : [{ id: 'b', source: 'work', target: 'end' }]),
    ],
  } as unknown as Flow;
}

const app = (name: string) => ({
  name, transport: 'streamable', serverUrl: `https://${name}.example/mcp`, disabled: false, rootPath: '', env: {},
}) as unknown as MCPServerConfig;

function memories(from: number, count: number): MemoryItem[] {
  return Array.from({ length: count }, (_, index) => ({
    schemaVersion: 1, id: `memory_${sequence}_${from + index}`, personaId: persona.id, kind: 'semantic', scope: 'persona', status: 'active',
    content: `Fact number ${from + index}`, confidence: 1, importance: 0.5, trust: 'explicit_user',
    sourceRefs: [{ kind: 'user_statement', id: 'chat' }], createdAt: 1000 + index, updatedAt: 1000 + index,
  }));
}

const copy = (extra: Partial<FleetCopyRequest> = {}) => (
  onLaptop(() => copyToMachine(STUDIO, { items: [{ kind: 'persona', id: persona.id }], withSecrets: false, ...extra }))
);
const there = (id = persona.id) => onStudio(() => getPersona(id));
const remembered = (id = persona.id) => onStudio(async () => (await listMemoryItems(id)).filter(item => item.status === 'active').map(item => item.content));

beforeAll(writesDoNotWaitForTheDisk);
beforeEach(async () => {
  laptop = `persona-copy-${process.pid}-${++sequence}`;
  jest.mocked(fleetJson).mockReset().mockImplementation(async (_machine, _path, init) => (
    receiveItems({ peerId: LAPTOP, scopes: ['read', 'manage'] } as never, JSON.parse(init!.body as string))
  ));
  persona = await onLaptop(async () => {
    await flowService.saveFlow(agent(`lookup-${sequence}`, `Lookup ${sequence}`));
    await flowService.saveFlow(agent(`research-${sequence}`, `Research ${sequence}`, `lookup-${sequence}`));
    await flowService.saveFlow(agent(`write-${sequence}`, `Write ${sequence}`));
    await mcpService.updateServerConfig('notes', app('notes'));
    const created = await createPersonaFromRole({
      name: `Ada ${sequence}`, mission: 'Know everything about ships.', behaviorFlowRefs: [`research-${sequence}`, `write-${sequence}`], appRefs: [],
      initialMemories: [{ content: 'The person likes short answers.' }],
    });
    await grantPersonaAppAccess(created.persona.id, { mcpServerName: 'notes', enabledTools: ['read'] });
    return (await getPersona(created.persona.id))!;
  });
});

describe('copying an agent with memory', () => {
  it('arrives with its role, its agents, its app and what it remembers, ready to work', async () => {
    const answer = await copy();
    expect(answer.problem).toBeUndefined();
    expect(answer.results.filter(result => result.item.kind === 'persona')).toEqual([
      { item: { kind: 'persona', id: persona.id }, ok: true, name: persona.name, leftOut: ['Sign-ins of its apps', 'Open tasks', 'Chats', 'Automations'] },
    ]);
    expect(await there()).toMatchObject({
      name: persona.name, mission: 'Know everything about ships.', roleVersionId: persona.roleVersionId, provisioningState: 'ready', lifecycleState: 'idle',
    });
    await onStudio(async () => {
      expect(await listPersonaAppGrants(persona.id)).toMatchObject([{ mcpServerName: 'notes', enabledTools: ['read'] }]);
      const shown = await readPersonaComposition(persona.id);
      expect(shown!.memories.map(memory => memory.content)).toEqual(['The person likes short answers.']);
      expect([shown!.core, ...shown!.behaviorCards].map(card => card!.readiness.state)).toEqual(Array(shown!.behaviorCards.length + 1).fill('ready'));
      const parts = (of: typeof shown) => of!.behaviors!.map(({ ref, name, slotKey, order }) => ({ ref, name, slotKey, order }));
      expect(parts(shown)).toEqual(parts(await onLaptop(() => readPersonaComposition(persona.id))));
      for (const { slotKey } of await listBehaviorBindings(persona.id)) {
        expect((await resolveEffectiveBehaviorRevision(persona.id, slotKey)).revision.personaId).toBe(persona.id);
      }
    });
  });

  it('updates the copy the next time instead of making a second one, also while it works there', async () => {
    await copy();
    const versions = () => onStudio(async () => (await listVersions('persona', persona.id)).versions.map(({ fields }) => fields));
    expect(await versions()).toEqual([]);
    await onStudio(async () => {
      await enqueuePersonaMailboxItem({
        personaId: persona.id, idempotencyKey: 'work', kind: 'assignment', source: { kind: 'assignment', sourceId: 'work' }, summary: 'Work',
      });
      expect(await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 30_000 })).not.toBeNull();
    });
    const before = await onLaptop(() => getPersona(persona.id));
    await onLaptop(() => updatePersonaSettings(persona.id, { name: `Grace ${sequence}`, expectedUpdatedAt: before!.updatedAt } as never));
    expect((await copy()).problem).toBeUndefined();
    expect(await versions()).toEqual([[{ field: 'name', text: persona.name }]]);
    const all = await onStudio(listPersonas);
    expect(all.filter(({ id }) => id === persona.id).map(({ name }) => name)).toEqual([`Grace ${sequence}`]);
    expect(await onStudio(async () => (await listBehaviorBindings(persona.id)).length)).toBe(await onLaptop(async () => (await listBehaviorBindings(persona.id)).length));
  });

  it('brings every memory however many there are, and later what was forgotten or changed since', async () => {
    const facts = memories(0, 101);
    facts[0].conflictsWith = [facts[100].id];
    await onLaptop(() => saveMemoryItems(persona.id, facts));
    const received = () => recentFleetEvents(500).filter(({ text }) => text.startsWith('Received')).length;
    const before = received();
    const answer = await copy();
    expect(jest.mocked(fleetJson)).toHaveBeenCalledTimes(3);
    expect(received() - before).toBe(2);
    expect(answer.results.filter(result => result.item.kind === 'persona')).toHaveLength(1);
    expect(await remembered()).toHaveLength(102);
    const contradicting = (await onStudio(() => listMemoryItems(persona.id))).filter(item => item.conflictsWith);
    expect([facts[0].id, facts[100].id]).toEqual(expect.arrayContaining(contradicting.flatMap(item => [item.id, ...item.conflictsWith!])));
    expect(contradicting).toHaveLength(1);

    await onLaptop(() => saveMemoryItem({ ...facts[7], status: 'forgotten', updatedAt: 9000 }));
    await onLaptop(() => saveMemoryItem({ ...facts[8], content: 'Corrected on the laptop', updatedAt: 9000 }));
    await onStudio(() => saveMemoryItem({ ...facts[9], content: 'Corrected on the studio PC', updatedAt: 9000 }));
    await copy();
    const now = await remembered();
    expect(now).toHaveLength(101);
    expect(now).not.toContain('Fact number 7');
    expect(now).toEqual(expect.arrayContaining(['Corrected on the laptop', 'Corrected on the studio PC']));
  });

  it('leaves its memories at home when asked to, and keeps the ones it has there', async () => {
    const answer = await copy({ withMemories: false });
    expect(answer.results.find(result => result.item.kind === 'persona')?.leftOut).toContain('What it remembers');
    expect(await remembered()).toEqual([]);
    await copy();
    await copy({ withMemories: false });
    expect(await remembered()).toEqual(['The person likes short answers.']);
    expect((await there())?.composition?.memoryRefs).toHaveLength(1);
  });

  it('comes back under a new id after it was deleted there', async () => {
    await copy();
    await onStudio(async () => deletePersona(persona.id, { previewToken: (await previewPersonaDeletion(persona.id)).previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE' }));
    expect((await copy()).problem).toBeUndefined();
    await copy();
    const again = (await onStudio(listPersonas)).filter(({ name }) => name === persona.name);
    expect(again).toHaveLength(1);
    expect(again[0].id).not.toBe(persona.id);
    expect(await remembered(again[0].id)).toEqual(['The person likes short answers.']);
    expect((await onStudio(() => readPersonaComposition(again[0].id)))!.core!.readiness.state).toBe('ready');
  });

  it('says so when an app it uses could not come along, and keeps the rest', async () => {
    await onLaptop(() => mcpService.deleteServerConfig('notes'));
    const answer = await copy();
    expect(answer.results.find(result => result.item.id === 'notes')).toMatchObject({ ok: false, neededBy: { kind: 'persona', id: persona.id } });
    expect(await there()).toMatchObject({ name: persona.name, provisioningState: 'ready' });
  });

  it('is listed as a change of the other machine when an agent copied it, and goes away again when taken back', async () => {
    await copy({ items: [{ kind: 'persona', id: persona.name }], agent: {} });
    const change = (await onStudio(listMachineChanges)).find(entry => entry.kind === 'persona' && entry.name === persona.name);
    expect(change).toMatchObject({ what: 'added' });
    await onStudio(() => undoMachineChange(change!.id));
    expect(await there()).toBeNull();
  });

  it('gives back what it remembered and the apps it could use when a second copy by an agent is taken back', async () => {
    const facts = memories(0, 3);
    await onLaptop(() => saveMemoryItems(persona.id, facts));
    await copy();
    const before = await remembered();
    expect(await onStudio(listMachineChanges)).not.toContainEqual(expect.objectContaining({ itemId: persona.id }));

    await onLaptop(async () => {
      await forgetMemory(persona.id, persona.coreMemoryItemIds![0]);
      await saveMemoryItem({ ...facts[0], status: 'forgotten', updatedAt: 9000 });
      await saveMemoryItem({ ...facts[1], content: 'Corrected on the laptop', updatedAt: 9000 });
      await saveMemoryItem({ ...facts[2], id: `memory_${sequence}_new`, content: 'New on the laptop' });
      const [grant] = await listPersonaAppGrants(persona.id);
      await replacePersonaAppAccess(persona.id, grant.id, { mcpServerName: 'notes', enabledTools: ['read', 'write'], expectedUpdatedAt: grant.updatedAt });
    });
    expect((await copy({ agent: {} })).problem).toBeUndefined();
    expect(await remembered()).not.toContain('The person likes short answers.');
    await onLaptop(() => saveMemoryItem({ ...facts[1], content: 'Corrected again', updatedAt: 9500 }));
    await copy({ agent: {} });
    expect(await remembered()).toEqual(expect.arrayContaining(['Corrected again', 'New on the laptop']));

    const change = (await onStudio(listMachineChanges)).find(entry => entry.itemId === persona.id);
    expect(change).toMatchObject({ kind: 'persona', what: 'changed' });
    expect((await onStudio(() => describeMachineChange(change!.id))).values).toEqual(expect.arrayContaining([
      { field: 'composition.memoryRefs', before: 'The person likes short answers.', after: null },
      { field: 'apps', before: 'notes: read', after: 'notes: read, write' },
      { field: `memory.${facts[0].id}`, before: 'Fact number 0', after: null },
      { field: `memory.${facts[1].id}`, before: 'Fact number 1', after: 'Corrected again' },
      { field: `memory.memory_${sequence}_new`, before: null, after: 'New on the laptop' },
    ]));
    await onStudio(() => undoMachineChange(change!.id));
    expect((await remembered()).sort()).toEqual(before.sort());
    expect(await onStudio(() => listPersonaAppGrants(persona.id))).toMatchObject([{ mcpServerName: 'notes', enabledTools: ['read'] }]);
    expect((await onStudio(() => readPersonaComposition(persona.id)))!.memories).toMatchObject([{ content: 'The person likes short answers.' }]);
  });

  it('is taken back also when the person made it forget something it always had in mind', async () => {
    await copy();
    await onStudio(() => forgetMemory(persona.id, persona.coreMemoryItemIds![0]));
    await onLaptop(() => saveMemoryItems(persona.id, memories(0, 1)));
    await copy({ agent: {} });
    expect(await remembered()).toEqual(['Fact number 0']);
    const change = (await onStudio(listMachineChanges)).find(entry => entry.itemId === persona.id);
    await onStudio(() => undoMachineChange(change!.id));
    expect(await remembered()).toEqual([]);
    expect((await onStudio(() => readPersonaComposition(persona.id)))!.memories).toEqual([]);
  });

  it('keeps the agents it is made of out of what another machine can name, and is named itself when they use something', async () => {
    await copy();
    const { usedBy } = await onStudio(() => deleteItem('model', 'model-test')) as { usedBy: string[] };
    expect(usedBy.filter(name => name.includes(`${sequence}`))).toEqual([persona.name, `Lookup ${sequence}`]);
    const answer = onStudio(() => itemByName('flow', 'nobody')).catch(error => error.problem.action);
    expect(await answer).toContain(`"Lookup ${sequence}"`);
    expect(await answer).not.toContain(persona.name);
  });

  it('travels only encrypted, although it carries no key', async () => {
    await copy();
    const paths = jest.mocked(fleetJson).mock.calls.map(([, path, init]) => [path, JSON.parse(init!.body as string).items.some((item: { item: { kind: string } }) => item.item.kind === 'persona')]);
    expect(paths.filter(([, hasPersona]) => hasPersona)).toEqual([['/api/fleet/receive', true]]);
    expect(paths.filter(([, hasPersona]) => !hasPersona).every(([path]) => String(path).endsWith('?keys=none'))).toBe(true);
    expect(await onStudio(() => modelService.loadModels())).toMatchObject([{ id: 'model-test' }]);
  });
});
