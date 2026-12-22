/**
 * #1975: a flow used as a model by another app offers that app's tools on its
 * steps. The model's call of one goes back to the app and ends the answer with
 * only that call; the app's result continues the same run. FLUJO's own tool
 * steps never reach the app as tool calls. A run whose wait is released stops,
 * and the app's late result starts a new run from the history it sends.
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

import { NextRequest } from 'next/server';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { handleMessagesRequest } from '@/app/v1/messages/messagesService';
import { acquireChatIngress } from '@/utils/http/chatIngress';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { isWaitingForCaller } from '@/backend/execution/flow/callerToolWait';
import { getFlowRunAdmissionDiagnostics } from '@/backend/execution/flow/runAdmission';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

const TOOL = 'read_marker';
const appTool: OpenAI.ChatCompletionFunctionTool = { type: 'function', function: {
  name: TOOL, description: 'Read the marker file', parameters: { type: 'object', properties: { path: { type: 'string' } } },
} };
const question: OpenAI.ChatCompletionMessageParam = { role: 'user', content: 'What does the marker say?' };

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

mockModels.set('stand-in', { id: 'stand-in', name: 'stand-in-model', provider: 'openai', adapter: 'openai', ApiKey: '', contextWindow: 200_000 } as Model);
function markerFlow(name: string, processProperties: Record<string, unknown> = {}): void {
  mockFlows.set(name, {
    id: name, name,
    nodes: [
      node('start', 'start', { promptTemplate: 'You answer questions.' }),
      node('process', 'process', { boundModel: 'stand-in', promptTemplate: 'Answer.', ...processProperties }),
      node('end', 'finish'),
    ],
    edges: [
      { id: 'start-process', source: 'start', target: 'process', data: { edgeType: 'standard' } },
      { id: 'process-end', source: 'process', target: 'end', data: { edgeType: 'standard' } },
    ],
  } as unknown as Flow);
}
mockModels.set('self-loop', { id: 'self-loop', name: 'gpt-stand-in', provider: 'codex', adapter: 'codex-cli', ApiKey: '', contextWindow: 200_000 } as Model);
markerFlow('marker-flow');
markerFlow('self-loop-flow', { boundModel: 'self-loop' });
markerFlow('todo-flow', { enableTodoTool: true });

const answer = (message: OpenAI.ChatCompletionMessage, finish: OpenAI.ChatCompletion.Choice['finish_reason'], liveMessageId?: string): CompletionResult => ({
  liveMessageId,
  completion: { id: 'c', object: 'chat.completion', created: 1, model: 'stand-in-model',
    choices: [{ index: 0, finish_reason: finish, logprobs: null, message }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
});

/** A request/response model: it calls the app's tool, then answers with what the tool returned. */
function markerModel(rounds = 1, options: { ownToolFirst?: string; callAs?: string } = {}) {
  const calls: CompletionInput[] = [];
  const run = async (input: CompletionInput): Promise<CompletionResult> => {
    calls.push(input);
    const own = options.ownToolFirst;
    if (own && !input.messages.some(message => message.role === 'tool')) {
      return answer({ role: 'assistant', content: null, refusal: null,
        tool_calls: [{ id: 'own_call', type: 'function', function: { name: own, arguments: '{"items":[{"content":"Read the marker","status":"in_progress"}]}' } }] }, 'tool_calls');
    }
    const results = input.messages.filter(message => message.role === 'tool' && message.tool_call_id !== 'own_call');
    if (results.length >= rounds) {
      return answer({ role: 'assistant', content: `The marker says ${results.map(result => result.content).join(' and ')}.`, refusal: null }, 'stop');
    }
    const name = options.callAs ?? TOOL;
    const offered = input.tools?.find(tool => tool.type === 'function' && tool.function.name === name);
    if (!offered) return answer({ role: 'assistant', content: 'No tool was offered.', refusal: null }, 'stop');
    const messageId = `stream_${calls.length}`;
    input.onModelDelta?.({ messageId, contentDelta: 'Reading the marker. ' });
    const id = `provider_call_${results.length + 1}`;
    input.onModelDelta?.({ messageId, toolCallDelta: { index: 0, id, nameDelta: name, argumentsDelta: '{"path":"marker.txt"}' } });
    return answer({ role: 'assistant', content: 'Reading the marker. ', refusal: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: '{"path":"marker.txt"}' } }] }, 'tool_calls', messageId);
  };
  return { calls, adapter: { createCompletion: run, createStreamCompletion: run } };
}

/** FLUJO sends a step's instructions last; the conversation's last turn comes before them. */
const lastTurn = (input: CompletionInput) => input.messages.filter(message => message.role !== 'system').at(-1);

function ask(messages: OpenAI.ChatCompletionMessageParam[], stream: boolean,
  options: { flow?: string; tools?: OpenAI.ChatCompletionTool[]; requireApproval?: boolean } = {}): Promise<Response> {
  return processChatCompletion({ model: `flow-${options.flow ?? 'marker-flow'}`, messages, tools: options.tools ?? [appTool], stream } as never,
    false, options.requireApproval, false, undefined, false, true, undefined, undefined, undefined, undefined, { callerTools: true });
}

function chunks(text: string): any[] {
  return text.split('\n\n').filter(block => block.startsWith('data: {')).map(block => JSON.parse(block.slice(6)));
}

beforeAll(() => saveItem(StorageKey.MODELS, [...mockModels.values()]));

let model: ReturnType<typeof markerModel>;
const previousWait = process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS;
beforeEach(() => {
  model = markerModel();
  mockAdapter.current = model.adapter;
});
afterEach(async () => {
  // Every run of a case ends, saved, before the next case starts.
  await waitUntil(() => getFlowRunAdmissionDiagnostics().activeRuns === 0, { waitingFor: 'every run to end' });
  if (previousWait === undefined) delete process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS;
  else process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = previousWait;
});


it('streams only the app\'s call, then streams the rest of the same run after its result', async () => {
  const first = chunks(await (await ask([question], true)).text());
  const toolChunks = first.filter(chunk => chunk.choices?.[0]?.delta?.tool_calls);
  expect(toolChunks).toHaveLength(1);
  const call = toolChunks[0].choices[0].delta.tool_calls[0];
  expect(call).toMatchObject({ index: 0, type: 'function', function: { name: TOOL, arguments: '{"path":"marker.txt"}' } });
  expect(call.id).toMatch(/^call_flujo_[0-9a-f]{32}$/);
  expect(first.at(-1).choices[0].finish_reason).toBe('tool_calls');
  const conversationId = first[0].conversation_id;
  expect(isWaitingForCaller(conversationId)).toBe(true);

  const second = chunks(await (await ask([question,
    { role: 'assistant', content: 'Reading the marker. ', tool_calls: [{ id: call.id, type: 'function', function: call.function }] },
    { role: 'tool', tool_call_id: call.id, content: 'RECEIPT-9' },
  ], true)).text());
  const text = second.map(chunk => chunk.choices?.[0]?.delta?.content ?? '').join('');
  expect(text).toContain('The marker says RECEIPT-9.');
  expect(second.some(chunk => chunk.choices?.[0]?.delta?.tool_calls)).toBe(false);
  expect(second.at(-1).choices[0].finish_reason).toBe('stop');

  expect(model.calls).toHaveLength(2);
  expect(lastTurn(model.calls[1])).toMatchObject({ role: 'tool', tool_call_id: 'provider_call_1', content: 'RECEIPT-9' });
  await waitUntil(() => FlowExecutor.conversationStates.get(conversationId)?.status === 'completed', { waitingFor: 'the run to finish' });
});

it('answers without a stream with the app\'s call, and with the run\'s answer after its result', async () => {
  const first = await (await ask([question], false)).json();
  expect(first.choices[0]).toMatchObject({ finish_reason: 'tool_calls', message: { content: 'Reading the marker. ',
    tool_calls: [{ type: 'function', function: { name: TOOL, arguments: '{"path":"marker.txt"}' } }] } });
  const call = first.choices[0].message.tool_calls[0];
  const second = await (await ask([question, first.choices[0].message, { role: 'tool', tool_call_id: call.id, content: 'RECEIPT-10' }], false)).json();
  expect(second.choices[0]).toMatchObject({ finish_reason: 'stop', message: { content: 'The marker says RECEIPT-10.' } });
  expect(model.calls).toHaveLength(2);
});

it('stops a run nobody answered in time, and answers the late result from the history it was sent', async () => {
  process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = '50';
  const first = await (await ask([question], false)).json();
  const conversationId = first.conversation_id;
  await waitUntil(() => !isWaitingForCaller(conversationId) && FlowExecutor.conversationStates.get(conversationId)?.status !== 'running',
    { waitingFor: 'the run to stop' });
  const call = first.choices[0].message.tool_calls[0];
  const late = await (await ask([question, first.choices[0].message, { role: 'tool', tool_call_id: call.id, content: 'RECEIPT-LATE' }], false)).json();
  expect(late.choices[0].message.content).toBe('The marker says RECEIPT-LATE.');
  expect(late.conversation_id).not.toBe(conversationId);
  expect(model.calls).toHaveLength(2);
  expect(lastTurn(model.calls[1])).toMatchObject({ role: 'tool', tool_call_id: call.id, content: 'RECEIPT-LATE' });
});

it('hands out the next call of the same run, and answers after both results', async () => {
  model = markerModel(2);
  mockAdapter.current = model.adapter;
  const first = await (await ask([question], false)).json();
  const firstCall = first.choices[0].message.tool_calls[0];
  const history: OpenAI.ChatCompletionMessageParam[] = [question, first.choices[0].message, { role: 'tool', tool_call_id: firstCall.id, content: 'ONE' }];
  const second = await (await ask(history, false)).json();
  expect(second.choices[0].finish_reason).toBe('tool_calls');
  expect(second.conversation_id).toBe(first.conversation_id);
  const secondCall = second.choices[0].message.tool_calls[0];
  expect(secondCall.id).not.toBe(firstCall.id);
  const third = await (await ask([...history, second.choices[0].message, { role: 'tool', tool_call_id: secondCall.id, content: 'TWO' }], false)).json();
  expect(third.choices[0]).toMatchObject({ finish_reason: 'stop', message: { content: 'The marker says ONE and TWO.' } });
  expect(model.calls).toHaveLength(3);
});

it('runs FLUJO\'s own tool steps itself and never shows them to the app as calls', async () => {
  model = markerModel(1, { ownToolFirst: 'todo' });
  mockAdapter.current = model.adapter;
  const first = chunks(await (await ask([question], true, { flow: 'todo-flow' })).text());
  const handedOut = first.flatMap(chunk => chunk.choices?.[0]?.delta?.tool_calls ?? []);
  expect(handedOut.map((call: { function: { name: string } }) => call.function.name)).toEqual([TOOL]);
  expect(first.at(-1).choices[0].finish_reason).toBe('tool_calls');
  expect(FlowExecutor.conversationStates.get(first[0].conversation_id)?.todos?.[0]).toEqual(expect.objectContaining({ content: 'Read the marker' }));
  const call = handedOut[0];
  const second = await (await ask([question, { role: 'assistant', content: 'Reading the marker. ', tool_calls: [call] },
    { role: 'tool', tool_call_id: call.id, content: 'RECEIPT-11' }], false, { flow: 'todo-flow' })).json();
  expect(second.choices[0].message.content).toBe('The marker says RECEIPT-11.');
});

it('does not ask a person to approve a tool the app runs, even when approval is on', async () => {
  const first = await (await ask([question], false, { requireApproval: true })).json();
  expect(first.choices[0].finish_reason).toBe('tool_calls');
  expect(first.status).toBe('awaiting_caller_tools');
  expect(FlowExecutor.conversationStates.get(first.conversation_id)?.pendingToolCalls ?? []).toEqual([]);
  const call = first.choices[0].message.tool_calls[0];
  const second = await (await ask([question, first.choices[0].message, { role: 'tool', tool_call_id: call.id, content: 'RECEIPT-12' }], false,
    { requireApproval: true })).json();
  expect(second.choices[0].message.content).toBe('The marker says RECEIPT-12.');
});

it('offers an app tool named like one of FLUJO\'s under another name, and hands it back under the app\'s name', async () => {
  const clash: OpenAI.ChatCompletionFunctionTool = { type: 'function', function: { name: 'read_resource', description: 'The app\'s own reader' } };
  model = markerModel(1, { callAs: 'app_read_resource' });
  mockAdapter.current = model.adapter;
  const first = await (await ask([question], false, { tools: [clash] })).json();
  const offered = model.calls[0].tools?.flatMap(tool => (tool.type === 'function' ? [tool.function.name] : [])) ?? [];
  expect(offered).toEqual(expect.arrayContaining(['read_resource', 'app_read_resource']));
  expect(first.choices[0].message.tool_calls[0].function.name).toBe('read_resource');
  const call = first.choices[0].message.tool_calls[0];
  const second = await (await ask([question, first.choices[0].message, { role: 'tool', tool_call_id: call.id, content: 'RECEIPT-13' }], false,
    { tools: [clash] })).json();
  expect(second.choices[0].message.content).toBe('The marker says RECEIPT-13.');
});

async function postMessages(body: Record<string, unknown>): Promise<Response> {
  const request = new NextRequest('http://localhost/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'placeholder' },
    body: JSON.stringify({ model: 'flow-marker-flow', max_tokens: 1024, ...body,
      tools: [{ name: TOOL, description: 'Read the marker file', input_schema: appTool.function.parameters }] }),
  });
  const ingress = acquireChatIngress(request);
  try { return await handleMessagesRequest(request, ingress); } finally { ingress.release(); }
}

it('hands a flow\'s call to a Messages app as a tool_use block and continues the run with its tool_result', async () => {
  const first = await (await postMessages({ messages: [question] })).json();
  expect(first).toMatchObject({ stop_reason: 'tool_use', content: [
    { type: 'text', text: 'Reading the marker. ' },
    { type: 'tool_use', name: TOOL, input: { path: 'marker.txt' } },
  ] });
  const call = first.content[1];
  expect(call.id).toMatch(/^call_flujo_[0-9a-f]{32}$/);
  const second = await (await postMessages({ messages: [question,
    { role: 'assistant', content: first.content },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'RECEIPT-14' }] },
  ] })).json();
  expect(second).toMatchObject({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'The marker says RECEIPT-14.' }] });
  expect(model.calls).toHaveLength(2);
});

it('streams a flow\'s call to a Messages app as a tool_use block', async () => {
  process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = '50';
  const text = await (await postMessages({ messages: [question], stream: true })).text();
  const events = text.split('\n\n').flatMap(block => {
    const data = block.split('\n').find(line => line.startsWith('data: '));
    return data ? [JSON.parse(data.slice(6))] : [];
  });
  const toolUse = events.find(event => event.type === 'content_block_start' && event.content_block?.type === 'tool_use');
  expect(toolUse.content_block).toMatchObject({ name: TOOL });
  expect(toolUse.content_block.id).toMatch(/^call_flujo_[0-9a-f]{32}$/);
  expect(events.find(event => event.type === 'message_delta')?.delta?.stop_reason).toBe('tool_use');
  const input = events.filter(event => event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta')
    .map(event => event.delta.partial_json).join('');
  expect(JSON.parse(input)).toEqual({ path: 'marker.txt' });
});

it('stops a run that waits for its app when another run needs its run slot', async () => {
  const previous = process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
  try {
    const waiting = await (await ask([question], false)).json();
    expect(isWaitingForCaller(waiting.conversation_id)).toBe(true);
    const other = await (await processChatCompletion({ model: 'flow-marker-flow', messages: [{ role: 'user', content: 'Say hello.' }], stream: false } as never,
      false, undefined, false, undefined, false, true, undefined, undefined, undefined, undefined, {})).json();
    expect(other.choices[0]).toMatchObject({ finish_reason: 'stop', message: { content: 'No tool was offered.' } });
    expect(isWaitingForCaller(waiting.conversation_id)).toBe(false);
  } finally {
    if (previous === undefined) delete process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
    else process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = previous;
  }
});

/** A model that runs its own tool loop, as Codex does: it runs the app's tool through the step's executor and records its messages when its step ends. */
function selfLoopModel() {
  const calls: CompletionInput[] = [];
  const run = async (input: CompletionInput): Promise<CompletionResult> => {
    calls.push(input);
    input.onModelDelta?.({ messageId: 'stream_self_intro', contentDelta: 'Reading the marker. ' });
    const read = input.localToolExecutors?.[TOOL];
    if (!read) throw new Error(`The tool "${TOOL}" was offered without a way to run it.`);
    const result = String(await read({ path: 'marker.txt' }));
    const final = `The marker says ${result}.`;
    input.onModelDelta?.({ messageId: 'stream_self_answer', contentDelta: final });
    const now = Date.now();
    return {
      ...answer({ role: 'assistant', content: final, refusal: null }, 'stop', 'stream_self_answer'),
      transcript: [
        { id: 'stream_self_intro', role: 'assistant', content: 'Reading the marker. ', timestamp: now },
        { id: 'self_call', role: 'assistant', content: '', tool_calls: [{ id: 'native_1', type: 'function', function: { name: TOOL, arguments: '{"path":"marker.txt"}' } }], timestamp: now },
        { id: 'self_result', role: 'tool', tool_call_id: 'native_1', content: result, timestamp: now },
        { id: 'stream_self_answer', role: 'assistant', content: final, timestamp: now },
      ],
    };
  };
  return { calls, adapter: { createCompletion: run, createStreamCompletion: run } };
}

it('streams the rest of a self-orchestrated step after the app\'s result without repeating what it already streamed', async () => {
  const self = selfLoopModel();
  mockAdapter.current = self.adapter;
  const first = chunks(await (await ask([question], true, { flow: 'self-loop-flow' })).text());
  const firstText = first.map(chunk => chunk.choices?.[0]?.delta?.content ?? '').join('');
  expect(firstText).toBe('Reading the marker. ');
  const call = first.flatMap(chunk => chunk.choices?.[0]?.delta?.tool_calls ?? [])[0];
  expect(call.function.name).toBe(TOOL);
  const second = chunks(await (await ask([question, { role: 'assistant', content: firstText, tool_calls: [call] },
    { role: 'tool', tool_call_id: call.id, content: 'RECEIPT-15' }], true, { flow: 'self-loop-flow' })).text());
  expect(second.map(chunk => chunk.choices?.[0]?.delta?.content ?? '').join('')).toBe('The marker says RECEIPT-15.');
  expect(second.at(-1).choices[0].finish_reason).toBe('stop');
  expect(self.calls).toHaveLength(1);
});
