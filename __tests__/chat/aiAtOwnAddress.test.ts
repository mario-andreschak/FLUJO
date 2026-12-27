/** An AI whose address leads back to this very FLUJO: a mistake in it ends the work with its reason, instead of being tried for ever. */
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Model } from '@/shared/types';
import type { Flow } from '@/shared/types/flow';
import { StorageKey } from '@/shared/types/storage';
import type { FlowRunResult } from '@/backend/execution/flow/runFlowContract';
import { RealChatServer } from '../helpers/realChatServer';

jest.setTimeout(30_000);

let flujo: RealChatServer;

const saveAi = async (name: string, baseUrl: string): Promise<void> => {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Model[]>(StorageKey.MODELS, []);
  await saveItem(StorageKey.MODELS, [...models.filter(({ id }) => id !== name),
    { id: name, name, displayName: name.replace(/^model-/, ''), provider: 'openai', adapter: 'openai', ApiKey: 'own', baseUrl } as unknown as Model]);
};

/** An agent of that name, which answers with that AI. */
const saveAgent = (id: string, ai: string): Promise<unknown> => {
  const node = (name: string, type: string, properties: object = {}) => ({ id: name, type, position: { x: 0, y: 0 }, data: { label: name, type, properties } });
  return flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.saveFlow({
    id, name: id,
    nodes: [node('start', 'start'), node('work', 'process', { boundModel: ai, promptTemplate: 'You help.' })],
    edges: [{ id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
  } as unknown as Flow);
};

/** As an automation runs it: nobody looks on. */
const run = (flowId: string): Promise<FlowRunResult> => flujo.withApps(() =>
  flujo.part<typeof import('@/backend/execution/flow/runFlow')>('backend/execution/flow/runFlow')
    .runFlow({ flowId, prompt: 'Good morning', source: 'schedule', mode: 'conversation', conversationId: `chat-of-${flowId}`, userTurn: true, flujo: true, requireApproval: false }));

const ask = (model: string, stream: boolean): Promise<Response> => fetch('/v1/chat/completions', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ model, stream, messages: [{ role: 'user', content: 'Good morning' }] }),
});

/** Leads to FLUJO over another address that it does not know, like a proxy or a port that Docker maps. */
const proxy = createServer((request, response) => {
  const { method, headers, url } = request;
  request.pipe(httpRequest(`${behindProxy}${url}`, { method, headers }, answer => {
    response.writeHead(answer.statusCode!, answer.headers);
    answer.pipe(response);
  }));
});
let behindProxy = '';
let ownAddress = '';
beforeAll(async () => {
  flujo = await RealChatServer.start();
  behindProxy = new URL((await fetch('/v1/models')).url).origin;
  await once(proxy.listen(0, '127.0.0.1'), 'listening');
  ownAddress = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  proxy.closeAllConnections();
  proxy.close();
  await flujo.close();
});

it.each(['flow-nobody', 'nobody'])('ends at once when nobody has the name "%s"', async (name) => {
  await saveAi(name, ownAddress);
  await saveAgent(`asks-${name}`, name);

  const { status, error } = await run(`asks-${name}`);

  expect(status).toBe('error');
  expect(error?.message).toContain('nobody');
});

it('ends with the reason of the agent that it asks, when no wait helps', async () => {
  await saveAgent('refused', 'played');
  await saveAi('flow-refused', ownAddress);
  await saveAgent('asks-refused', 'flow-refused');
  flujo.ai.refusesWith = 'This AI does not take pictures.';

  const { status, error } = await run('asks-refused');

  expect(status).toBe('error');
  expect(error?.message).toContain('This AI does not take pictures.');
});

it('gets the answer of another agent of this FLUJO', async () => {
  await saveAgent('answers', 'played');
  await saveAi('flow-answers', ownAddress);
  await saveAgent('asks-answers', 'flow-answers');

  expect(await run('asks-answers')).toMatchObject({ status: 'completed', outputText: 'Done.' });
});

it.each(['flow-circle', 'model-circle'])('notices an AI that asks itself (%s)', async (name) => {
  await saveAi(name, ownAddress);
  await saveAgent('circle', name);

  const { status, error } = await run('circle');

  expect(status).toBe('error');
  expect(error?.message).toMatch(/^Model execution failed: (\d+ )?This AI asks itself: [^:]+$/);
  expect(error?.details?.code).toBe('asks_itself');
});

it('lets agents of this FLUJO ask one after the other as often as they are asked', async () => {
  for (let round = 0; round < 12; round += 1) expect((await ask('flow-answers', false)).status).toBe(200);
});

it('gives other services nothing but a number for each request, and the services everybody uses nothing at all', async () => {
  const { knowingOwnCalls, runAskedFor } = flujo.part<typeof import('@/backend/services/model/ownRequests')>('backend/services/model/ownRequests');
  const sent: Array<Record<string, string>> = [];
  const send = knowingOwnCalls(async (_to, init) => {
    sent.push(Object.fromEntries(new Headers(init?.headers)));
    return new Response();
  });
  const askThe = (address: string) => runAskedFor('secret-agent', () => send(address, { headers: { 'X-Title': 'FLUJO' } }));

  await askThe('https://api.openai.com/v1/chat/completions');
  await askThe('https://ai.example/v1/chat/completions');
  await askThe('https://ai.example/v1/chat/completions');

  const number = expect.stringMatching(/^[\da-f-]{36}$/);
  expect(sent).toEqual([{ 'x-title': 'FLUJO' }, { 'x-title': 'FLUJO', 'x-client-request-id': number }, { 'x-title': 'FLUJO', 'x-client-request-id': number }]);
  expect(sent[1]).not.toEqual(sent[2]);
});

it('says why to an app that reads the answer in pieces', async () => {
  const text = await (await ask('flow-nobody', true)).text();
  expect(text).toContain('"flow_not_found"');
  expect(text.trimEnd().endsWith('data: [DONE]')).toBe(true);
});
