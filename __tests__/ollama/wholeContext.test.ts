/** @jest-environment node */
import { fetchModelsFromProvider } from '@/backend/services/model/provider';
import { listAis, WHOLE_CONTEXT, withWholeContext } from '@/backend/services/ollama';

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

test('a model that holds less is never started with a context it does not have', async () => {
  await expect(withWholeContext(address, 'small:latest')).rejects.toThrow('cannot hold');
  expect(created).toEqual([]);
});
