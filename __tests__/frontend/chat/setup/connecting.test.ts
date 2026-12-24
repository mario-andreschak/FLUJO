/** @jest-environment node */
import { createConnecting, NotSignedInError } from '@/frontend/chat/setup/connecting';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';

jest.mock('@/frontend/services/model', () => ({
  modelService: { tryLoadModels: jest.fn(), loadModels: jest.fn(), addModel: jest.fn(), updateModel: jest.fn() },
}));

const service = jest.mocked(modelService);
let saved: Model[];

beforeEach(() => {
  jest.clearAllMocks();
  saved = [];
  service.tryLoadModels.mockImplementation(async () => [...saved]);
  service.loadModels.mockImplementation(async () => [...saved]);
  service.addModel.mockImplementation(async model => {
    saved.push(model);
    return { success: true, model };
  });
  service.updateModel.mockImplementation(async model => {
    saved = saved.map(known => known.id === model.id ? model : known);
    return { success: true, model };
  });
});

const answerWith = (status: number, value: unknown) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify(value), { status })) as typeof fetch;
};

test('a second key for the same service changes the AI that is there and keeps its name', async () => {
  const { connectWithKey } = createConnecting();
  await connectWithKey('openrouter-paid', { apiKey: 'one' });
  const names = saved.map(({ id }) => id);
  saved = saved.map(model => ({ ...model, displayName: 'My AI' }));
  const again = await connectWithKey('openrouter-paid', { apiKey: 'two' });
  expect(saved.map(({ id }) => id)).toEqual(names);
  expect(again).toMatchObject({ displayName: 'My AI', ApiKey: 'two' });
});

test('an AI with a name that is taken gets a free one', async () => {
  const { connectWithKey } = createConnecting();
  const first = await connectWithKey('openrouter-paid', { apiKey: 'one' });
  saved = [{ id: 'other', name: 'other', displayName: first.displayName, ApiKey: '' }];
  const second = await connectWithKey('openrouter-paid', { apiKey: 'one' });
  expect(second.displayName).toBe(`${first.displayName} (2)`);
});

test('a sign-in that is missing is told apart from a failure', async () => {
  const { connectSubscription } = createConnecting();
  answerWith(409, { error: 'Sign in first' });
  await expect(connectSubscription('codex')).rejects.toBeInstanceOf(NotSignedInError);
  answerWith(500, { error: 'It broke' });
  await expect(connectSubscription('codex')).rejects.not.toBeInstanceOf(NotSignedInError);
  expect(saved).toEqual([]);
});

test('nothing is added while the saved AIs cannot be read', async () => {
  service.tryLoadModels.mockResolvedValue(null);
  await expect(createConnecting().connectWithKey('openrouter-paid', { apiKey: 'one' })).rejects.toThrow();
  expect(service.addModel).not.toHaveBeenCalled();
});

test('an AI of this computer is connected with the whole context', async () => {
  answerWith(200, { model: 'big:latest-flujo', contextWindow: 200_000, url: 'http://127.0.0.1:11434' });
  const local = await createConnecting().connectLocal('big:latest');
  expect(local).toMatchObject({ name: 'big:latest-flujo', displayName: 'big:latest', contextWindow: 200_000, provider: 'ollama' });
});

test('an order of AIs becomes one AI that asks them in this order', async () => {
  const ais = ['a', 'b'].map(id => ({ id, name: id, displayName: id.toUpperCase(), ApiKey: '' }));
  const first = await createConnecting().connectInOrder(ais);
  expect(first).toMatchObject({ displayName: 'A → B', fallbackPolicy: { modelIds: ['a', 'b'] } });
  const second = await createConnecting().connectInOrder(ais);
  expect(second.displayName).toBe('A → B (2)');
  expect(second.name).not.toBe(first.name);
});
