/**
 * What this machine streams to a linked machine that uses one of its models as a Fleet model (#1954): the answer as
 * it arrives, each tool step as a `flujo_step` the other machine can show (never as a tool call for it to run), and
 * how the run ended, without the whole conversation.
 */
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: jest.fn(async () => undefined) }));

import { createStreamingResponse, processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { fleetAgentMark, fleetAgentStep } from '@/app/v1/agentRuns/fleetRun';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { FLEET_STEP_RESULT_CHARS } from '@/shared/fleetModels';
import { callerToolOffer, offerCallerTools } from '@/backend/execution/flow/callerToolOffers';

async function readAll(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out += decoder.decode(value, { stream: true });
  }
}

const chunks = (body: string) => body.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));

afterEach(() => FlowExecutor.conversationStates.clear());

const call = {
  id: 'a1', role: 'assistant', content: 'Let me look.', timestamp: 1,
  tool_calls: [{ id: 'c1', type: 'function', function: { name: 'call_mcp_tool', arguments: '{"path":"marker.txt"}' } }],
  mcpToolCalls: { c1: { serverName: 'flujo', toolName: 'call_mcp_tool' } },
};

it('never shows a call of the asking machine\'s own tool as a step of this machine, also when a model records it again', async () => {
  const id = 'fleet-stream-callers-tool';
  const withdraw = offerCallerTools(id, [{ type: 'function', function: { name: 'read_resource', parameters: {} } }], () => undefined);
  callerToolOffer(id)!.names.set('app_read_resource', 'read_resource');
  try {
    const response = createStreamingResponse('model-Claude Haiku', id, undefined, undefined, undefined, undefined, undefined, { kind: 'agent' });
    await Promise.resolve();
    executionEventBus.emit(id, { type: 'run:start', flowId: 'quickchat-x' });
    const both = { ...call, tool_calls: [
      { id: 'c0', type: 'function', function: { name: 'app_read_resource', arguments: '{}' } }, ...call.tool_calls,
    ] };
    executionEventBus.emit(id, { type: 'message', message: both } as never);
    executionEventBus.emit(id, { type: 'message', message: { id: 'again', role: 'assistant', content: '', timestamp: 2,
      tool_calls: [{ id: 'c0-again', type: 'function', function: { name: 'app_read_resource', arguments: '{}' } }] } } as never);
    executionEventBus.emit(id, { type: 'message', message: { id: 'a2', role: 'assistant', content: 'It says MARKER-3.', timestamp: 3 } });
    executionEventBus.emit(id, { type: 'run:done', status: 'completed' });

    const steps = chunks(await readAll(response)).flatMap(chunk => chunk.flujo_step ? [chunk.flujo_step] : []);
    expect(steps).toEqual([
      { type: 'tool_call', calls: [{ id: 'c1', stepId: expect.stringMatching(/^mcp_[0-9a-f]{32}$/), name: 'call_mcp_tool', arguments: '{"path":"marker.txt"}', server: 'flujo', tool: 'call_mcp_tool' }] },
    ]);
  } finally { withdraw(); }
});

it('streams the answer and the tool steps of this machine\'s agent, and ends without the conversation', async () => {
  const id = 'fleet-stream-1';
  const response = createStreamingResponse('model-Claude Haiku', id, undefined, undefined, undefined, undefined, undefined, { kind: 'agent' });
  await Promise.resolve();
  executionEventBus.emit(id, { type: 'run:start', flowId: 'quickchat-x' });
  executionEventBus.emit(id, { type: 'model:delta', messageId: 'a1', delta: 'Let me look.' });
  executionEventBus.emit(id, { type: 'model:delta', messageId: 'a1', toolCallDelta: { index: 0, id: 'c1', name: 'call_mcp_tool' } } as never);
  executionEventBus.emit(id, { type: 'message', message: call } as never);
  executionEventBus.emit(id, { type: 'message', message: { id: 't1', role: 'tool', tool_call_id: 'c1', content: 'MARKER-3', timestamp: 2 } } as never);
  executionEventBus.emit(id, { type: 'message', message: { id: 'a2', role: 'assistant', content: 'It says MARKER-3.', timestamp: 3 } });
  executionEventBus.emit(id, { type: 'run:done', status: 'completed' });

  const sent = chunks(await readAll(response));
  expect(sent[0]).toMatchObject({ flujo_fleet_agent: { conversationId: id }, conversation_id: id });
  expect(sent.flatMap(chunk => chunk.flujo_step ? [chunk.flujo_step] : [])).toEqual([
    { type: 'tool_call', calls: [{ id: 'c1', stepId: expect.stringMatching(/^mcp_[0-9a-f]{32}$/), name: 'call_mcp_tool', arguments: '{"path":"marker.txt"}', server: 'flujo', tool: 'call_mcp_tool' }] },
    { type: 'tool_result', toolCallId: 'c1', content: 'MARKER-3' },
  ]);
  expect(sent.filter(chunk => chunk.choices?.[0]?.delta?.tool_calls)).toEqual([]);
  expect(sent.map(chunk => chunk.choices?.[0]?.delta?.content ?? '').join('')).toBe('Let me look.It says MARKER-3.');
  expect(sent.some(chunk => 'conversation' in (chunk.choices?.[0]?.delta ?? {}))).toBe(false);
  expect(sent.find(chunk => chunk.flujo_status)).toMatchObject({ flujo_status: 'completed' });
});

it('ends a failed run with the failure in words the other machine shows', async () => {
  const id = 'fleet-stream-2';
  FlowExecutor.conversationStates.set(id, { conversationId: id, status: 'error', messages: [],
    lastError: { message: 'Claude is out of credits.', code: 'quota' } } as never);
  const response = createStreamingResponse('model-Claude Haiku', id, undefined, undefined, undefined, undefined, undefined, { kind: 'agent' });
  await Promise.resolve();
  executionEventBus.emit(id, { type: 'run:done', status: 'error' });
  const last = chunks(await readAll(response)).find(chunk => chunk.flujo_status);
  expect(last).toMatchObject({ flujo_status: 'error', error: { message: 'Claude is out of credits.', code: 'quota' } });
});

describe('marks and steps', () => {
  it('marks an agent run with its conversation and a plain answer with why it has no tools', () => {
    expect(fleetAgentMark({ kind: 'agent' }, 'b-1')).toEqual({ flujo_fleet_agent: { conversationId: 'b-1' } });
    expect(fleetAgentMark({ kind: 'plain', toolsOff: 'quick-chat-off' })).toEqual({ flujo_fleet_agent: { toolsOff: 'quick-chat-off' } });
    expect(fleetAgentMark({ kind: 'plain' })).toEqual({ flujo_fleet_agent: {} });
  });

  it('shortens a long tool result and says the rest stays here', () => {
    const step = fleetAgentStep({ id: 't', role: 'tool', tool_call_id: 'c', content: 'x'.repeat(FLEET_STEP_RESULT_CHARS + 5), timestamp: 1 });
    expect(step).toMatchObject({ type: 'tool_result', toolCallId: 'c' });
    expect((step as { content: string }).content).toMatch(/^x{20000}\n… 5 more characters stay in the conversation/);
    expect(step).toMatchObject({ dropped: 5 });
    expect(step).not.toHaveProperty('failed');
    expect(fleetAgentStep({ id: 't', role: 'tool', tool_call_id: 'c', content: 'No such file.', toolFailed: true, timestamp: 1 })).toMatchObject({ failed: true });
    expect(fleetAgentStep({ id: 't', role: 'tool', tool_call_id: 'c', content: 'short', timestamp: 1 })).not.toHaveProperty('dropped');
    expect(fleetAgentStep({ id: 'a', role: 'assistant', content: 'Only text', timestamp: 1 })).toBeNull();
  });
});

describe('when a run here ends without finishing', () => {
  it('says a run someone stopped here was stopped, not that it failed', async () => {
    const id = 'fleet-stream-3';
    FlowExecutor.conversationStates.set(id, { conversationId: id, status: 'error', isCancelled: true, messages: [] } as never);
    const response = createStreamingResponse('model-Claude Haiku', id, undefined, undefined, undefined, undefined, undefined, { kind: 'agent' });
    await Promise.resolve();
    executionEventBus.emit(id, { type: 'run:done', status: 'error' });
    const last = chunks(await readAll(response)).find(chunk => chunk.flujo_status);
    expect(last).toMatchObject({ flujo_status: 'stopped' });
    expect(last.error).toBeUndefined();
  });

  it('says the run waits for a tool approval even while an agent SDK waits for it inside its running turn', async () => {
    const id = 'fleet-stream-7';
    FlowExecutor.conversationStates.set(id, { conversationId: id, status: 'running', messages: [] } as never);
    const abandoned = jest.fn();
    const response = createStreamingResponse('model-Claude Haiku', id, undefined, undefined, undefined, undefined, undefined, { kind: 'agent' }, abandoned);
    await Promise.resolve();
    executionEventBus.emit(id, { type: 'run:awaiting_approval', pendingToolCalls: [] } as never);
    const last = chunks(await readAll(response)).find(chunk => chunk.flujo_status);
    expect(last).toMatchObject({ flujo_status: 'awaiting_tool_approval' });
    expect(abandoned).not.toHaveBeenCalled();
  });

  it('stops the run when the machine that asked stops listening before it ended, and not after it ended', async () => {
    const id = 'fleet-stream-4';
    const abandoned = jest.fn();
    const response = createStreamingResponse('model-Claude Haiku', id, undefined, undefined, undefined, undefined, undefined, { kind: 'agent' }, abandoned);
    await Promise.resolve();
    executionEventBus.emit(id, { type: 'run:start', flowId: 'quickchat-x' });
    await response.body!.cancel();
    expect(abandoned).toHaveBeenCalledTimes(1);

    const ended = 'fleet-stream-5';
    const notAbandoned = jest.fn();
    const finished = createStreamingResponse('model-Claude Haiku', ended, undefined, undefined, undefined, undefined, undefined, { kind: 'agent' }, notAbandoned);
    await Promise.resolve();
    executionEventBus.emit(ended, { type: 'run:done', status: 'completed' });
    await readAll(finished);
    expect(notAbandoned).not.toHaveBeenCalled();
  });

  it('gives a Fleet agent run a stop that fires when the machine that asked stops listening', async () => {
    let started: (input: { abortSignal?: AbortSignal }) => void = () => undefined;
    const runInput = new Promise<{ abortSignal?: AbortSignal }>(resolve => { started = resolve; });
    jest.mocked(runFlow).mockImplementation(async (input) => {
      started(input);
      await new Promise(resolve => input.abortSignal?.addEventListener('abort', resolve, { once: true }));
      return { status: 'error', conversationId: input.conversationId, messages: [] } as never;
    });
    const response = await processChatCompletion(
      { model: 'model-Claude Haiku', messages: [{ role: 'user', content: 'Hi' }], stream: true } as never,
      false, undefined, false, 'fleet-stream-6', false, true, undefined, undefined, undefined, { kind: 'agent' },
    );
    const { abortSignal } = await runInput;
    expect(abortSignal?.aborted).toBe(false);
    await response.body!.cancel();
    expect(abortSignal?.aborted).toBe(true);
  });
});
