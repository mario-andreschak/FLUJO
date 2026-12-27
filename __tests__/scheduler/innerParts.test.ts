/** @jest-environment node */
import { flowService } from '@/backend/services/flow';
import { internalCallTool } from '@/backend/services/mcp/internalTools';
import { getSchedulerService } from '@/backend/services/scheduler';
import { getFlowRunEventBus } from '@/backend/services/scheduler/flowRunEventBus';
import { armFlowEvent } from '@/backend/services/scheduler/triggers/flowEvent';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';

jest.mock('@/utils/logger', () => ({ ...jest.requireActual('@/utils/logger'), createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));

let sequence = 0;
const withRosa = (task: (part: string) => Promise<void>) => runWithWorkspace(`inner-parts-${process.pid}-${++sequence}`, async () => {
  const { persona } = await createPersonaFromRole({ id: 'rosa', name: 'Rosa' });
  await task(persona.composition!.coreFlowRef!);
});
const RENT = { name: 'Rent', enabled: false, prompt: 'The rent goes up in May.', trigger: { type: 'schedule', cron: '0 9 1 * *' } } as const;

it('gives the work of an inner part to its agent, when it is made and when it is changed', () => withRosa(async (part) => {
  const scheduler = getSchedulerService();
  const { execution } = await scheduler.create({ ...RENT, flowId: part });
  expect(execution).toMatchObject({ personaId: 'rosa' });

  const other = await flowService.getFlow(part);
  await flowService.saveFlow({ ...structuredClone(other!), id: 'other', name: 'Other', personaOwnership: undefined });
  const { execution: own } = await scheduler.create({ ...RENT, flowId: 'other' });
  expect(own).toMatchObject({ flowId: 'other' });
  expect(own).not.toHaveProperty('personaId');
  expect((await scheduler.update(own!.id, { flowId: part, modelId: undefined })).execution).toMatchObject({ personaId: 'rosa' });
}));

it('leads automations saved by an older FLUJO to the agent when FLUJO starts', () => withRosa(async (part) => {
  const old = { ...RENT, id: 'old', flowId: part, saveConversations: true, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } satisfies PlannedExecution;
  await saveItem(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: [old, { ...old, id: 'gone', flowId: 'nobody' }] });
  await getSchedulerService().start();
  expect(await getSchedulerService().get('old')).toMatchObject({ personaId: 'rosa' });
  expect(await getSchedulerService().get('gone')).toMatchObject({ flowId: 'nobody' });
}));

const tool = async (name: string, args: Record<string, unknown>, isOwner = true) => {
  const { content } = await internalCallTool({} as never, name, args, undefined, undefined, undefined, isOwner);
  return JSON.parse((content[0] as { text: string }).text);
};

it('lets an AI make, see, change and delete an automation for the agent, by its name or that of a part', () => withRosa(async (part) => {
  for (const flow of ['Rosa', 'rosa', part]) {
    const { id } = await tool('create_planned_execution', { name: `Rent of ${flow}`, flow, cron: '0 9 1 * *', prompt: 'Rent', enabled: false });
    expect(await getSchedulerService().get(id)).toMatchObject({ personaId: 'rosa', flowId: part });
  }
  expect(await tool('list_planned_executions', { flow: 'Rosa' })).toHaveLength(3);
  expect(await tool('update_planned_execution', { execution: 'Rent of Rosa', prompt: 'The rent' })).toMatchObject({ updated: true, flowId: 'rosa' });

  await flowService.saveFlow({ ...structuredClone((await flowService.getFlow(part))!), id: 'other', name: 'Other', personaOwnership: undefined });
  await tool('update_planned_execution', { execution: 'Rent of Rosa', flow: 'Other' });
  const [changed] = (await getSchedulerService().listConfigs()).filter(({ name }) => name === 'Rent of Rosa');
  expect(changed).toMatchObject({ flowId: 'other' });
  expect(changed).not.toHaveProperty('personaId');
  expect(await tool('delete_planned_execution', { execution: 'Rent of rosa' })).toMatchObject({ deleted: true });
}));

it('keeps the agent from others in the network, as its page does', () => withRosa(async (part) => {
  const waits = { type: 'flow-event', source: { flowId: 'rosa' }, on: ['completed'] };
  for (const args of [{ flow: 'Rosa', cron: '0 9 1 * *' }, { flow: part, cron: '0 9 1 * *' }, { flow: 'Other', trigger: waits }]) {
    await flowService.saveFlow({ ...structuredClone((await flowService.getFlow(part))!), id: 'other', name: 'Other', personaOwnership: undefined });
    expect((await tool('create_planned_execution', { name: 'Rent', ...args }, false)).error).toContain('agent with memory');
  }
  await tool('create_planned_execution', { name: 'Rent', flow: 'Rosa', cron: '0 9 1 * *', enabled: false });
  expect(await tool('list_planned_executions', {}, false)).toEqual([]);
  expect((await tool('delete_planned_execution', { execution: 'Rent' }, false)).error).toContain('agent with memory');
  expect(await tool('list_flows', {}, false)).toEqual([expect.objectContaining({ id: 'other' })]);
}));

it('waits for the whole agent, whichever part did the work', () => withRosa(async (part) => {
  const waits = (flowId: string) => ({ ...RENT, trigger: { type: 'flow-event' as const, source: { flowId }, on: ['completed' as const] } });
  await flowService.saveFlow({ ...structuredClone((await flowService.getFlow(part))!), id: 'other', name: 'Other', personaOwnership: undefined });
  for (const id of [part, 'rosa']) {
    const { execution } = await getSchedulerService().create({ ...waits(id), flowId: 'other' });
    expect(execution!.trigger).toEqual({ type: 'flow-event', source: { personaId: 'rosa' }, on: ['completed'] });
  }

  const started: unknown[] = [];
  const armed = armFlowEvent({ type: 'flow-event', source: { personaId: 'rosa' }, on: ['completed'] }, { onFire: ({ summary }) => { started.push(summary); }, onSkip: () => {}, onError: () => {} });
  const done = (personaId: string | undefined, flowId: string) => getFlowRunEventBus().publish({
    flowId, personaId, runId: 'r', conversationId: 'r', status: 'completed', firedBy: 'chat', chainDepth: 0, timestamp: '2026-12-01T00:00:00.000Z',
  });
  done('rosa', 'any-part');
  done('jim', 'any-part');
  done(undefined, 'rosa');
  await new Promise(setImmediate);
  expect(started).toHaveLength(1);
  armed.dispose();
}));

it('names the agent once to an AI, never the parts it is made of', () => withRosa(async (part) => {
  expect(await tool('list_flows', {})).toEqual([expect.objectContaining({ id: 'rosa', name: 'Rosa', hasMemory: true })]);
  expect(JSON.stringify(await tool('list_flow_building_blocks', { include: ['flows'] }))).not.toContain(part);
}));
