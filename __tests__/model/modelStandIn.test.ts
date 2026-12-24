/**
 * "When it cannot answer, use this one instead": the step begins again with the
 * stand-in, prepared for that AI, and later steps go to it at once until the
 * first one can answer again.
 */
const answers = jest.fn();
jest.mock('@/backend/services/model/encryption', () => ({
  ...jest.requireActual('@/backend/services/model/encryption'),
  resolveAndDecryptApiKey: async (key: string) => key,
}));

import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';
import { modelNotAway, validateStandIn } from '@/shared/types/model/standIn';
import { admitCatalogModel, withModelCatalogLease } from '@/backend/services/model/catalogAdmission';
import { OpenAiAdapter } from '@/backend/services/model/adapters/openaiAdapter';
import { ProcessNode } from '@/backend/execution/flow/nodes/ProcessNode';
import type { ProcessNodeParams, SharedState } from '@/backend/execution/flow/types';
import { saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs, runWithWorkspace } from '@/utils/workspace';
import { startA2AAgent } from '../helpers/a2aAgent';

const model = (id: string, standInId?: string): Model => ({
  id, displayName: id, name: `vendor/${id}`, provider: 'openai', adapter: 'openai', ApiKey: `key-${id}`,
  baseUrl: 'https://api.example.com/v1', ...(standInId ? { standInId } : {}),
});

const usedUp = () => Object.assign(new Error('You have reached your usage limit. Try again in 5 hours.'), { status: 429 });
const answered = (content: string) => ({
  completion: { id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content, refusal: null }, logprobs: null }] },
});

let sequence = 0;
const isolated = (models: Model[], task: () => Promise<void>) => () => runWithWorkspace(`stand-in-${process.pid}-${++sequence}`, async () => {
  answers.mockReset();
  for (const way of ['createCompletion', 'createStreamCompletion'] as const) {
    jest.spyOn(OpenAiAdapter.prototype, way).mockImplementation(async input => answers(input.model.id, input));
  }
  await ensureWorkspaceDirs();
  await saveItem(StorageKey.MODELS, models);
  await task();
});

const properties = { boundModel: 'claude', promptTemplate: 'Prompt' };

async function ask(): Promise<SharedState> {
  const node = new ProcessNode();
  node.setParams({}, { id: 'agent', label: 'agent', type: 'process', properties } as unknown as ProcessNodeParams);
  const state = {
    trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] },
    messages: [{ role: 'user', content: 'Hello', id: 'm1', timestamp: 1 }],
    flowId: 'flow',
    flowSnapshot: {
      id: 'flow', name: 'Flow', edges: [],
      nodes: [{ id: 'agent', type: 'process', position: { x: 0, y: 0 }, data: { type: 'process', label: 'agent', properties } }],
    },
    conversationId: `conversation-${sequence}`, title: 'test', createdAt: 1, updatedAt: 1,
  } as unknown as SharedState;
  await node.run(state);
  return state;
}
const asked = () => answers.mock.calls.map(([id]) => id);

it('lets the stand-in answer the same step, and goes to it at once for the next one', isolated([model('claude', 'gpt'), model('gpt')], async () => {
  answers.mockImplementation(async (id: string) => {
    if (id === 'claude') throw usedUp();
    return answered('From GPT');
  });
  const state = await ask();
  expect(asked()).toEqual(['claude', 'gpt']);
  expect(answers.mock.calls[1][1]).toMatchObject({ model: { id: 'gpt' }, apiKey: 'key-gpt' });
  expect(state.lastResponse).toBe('From GPT');
  expect(state.modelsUsed).toEqual(['claude', 'gpt']);

  await ask();
  expect(asked()).toEqual(['claude', 'gpt', 'gpt']);
}));

it('goes on to the stand-in of the stand-in', isolated([model('claude', 'gpt'), model('gpt', 'local'), model('local', 'claude')], async () => {
  answers.mockImplementation(async (id: string) => {
    if (id !== 'local') throw usedUp();
    return answered('From local');
  });
  expect((await ask()).lastResponse).toBe('From local');
  expect(asked()).toEqual(['claude', 'gpt', 'local']);
}));

it('does not wait for an outside agent that cannot be reached', isolated([
  { ...model('claude', 'gpt'), provider: 'a2a', adapter: 'a2a', ApiKey: '', baseUrl: undefined, a2a: { peerId: 'peer_1' } }, model('gpt'),
], async () => {
  const agent = await startA2AAgent('Reviewer');
  await agent.connect('peer_1');
  await agent.goAway();
  answers.mockResolvedValue(answered('From GPT'));
  expect((await ask()).lastResponse).toBe('From GPT');
}));

it('never uses a stand-in the agent may not use', isolated([model('claude', 'gpt'), model('gpt')], async () => {
  const hasStandIn = (allowedModels?: string[]) => withModelCatalogLease(async () => (await admitCatalogModel('claude', { allowedModels })).hasStandIn);
  expect(await hasStandIn()).toBe(true);
  expect(await hasStandIn(['claude', 'gpt'])).toBe(true);
  expect(await hasStandIn(['claude'])).toBeUndefined();
}));

it('keeps an error the stand-in would not solve', isolated([model('claude', 'gpt'), model('gpt')], async () => {
  answers.mockRejectedValue(Object.assign(new Error('Your request is not valid'), { status: 400 }));
  await expect(ask()).rejects.toThrow('Your request is not valid');
  expect(asked()).toEqual(['claude']);
}));

it('names nobody when all of them are away, also in a circle', () => {
  const models = [model('a', 'b'), model('b', 'a')];
  expect(modelNotAway(models[0], models, () => true)).toBeUndefined();
  expect(modelNotAway(models[0], models, ({ id }) => id === 'a')?.id).toBe('b');
  expect(modelNotAway(models[0], models, ({ id }) => id === 'a', ['a'])).toBeUndefined();
});

it('refuses only what can never work', () => {
  const models = [model('a', 'b'), model('b')];
  expect(validateStandIn(models[0], models)).toBeUndefined();
  expect(validateStandIn(model('a', 'a'), models)).toMatch(/itself/);
  expect(validateStandIn(model('a', 'deleted'), models)).toBeUndefined();
});
