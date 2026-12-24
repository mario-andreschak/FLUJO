/**
 * Another app may not use the computer's Antigravity sign-in as its model by
 * calling a flow instead of the model (#1478). The cases run real flows through
 * the /v1 service, runFlow, the Process node and the Antigravity adapter; only
 * the CLI itself is a stand-in, so "the CLI never started" is checked directly.
 */
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import type { OpenAntigravitySessionOptions } from '@/backend/services/model/adapters/antigravityAcpPool';

const mockFlows = new Map<string, Flow>();
let mockModels: Model[] = [];
// Naming the chat asks the model once more, in the background (chatNames.test.ts); here only the turns count.
jest.mock('@/backend/execution/flow/chatName', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatName'), nameChatByItsAi: () => undefined,
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: {
    getFlow: async (id: string) => mockFlows.get(id) ?? null,
    getFlowByName: async (name: string) => [...mockFlows.values()].find((flow) => flow.name === name) ?? null,
    loadFlows: async () => [...mockFlows.values()],
  },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string) => mockModels.find((model) => model.id === id) ?? null,
    loadModels: async () => mockModels,
    resolveAndDecryptApiKey: async (key: string) => key || null,
  },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));
/** agy itself is a stand-in: a leased session that answers each prompt. */
const mockRun = jest.fn(async (options: OpenAntigravitySessionOptions) => {
  const { fakeAntigravityLease, endTurn } = jest.requireActual('../model/fixtures/antigravityFakeLease') as typeof import('../model/fixtures/antigravityFakeLease');
  return fakeAntigravityLease(options, async prompt => { prompt.say('agy answer'); return endTurn(false); }).lease;
});
jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityAcpPool'),
  leaseAntigravitySession: (options: OpenAntigravitySessionOptions) => mockRun(options),
}));

import { NextRequest } from 'next/server';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { handleMessagesRequest } from '@/app/v1/messages/messagesService';
import { handleResponsesRequest } from '@/app/v1/responses/responsesService';
import { acquireChatIngress } from '@/utils/http/chatIngress';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(30_000);

const node = (id: string, type: string, properties: Record<string, unknown> = {}): FlowNode =>
  ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } }) as FlowNode;

const AGY_FLOW: Flow = {
  id: 'agy-flow',
  name: 'agy-flow',
  nodes: [node('start', 'start'), node('process', 'process', { boundModel: 'agy', promptTemplate: 'Answer.' })],
  edges: [{ id: 'to-process', source: 'start', target: 'process', data: { edgeType: 'standard' } }],
} as Flow;

const ask = (flujo: boolean) => processChatCompletion(
  { model: `flow-${AGY_FLOW.name}`, messages: [{ role: 'user', content: 'Question' }] } as never,
  flujo, false, false,
);

beforeAll(async () => {
  mockFlows.set(AGY_FLOW.id, AGY_FLOW);
  mockModels = [{ id: 'agy', name: 'default', displayName: 'Antigravity', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' } as Model];
  await saveItem(StorageKey.MODELS, mockModels);
});

beforeEach(() => {
  mockRun.mockClear();
  FlowExecutor.clearFlowCache();
  FlowExecutor.conversationStates.clear();
});

it('answers another app\'s flow request on the sign-in with a 403, before the CLI starts', async () => {
  const response = await ask(false);

  expect(response.status).toBe(403);
  const body = await response.json();
  expect(body.error).toMatchObject({ code: 'antigravity_sign_in_not_for_outside_apps' });
  expect(body.error.message).toMatch(/directly or through a flow they call[\s\S]*add a Gemini API key/);
  expect(mockRun).not.toHaveBeenCalled();
});

it.each([
  ['/v1/messages', handleMessagesRequest, { max_tokens: 256, messages: [{ role: 'user', content: 'Question' }] }],
  ['/v1/responses', handleResponsesRequest, { input: 'Question' }],
])('answers another app\'s %s request for the flow with a 403, before the CLI starts', async (route, handler, body) => {
  const request = new NextRequest(`http://localhost${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: `flow-${AGY_FLOW.name}`, ...body }),
  });
  const ingress = acquireChatIngress(request);
  const response = await handler(request, ingress).finally(() => ingress.release());

  expect(response.status).toBe(403);
  expect(JSON.stringify(await response.json())).toMatch(/directly or through a flow they call[\s\S]*add a Gemini API key/);
  expect(mockRun).not.toHaveBeenCalled();
});

it('runs the same flow for FLUJO\'s own chat', async () => {
  const response = await ask(true);

  expect(response.status).toBe(200);
  expect((await response.json()).choices[0].message.content).toBe('agy answer');
  expect(mockRun).toHaveBeenCalledTimes(1);
});

it('holds the runs an outside app\'s run starts to the same rule, and nothing else', async () => {
  const child = (parentRunId: string, conversationId: string) => runFlow({
    conversationId, flowId: AGY_FLOW.id, prompt: 'Question', source: 'subflow', mode: 'conversation',
    flujo: true, parentRunId, depth: 1,
  });
  FlowExecutor.conversationStates.set('outside-parent', { modelCaller: 'outside-app' } as never);
  FlowExecutor.conversationStates.set('own-parent', {} as never);

  const refused = await child('outside-parent', 'outside-child');
  expect(refused.status).toBe('error');
  expect(refused.error?.details).toMatchObject({ code: 'antigravity_sign_in_not_for_outside_apps', status: 403 });
  expect(mockRun).not.toHaveBeenCalled();

  const allowed = await child('own-parent', 'own-child');
  expect(allowed.status).toBe('completed');
  expect(mockRun).toHaveBeenCalledTimes(1);
});
