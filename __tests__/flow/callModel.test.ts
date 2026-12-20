import type { Model } from '@/shared/types/model';

const saved: Model = Object.freeze({
  id: 'm1', name: 'gpt-5', provider: 'openai', adapter: 'openai-responses', ApiKey: '', reasoningEffort: 'low', maxTokens: 1000,
}) as Model;
jest.mock('@/backend/services/model', () => ({
  modelService: { getModel: jest.fn(async (id: string) => id === 'm1' ? saved : null) },
}));

import { loadCallModel, loadCallModelFacts } from '@/backend/execution/flow/handlers/callModel';

describe('the model of a call', () => {
  it('carries the settings of the chat without changing the saved model', async () => {
    const model = await loadCallModel('m1', { modelOverrides: { reasoningEffort: 'high', maxTokens: 50 } });
    expect(model).toMatchObject({ id: 'm1', reasoningEffort: 'high', maxTokens: 50 });
    expect(saved).toMatchObject({ reasoningEffort: 'low', maxTokens: 1000 });
  });

  it('is the saved model itself without settings of the chat', async () => {
    expect(await loadCallModel('m1')).toBe(saved);
    expect(await loadCallModel('gone')).toBeNull();
  });

  it('reports the limits that apply to the call', async () => {
    expect(await loadCallModelFacts('m1', { modelOverrides: { maxTokens: 50 } }))
      .toMatchObject({ technicalName: 'gpt-5', maxTokens: 50, reasoningEffort: 'low', adapter: 'openai-responses', isFallbackPolicy: false });
    expect(await loadCallModelFacts('gone', {})).toEqual({ technicalName: '', isFallbackPolicy: false });
  });
});
