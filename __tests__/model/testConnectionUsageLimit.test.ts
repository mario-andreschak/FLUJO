const mockCompletion = jest.fn();
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: jest.fn(() => ({ createCompletion: mockCompletion })),
  describeCompletionAdapter: jest.fn(() => ({ adapter: 'codex-cli' })),
  resolveOpenRouterMediaRoute: jest.fn(() => ({ useMediaRoute: false })),
}));
jest.mock('@/backend/services/model/testToolConnection', () => ({ testModelToolConnection: jest.fn(async () => ({ ok: true, durationMs: 1 })) }));
import { testModelConnection } from '@/backend/services/model/testConnection';
import { FleetModelError } from '@/backend/services/model/adapters/fleetModelError';
import { looksLikeUsageLimit } from '@/backend/execution/flow/retryAfter';

const run = () => testModelConnection({ modelName: 'gpt-6-luna', provider: 'codex', adapter: 'codex-cli', apiKey: '' });

beforeEach(() => mockCompletion.mockReset());

describe('Test model after a used-up allowance (#1566)', () => {
  it('names the limit and adds no key or model-name hint', async () => {
    mockCompletion.mockRejectedValue(new Error('You have hit your usage limit. Try again on Dec 23.'));
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.diagnosis).toMatch(/usage limit/i);
    expect(result.diagnosis).not.toMatch(/Check the model name|API key/);
    expect(result.diagnosis).not.toMatch(/\.\./);
  });

  it('keeps the setup hint for other failures, without a double full stop', async () => {
    mockCompletion.mockRejectedValue(new Error('Model not found.'));
    const result = await run();
    expect(result.diagnosis).toMatch(/Model not found\. Check the model name/);
    expect(result.diagnosis).not.toMatch(/\.\./);
  });
});

it('passes on why a model of another machine did not answer, for the person\'s language (#1967)', async () => {
  const text = { code: 'locked', machineName: 'Fly.io 1' } as const;
  mockCompletion.mockRejectedValue(new FleetModelError('Encryption is locked.', text, 423));
  expect((await run()).adapter?.error).toMatchObject({ message: 'Encryption is locked.', fleet: text });
});

describe('looksLikeUsageLimit', () => {
  it.each([
    [{ status: 429, message: 'slow down' }],
    [{ message: 'You exceeded your current quota, please check your plan and billing details.' }],
    [{ code: 'insufficient_quota', message: 'nope' }],
    [{ message: 'Your credit balance is too low.' }],
  ])('recognises %j', (error) => expect(looksLikeUsageLimit(error)).toBe(true));

  it.each([
    [{ status: 401, message: 'Invalid API key' }],
    [{ status: 404, message: 'Model not found' }],
    [undefined],
  ])('ignores %j', (error) => expect(looksLikeUsageLimit(error)).toBe(false));
});
