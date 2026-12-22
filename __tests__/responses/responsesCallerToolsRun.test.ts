/**
 * The Responses API with the tools of whoever asks, through the real run engine (#1954, #1975): the caller's tools
 * are offered to the model, the model's call of one comes back as a `function_call` item, and the caller's result
 * continues the same run with `previous_response_id`. A linked machine using a Fleet model asks this way
 * (`metadata.fleetAgent`), and so does any app; an app that does not send its tools again still continues its run.
 */
import type OpenAI from 'openai';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { CompletionInput, CompletionResult } from '@/backend/services/model/adapters/types';

const mockFlows = new Map<string, Flow>();
const mockModels = new Map<string, Model>();
jest.mock('@/backend/services/flow', () => ({
  flowService: {
    getFlow: async (id: string) => mockFlows.get(id) ?? null,
    getFlowByName: async (name: string) => [...mockFlows.values()].find(flow => flow.name === name) ?? null,
    loadFlows: async () => [...mockFlows.values()],
  },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string) => mockModels.get(id) ?? null,
    loadModels: async () => [...mockModels.values()],
    resolveAndDecryptApiKey: async () => 'not-needed',
  },
}));
const mockAdapter = { current: undefined as unknown };
jest.mock('@/backend/services/model/adapters', () => ({
  ...jest.requireActual('@/backend/services/model/adapters'),
  getCompletionAdapter: jest.fn(() => mockAdapter.current),
}));
jest.mock('@/backend/services/fleet/internalAuth', () => ({ readFleetPrincipal: jest.fn(async () => null) }));
jest.mock('@/backend/services/fleet/offers', () => ({
  findOfferedModel: jest.fn(async () => ({ id: 'stand-in', name: 'stand-in-model', displayName: 'Stand In' })),
}));
jest.mock('@/backend/services/flow/quickChat', () => ({
  buildQuickChatFlow: jest.fn(async () => ({ success: true, flow: mockFlows.get('quick-chat') })),
}));
jest.mock('@/backend/services/workspace/modelAccess', () => ({
  isDirectModelCallsEnabled: jest.fn(async () => true),
  isQuickChatEnabled: jest.fn(async () => true),
}));

import { NextRequest } from 'next/server';
import { handleResponsesRequest } from '@/app/v1/responses/responsesService';
import { acquireChatIngress } from '@/utils/http/chatIngress';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { getFlowRunAdmissionDiagnostics } from '@/backend/execution/flow/runAdmission';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

const PEER = 'm_abcdefghijklmnopqrstuvwxyz';
const TOOL = 'read_marker';
const callerTool = { type: 'function', name: TOOL, description: 'Reads the marker on the machine that asks.', parameters: { type: 'object', properties: { path: { type: 'string' } } } };

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

mockModels.set('stand-in', { id: 'stand-in', name: 'stand-in-model', provider: 'openai', adapter: 'openai', ApiKey: '', contextWindow: 200_000 } as Model);
for (const name of ['marker-flow', 'quick-chat']) {
  mockFlows.set(name, {
    id: name, name,
    nodes: [
      node('start', 'start', { promptTemplate: 'You answer questions.' }),
      node('process', 'process', { boundModel: 'stand-in', promptTemplate: 'Answer.' }),
      node('end', 'finish'),
    ],
    edges: [
      { id: 'start-process', source: 'start', target: 'process', data: { edgeType: 'standard' } },
      { id: 'process-end', source: 'process', target: 'end', data: { edgeType: 'standard' } },
    ],
  } as unknown as Flow);
}

const answer = (message: OpenAI.ChatCompletionMessage, finish: OpenAI.ChatCompletion.Choice['finish_reason'], liveMessageId?: string): CompletionResult => ({
  liveMessageId,
  completion: { id: 'c', object: 'chat.completion', created: 1, model: 'stand-in-model',
    choices: [{ index: 0, finish_reason: finish, logprobs: null, message }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
});

/** A model that calls the caller's tool when it is offered, then answers with what the tool returned. */
function markerModel() {
  const calls: CompletionInput[] = [];
  const run = async (input: CompletionInput): Promise<CompletionResult> => {
    calls.push(input);
    const result = input.messages.find(message => message.role === 'tool');
    if (result) return answer({ role: 'assistant', content: `The marker says ${result.content}.`, refusal: null }, 'stop');
    if (!input.tools?.some(tool => tool.type === 'function' && tool.function.name === TOOL)) {
      return answer({ role: 'assistant', content: 'No tool was offered.', refusal: null }, 'stop');
    }
    const messageId = 'stream_1';
    input.onModelDelta?.({ messageId, contentDelta: 'Reading the marker. ' });
    input.onModelDelta?.({ messageId, toolCallDelta: { index: 0, id: 'provider_call_1', nameDelta: TOOL, argumentsDelta: '{"path":"marker.txt"}' } });
    return answer({ role: 'assistant', content: 'Reading the marker. ', refusal: null,
      tool_calls: [{ id: 'provider_call_1', type: 'function', function: { name: TOOL, arguments: '{"path":"marker.txt"}' } }] }, 'tool_calls', messageId);
  };
  return { calls, adapter: { createCompletion: run, createStreamCompletion: run } };
}

async function post(body: Record<string, unknown>): Promise<Response> {
  const request = new NextRequest('http://127.0.0.1:4200/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ingress = acquireChatIngress(request);
  try { return await handleResponsesRequest(request, ingress); }
  finally { ingress.release(); }
}

async function finalResponse(response: Response): Promise<Record<string, any>> {
  const events = (await response.text()).split('\n\n').flatMap(block => {
    const data = block.split('\n').find(line => line.startsWith('data: '));
    return data ? [JSON.parse(data.slice(6))] : [];
  });
  return events.at(-1).response;
}

const toolResultOf = (input: CompletionInput) => input.messages.find(message => message.role === 'tool');

beforeAll(() => saveItem(StorageKey.MODELS, [...mockModels.values()]));

let model: ReturnType<typeof markerModel>;
beforeEach(() => {
  jest.mocked(readFleetPrincipal).mockResolvedValue(null);
  model = markerModel();
  mockAdapter.current = model.adapter;
});
afterEach(async () => {
  await waitUntil(() => getFlowRunAdmissionDiagnostics().activeRuns === 0, { waitingFor: 'every run to end' });
});

it('runs a linked machine\'s Fleet model here with that machine\'s tools, hands their call back, and continues the same run with the result', async () => {
  jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['models'] } as never);
  const ask = { model: 'model-Stand In', stream: true, metadata: { fleetAgent: 'true', requireApproval: 'false' }, tools: [callerTool] };
  const first = await finalResponse(await post({ ...ask, input: 'What does the marker say?' }));
  expect(model.calls[0].tools?.map(tool => tool.type === 'function' ? tool.function.name : '')).toContain(TOOL);
  expect(first.flujo_fleet_agent).toMatchObject({ status: 'awaiting_caller_tools' });
  const call = first.output.find((item: { type: string }) => item.type === 'function_call');
  expect(call).toMatchObject({ name: TOOL, arguments: '{"path":"marker.txt"}' });
  const conversationId = first.flujo_fleet_agent.conversationId;

  const second = await finalResponse(await post({ ...ask, previous_response_id: first.id,
    input: [{ type: 'function_call_output', call_id: call.call_id, output: 'MARKER-7' }] }));
  expect(second).toMatchObject({ status: 'completed', output_text: 'The marker says MARKER-7.', flujo_fleet_agent: { conversationId, status: 'completed' } });
  expect(model.calls).toHaveLength(2);
  expect(toolResultOf(model.calls[1])).toMatchObject({ tool_call_id: 'provider_call_1', content: 'MARKER-7' });
  await waitUntil(() => FlowExecutor.conversationStates.get(conversationId)?.status === 'completed', { waitingFor: 'the run to finish' });
});

it('continues the run that waits for an app\'s result when the app does not send its tools again', async () => {
  const first = await (await post({ model: 'flow-marker-flow', input: 'What does the marker say?', tools: [callerTool] })).json();
  const call = first.output.find((item: { type: string }) => item.type === 'function_call');
  expect(call).toMatchObject({ name: TOOL });
  const second = await (await post({ model: 'flow-marker-flow', previous_response_id: first.id,
    input: [{ type: 'function_call_output', call_id: call.call_id, output: 'MARKER-8' }] })).json();
  expect(second).toMatchObject({ status: 'completed', output_text: 'The marker says MARKER-8.' });
  expect(model.calls).toHaveLength(2);
  expect(toolResultOf(model.calls[1])).toMatchObject({ tool_call_id: 'provider_call_1', content: 'MARKER-8' });
});
