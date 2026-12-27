import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { admitCatalogModel, withModelCatalogEdit } from '@/backend/services/model/catalogAdmission';
import { modelService } from '@/backend/services/model';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';

const mockAdapterCalled = jest.fn();
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: (...args: unknown[]) => mockAdapterCalled(...args),
}));
jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), verbose: jest.fn() }) }));

it('answers with the model as it was when the step started, although it was changed and then deleted meanwhile', async () => {
  const model = { id: 'edited-mid-step', name: 'before', provider: 'openai' as const, adapter: 'openai' as const, ApiKey: 'encrypted:before' };
  await withModelCatalogEdit(() => saveItem(StorageKey.MODELS, [model]));
  const admission = await admitCatalogModel(model.id);
  await withModelCatalogEdit(() => saveItem(StorageKey.MODELS, [{ ...model, name: 'after', ApiKey: 'encrypted:after' }]));
  await expect(admitCatalogModel(model.id)).resolves.toMatchObject({ model: { name: 'after' } });
  await withModelCatalogEdit(() => saveItem(StorageKey.MODELS, []));

  const key = jest.spyOn(modelService, 'resolveAndDecryptApiKey').mockResolvedValue('key');
  const sent = jest.fn(async (_input: unknown) => (
    { completion: { choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] } }));
  mockAdapterCalled.mockReturnValue({ createCompletion: sent });
  const result = await ModelHandler.callModel({
    modelId: model.id,
    modelCatalogAdmission: admission,
    prompt: 'Go on',
    messages: [{ id: 'user', role: 'user', content: 'Go on', timestamp: 1 }],
    nodeId: 'process',
    nodeName: 'Process',
  });
  expect(result.success && result.value.content).toBe('Done.');
  expect(key).toHaveBeenCalledWith('encrypted:before', expect.objectContaining({ kind: 'ai' }));
  expect(sent.mock.calls[0][0]).toMatchObject({ model: { id: model.id, name: 'before' } });
});

it('answers while the summary of the next fold is still being written, and its model can be changed meanwhile (#1877)', async () => {
  const conversationId = 'answers-first';
  const model = { id: 'summary-ahead', name: 'ordinary', provider: 'openai' as const, adapter: 'openai' as const, ApiKey: '', contextWindow: 200_000 };
  await withModelCatalogEdit(() => saveItem(StorageKey.MODELS, [model]));
  const admission = await admitCatalogModel(model.id);
  jest.spyOn(modelService, 'resolveAndDecryptApiKey').mockResolvedValue('key');
  const messages = Array.from({ length: 60 }, (_, turn): FlujoChatMessage[] => [
    { id: `u${turn}`, role: 'user', content: `Question ${turn}`, timestamp: turn * 2 + 1 },
    { id: `a${turn}`, role: 'assistant', content: 'answer '.repeat(1_250), timestamp: turn * 2 + 2 },
  ]).flat().slice(0, -1);
  getConversationStates().set(conversationId, { conversationId, status: 'running', messages } as unknown as SharedState);

  const summaryAsked = new Promise<void>(asked => {
    mockAdapterCalled.mockReturnValue({ createCompletion: async ({ messages: sent, signal }: { messages: Array<{ content: string }>; signal: AbortSignal }) => {
      const completion = (content: string) => ({ completion: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] } });
      if (!sent[0].content.startsWith('You keep the running summary')) return completion('The answer.');
      asked();
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Stopped'))));
    } });
  });
  const result = await ModelHandler.callModel({
    modelId: model.id, modelCatalogAdmission: admission, prompt: '', messages, nodeId: 'process', nodeName: 'Process', conversationId, maxTokens: 8_000,
  });

  expect(result.success && result.value.content).toBe('The answer.');
  await summaryAsked;
  await withModelCatalogEdit(() => saveItem(StorageKey.MODELS, [{ ...model, displayName: 'New name' }]));
  expect(await modelService.getModel(model.id)).toMatchObject({ displayName: 'New name' });
});

it('admits a model with its guidance level and, for a fallback policy, its members (#1701)', async () => {
  const opus = { id: 'guidance-opus', name: 'claude-opus-5-5', provider: 'anthropic' as const, adapter: 'anthropic' as const, ApiKey: 'encrypted:fixture' };
  const local = { id: 'guidance-local', name: 'qwen3:30b', provider: 'ollama' as const, ApiKey: 'encrypted:local' };
  const policy = { id: 'guidance-policy', name: 'policy/guided', ApiKey: '', fallbackPolicy: { modelIds: [opus.id, local.id] } };
  await withModelCatalogEdit(() => saveItem(StorageKey.MODELS, [opus, local, policy]));

  const admitted = await admitCatalogModel(opus.id);
  expect(admitted.guidance).toEqual({ level: 'full', reason: { kind: 'notMeasured' } });
  expect(admitted.model).toEqual(opus);

  const viaPolicy = await admitCatalogModel(policy.id);
  expect(viaPolicy.policyMembers).toEqual([opus, local]);
  expect(viaPolicy.guidance).toEqual({ level: 'full', reason: { kind: 'policyMember', modelId: opus.id } });
});
