/**
 * A linked machine uses a model of this machine as a Fleet model (#1954), over the Responses API: it runs here as
 * this machine's agent, with this machine's tools and the tools the asking chat offers, in a conversation kept here.
 * Only a call through a fleet link may ask for that. A response that waits for the asking machine (its tool results
 * or the person's approval) is continued with `previous_response_id`, or cancelled.
 */
import { NextRequest } from 'next/server';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: <T,>(handler: T) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/utils/logger', () => ({
  createLogger: jest.fn(() => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })),
}));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/app/v1/chat/completions/chatCompletionService', () => ({
  CONVERSATION_ID_HEADER: 'X-Flujo-Conversation-Id',
  processChatCompletion: jest.fn(),
}));
jest.mock('@/app/v1/agentRuns/waitingRuns', () => ({
  attachToRunStream: jest.fn(async () => null),
  decideRunApprovals: jest.fn(async () => true),
  stopWaitingRun: jest.fn(async () => true),
}));
jest.mock('@/backend/services/model/clientTools/clientToolTurns', () => ({ cancelClientToolTurn: jest.fn(async () => false) }));
jest.mock('@/app/v1/chat/completions/externalChatContinuity', () => {
  const actual = jest.requireActual('@/app/v1/chat/completions/externalChatContinuity');
  return {
    ...actual,
    beginExternalChatTurn: jest.fn(),
    restoreExternalChatTurn: jest.fn(actual.restoreExternalChatTurn),
  };
});
jest.mock('@/backend/services/fleet/internalAuth', () => ({ readFleetPrincipal: jest.fn(async () => null) }));
jest.mock('@/backend/services/fleet/offers', () => ({ findOfferedModel: jest.fn() }));
jest.mock('@/backend/services/flow/quickChat', () => ({ buildQuickChatFlow: jest.fn() }));
jest.mock('@/backend/services/workspace/modelAccess', () => ({
  isDirectModelCallsEnabled: jest.fn(async () => true),
  isQuickChatEnabled: jest.fn(async () => true),
}));

import { POST } from '@/app/v1/responses/route';
import { POST as CANCEL } from '@/app/v1/responses/[responseId]/cancel/route';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { beginExternalChatTurn, restoreExternalChatTurn } from '@/app/v1/chat/completions/externalChatContinuity';
import { attachToRunStream, decideRunApprovals, stopWaitingRun } from '@/app/v1/agentRuns/waitingRuns';
import { cancelClientToolTurn } from '@/backend/services/model/clientTools/clientToolTurns';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { findOfferedModel } from '@/backend/services/fleet/offers';
import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';
import { isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';
import { fleetRunUsage } from '@/app/v1/responses/fleetAgent';

const PEER = 'm_abcdefghijklmnopqrstuvwxyz';
const OTHER = 'm_zyxwvutsrqponmlkjihgfedcba';
const input = [
  { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'What is in marker.txt?' }] },
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'It says MARKER.' }] },
  { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'And again?' }] },
];
const history = [
  { role: 'user', content: 'What is in marker.txt?' },
  { role: 'assistant', content: 'It says MARKER.' },
  { role: 'user', content: 'And again?' },
];
const tools = [{ type: 'function', name: 'caller_tool', parameters: { type: 'object', properties: {} } }];
const QUICK_CHAT_FLOW = { id: 'quickchat-x', name: 'Quick Chat', nodes: [], edges: [] };

function chatStream(chunks: unknown[]): Response {
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const ending = (status: string) => ({ choices: [{ delta: { content: '' }, finish_reason: 'stop' }], flujo_status: status });

const send = (body: Record<string, unknown>) => POST(new NextRequest('http://127.0.0.1:4200/v1/responses', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stream: true, input, tools, ...body }),
}));
const asAgent = (model = 'model-Claude Haiku', extra: Record<string, unknown> = {}) => send({ model, metadata: { fleetAgent: 'true' }, ...extra });
const cancel = (id: string) => CANCEL(new Request(`http://127.0.0.1:4200/v1/responses/${id}/cancel`, { method: 'POST' }), { params: Promise.resolve({ responseId: id }) });
const turn = (extra: Record<string, unknown> = {}) => {
  const messages = Array.isArray(extra.messages) ? extra.messages : history;
  return {
    messages,
    state: {
      model: 'fleet-agent:model-Claude Haiku',
      history,
      messages,
      ...(typeof extra.conversationId === 'string' ? { conversationId: extra.conversationId } : {}),
    },
    remember: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
    ...extra,
  };
};

function eventsOf(text: string): Array<{ type: string; response?: Record<string, any>; item?: Record<string, any> }> {
  return text.split('\n\n').flatMap(block => {
    const data = block.split('\n').find(line => line.startsWith('data: '));
    return data ? [JSON.parse(data.slice(6))] : [];
  });
}

async function finalResponse(response: Response): Promise<Record<string, any>> {
  return eventsOf(await response.text()).at(-1)!.response!;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['read', 'models'] } as never);
  jest.mocked(findOfferedModel).mockResolvedValue({ id: 'haiku', name: 'claude-haiku-5-5', displayName: 'Claude Haiku' } as never);
  jest.mocked(buildQuickChatFlow).mockResolvedValue({ success: true, flow: QUICK_CHAT_FLOW } as never);
  jest.mocked(isQuickChatEnabled).mockResolvedValue(true);
  jest.mocked(processChatCompletion).mockImplementation(async () => chatStream([ending('completed')]));
});

describe('who may ask', () => {
  it('gives any other caller an ordinary answer with its own tools, so it never runs this machine\'s tools', async () => {
    jest.mocked(readFleetPrincipal).mockResolvedValue(null);
    jest.mocked(processChatCompletion).mockResolvedValueOnce(new Response('{}'));
    await asAgent();
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    expect(buildQuickChatFlow).not.toHaveBeenCalled();
    const call = jest.mocked(processChatCompletion).mock.calls[0];
    expect(call[10]).toBeUndefined();
    expect(call[0]).toMatchObject({ model: 'model-Claude Haiku', tools: [{ type: 'function', function: { name: 'caller_tool' } }] });
  });

  it('needs the link to allow models, as asking this machine\'s agents does', async () => {
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['read'] } as never);
    await asAgent();
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toBeUndefined();
  });

  it('lets a link that allows everything ask too, so it is never told to update its FLUJO', async () => {
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['impersonate'] } as never);
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn() as never);
    await asAgent();
    expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toEqual({ kind: 'agent', flowDefinition: QUICK_CHAT_FLOW });
  });
});

describe('a linked machine\'s Fleet model', () => {
  it('starts a conversation here as a Quick Chat of the model, with this machine\'s tools and the caller\'s', async () => {
    const fresh = turn();
    jest.mocked(beginExternalChatTurn).mockResolvedValue(fresh as never);
    const response = await asAgent();
    expect(beginExternalChatTurn).toHaveBeenCalledWith({ model: 'fleet-agent:model-Claude Haiku', user: `fleet:${PEER}`, messages: history });
    const [{ conversationId, modelId }] = jest.mocked(buildQuickChatFlow).mock.calls[0];
    expect(modelId).toBe('haiku');
    const [data, flujo, requireApproval, debug, runConversation, , userTurn, persona, , externalTurn, run, options] = jest.mocked(processChatCompletion).mock.calls[0];
    expect(data).toMatchObject({ model: 'model-Claude Haiku', messages: history, stream: true, tools: [{ type: 'function', function: { name: 'caller_tool' } }] });
    expect(data.appendMessages).toBeFalsy();
    expect([flujo, requireApproval, debug, runConversation, userTurn, persona]).toEqual([false, undefined, false, conversationId, true, undefined]);
    expect(externalTurn).toBe(fresh);
    expect(run).toEqual({ kind: 'agent', flowDefinition: QUICK_CHAT_FLOW });
    expect(options).toEqual({ callerTools: true, onAnswerEnd: expect.any(Function) });
    const final = await finalResponse(response);
    expect(final).toMatchObject({ status: 'completed', conversation: { id: conversationId }, flujo_fleet_agent: { conversationId, status: 'completed' } });
  });

  it('continues the conversation the chat came from with only the new message', async () => {
    const continued = turn({ conversationId: 'b-conversation', messages: [history[2]] });
    jest.mocked(beginExternalChatTurn).mockResolvedValue(continued as never);
    await asAgent();
    expect(buildQuickChatFlow).not.toHaveBeenCalled();
    const [data, , , , runConversation, , , , , , run] = jest.mocked(processChatCompletion).mock.calls[0];
    expect(data).toMatchObject({ messages: [history[2]], appendMessages: true });
    expect(runConversation).toBe('b-conversation');
    expect(run).toEqual({ kind: 'agent' });
  });

  it('runs an agent as it always runs, in a conversation kept here', async () => {
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn() as never);
    await asAgent('flow-Writer');
    expect(findOfferedModel).not.toHaveBeenCalled();
    expect(buildQuickChatFlow).not.toHaveBeenCalled();
    expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toEqual({ kind: 'agent' });
  });

  it('answers without this machine\'s tools, and says why, when Quick Chat is off here; the caller\'s tools still go along', async () => {
    jest.mocked(isQuickChatEnabled).mockResolvedValue(false);
    const response = await asAgent();
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    const call = jest.mocked(processChatCompletion).mock.calls[0];
    expect(call[0]).toMatchObject({ tools: [{ type: 'function', function: { name: 'caller_tool' } }] });
    expect(call[10]).toEqual({ kind: 'plain', toolsOff: 'quick-chat-off' });
    expect((await finalResponse(response)).flujo_fleet_agent).toMatchObject({ toolsOff: 'quick-chat-off' });
  });

  it('answers without this machine\'s tools when the FLUJO connection is off here, and gives the chat link back', async () => {
    const fresh = turn();
    jest.mocked(beginExternalChatTurn).mockResolvedValue(fresh as never);
    jest.mocked(buildQuickChatFlow).mockResolvedValue({ success: false, error: 'Quick Chat needs the FLUJO connection.', statusCode: 400, needsFlujoConnection: true });
    await asAgent();
    expect(fresh.release).toHaveBeenCalledTimes(1);
    expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toEqual({ kind: 'plain', toolsOff: 'no-tools-connection' });
  });

  it('runs with the asking chat\'s "Require tool approvals" setting', async () => {
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn() as never);
    await send({ model: 'model-Claude Haiku', metadata: { fleetAgent: 'true', requireApproval: 'true' } });
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn({ conversationId: 'b-conversation', messages: [history[2]] }) as never);
    await send({ model: 'model-Claude Haiku', metadata: { fleetAgent: 'true', requireApproval: 'false' } });
    expect(jest.mocked(processChatCompletion).mock.calls.map(call => call[2])).toEqual([true, false]);
  });

  it('tries again when this machine cannot read its tool servers just now, then answers with a retryable problem', async () => {
    jest.useFakeTimers();
    try {
      const fresh = turn();
      jest.mocked(beginExternalChatTurn).mockResolvedValue(fresh as never);
      jest.mocked(buildQuickChatFlow).mockResolvedValue({ success: false, error: 'Could not load connected apps. Try again.', statusCode: 503 });
      const answer = asAgent();
      await jest.runAllTimersAsync();
      const response = await answer;
      expect(buildQuickChatFlow).toHaveBeenCalledTimes(3);
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('10');
      expect((await response.json()).error).toMatchObject({ code: 'fleet_agent_unavailable', message: expect.stringContaining('try again') });
      expect(fresh.release).toHaveBeenCalledTimes(1);
      expect(processChatCompletion).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });

  it('refuses plainly when the model is gone by the time its chat starts', async () => {
    const fresh = turn();
    jest.mocked(beginExternalChatTurn).mockResolvedValue(fresh as never);
    jest.mocked(findOfferedModel).mockResolvedValueOnce({ id: 'haiku', name: 'claude-haiku-5-5', displayName: 'Claude Haiku' } as never).mockResolvedValue(null);
    const response = await asAgent();
    expect(response.status).toBe(404);
    expect((await response.json()).error).toMatchObject({ code: 'model_not_found' });
    expect(processChatCompletion).not.toHaveBeenCalled();
    expect(fresh.release).toHaveBeenCalledTimes(1);
  });

  it('gives the conversation back when the run is refused', async () => {
    const continued = turn({ conversationId: 'b-conversation' });
    jest.mocked(beginExternalChatTurn).mockResolvedValue(continued as never);
    jest.mocked(processChatCompletion).mockResolvedValueOnce(new Response('{}', { status: 503 }));
    const response = await asAgent();
    expect(response.status).toBe(503);
    expect(continued.release).toHaveBeenCalledTimes(1);
  });
});

describe('the run here as Responses items', () => {
  it('shows this machine\'s tool steps as mcp_call items and hands the caller\'s tool calls back as function_call items', async () => {
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn({ conversationId: 'b-1', messages: [history[2]] }) as never);
    jest.mocked(processChatCompletion).mockResolvedValueOnce(chatStream([
      { flujo_fleet_agent: { conversationId: 'b-1' }, choices: [{ delta: { role: 'assistant', content: '' } }] },
      { flujo_step: { type: 'tool_call', calls: [{ id: 'r1', name: 'files__read', arguments: '{}', server: 'files', tool: 'read' }] } },
      { flujo_step: { type: 'tool_result', toolCallId: 'r1', content: 'MARKER' } },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_flujo_1', function: { name: 'caller_tool', arguments: '{}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }], flujo_status: 'awaiting_caller_tools' },
    ]));
    const final = await finalResponse(await asAgent());
    expect(final).toMatchObject({
      status: 'completed',
      flujo_fleet_agent: { conversationId: 'b-1', status: 'awaiting_caller_tools' },
      output: [
        { type: 'mcp_call', server_label: 'files', name: 'read', output: 'MARKER', status: 'completed' },
        { type: 'function_call', call_id: 'call_flujo_1', name: 'caller_tool', status: 'completed' },
      ],
    });
  });

  it('measures what the run used while the response lasted', () => {
    FlowExecutor.conversationStates.set('b-usage', { messages: [
      { id: 'old', role: 'assistant', content: 'earlier', timestamp: 100, usage: { promptTokens: 999, completionTokens: 9, totalTokens: 1008 } },
      { id: 'a', role: 'assistant', content: 'step', timestamp: 2000, usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110, cacheReadTokens: 80 } },
      { id: 'b', role: 'assistant', content: 'answer', timestamp: 2001, usage: { promptTokens: 150, completionTokens: 20, totalTokens: 170 }, contextUsage: { promptTokens: 150, contextWindow: 200_000 } },
    ] } as never);
    try {
      expect(fleetRunUsage('b-usage', 1000)).toEqual({
        usage: { prompt_tokens: 250, completion_tokens: 30, total_tokens: 280, prompt_tokens_details: { cached_tokens: 80 } },
        contextUsage: { promptTokens: 150, contextWindow: 200_000 },
      });
      expect(fleetRunUsage('b-none', 0)).toEqual({});
    } finally { FlowExecutor.conversationStates.delete('b-usage'); }
  });
});

describe('a response that waits for the asking machine', () => {
  async function waitingForCaller(): Promise<{ id: string; remember: jest.Mock }> {
    const begun = turn({ conversationId: 'b-1', messages: [history[2]] });
    jest.mocked(beginExternalChatTurn).mockResolvedValue(begun as never);
    jest.mocked(restoreExternalChatTurn).mockReturnValueOnce(begun as never);
    jest.mocked(processChatCompletion).mockImplementationOnce(async (...args) => {
      args[11]?.onAnswerEnd?.(17);
      return chatStream([
        { flujo_fleet_agent: { conversationId: 'b-1' } },
        { choices: [{ delta: { content: 'Let me check there.' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_flujo_1', function: { name: 'caller_tool', arguments: '{"a":1}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }], flujo_status: 'awaiting_caller_tools' },
      ]);
    });
    const final = await finalResponse(await asAgent());
    jest.mocked(processChatCompletion).mockClear();
    jest.mocked(beginExternalChatTurn).mockClear();
    return { id: final.id as string, remember: begun.remember };
  }

  it('continues the run there with the caller\'s results from where its answer stopped, and remembers the whole answer of the turn when it ends', async () => {
    const { id, remember } = await waitingForCaller();
    jest.mocked(processChatCompletion).mockResolvedValueOnce(chatStream([{ choices: [{ delta: { content: ' Done.' } }] }, ending('completed')]));
    const response = await asAgent('model-Claude Haiku', {
      previous_response_id: id, input: [{ type: 'function_call_output', call_id: 'call_flujo_1', output: 'LOCAL' }],
    });
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    const [data, , , , runConversation, , , , , externalTurn, run, options] = jest.mocked(processChatCompletion).mock.calls[0];
    expect(runConversation).toBe('b-1');
    expect(run).toEqual({ kind: 'agent' });
    expect(options).toEqual({ callerTools: true, fromSeq: 17, onAnswerEnd: expect.any(Function) });
    expect(data.messages.slice(-3)).toEqual([
      { role: 'user', content: 'And again?' },
      { role: 'assistant', content: 'Let me check there.', tool_calls: [{ id: 'call_flujo_1', type: 'function', function: { name: 'caller_tool', arguments: '{"a":1}' } }] },
      { role: 'tool', tool_call_id: 'call_flujo_1', content: 'LOCAL' },
    ]);
    expect((await finalResponse(response)).previous_response_id).toBe(id);
    await externalTurn!.remember(' Done.', 'b-1', 'last');
    expect(remember).toHaveBeenCalledWith('Let me check there. Done.', 'b-1', 'last');
  });

  it('is kept for the machine that asked only, and only once', async () => {
    const { id } = await waitingForCaller();
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: OTHER, scopes: ['models'] } as never);
    const stranger = await asAgent('model-Claude Haiku', { previous_response_id: id, input: [{ type: 'function_call_output', call_id: 'call_flujo_1', output: 'x' }] });
    expect(stranger.status).toBe(400);
    expect((await stranger.json()).error).toMatchObject({ code: 'previous_response_not_found', message: expect.stringContaining('Send the whole conversation in input.') });
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['models'] } as never);
    await (await asAgent('model-Claude Haiku', { previous_response_id: id, input: [{ type: 'function_call_output', call_id: 'call_flujo_1', output: 'x' }] })).text();
    const again = await asAgent('model-Claude Haiku', { previous_response_id: id, input: [{ type: 'function_call_output', call_id: 'call_flujo_1', output: 'x' }] });
    expect((await again.json()).error.code).toBe('previous_response_not_found');
  });

  it('answers the approvals the run here waits for, for the machine that asked, and follows the run from where its answer stopped', async () => {
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn({ conversationId: 'b-2', messages: [history[2]] }) as never);
    jest.mocked(processChatCompletion).mockImplementationOnce(async (...args) => {
      args[11]?.onAnswerEnd?.(23);
      return chatStream([
        { flujo_fleet_agent: { conversationId: 'b-2' } },
        { flujo_step: { type: 'tool_call', calls: [{ id: 'r9', name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
        { flujo_approval: { calls: [{ id: 'r9', name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
        ending('awaiting_tool_approval'),
      ]);
    });
    const waiting = await finalResponse(await asAgent());
    expect(waiting.output).toEqual([
      expect.objectContaining({ type: 'mcp_call', name: 'write', approval_request_id: 'mcpr_r9', status: 'incomplete' }),
      expect.objectContaining({ type: 'mcp_approval_request', id: 'mcpr_r9', server_label: 'files', name: 'write' }),
    ]);
    jest.mocked(attachToRunStream).mockImplementationOnce(async attach => {
      await attach.decide?.();
      return chatStream([
        { flujo_fleet_agent: { conversationId: 'b-2' } },
        { flujo_step: { type: 'tool_result', toolCallId: 'r9', content: 'written' } },
        { choices: [{ delta: { content: 'Wrote it.' } }] },
        ending('completed'),
      ]);
    });
    const goingOn = await finalResponse(await asAgent('model-Claude Haiku', {
      previous_response_id: waiting.id, input: [{ type: 'mcp_approval_response', approval_request_id: 'mcpr_r9', approve: true }],
    }));
    expect(attachToRunStream).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'b-2', fleet: { kind: 'agent' }, fromSeq: 23 }));
    expect(decideRunApprovals).toHaveBeenCalledWith('b-2', [{ toolCallId: 'r9', approve: true }], { fleet: { kind: 'agent' } });
    expect(processChatCompletion).toHaveBeenCalledTimes(1);
    expect(goingOn).toMatchObject({ status: 'completed', output_text: 'Wrote it.' });
    expect(goingOn.output[0]).toMatchObject({ type: 'mcp_call', id: waiting.output[0].id, output: 'written', status: 'completed' });
  });

  it('keeps a response whose continuation could not start, so the machine that asked can send it again', async () => {
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn({ conversationId: 'b-3', messages: [history[2]] }) as never);
    jest.mocked(processChatCompletion).mockResolvedValueOnce(chatStream([
      { flujo_fleet_agent: { conversationId: 'b-3' } },
      { flujo_approval: { calls: [{ id: 'r7', name: 'files__write', arguments: '{}', server: 'files', tool: 'write' }] } },
      ending('awaiting_tool_approval'),
    ]));
    const waiting = await finalResponse(await asAgent());
    const approve = { previous_response_id: waiting.id, input: [{ type: 'mcp_approval_response', approval_request_id: 'mcpr_r7', approve: true }] };
    jest.mocked(attachToRunStream).mockResolvedValueOnce(new Response('{}', { status: 503 }));
    expect((await asAgent('model-Claude Haiku', approve)).status).toBe(503);
    expect(decideRunApprovals).not.toHaveBeenCalled();
    jest.mocked(attachToRunStream).mockImplementationOnce(async attach => {
      await attach.decide?.();
      return chatStream([ending('completed')]);
    });
    expect((await finalResponse(await asAgent('model-Claude Haiku', approve))).status).toBe('completed');
    expect(decideRunApprovals).toHaveBeenCalledWith('b-3', [{ toolCallId: 'r7', approve: true }], { fleet: { kind: 'agent' } });
  });

  it('stops the run here when the machine that asked cancels the response, and only that machine may', async () => {
    const { id } = await waitingForCaller();
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: OTHER, scopes: ['models'] } as never);
    expect((await cancel(id)).status).toBe(404);
    expect(stopWaitingRun).not.toHaveBeenCalled();
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['models'] } as never);
    const cancelled = await cancel(id);
    expect(await cancelled.json()).toMatchObject({ id, object: 'response', status: 'cancelled' });
    expect(cancelClientToolTurn).toHaveBeenCalledWith(['call_flujo_1']);
    expect(stopWaitingRun).toHaveBeenCalledWith('b-1');
    expect((await cancel(id)).status).toBe(404);
  });
});
