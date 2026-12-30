import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { completeHarnessOperation } from '@/backend/services/harness/model';
import { getCompletionAdapter, type CompletionInput } from '@/backend/services/model/adapters';
import { _setStatisticsDirForTests, flushStatisticsEvents, readStatisticsEvents } from '@/backend/services/statistics';
import type { Model } from '@/shared/types/model';
import { STATISTICS_WORKSPACE_OWNER } from '@/shared/types/statistics';

jest.mock('@/backend/services/model', () => ({
  modelService: { resolveAndDecryptApiKey: async () => 'fixture-key', loadModels: async () => [] },
}));

const FAILS: Record<string, { status: number; type: string }> = {
  refused: { status: 401, type: 'authentication_error' }, overloaded: { status: 429, type: 'rate_limit_error' },
};
const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
const answers: Record<string, unknown> = {
  '/v1/chat/completions': { id: 'c', object: 'chat.completion', created: 1, model: 'fixture', usage,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Hi' } }] },
  '/v1/messages': { id: 'm', type: 'message', role: 'assistant', model: 'fixture', content: [{ type: 'text', text: 'Hi' }],
    stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } },
};
let server: Server;
let origin: string;
let folder: string;
let previousFolder: string;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const failure = FAILS[(JSON.parse(body) as { model: string }).model];
    response.writeHead(failure?.status ?? 200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(failure ? { error: { message: 'No', type: failure.type } } : answers[request.url!.split('?')[0]]));
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise(resolve => { server.close(resolve); }));
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'flujo-counted-calls-'));
  previousFolder = _setStatisticsDirForTests(folder);
});
afterEach(async () => {
  _setStatisticsDirForTests(previousFolder);
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const openAi = (id: string, name = 'fixture'): Model => ({ id, name, ApiKey: 'stored', provider: 'openai', adapter: 'openai', baseUrl: `${origin}/v1` });
const anthropic = (id: string, name = 'fixture'): Model => ({ id, name, ApiKey: 'stored', provider: 'anthropic', adapter: 'anthropic', baseUrl: origin });
const ask = (model: Model, input: Partial<CompletionInput> = {}) =>
  getCompletionAdapter(model).createCompletion({ model, apiKey: 'fixture-key', messages: [{ role: 'user', content: 'Hi' }], ...input });
async function counted() {
  await flushStatisticsEvents();
  const events = await readStatisticsEvents(new Date().toISOString().slice(0, 10));
  return events.filter(event => event.type === 'model.attempt');
}

it.each([['openai', openAi], ['anthropic', anthropic]] as const)('counts what an outside program asks an AI directly, also when it fails (%s)', async (_adapter, model) => {
  await ask(model('good'), { caller: 'outside-app' });
  await ask(model('good'), { caller: 'outside-app' });
  await expect(ask(model('bad', 'refused'), { caller: 'outside-app' })).rejects.toThrow();

  const calls = await counted();
  expect(calls).toMatchObject([
    { model: { id: 'good' }, outcome: 'completed', usage: { inputTokens: 7, outputTokens: 3 }, run: { source: 'api', personId: STATISTICS_WORKSPACE_OWNER } },
    { model: { id: 'good' }, outcome: 'completed' },
    { model: { id: 'bad' }, outcome: 'error', errorClass: 'authentication' },
  ]);
  expect(new Set(calls.map(call => call.runId)).size).toBe(1);
  expect(new Set(calls.map(call => call.attemptId)).size).toBe(3);
});

it('counts the calls that write and judge instructions', async () => {
  await completeHarnessOperation(openAi('improver'), { kind: 'reflect', key: 'k', system: 'Judge.', user: 'This.' },
    { signal: new AbortController().signal, beforeCall: async () => undefined, afterCall: async () => undefined });
  expect(await counted()).toMatchObject([{ model: { id: 'improver' }, usage: { totalTokens: 10 }, run: { source: 'internal' } }]);
});

it('counts each AI of a list for itself', async () => {
  const members = [anthropic('first', 'overloaded'), openAi('second')];
  const list: Model = { id: 'list', name: 'policy/list', ApiKey: '', fallbackPolicy: { modelIds: ['first', 'second'] } };
  await ask(list, { policyMembers: members });
  expect(await counted()).toMatchObject([
    { model: { id: 'first' }, outcome: 'error' }, { model: { id: 'second' }, outcome: 'completed', usage: { totalTokens: 10 } },
  ]);
});

it('counts for the run a call names, and leaves a call to whoever counts it already', async () => {
  await ask(openAi('good'), { runId: 'run-1' });
  const onProviderAttempt = jest.fn();
  await ask(openAi('good'), { onProviderAttempt });
  expect(onProviderAttempt).toHaveBeenCalledTimes(1);
  expect(await counted()).toMatchObject([{ runId: 'run-1' }]);
});
