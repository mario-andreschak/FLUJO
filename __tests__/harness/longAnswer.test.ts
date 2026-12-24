import { completeHarnessOperation } from '@/backend/services/harness/model';
import type { HarnessOperation } from '@/backend/services/harness/engine';
import type { Model } from '@/shared/types/model';

const mockCreate = jest.fn();
jest.mock('@/backend/services/model', () => ({ modelService: { resolveAndDecryptApiKey: async () => 'key' } }));
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: mockCreate }),
}));

const model = { id: 'm', name: 'plain-model', provider: 'openai', contextWindow: 400_000 } as Model;
const operation = { kind: 'judge', key: 'judge', system: 'Judge.', user: 'All of it.' } as unknown as HarnessOperation;
const scope = { signal: new AbortController().signal, beforeCall: async () => {}, afterCall: async () => {} };
const answer = (content: string, finish_reason: string) => ({ completion: { choices: [{ message: { content }, finish_reason }], usage: { total_tokens: 1 } } });

it('gives an answer that did not fit more room until it is whole', async () => {
  const whole = 'x'.repeat(80_000);
  mockCreate.mockImplementation(async ({ maxTokens }: { maxTokens: number }) =>
    maxTokens * 4 >= whole.length ? answer(whole, 'stop') : answer(whole.slice(0, maxTokens * 4), 'length'));
  expect(await completeHarnessOperation(model, operation, scope)).toMatchObject({ output: whole, tokens: 4 });
  expect(mockCreate.mock.calls.map(([input]) => input.maxTokens)).toEqual([4096, 8192, 16384, 32768]);
});

it('keeps the longest answer when the AI refuses more room', async () => {
  mockCreate.mockImplementation(async ({ maxTokens }: { maxTokens: number }) => {
    if (maxTokens > 8192) throw new Error('max_tokens is too large');
    return answer('x'.repeat(maxTokens), 'length');
  });
  expect(await completeHarnessOperation(model, operation, scope)).toMatchObject({ output: 'x'.repeat(8192), tokens: 2 });
});
