/**
 * @jest-environment node
 */
import dns from 'dns';
import http from 'http';
import type { AddressInfo } from 'net';
import { AnthropicAdapter } from '@/backend/services/model/adapters/anthropicAdapter';
import { OpenRouterMediaAdapter } from '@/backend/services/model/adapters/openrouterMediaAdapter';
import { fetchOpenAIModels } from '@/backend/services/model/provider';
import { createAzureOpenAIClient, createOpenAIClient } from '@/backend/services/model/openaiClient';
import { testModelConnection } from '@/backend/services/model/testConnection';
import type { Model } from '@/shared/types/model';

const KEY = 'sk-must-stay-home';
type Answer = { status: number; location?: string };

/** One server under two names: some HTTP clients count a subdomain at the same port as the same place. */
let answer: (host: string, path: string) => Answer;
let home: string;
let elsewhere: string;
let seen: Array<{ host: string; path: string; method: string; headers: http.IncomingHttpHeaders; body: string }>;
const at = (host: string) => seen.filter(request => request.host === host);

const server = http.createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  const [host, path] = [`http://${request.headers.host}`, request.url ?? ''];
  seen.push({ host, path, method: request.method ?? '', headers: request.headers, body });
  const { status, location } = answer(host, path);
  response.writeHead(status, { 'content-type': 'application/json', ...(location ? { location } : {}) });
  response.end(JSON.stringify({ error: { message: 'stand-in' } }));
});

beforeAll(async () => {
  jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, options: dns.LookupOptions, done: (...found: unknown[]) => void) =>
    options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)) as typeof dns.lookup);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  home = `http://home.test:${port}`;
  elsewhere = `http://eu.home.test:${port}`;
});
afterAll(async () => {
  jest.restoreAllMocks();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
});
beforeEach(() => {
  seen = [];
  answer = (host, path) => host === home ? { status: 307, location: `${elsewhere}${path}` } : { status: 401 };
});

const messages = [{ role: 'user' as const, content: 'hello' }];
const model = (over: Partial<Model>): Model =>
  ({ id: 'm', name: 'google/gemini-3-image', outputModalities: ['image'], ApiKey: '', baseUrl: home, ...over });
const openAi = () => createOpenAIClient({ apiKey: KEY, baseURL: home, maxRetries: 0 });
const anthropic = () => new AnthropicAdapter().createCompletion({
  model: model({ provider: 'anthropic', adapter: 'anthropic' }), apiKey: KEY, messages, temperature: 0,
});
const connectionTest = (over: Partial<Model>) => testModelConnection({ modelName: 'google/gemini-3-image', apiKey: KEY, model: model(over) });

it.each<[string, () => Promise<unknown>]>([
  ['OpenAI chat', () => openAi().chat.completions.create({ model: 'm', messages })],
  ['OpenAI chat as a stream', () => openAi().chat.completions.create({ model: 'm', messages, stream: true })],
  ['OpenAI responses', () => openAi().responses.create({ model: 'm', input: 'hello' })],
  ['embeddings', () => openAi().embeddings.create({ model: 'm', input: 'hello' })],
  ['Azure', () => createAzureOpenAIClient({ apiKey: KEY, endpoint: home, deployment: 'd', maxRetries: 0 }).chat.completions.create({ model: 'm', messages })],
  ['Anthropic', anthropic],
  ['OpenRouter pictures', () => new OpenRouterMediaAdapter().createCompletion({ model: model({ provider: 'openrouter' }), apiKey: KEY, messages, temperature: 0 })],
  ['the connection test', () => connectionTest({ provider: 'openai', adapter: 'openai' })],
  ['the connection test of a picture model', () => connectionTest({ provider: 'openrouter', adapter: 'openai-responses' })],
])('%s leaves the key behind when the server redirects to another origin', async (_, call) => {
  await call().catch(() => undefined);
  expect(JSON.stringify(at(home))).toContain(KEY);
  expect(JSON.stringify(at(elsewhere))).not.toContain(KEY);
});

it('the model list follows no redirect at all', async () => {
  await expect(fetchOpenAIModels(KEY, home)).rejects.toThrow();
  expect(at(elsewhere)).toHaveLength(0);
});

it('a redirect at the same origin keeps the key, the method and the question', async () => {
  answer = (_, path) => path === '/moved' ? { status: 400 } : { status: 308, location: '/moved' };
  await expect(anthropic()).rejects.toThrow('400');
  expect(seen[1]).toMatchObject({ path: '/moved', method: 'POST', body: seen[0].body });
  expect(seen[1].headers['x-api-key']).toBe(KEY);
});

it('an Anthropic model says which address the redirect led to', async () => {
  await expect(anthropic()).rejects.toThrow(`This address sends requests on to ${elsewhere}.`);
  expect(at(elsewhere)).toHaveLength(0);
});

it('ends a chain of redirects that never ends', async () => {
  answer = () => ({ status: 307, location: '/again' });
  await expect(anthropic()).rejects.toThrow('307');
});
