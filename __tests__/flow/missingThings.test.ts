/**
 * @jest-environment node
 *
 * What was deleted although automations or agents need it stands under "Needs you", once for each such thing.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { movePersonaToTrash } from '@/backend/services/enduringAgents';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses } from '@/backend/services/flow/flowDeletion';
import { deleteMcpServerAndMoveUses } from '@/backend/services/mcp/serverDeletion';
import { saveConfig } from '@/backend/services/mcp/config';
import { withServerConfigTurn } from '@/backend/services/mcp/serverConfigTurn';
import { followMatters, listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { answerMatter } from '@/backend/services/pendingInputs/openMatters';
import { getSchedulerService } from '@/backend/services/scheduler';
import { deleteTrashItemForGood, listTrash } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { matterOfMissing, type MatterAnswer, type MatterOptions } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { TriggerConfig } from '@/shared/types/plannedExecution';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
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
    expect(await answer(REPORT, { action: 'replace', value: 'other' })).toMatchObject({ outcome: 'answered' });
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
}));
