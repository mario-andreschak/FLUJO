/**
 * @jest-environment node
 *
 * What was deleted although automations or agents need it stands under "Needs you", once for each such thing.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { movePersonaToTrash } from '@/backend/services/enduringAgents';
import { updatePersonaComposition } from '@/backend/services/enduringAgents/personaComposition';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses } from '@/backend/services/flow/flowDeletion';
import { deleteMcpServerAndMoveUses } from '@/backend/services/mcp/serverDeletion';
import { saveConfig } from '@/backend/services/mcp/config';
import { withServerConfigTurn } from '@/backend/services/mcp/serverConfigTurn';
import { followMatters, listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { answerMatter } from '@/backend/services/pendingInputs/openMatters';
import { getSchedulerService } from '@/backend/services/scheduler';
import { missingTargets } from '@/backend/services/scheduler/missingTargets';
import { deleteTrashItemForGood, listTrash } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { matterOfMissing, type MatterAnswer, type MatterOptions } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { TriggerConfig } from '@/shared/types/plannedExecution';
import { getCurrentWorkspace, getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const here = { personas: true, machines: false };
const remote = { personas: false, machines: false };
let sequence = 0;
const isolated = (task: () => Promise<void>) => () => runWithWorkspace(`missing-things-${process.pid}-${++sequence}`, task);

async function agent(id: string, name: string, startsAsHelper?: string): Promise<void> {
  const nodes = startsAsHelper
    ? [{ id: 'call', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'Call', type: 'subflow', properties: { subflowId: startsAsHelper } } }]
    : [];
  expect(await flowService.saveFlow({ id, name, nodes, edges: [] } as unknown as Flow)).toMatchObject({ success: true });
}

async function automation(name: string, runs: { flowId: string } | { flowId: string; personaId: string }, trigger: TriggerConfig = { type: 'webhook' } as TriggerConfig): Promise<string> {
  const { execution, error } = await getSchedulerService().create({ name, prompt: 'Go', enabled: true, trigger, ...runs });
  expect(error).toBeUndefined();
  return execution!.id;
}

const app = (name: string): MCPServerConfig => ({ name, transport: 'stdio', command: 'node', args: [], env: {}, disabled: false, autoApprove: [] }) as unknown as MCPServerConfig;

const missing = async (viewer = here) => (await listOpenMatters(viewer)).matters.filter(({ kind }) => kind === 'missing');
const optionsOf = ({ options }: { options?: unknown }) => options as MatterOptions['missing'];
const answer = async (id: string, given: MatterAnswer, fromThisComputer = true) => {
  const result = await answerMatter(id, given, fromThisComputer);
  return result && 'input' in result ? result.input : result;
};

const REPORT = matterOfMissing({ kind: 'agent', id: 'report' });

async function threeAutomationsLoseTheirAgent(): Promise<string[]> {
  await agent('report', 'Report writer');
  await agent('other', 'Mail helper');
  const ids = await Promise.all(['Morning', 'Noon', 'Evening'].map(name => automation(name, { flowId: 'report' })));
  expect(await missing()).toEqual([]);
  expect((await deleteFlowAndMoveUses('report', null, null)).status).toBe('deleted');
  return ids;
}

describe('an agent that three automations use is deleted', () => {
  it('stands there once, and all three work again with another one', isolated(async () => {
    const ids = await threeAutomationsLoseTheirAgent();
    const [matter, ...others] = await missing();
    expect(others).toEqual([]);
    expect(matter).toMatchObject({ id: REPORT, chat: REPORT, title: 'Report writer', actions: ['replace', 'bring-back', 'let-rest'] });
    expect(optionsOf(matter).automations.toSorted()).toEqual(['Evening', 'Morning', 'Noon']);
    expect(optionsOf(matter).others).toEqual([{ id: 'other', name: 'Mail helper' }]);

    expect(await answer(REPORT, { action: 'replace', value: 'gone too' })).toMatchObject({ outcome: 'refused', status: 409 });
    expect(await answer(REPORT, { action: 'replace', value: 'other' })).toMatchObject({ outcome: 'answered' });
    for (const id of ids) expect(await getSchedulerService().get(id)).toMatchObject({ flowId: 'other', enabled: true });
    expect(await missing()).toEqual([]);
    // The same answer again, because its reply was lost on the way.
    expect(await answer(REPORT, { action: 'replace', value: 'other' })).toMatchObject({ outcome: 'answered' });
  }));

  it('says what works with another one now, and Undo gives exactly that its old one back', isolated(async () => {
    const [morning, noon, evening] = await threeAutomationsLoseTheirAgent();
    await restoreDeletedEntity((await listTrash({ kind: 'flow' }))[0].id);
    const scheduler = getSchedulerService();
    const news = await automation('News', { flowId: 'other' });
    const both = (ids: string[]) => ({ id: 'boss', name: 'Boss', edges: [], nodes: [
      { id: 'call', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'Call', type: 'subflow', properties: { parallelSubflowIds: ids } } },
    ] }) as unknown as Flow;
    await flowService.saveFlow(both(['report', 'other']));
    const jim = (await createPersonaFromRole({ name: 'Jim', idempotencyKey: 'jim' })).persona.id;
    await updatePersonaComposition(jim, { expectedUpdatedAt: (await getPersona(jim))!.updatedAt, coreFlowRef: 'report' });
    await deleteFlowAndMoveUses('report', null, null);
    const helpersOfBoss = async () => (await flowService.getFlow('boss'))!.nodes[0].data.properties!.parallelSubflowIds;

    const given = { action: 'replace', value: 'other' };
    const replaced = await answer(REPORT, given);
    expect(replaced).toMatchObject({ outcome: 'answered' });
    const { changed } = replaced as { changed: { automations: string[]; agents: string[] } };
    expect(changed.automations.toSorted()).toEqual(['Evening', 'Morning', 'Noon']);
    expect(changed.agents).toEqual(['Jim', 'Boss']);
    expect(await answer(REPORT, given)).toMatchObject({ changed });
    expect(await helpersOfBoss()).toEqual(['other']);
    expect(await missing()).toEqual([]);

    expect(await answer(REPORT, { action: 'put-back' }, false)).toMatchObject({ outcome: 'refused', status: 403 });
    await agent('third', 'Third');
    await scheduler.update(noon, { flowId: 'third' });
    await scheduler.update(evening, { favorite: true });
    expect(await answer(REPORT, { action: 'put-back' })).toMatchObject({ outcome: 'refused', error: 'Not undone, because it was changed since: Noon.' });
    expect(await scheduler.get(morning)).toMatchObject({ flowId: 'report', enabled: true });
    expect(await scheduler.get(evening)).toMatchObject({ flowId: 'report', favorite: true });
    expect(await scheduler.get(noon)).toMatchObject({ flowId: 'third' });
    expect(await scheduler.get(news)).toMatchObject({ flowId: 'other' });
    expect(await helpersOfBoss()).toEqual(['report', 'other']);
    expect((await getPersona(jim))!.composition?.coreBinding).toEqual({ mode: 'shared', sharedFlowRef: 'report' });
    const [matter] = await missing();
    expect(optionsOf(matter).automations.toSorted()).toEqual(['Evening', 'Morning']);
    // The same Undo again, because its reply was lost on the way.
    expect(await answer(REPORT, { action: 'put-back' })).toMatchObject({ outcome: 'answered' });
  }));

  it('can be undone after a restart of FLUJO', isolated(async () => {
    const [morning] = await threeAutomationsLoseTheirAgent();
    await answer(REPORT, { action: 'replace', value: 'other' });
    const workspace = getCurrentWorkspace();
    const inMemory = Object.entries(globalThis).filter(([name]) => name.startsWith('__flujo'));
    for (const [name] of inMemory) Reflect.deleteProperty(globalThis, name);
    await jest.isolateModulesAsync(async () => {
      const [matters, workspaces, scheduler] = await Promise.all([
        import('@/backend/services/pendingInputs/openMatters'), import('@/utils/workspace'), import('@/backend/services/scheduler'),
      ]);
      await workspaces.runWithWorkspace(workspace, async () => {
        expect(await matters.answerMatter(REPORT, { action: 'put-back' }, true)).toMatchObject({ input: { outcome: 'answered' } });
        expect(await scheduler.getSchedulerService().get(morning)).toMatchObject({ flowId: 'report' });
      });
    });
    Object.assign(globalThis, Object.fromEntries(inMemory));
  }));

  it('can be undone again after an Undo that did not work just then', isolated(async () => {
    const [morning, noon, evening] = await threeAutomationsLoseTheirAgent();
    const scheduler = getSchedulerService();
    await answer(REPORT, { action: 'replace', value: 'other' });
    await agent('third', 'Third');
    await scheduler.update(noon, { flowId: 'third' });
    const { putBack } = scheduler;
    const disk = jest.spyOn(scheduler, 'putBack').mockImplementation(async (before, changed) => {
      if (before.id === evening) throw new Error('No space left on the disk');
      return putBack.call(scheduler, before, changed);
    });
    expect(await answer(REPORT, { action: 'put-back' })).toMatchObject({ outcome: 'refused', status: 503, error: 'Not undone yet: Evening. Try again.' });
    expect(await scheduler.get(morning)).toMatchObject({ flowId: 'report' });
    disk.mockRestore();
    expect(await answer(REPORT, { action: 'put-back' })).toMatchObject({ outcome: 'refused', status: 409, error: 'Not undone, because it was changed since: Noon.' });
    expect(await scheduler.get(evening)).toMatchObject({ flowId: 'report' });
    expect(await scheduler.get(noon)).toMatchObject({ flowId: 'third' });
  }));

  it('names what could not be changed, and still stands there for it', isolated(async () => {
    const [first, second, third] = await threeAutomationsLoseTheirAgent();
    const scheduler = getSchedulerService();
    const { update } = scheduler;
    const busy = jest.spyOn(scheduler, 'update').mockImplementation(async (id, patch) => (
      id === second ? { error: 'It is being changed just now' } : update.call(scheduler, id, patch)
    ));
    expect(await answer(REPORT, { action: 'replace', value: 'other' })).toMatchObject({ outcome: 'refused', error: 'Could not change Noon.' });
    for (const id of [first, third]) expect(await scheduler.get(id)).toMatchObject({ flowId: 'other' });
    expect((await missing()).map(matter => optionsOf(matter).automations)).toEqual([['Noon']]);
    busy.mockRestore();
    const { changed } = await answer(REPORT, { action: 'replace', value: 'other' }) as { changed: { automations: string[] } };
    expect(changed.automations.toSorted()).toEqual(['Evening', 'Morning', 'Noon']);
    expect(await missing()).toEqual([]);
  }));

  it('comes back from there, and can only be replaced when the trash does not have it any more', isolated(async () => {
    await threeAutomationsLoseTheirAgent();
    expect(await answer(REPORT, { action: 'bring-back' })).toMatchObject({ outcome: 'answered' });
    expect(await flowService.getFlow('report')).toMatchObject({ name: 'Report writer' });
    expect(await missing()).toEqual([]);

    await deleteFlowAndMoveUses('report', null, null);
    const [deleted] = await listTrash({ kind: 'flow' });
    await missing();
    await deleteTrashItemForGood(deleted.id);
    expect(await missing()).toMatchObject([{ title: '', actions: ['replace', 'let-rest'], askedAt: deleted.deletedAt }]);
    expect(await answer(REPORT, { action: 'bring-back' })).toMatchObject({ outcome: 'refused' });
  }));

  it('rests when the person says so, until something else needs it or it was deleted again', isolated(async () => {
    const [first] = await threeAutomationsLoseTheirAgent();
    expect(await answer(REPORT, { action: 'let-rest' })).toMatchObject({ outcome: 'answered' });
    expect(await missing()).toEqual([]);
    expect(await getSchedulerService().get(first)).toMatchObject({ flowId: 'report', enabled: true });

    await agent('boss', 'Boss', 'report');
    expect((await missing()).map(matter => optionsOf(matter).agents)).toEqual([['Boss']]);
    await answer(REPORT, { action: 'let-rest' });

    const [deleted] = await listTrash({ kind: 'flow' });
    await restoreDeletedEntity(deleted.id);
    expect(await missing()).toEqual([]);
    await deleteFlowAndMoveUses('report', null, null);
    expect(await missing()).toHaveLength(1);
  }));

  it('is told to an open window at once, and goes there when the automations are switched off', isolated(async () => {
    await agent('report', 'Report writer');
    const id = await automation('Morning', { flowId: 'report' });
    const view = await followMatters(here);
    const words: string[] = [];
    const stop = view.watch(({ opened, closed }) => { words.push(...opened.map(matter => `+${matter.id}`), ...closed.map(gone => `-${gone}`)); });
    await deleteFlowAndMoveUses('report', null, null);
    await waitUntil(() => words.includes(`+${REPORT}`));
    await getSchedulerService().update(id, { enabled: false });
    await waitUntil(() => words.at(-1) === `-${REPORT}`);
    stop();
  }));
});

it('an agent whose file is damaged was not deleted', isolated(async () => {
  await agent('report', 'Report writer');
  await agent('other', 'Mail helper');
  await automation('Morning', { flowId: 'report' });
  await fs.writeFile(path.join(getWorkspaceDataDir(), 'db', 'flows', 'report.json'), '{"id": "rep');
  (global as { __flujo_flowsCacheByWorkspace?: Map<string, unknown> }).__flujo_flowsCacheByWorkspace?.clear();
  expect((await flowService.loadFlows()).map(({ id }) => id)).toEqual(['other']);
  expect(await missing()).toEqual([]);
}));

it('an app that an automation waits for stands there, and an agent that only had it as a tool does not', isolated(async () => {
  await agent('worker', 'Worker');
  await withServerConfigTurn(turn => saveConfig(new Map([['mail', { ...app('mail'), disabled: true }], ['post', app('post')]]), turn));
  const trigger = { type: 'mcp-event', serverName: 'mail', eventName: 'new-mail' } as unknown as TriggerConfig;
  const id = await automation('On new mail', { flowId: 'worker' }, trigger);
  expect((await deleteMcpServerAndMoveUses('mail', null, null)).status).toBe('deleted');
  const [matter] = await missing();
  expect(optionsOf(matter)).toEqual({ kind: 'app', id: 'mail', automations: ['On new mail'], agents: [], others: [{ id: 'post', name: 'post' }] });
  expect(await answer(matter.id, { action: 'replace', value: 'post' })).toMatchObject({ outcome: 'answered' });
  expect((await getSchedulerService().get(id))!.trigger).toMatchObject({ serverName: 'post' });
  expect(await missing()).toEqual([]);
  expect(await answer(matter.id, { action: 'put-back' })).toMatchObject({ outcome: 'answered' });
  expect((await getSchedulerService().get(id))!.trigger).toMatchObject({ serverName: 'mail' });
  expect(await missing()).toHaveLength(1);
}));

const whenDone = (source: { personaId: string } | { flowId: string }) => ({ type: 'flow-event', source, on: ['completed'] }) as TriggerConfig;

it('an automation that waits for a deleted agent with memory asks for another one, also when no trash has the old one any more', isolated(async () => {
  await agent('helper', 'Mail helper');
  const jim = (await createPersonaFromRole({ name: 'Jim', idempotencyKey: 'jim' })).persona.id;
  const ann = (await createPersonaFromRole({ name: 'Ann', idempotencyKey: 'ann' })).persona.id;
  const id = await automation('After Jim', { flowId: 'helper' }, whenDone({ personaId: jim }));
  const execution = async () => (await getSchedulerService().get(id))!;
  const missed = async () => (await missingTargets([await execution()])).get(id);
  expect(await missed()).toBeUndefined();

  const deleted = await movePersonaToTrash(jim);
  expect(deleted.counts).toEqual({ automations: 1 });
  expect(await missed()).toMatchObject({ kind: 'memory', id: jim, name: 'Jim', trashId: deleted.id });
  const [matter] = await missing();
  expect(matter).toMatchObject({ title: 'Jim', actions: ['replace', 'bring-back', 'let-rest'] });
  expect(optionsOf(matter)).toMatchObject({ kind: 'agent-with-memory', automations: ['After Jim'] });

  expect(await answer(matter.id, { action: 'replace', value: 'gone too' })).toMatchObject({ outcome: 'refused', status: 409 });
  expect(await answer(matter.id, { action: 'replace', value: ann })).toMatchObject({ outcome: 'answered' });
  expect(await execution()).toMatchObject({ flowId: 'helper', enabled: true, trigger: whenDone({ personaId: ann }) });
  expect(await execution()).not.toHaveProperty('personaId');
  expect(await missing()).toEqual([]);
  expect(await answer(matter.id, { action: 'put-back' })).toMatchObject({ outcome: 'answered' });
  expect((await execution()).trigger).toEqual(whenDone({ personaId: jim }));

  await deleteTrashItemForGood(deleted.id);
  expect(await missed()).toMatchObject({ kind: 'memory', id: jim });
  expect(await missing()).toMatchObject([{ actions: ['replace', 'let-rest'] }]);
}));

it('the page names a deleted agent that an automation waits for', isolated(async () => {
  await agent('writer', 'Writer');
  await agent('helper', 'Mail helper');
  const id = await automation('After Writer', { flowId: 'helper' }, whenDone({ flowId: 'writer' }));
  expect((await deleteFlowAndMoveUses('writer', null, null)).status).toBe('deleted');
  expect((await missingTargets([(await getSchedulerService().get(id))!])).get(id)).toMatchObject({ kind: 'agent', id: 'writer', name: 'Writer' });
}));

it('an agent with memory stands there only for the person at this computer, and another one can do its work', isolated(async () => {
  const jim = (await createPersonaFromRole({ name: 'Jim', idempotencyKey: 'jim' })).persona.id;
  const ann = (await createPersonaFromRole({ name: 'Ann', idempotencyKey: 'ann' })).persona.id;
  const id = await automation('Morning', { flowId: 'flow-1', personaId: jim });
  await movePersonaToTrash(jim);
  expect(await missing(remote)).toEqual([]);
  const [matter] = await missing();
  expect(matter).toMatchObject({ title: 'Jim', actions: ['replace', 'bring-back', 'let-rest'] });
  expect(optionsOf(matter)).toMatchObject({ kind: 'agent-with-memory', automations: ['Morning'], others: [{ id: ann, name: 'Ann' }] });
  expect(await answer(matter.id, { action: 'bring-back' }, false)).toMatchObject({ outcome: 'refused', status: 403 });
  expect(await answer(matter.id, { action: 'replace', value: ann })).toMatchObject({ outcome: 'answered' });
  expect(await getSchedulerService().get(id)).toMatchObject({ personaId: ann, enabled: true });
  expect(await getPersona(jim)).toBeNull();
  expect(await missing()).toEqual([]);
  expect(await answer(matter.id, { action: 'put-back' })).toMatchObject({ outcome: 'answered' });
  expect(await getSchedulerService().get(id)).toMatchObject({ personaId: jim });
  expect(await missing()).toHaveLength(1);
}));
