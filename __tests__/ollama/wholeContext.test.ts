/** @jest-environment node */
import { listWholeContextModels, WHOLE_CONTEXT, withWholeContext } from '@/backend/services/ollama';

const installed: Record<string, number> = { 'big:latest': 262_144, 'small:latest': 131_072, 'big:latest-flujo': 262_144 };
const address = 'http://localhost:11434';
let created: unknown[];
const realFetch = global.fetch;

beforeEach(() => {
  created = [];
  global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) as { model: string } : undefined;
    if (path === '/api/tags') return Response.json({ models: Object.keys(installed).map(name => ({ name })) });
    if (path === '/api/show') {
      const length = installed[body!.model];
      return length === undefined
        ? new Response('', { status: 404 })
        : Response.json({ model_info: { 'general.architecture': 'made-up', 'made-up.context_length': length } });
    }
    created.push(body);
    return Response.json({ status: 'success' });
  }) as typeof fetch;
});

afterEach(() => { global.fetch = realFetch; });

test('only models that hold the whole context are offered, each one once', async () => {
  expect(await listWholeContextModels(address)).toEqual(['big:latest']);
});

test('a model starts with the whole context from then on', async () => {
  expect(await withWholeContext(address, 'big:latest')).toBe('big:latest-flujo');
  expect(created).toEqual([
    { model: 'big:latest-flujo', from: 'big:latest', parameters: { num_ctx: WHOLE_CONTEXT }, stream: false },
  ]);
  expect(WHOLE_CONTEXT).toBeGreaterThanOrEqual(200_000);
});

test('a model that holds less is never started with a context it does not have', async () => {
  await expect(withWholeContext(address, 'small:latest')).rejects.toThrow('cannot hold');
  expect(created).toEqual([]);
});
