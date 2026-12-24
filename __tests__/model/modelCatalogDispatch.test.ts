import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { admitCatalogModel, assertCatalogAdmissionCurrent, withModelCatalogLease, withModelCatalogWriteLease } from '@/backend/services/model/catalogAdmission';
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

it('refuses a late owner-binding edit before credential resolution or adapter creation', async () => {
  const ordinary = { id: 'catalog-fence', name: 'ordinary', provider: 'openai' as const, adapter: 'openai' as const, ApiKey: 'encrypted:fixture' };
  await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [ordinary]));
  const admission = await withModelCatalogLease(() => admitCatalogModel(ordinary.id));
  await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [{
    ...ordinary,
    ownerCredentialBinding: { ownerId: 'owner-fixture', credentialId: 'credential-fixture' },
    ApiKey: '',
  }]));

  const key = jest.spyOn(modelService, 'resolveAndDecryptApiKey');
  const result = await ModelHandler.callModel({
    modelId: ordinary.id,
    modelCatalogAdmission: admission,
    prompt: 'No external send',
    messages: [{ id: 'user', role: 'user', content: 'Do not send', timestamp: 1 }],
    nodeId: 'process',
    nodeName: 'Process',
  });
  expect(result.success).toBe(false);
  expect(result.success ? '' : result.error.message).toContain('execution_model_catalog_changed');
  expect(key).not.toHaveBeenCalled();
  expect(mockAdapterCalled).not.toHaveBeenCalled();
});

it('answers while the summary of the next fold is still being written, and that summary gives way to a change of its model (#1877)', async () => {
  const conversationId = 'answers-first';
  const model = { id: 'summary-ahead', name: 'ordinary', provider: 'openai' as const, adapter: 'openai' as const, ApiKey: '', contextWindow: 200_000 };
  await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [model]));
  const admission = await withModelCatalogLease(() => admitCatalogModel(model.id));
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
  await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [{ ...model, displayName: 'New name' }]), { targetScope: [model.id] });
  expect(await modelService.getModel(model.id)).toMatchObject({ displayName: 'New name' });
  expect(getConversationStates().get(conversationId)?.preparedFolds).toBeUndefined();
});

it('admits a model with its guidance level beside the snapshot the catalog check compares (#1701)', async () => {
  const opus = { id: 'guidance-opus', name: 'claude-opus-5-5', provider: 'anthropic' as const, adapter: 'anthropic' as const, ApiKey: 'encrypted:fixture' };
  const local = { id: 'guidance-local', name: 'qwen3:30b', provider: 'ollama' as const, ApiKey: '' };
  const policy = { id: 'guidance-policy', name: 'policy/guided', ApiKey: '', fallbackPolicy: { modelIds: [opus.id, local.id] } };
  await withModelCatalogWriteLease(() => saveItem(StorageKey.MODELS, [opus, local, policy]));

  const admitted = await withModelCatalogLease(() => admitCatalogModel(opus.id));
  expect(admitted.guidance).toEqual({ level: 'full', reason: { kind: 'notMeasured' } });
  expect(admitted.model).toEqual(opus);
  await expect(withModelCatalogLease(() => assertCatalogAdmissionCurrent(admitted))).resolves.toBeUndefined();

  const viaPolicy = await withModelCatalogLease(() => admitCatalogModel(policy.id));
  expect(viaPolicy.guidance).toEqual({ level: 'full', reason: { kind: 'policyMember', modelId: opus.id } });
});
