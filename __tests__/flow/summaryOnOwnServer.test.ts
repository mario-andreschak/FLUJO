/**
 * An AI server that answers one request at a time (Ollama, llama.cpp), with real
 * runs: a person's message is not held up by a summary FLUJO writes ahead.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SharedState } from '@/backend/execution/flow/types';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';

let mockModel: Model;
jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: async () => null, loadFlows: async () => [] } }));
jest.mock('@/backend/services/model', () => ({
  modelService: { getModel: async () => mockModel, loadModels: async () => [mockModel], resolveAndDecryptApiKey: async () => 'loopback-fixture-key' },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

import { letRequestGoFirst } from '@/backend/execution/flow/context/wireContext';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(30_000);

type Request = { stream?: boolean; messages: Array<{ role: string; content: string }> };
interface Turn { request: Request; response: ServerResponse; summary: boolean }
const CONTEXT_WINDOW = 20_000;
let server: Server;
const line: Turn[] = [];
const summaries: Array<{ text: string; givenUp?: boolean }> = [];

function answerNext(): void {
  const turn = line.find(({ response }) => !response.closed);
  line.splice(0, turn ? line.indexOf(turn) : line.length);
  if (!turn) return;
  if (turn.summary) {
    const summary: typeof summaries[number] = { text: JSON.stringify(turn.request.messages) };
    summaries.push(summary);
    turn.response.on('close', () => { summary.givenUp = true; answerNext(); });
    return;
  }
  const completion = { id: 'c', created: 1, model: 'local' };
  if (turn.request.stream) {
    const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
      ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, finish_reason, delta }] })}\n\n`;
    turn.response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    turn.response.end(`${chunk({ role: 'assistant', content: 'Fine.' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`);
  } else {
    turn.response.writeHead(200, { 'Content-Type': 'application/json' });
    turn.response.end(JSON.stringify({ ...completion, object: 'chat.completion',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Fine.' } }] }));
  }
  line.shift();
  answerNext();
}

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const asked = JSON.parse(body) as Request;
    line.push({ request: asked, response, summary: asked.messages[0].content.startsWith('You keep the running summary') });
    if (line.every(({ response: earlier }) => earlier === response || earlier.closed)) answerNext();
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  mockModel = {
    id: 'local', name: 'local', provider: 'openai', adapter: 'openai', ApiKey: '', contextWindow: CONTEXT_WINDOW, maxTokens: 500,
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
  };
  await saveItem(StorageKey.MODELS, [mockModel]);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => { server.close(resolve); });
});
afterEach(async () => {
  letRequestGoFirst(mockModel);
  await waitUntil(() => !(globalThis as { __flujoFoldsInPreparation?: Map<string, unknown> }).__flujoFoldsInPreparation?.size, { waitingFor: 'the last summary to be called off' });
  summaries.length = 0;
});

const node = (id: string, type: string, properties: Record<string, unknown> = {}) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } }) as FlowNode;
const agent = {
  id: 'agent', name: 'agent',
  nodes: [node('start', 'start'), node('process', 'process', { boundModel: 'local', promptTemplate: 'Help.' })],
  edges: [{ id: 'e', source: 'start', target: 'process', data: { edgeType: 'standard' } }],
} as unknown as Flow;

/** A chat that has used so much of the AI's window that the next summary is written ahead. */
async function longChat(id: string, source: SharedState['source']): Promise<void> {
  const messages = Array.from({ length: 24 }, (_, i) => ({
    id: `${id}-${i}`, timestamp: i, ...(i % 2 ? { role: 'assistant', content: `Module ${i} is fine. `.padEnd(3_800, '.') } : { role: 'user', content: `Check module ${i} for ${id}` }),
  }));
  await saveItem(`conversations/${id}` as StorageKey, {
    conversationId: id, title: 'Long', source, flowId: agent.id, flowSnapshot: agent, messages, createdAt: 1, updatedAt: 1,
    trackingInfo: { executionId: id, startTime: 1, nodeExecutionTracker: [] },
  } as unknown as SharedState);
}
const send = (conversationId: string, source: 'chat' | 'schedule') => runFlow({
  conversationId, messages: [{ role: 'user', content: 'And now?' }] as never, resumeAsNewTurn: true, source, mode: 'conversation', flujo: true, userTurn: true,
});

it('answers the next message while a summary was being written, which gives way', async () => {
  await longChat('watched', 'chat');
  expect(await send('watched', 'chat')).toMatchObject({ status: 'completed' });
  await waitUntil(() => summaries.length > 0, { waitingFor: 'the summary written ahead' });

  expect(await send('watched', 'chat')).toMatchObject({ status: 'completed', outputText: 'Fine.' });
  expect(summaries[0].givenUp).toBe(true);
});

it('writes none after a run of an automation', async () => {
  await longChat('automation', 'schedule');
  expect(await send('automation', 'schedule')).toMatchObject({ status: 'completed' });
  await longChat('somebody', 'chat');
  expect(await send('somebody', 'chat')).toMatchObject({ status: 'completed' });
  await waitUntil(() => summaries.length > 0, { waitingFor: 'the summary of the chat somebody watches' });
  expect(summaries.map(({ text }) => /for (\w+)/.exec(text)?.[1])).toEqual(['somebody']);
});
