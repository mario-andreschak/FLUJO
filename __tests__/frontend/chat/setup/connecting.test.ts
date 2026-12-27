/** @jest-environment node */
import { createConnecting, signingInAgain } from '@/frontend/chat/setup/connecting';
import { modelService } from '@/frontend/services/model';
import { refusal } from '@/shared/refusal';
import type { Model } from '@/shared/types/model';

jest.mock('@/frontend/services/model', () => ({
  modelService: { tryLoadModels: jest.fn(), loadModels: jest.fn(), addModel: jest.fn(), updateModel: jest.fn(), changeModel: jest.fn() },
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
  service.changeModel.mockImplementation(async (id, { forSameKey: _forSameKey, ...changes }) => {
    saved = saved.map(known => known.id === id ? { ...known, ...changes } as Model : known);
    return { success: true, model: saved.find(known => known.id === id) };
  });
  answerWith(200, { isRefused: false, ais: [] });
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

test('an AI keeps its own name, also when another one has the same', async () => {
  const { connectWithKey } = createConnecting();
  const first = await connectWithKey('openrouter-paid', { apiKey: 'one' });
  saved = [{ id: 'other', name: 'other', displayName: first?.displayName, ApiKey: '' }];
  const second = await connectWithKey('openrouter-paid', { apiKey: 'one' });
  expect(second?.displayName).toBe(first?.displayName);
  expect(second?.id).not.toBe('other');
});

test('the AIs are read when a connection that brings several is saved as a whole', async () => {
  answerWith(200, []);
  const { ais, connectWithKey } = createConnecting();
  const counts: number[] = [];
  service.addModel.mockImplementation(async model => {
    saved.push(model);
    void ais().then(found => counts.push(found.length));
    await new Promise(resolve => { setTimeout(resolve, 0); });
    return { success: true, model };
  });
  await connectWithKey('claude-subscription', { apiKey: 'made-up' });
  expect(saved.length).toBeGreaterThan(1);
  await ais();
  expect(new Set(counts)).toEqual(new Set([saved.length]));
});

test('a key the service does not know is said at once, and nothing is saved', async () => {
  answerWith(200, { isRefused: true, ais: [] });
  await expect(createConnecting().connectWithKey('anthropic', { apiKey: 'wrong' })).resolves.toBeUndefined();
  expect(fetch).toHaveBeenCalledWith('/api/model/key', expect.objectContaining({ body: JSON.stringify({ service: 'anthropic', apiKey: 'wrong' }) }));
  expect(saved).toEqual([]);
});

test('a key brings the AIs its service offers today, and the one for everyday work answers', async () => {
  answerWith(200, { isRefused: false, ais: ['claude-haiku-5-5', 'claude-haiku-6', 'claude-sonnet-5-6', 'claude-sonnet-6-1', 'claude-sonnet-6-1-20270101'] });
  const everyday = await createConnecting().connectWithKey('anthropic', { apiKey: 'right' });
  expect(everyday).toMatchObject({ name: 'claude-sonnet-6-1', displayName: 'Claude Sonnet 6.1', provider: 'anthropic', adapter: 'anthropic', ApiKey: 'right' });
  expect(saved.map(({ displayName }) => displayName)).toEqual(['Claude Sonnet 6.1', 'Claude Haiku 6']);
});

test('a service that cannot be asked now brings the AIs FLUJO knows', async () => {
  const everyday = await createConnecting().connectWithKey('openai', { apiKey: 'right' });
  expect(everyday).toMatchObject({ provider: 'openai', adapter: 'openai-responses', baseUrl: 'https://api.openai.com/v1' });
  expect(saved.length).toBeGreaterThan(2);
});

test('a token of Claude Code is not a key, so no service is asked about it', async () => {
  await createConnecting().connectWithKey('claude-subscription', { apiKey: 'token' });
  expect(fetch).not.toHaveBeenCalled();
  expect(saved[0]).toMatchObject({ name: 'sonnet' });
});

test('a new token counts for every AI that had the same one as the AI it brings', async () => {
  saved = [{ id: 'known', name: 'sonnet', displayName: 'Mine', provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: 'masked' }];
  await createConnecting().connectWithKey('claude-subscription', { apiKey: 'token' });
  expect(service.changeModel.mock.calls[0]).toEqual(['known', { ApiKey: 'token', forSameKey: true }]);
  expect(saved[0]).toMatchObject({ id: 'known', displayName: 'Mine', ApiKey: 'token' });
});

test('names the AIs that keep the old token, once all of the others have the new one', async () => {
  saved = ['sonnet', 'opus'].map(name => ({ id: name, name, displayName: name, provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: name === 'sonnet' ? 'masked' : '' }));
  const change = service.changeModel.getMockImplementation()!;
  service.changeModel.mockImplementation(async (id, changes) => ({ ...await change(id, changes), ...(id === 'sonnet' ? { keptOldKey: refusal('old-token-kept', 'No', { names: ['Mine', 'Yours'] }) } : {}) }));
  await expect(signingInAgain(saved[0]).connectWithKey('claude-subscription', { apiKey: 'token' })).rejects.toMatchObject({ code: 'old-token-kept', answer: { values: { names: ['Mine', 'Yours'] } } });
  expect(saved.map(({ ApiKey }) => ApiKey)).toEqual(['token', 'token']);
});

test('two that connect the same at once add it once', async () => {
  const { connectWithKey } = createConnecting();
  await Promise.all([connectWithKey('openrouter-free', { apiKey: 'one' }), connectWithKey('openrouter-free', { apiKey: 'one' })]);
  expect(saved).toHaveLength(1);
});

test('a sign-in that is missing is told apart from a failure', async () => {
  const { connectSubscription } = createConnecting();
  answerWith(409, { error: 'Sign in first' });
  await expect(connectSubscription('codex')).resolves.toBeUndefined();
  answerWith(500, { error: 'It broke' });
  await expect(connectSubscription('codex')).rejects.toThrow();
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
  const other = await createConnecting().connectInOrder([...ais].reverse());
  expect(other).toMatchObject({ displayName: 'B → A', fallbackPolicy: { modelIds: ['b', 'a'] } });
  expect(other.name).not.toBe(first.name);
});

test('an order whose answer got lost is not made twice', async () => {
  const ais = ['a', 'b'].map(id => ({ id, name: id, displayName: id.toUpperCase(), ApiKey: '' }));
  service.addModel.mockImplementationOnce(async model => {
    saved.push(model);
    return { success: false, error: 'No connection' };
  });
  const { connectInOrder } = createConnecting();
  await expect(connectInOrder(ais)).rejects.toThrow();
  expect(await connectInOrder(ais)).toMatchObject({ displayName: 'A → B' });
  expect(saved).toHaveLength(1);
});

describe.each(['antigravity-cli', 'claude-subscription', 'codex'] as const)('a sign-in of %s that the person chooses', provider => {
  const suggested = { id: 'new', name: 'an-ai', displayName: 'An AI', provider, ApiKey: '' };
  const connect = () => {
    answerWith(200, { model: suggested });
    return createConnecting().connectSubscription(provider);
  };

  test('replaces the key or token of the AI that is there', async () => {
    saved = [{ ...suggested, id: 'known', displayName: 'Mine', ApiKey: 'masked' }];
    expect(await connect()).toMatchObject({ id: 'known' });
    expect(saved).toEqual([expect.objectContaining({ id: 'known', displayName: 'Mine', ApiKey: '' })]);
    expect(service.changeModel.mock.calls).toEqual([['known', { ApiKey: '', forSameKey: true }]]);
  });

  test('leaves a token alone where another AI has none', async () => {
    saved = [{ ...suggested, id: 'other plan', ApiKey: 'masked' }, { ...suggested, id: 'this plan' }];
    const before = [...saved];
    expect(await connect()).toMatchObject({ id: 'this plan' });
    expect(saved).toEqual(before);
  });

  test('replaces the token that has run out when an AI is signed in again', async () => {
    const ai = { ...suggested, id: 'known', ApiKey: 'masked' };
    service.changeModel.mockResolvedValue({ success: true, model: { ...ai, ApiKey: '' } });
    answerWith(200, { model: suggested });
    expect(await signingInAgain(ai).connectSubscription(provider)).toMatchObject({ id: 'known' });
    expect(service.changeModel.mock.calls).toEqual([['known', { ApiKey: '', forSameKey: true }]]);
  });
});

test('looking whether somebody is signed in saves nothing', async () => {
  const { isSignedIn } = createConnecting();
  answerWith(409, { error: 'Sign in first' });
  await expect(isSignedIn('claude-subscription')).resolves.toBe(false);
  answerWith(200, { model: { id: 'new', name: 'sonnet', provider: 'claude-subscription', ApiKey: '' } });
  await expect(isSignedIn('claude-subscription')).resolves.toBe(true);
  expect(saved).toEqual([]);
});

test('two that ask to install Claude Code wait for the same installation', async () => {
  let finish!: () => void;
  const isReady = new Promise<void>(resolve => { finish = resolve; });
  global.fetch = jest.fn(async () => {
    await isReady;
    return new Response(`${JSON.stringify({ type: 'result', success: true })}\n`);
  }) as typeof fetch;
  const { installClaude } = createConnecting();
  const both = [installClaude(), installClaude()];
  finish();
  await Promise.all(both);
  expect(fetch).toHaveBeenCalledTimes(1);
  await installClaude();
  expect(fetch).toHaveBeenCalledTimes(2);
});
