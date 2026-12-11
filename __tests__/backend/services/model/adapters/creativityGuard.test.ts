import type { Model } from '@/shared/types/model';

jest.mock('@/utils/logger', () => {
  const log = { verbose: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { createLogger: () => log };
});

jest.mock('@/backend/services/model/openaiClient', () => {
  const create = jest.fn();
  return {
    createOpenAIClient: () => ({ chat: { completions: { create } } }),
    getProviderDefaultHeaders: () => ({}),
    __create: create,
  };
});

import { getCompletionAdapter } from '@/backend/services/model/adapters';

const openaiCreate = (jest.requireMock('@/backend/services/model/openaiClient') as { __create: jest.Mock }).__create;

const model = (name: string): Model => ({ id: name, name, provider: 'openai', adapter: 'openai', ApiKey: 'key' } as Model);

describe('a model without a Creativity control never receives a temperature (#1701)', () => {
  beforeEach(() => {
    openaiCreate.mockReset().mockResolvedValue({
      id: 'c', object: 'chat.completion', created: 0, model: 'm',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }],
    });
  });

  it('drops the temperature a caller asked for on an OpenAI reasoning model', async () => {
    await getCompletionAdapter(model('gpt-6')).createCompletion({
      model: model('gpt-6'), apiKey: 'k', messages: [{ role: 'user', content: 'hi' }], temperature: 0, temperatureOverride: 1,
    });
    expect(JSON.parse(JSON.stringify(openaiCreate.mock.calls[0][0]))).not.toHaveProperty('temperature');
  });

  it('keeps it for a model with a Creativity control', async () => {
    await getCompletionAdapter(model('gpt-4.1')).createCompletion({
      model: model('gpt-4.1'), apiKey: 'k', messages: [{ role: 'user', content: 'hi' }], temperature: 0.3,
    });
    expect(openaiCreate.mock.calls[0][0]).toHaveProperty('temperature', 0.3);
  });
});
