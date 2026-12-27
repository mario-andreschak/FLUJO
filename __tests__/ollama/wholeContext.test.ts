/** @jest-environment node */
import { fetchModelsFromProvider } from '@/backend/services/model/provider';
import { isReachable, listAis, WHOLE_CONTEXT, withWholeContext, type RoomForAis } from '@/backend/services/ollama';

/** As Ollama 0.40 answers: what it only passes on names the address behind it, here with and without "cloud" in the name. */
const cloud = 'https://ollama.com:443';
const installed: Record<string, { length: number; remote_host?: string }> = {
  'big:latest': { length: 262_144 }, 'small:latest': { length: 131_072 }, 'big:latest-flujo': { length: 262_144 },
  'gemma4:31b-cloud': { length: 262_144, remote_host: cloud }, 'my-writer:latest': { length: 1_048_576, remote_host: cloud },
  'gpt-oss:120b-cloud': { length: 131_072, remote_host: cloud },
};
const address = 'http://localhost:11434';
let created: unknown[];
const realFetch = global.fetch;

beforeEach(() => {
  created = [];
  global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) as { model: string } : undefined;
    if (path === '/api/tags') return Response.json({ models: Object.entries(installed).map(([name, { remote_host }]) => ({ name, remote_host })) });
    if (path === '/v1/models') return Response.json({ object: 'list', data: Object.keys(installed).map(id => ({ id, object: 'model' })) });
    if (path === '/api/show') {
      const model = installed[body!.model];
      return model === undefined
        ? new Response('', { status: 404 })
        : Response.json({ remote_host: model.remote_host, model_info: { 'general.architecture': 'made-up', 'made-up.context_length': model.length } });
    }
    created.push(body);
    return Response.json({ status: 'success' });
  }) as typeof fetch;
});

afterEach(() => { global.fetch = realFetch; });

test('an address that takes the question and never answers counts as not there', async () => {
  jest.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('', 'TimeoutError')));
  global.fetch = jest.fn((_input: unknown, { signal }: RequestInit = {}) => new Promise((_resolve, reject) => {
    if (signal?.aborted) reject(signal.reason);
  })) as unknown as typeof fetch;
  expect(await isReachable(address)).toBe(false);
  expect(await listAis(address)).toEqual({ installedModels: [], wholeContext: [], passedOn: [] });
  await expect(withWholeContext(address, 'big')).rejects.toThrow();
  jest.restoreAllMocks();
});

test('only models that hold the whole context are offered, each one once', async () => {
  expect((await listAis(address)).wholeContext).toEqual(['big:latest']);
});

test('what Ollama only passes on to its cloud is never listed as something that runs there', async () => {
  expect(await listAis(address)).toEqual({
    installedModels: ['big:latest', 'small:latest', 'big:latest-flujo'],
    wholeContext: ['big:latest'],
    passedOn: [{ name: 'gemma4:31b-cloud', host: 'ollama.com' }, { name: 'my-writer:latest', host: 'ollama.com' }],
  });
  const listed = await fetchModelsFromProvider('ollama', `${address}/v1`, null);
  expect(listed.filter(({ passedOnTo }) => passedOnTo === 'ollama.com').map(({ id }) => id))
    .toEqual(['gemma4:31b-cloud', 'my-writer:latest', 'gpt-oss:120b-cloud']);
});

test('a model of the cloud keeps its name and all it can hold, and says who answers', async () => {
  expect(await withWholeContext(address, 'my-writer:latest'))
    .toEqual({ model: 'my-writer:latest', contextWindow: 1_048_576, passedOnTo: 'ollama.com' });
  expect(created).toEqual([]);
});

test('a model starts with the whole context from then on', async () => {
  expect(await withWholeContext(address, 'big:latest')).toEqual({ model: 'big:latest-flujo', contextWindow: WHOLE_CONTEXT });
  expect(created).toEqual([
    { model: 'big:latest-flujo', from: 'big:latest', parameters: { num_ctx: WHOLE_CONTEXT }, stream: false },
  ]);
  expect(WHOLE_CONTEXT).toBeGreaterThanOrEqual(200_000);
});

describe('how much it is told to hold', () => {
  const GB = 1e9;
  const build = { 'made-up.block_count': 50, 'made-up.attention.head_count': 32, 'made-up.attention.head_count_kv': 2, 'made-up.attention.key_length': 128 };
  const perToken = 50 * 2 * 128 * 4;
  const holding = async (longest: number, room?: RoomForAis, info: Record<string, number> = build) => {
    const answer = global.fetch;
    global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/tags') return Response.json({ models: [{ name: 'big:latest', size: 20 * GB }] });
      if (path === '/api/show') return Response.json({ model_info: { 'made-up.context_length': longest, ...info } });
      return answer(input, init);
    }) as typeof fetch;
    const { contextWindow } = await withWholeContext(address, 'big', room);
    expect(created).toEqual([expect.objectContaining({ from: 'big', parameters: { num_ctx: contextWindow } })]);
    return contextWindow;
  };

  test('all it can hold, when the memory has room for that', async () => {
    expect(await holding(1_048_576, { bytes: 96 * GB, quickBytes: 0 })).toBe(1_048_576);
  });

  test('as much as the memory has room for', async () => {
    expect(await holding(1_048_576, { bytes: 48 * GB, quickBytes: 0 })).toBe(Math.floor(28 * GB / perToken));
  });

  test('no more than the graphics card has room for, when it fits there', async () => {
    expect(await holding(1_048_576, { bytes: 96 * GB, quickBytes: 32 * GB })).toBe(Math.floor(12 * GB / perToken));
  });

  test.each([
    ['when the memory is small', { bytes: 24 * GB, quickBytes: 0 }, build],
    ['when Ollama runs on another computer', undefined, build],
    ['when Ollama does not say how it is built', { bytes: 96 * GB, quickBytes: 0 }, {}],
  ])('never less than 200,000 tokens, %s', async (_when, room, info) => {
    expect(await holding(1_048_576, room, info as Record<string, number>)).toBe(WHOLE_CONTEXT);
  });
});

test('a model that holds less is never started with a context it does not have', async () => {
  await expect(withWholeContext(address, 'small:latest')).rejects.toThrow('cannot hold');
  expect(created).toEqual([]);
});
