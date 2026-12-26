/** @jest-environment node */
import { getPersona } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { internalCallTool } from '@/backend/services/mcp/internalTools';
import { getSchedulerService } from '@/backend/services/scheduler';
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

it('tells an AI whose part it is instead of giving it work', () => withRosa(async (part) => {
  const answer = await internalCallTool({} as never, 'create_planned_execution', { name: 'Rent', flow: part, cron: '0 9 1 * *', prompt: 'Rent' });
  expect(answer.isError).toBe(true);
  expect(JSON.stringify(answer)).toContain(`agent with memory \\\\\\"${(await getPersona('rosa'))!.name}`);
  expect(await getSchedulerService().list()).toEqual([]);
}));
