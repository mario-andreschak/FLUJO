/**
 * Deleting an AI model that agents, running chats or stand-in lists use works
 * at once: chats at work keep it, agents go on with another one they may use,
 * lists go on with the rest, and Undo puts it back in its place.
 */
import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';
import type { Flow } from '@/shared/types/flow';
import { admitCatalogModel, type ModelRun } from '@/backend/services/model/catalogAdmission';
import { modelService } from '@/backend/services/model';
import { flowService } from '@/backend/services/flow';
import { missingTargets } from '@/backend/services/scheduler/missingTargets';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { ProcessNode } from '@/backend/execution/flow/nodes/ProcessNode';
import type { ProcessNodeParams, SharedState } from '@/backend/execution/flow/types';
import { validateFlowForRun } from '@/backend/execution/flow/validateFlowForRun';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs, runWithWorkspace } from '@/utils/workspace';

jest.mock('@/backend/services/flow/defaultAgent', () => ({ adoptFirstModelForDefaultAgent: jest.fn(async () => false), adoptSavedModelForDefaultAgent: jest.fn(async () => undefined) }));

const model = (id: string, displayName: string): Model => ({
  id, displayName, name: `vendor/${id}`, provider: 'openrouter', adapter: 'openai', ApiKey: 'encrypted:key', baseUrl: 'https://openrouter.ai/api/v1',
});
const standard = model('standard', 'Standard');
const leaving = model('leaving', 'Leaving');
const local = model('local', 'Local');
const list: Model = {
  id: 'list', name: 'policy/team', displayName: 'Team', ApiKey: '', fallbackPolicy: { modelIds: [leaving.id, local.id] },
} as Model;

const agent = (id: string, name: string, boundModel: string, allowedModels?: string[]): Flow => ({
  id, name, ...(allowedModels ? { allowedModels } : {}),
  nodes: [
    { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
    { id: 'ask', type: 'process', position: { x: 1, y: 0 }, data: { label: 'Ask', type: 'process', properties: { boundModel, promptTemplate: 'Go' } } },
    { id: 'finish', type: 'finish', position: { x: 2, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
  ],
  edges: [{ id: 'a', source: 'start', target: 'ask' }, { id: 'b', source: 'ask', target: 'finish' }],
}) as unknown as Flow;

let sequence = 0;
const isolated = (task: () => Promise<void>) => () => runWithWorkspace(`model-delete-${process.pid}-${++sequence}`, async () => {
  await ensureWorkspaceDirs();
  await saveItem(StorageKey.MODELS, [standard, leaving, local, list]);
  await task();
});
const stored = () => loadItem<Model[]>(StorageKey.MODELS, []);
const answering = (id: string, run?: ModelRun) => admitCatalogModel(id, run).then(({ model: admitted }) => admitted.id);
async function remove(id: string) {
  const result = await modelService.deleteModel(id);
  if (!result.success || !result.deleted) throw new Error(result.error);
  return result.deleted;
}

it('says who goes on with another AI and who needs one, and leaves the agents as they are', isolated(async () => {
  await flowService.saveFlow(agent('open', 'Open', leaving.id));
  await flowService.saveFlow(agent('private', 'Private', leaving.id, [leaving.id]));
  await flowService.saveFlow(agent('unrelated', 'Unrelated', local.id));

  expect(await remove(leaving.id)).toMatchObject({
    standIn: { name: 'Standard', agents: 1 }, needsReplacement: 1, needsReplacementNames: ['Private'],
  });

  expect((await flowService.getFlow('open'))!.nodes[1].data.properties!.boundModel).toBe(leaving.id);
  expect(await validateFlowForRun('open')).toMatchObject({ isRunnable: true, issues: [expect.objectContaining({ code: 'process-model-stand-in' })] });
  expect(await validateFlowForRun('private')).toMatchObject({ isRunnable: false, issues: [expect.objectContaining({ code: 'process-model-missing' })] });
}));

it('names the automations that ask it themselves, with who answers now or that they need another one', isolated(async () => {
  const daily = { id: 'daily', name: 'Daily news', modelId: leaving.id, flowId: '', enabled: true, prompt: 'Go', trigger: { type: 'schedule', cron: '0 8 * * *' } } as unknown as PlannedExecution;
  await saveItem(StorageKey.PLANNED_EXECUTIONS, { paused: true, executions: [daily] });
  const { deleteItem } = await import('@/backend/services/fleet/deleteItem');

  expect(await remove(leaving.id)).toMatchObject({ standIn: { name: 'Standard', agents: 0, automations: { names: ['Daily news'], more: 0 } }, needsReplacement: 0 });
  expect(await missingTargets([daily])).toEqual(new Map([['daily', expect.objectContaining({
    kind: 'ai', name: 'Leaving', trashId: expect.any(String), goesOnWith: { kind: 'ai', name: 'Standard' },
  })]]));

  await saveItem(StorageKey.MODELS, [leaving]);
  expect(await missingTargets([daily])).toEqual(new Map());
  expect(await deleteItem('model', leaving.id)).toEqual({ deleted: true, usedBy: ['Daily news'] });
  await saveItem(StorageKey.MODELS, [leaving]);
  expect(await remove(leaving.id)).toMatchObject({ standIn: undefined, needsReplacement: 1, needsReplacementNames: ['Daily news'] });
  expect((await missingTargets([daily])).get('daily')).not.toHaveProperty('goesOnWith');
}));

it('lets another AI answer, but never one the agent may not use', isolated(async () => {
  await remove(leaving.id);
  const startedAt = Date.now() + 1;
  expect(await answering(leaving.id, { startedAt })).toBe(standard.id);
  expect(await answering(leaving.id, { startedAt, allowedModels: [leaving.id, local.id] })).toBe(local.id);
  await expect(answering(leaving.id, { startedAt, allowedModels: [leaving.id] })).rejects.toThrow('execution_model_not_found');
  await expect(answering(leaving.id)).rejects.toThrow('execution_model_not_found');
}));

it('prepares the step for the AI that answers instead, with the settings of that AI', isolated(async () => {
  await saveItem(StorageKey.MODELS, [{ ...standard, promptTemplate: 'You are Standard.' }, leaving]);
  const flow = agent('open', 'Open', leaving.id);
  flow.nodes[1].data.properties!.reasoningEffort = 'only-leaving-knows-this';
  await flowService.saveFlow(flow);
  await remove(leaving.id);

  const state = {
    trackingInfo: { executionId: 'e', startTime: 0, nodeExecutionTracker: [] }, flowId: flow.id, flowSnapshot: flow, runId: 'run',
    messages: [{ id: 'u', role: 'user', content: 'Hello', timestamp: 1 }], conversationId: 'chat', title: 't', createdAt: 1, updatedAt: 1,
    statisticsRunStartedAt: Date.now() + 1,
  } as unknown as SharedState;
  const prepared = await new ProcessNode().prep(state, { id: 'ask', ...flow.nodes[1].data } as ProcessNodeParams);

  expect(prepared.boundModel).toBe(standard.id);
  expect(prepared.currentPrompt).toContain('You are Standard.');
}));

it('keeps the deleted AI for a run that began before, also for its later steps', isolated(async () => {
  const startedAt = Date.now() - 1;
  await remove(leaving.id);
  expect(await answering(leaving.id, { startedAt })).toBe(leaving.id);
}));

it('goes on with the rest of a stand-in list, and stands in for the list once all are gone', isolated(async () => {
  await remove(leaving.id);
  expect(await answering(list.id, {})).toBe(list.id);
  expect(await modelService.updateModel({ ...list, favorite: true })).toMatchObject({ success: true });
  expect(await modelService.updateModel({ ...list, fallbackPolicy: { modelIds: ['never', local.id] } } as Model)).toMatchObject({ success: false });
  await remove(local.id);
  expect(await answering(list.id, {})).toBe(standard.id);
}));

it('comes back in its place with its key, beside one that took its id', isolated(async () => {
  const first = await remove(leaving.id);
  await restoreDeletedEntity(first.trashId);
  expect(await stored()).toEqual([standard, leaving, local, list]);

  const second = await remove(leaving.id);
  await saveItem(StorageKey.MODELS, [standard, { ...local, id: leaving.id }]);
  await restoreDeletedEntity(second.trashId);
  const models = await stored();
  expect(models).toHaveLength(3);
  expect(models[1]).toMatchObject({ displayName: 'Leaving', ApiKey: 'encrypted:key' });
  expect(models[1].id).not.toBe(leaving.id);
}));
