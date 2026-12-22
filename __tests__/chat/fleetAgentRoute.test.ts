/**
 * A linked machine uses a model of this machine as a Fleet model (#1954): it runs here as this machine's agent, with
 * this machine's tools, in a conversation kept here. Only a call through a fleet link may ask for that.
 */
import { NextRequest } from 'next/server';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: <T,>(handler: T) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/utils/logger', () => ({
  createLogger: jest.fn(() => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })),
}));
jest.mock('@/app/v1/chat/completions/chatCompletionService', () => ({
  CONVERSATION_ID_HEADER: 'X-Flujo-Conversation-Id',
  processChatCompletion: jest.fn(async () => new Response('{}')),
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: jest.fn(async () => undefined) }));
jest.mock('@/app/v1/chat/completions/externalChatContinuity', () => ({
  ...jest.requireActual('@/app/v1/chat/completions/externalChatContinuity'),
  beginExternalChatTurn: jest.fn(),
}));
jest.mock('@/backend/services/fleet/internalAuth', () => ({ readFleetPrincipal: jest.fn(async () => null) }));
jest.mock('@/backend/services/fleet/offers', () => ({ findOfferedModel: jest.fn() }));
jest.mock('@/backend/services/flow/quickChat', () => ({ buildQuickChatFlow: jest.fn() }));
jest.mock('@/backend/services/workspace/modelAccess', () => ({
  isDirectModelCallsEnabled: jest.fn(async () => true),
  isQuickChatEnabled: jest.fn(async () => true),
}));

import { POST } from '@/app/v1/chat/completions/route';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { beginExternalChatTurn } from '@/app/v1/chat/completions/externalChatContinuity';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { findOfferedModel } from '@/backend/services/fleet/offers';
import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';
import { isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';

const PEER = 'm_abcdefghijklmnopqrstuvwxyz';
const history = [
  { role: 'user', content: 'What is in marker.txt?' },
  { role: 'assistant', content: 'It says MARKER.' },
  { role: 'user', content: 'And again?' },
];
const tools = [{ type: 'function', function: { name: 'caller_tool', parameters: {} } }];
const QUICK_CHAT_FLOW = { id: 'quickchat-x', name: 'Quick Chat', nodes: [], edges: [] };

const send = (body: Record<string, unknown>) => POST(new NextRequest('http://127.0.0.1:4200/v1/chat/completions', {
  method: 'POST', body: JSON.stringify({ stream: true, messages: history, tools, ...body }),
}));
const asAgent = (model = 'model-Claude Haiku') => send({ model, metadata: { fleetAgent: 'true' } });
const turn = (extra: Record<string, unknown> = {}) => ({
  messages: history,
  remember: jest.fn(async () => undefined),
  release: jest.fn(async () => undefined),
  ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['read', 'models'] });
  jest.mocked(findOfferedModel).mockResolvedValue({ id: 'haiku', name: 'claude-haiku-5-5', displayName: 'Claude Haiku' } as never);
  jest.mocked(buildQuickChatFlow).mockResolvedValue({ success: true, flow: QUICK_CHAT_FLOW } as never);
  jest.mocked(isQuickChatEnabled).mockResolvedValue(true);
});

describe('who may ask', () => {
  it('gives any other caller an ordinary direct model call, so direct model calls never run this machine\'s tools', async () => {
    jest.mocked(readFleetPrincipal).mockResolvedValue(null);
    await asAgent();
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    expect(buildQuickChatFlow).not.toHaveBeenCalled();
    const call = jest.mocked(processChatCompletion).mock.calls[0];
    expect(call[10]).toBeUndefined();
    expect(call[0]).toMatchObject({ model: 'model-Claude Haiku', tools });
  });

  it('needs the link to allow models, as asking this machine\'s agents does', async () => {
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['read'] });
    await asAgent();
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toBeUndefined();
  });

  it('lets a link that allows everything ask too, so it is never told to update its FLUJO', async () => {
    jest.mocked(readFleetPrincipal).mockResolvedValue({ peerId: PEER, scopes: ['impersonate'] });
    jest.mocked(beginExternalChatTurn).mockResolvedValue(turn() as never);
    await asAgent();
    expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toEqual({ kind: 'agent', flowDefinition: QUICK_CHAT_FLOW });
  });
});

describe('a linked machine\'s Fleet model', () => {
  it('starts a conversation here as a Quick Chat of the model, with this machine\'s tools and without the caller\'s', async () => {
    const fresh = turn();
    jest.mocked(beginExternalChatTurn).mockResolvedValue(fresh as never);
    await asAgent();
    expect(beginExternalChatTurn).toHaveBeenCalledWith({ model: 'fleet-agent:model-Claude Haiku', user: `fleet:${PEER}`, messages: history });
    const [{ conversationId, modelId }] = jest.mocked(buildQuickChatFlow).mock.calls[0];
    expect(modelId).toBe('haiku');
    const [data, flujo, requireApproval, debug, runConversation, , userTurn, persona, , externalTurn, run] = jest.mocked(processChatCompletion).mock.calls[0];
    expect(data).not.toHaveProperty('tools');
    expect(data).toMatchObject({ model: 'model-Claude Haiku', messages: history, stream: true });
    expect(data.appendMessages).toBeFalsy();
    expect([flujo, requireApproval, debug, runConversation, userTurn, persona]).toEqual([false, undefined, false, conversationId, true, undefined]);
    expect(externalTurn).toBe(fresh);
    expect(run).toEqual({ kind: 'agent', flowDefinition: QUICK_CHAT_FLOW });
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

  it('answers without tools, and says why, when Quick Chat is off here', async () => {
    jest.mocked(isQuickChatEnabled).mockResolvedValue(false);
    await asAgent();
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    const call = jest.mocked(processChatCompletion).mock.calls[0];
    expect(call[0]).not.toHaveProperty('tools');
    expect(call[10]).toEqual({ kind: 'plain', toolsOff: 'quick-chat-off' });
  });

  it('answers without tools, and says why, when the FLUJO connection is off here, and gives the chat link back', async () => {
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

  it('starts the Quick Chat once this machine can read its tool servers again', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(beginExternalChatTurn).mockResolvedValue(turn() as never);
      jest.mocked(buildQuickChatFlow)
        .mockResolvedValueOnce({ success: false, error: 'Could not load connected apps. Try again.', statusCode: 503 })
        .mockResolvedValueOnce({ success: true, flow: QUICK_CHAT_FLOW } as never);
      const answer = asAgent();
      await jest.runAllTimersAsync();
      await answer;
      expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toEqual({ kind: 'agent', flowDefinition: QUICK_CHAT_FLOW });
    } finally { jest.useRealTimers(); }
  });

  it('refuses plainly, without a note about its tools, when the model is gone by the time its chat starts', async () => {
    const fresh = turn();
    jest.mocked(beginExternalChatTurn).mockResolvedValue(fresh as never);
    jest.mocked(findOfferedModel).mockResolvedValueOnce({ id: 'haiku', name: 'claude-haiku-5-5', displayName: 'Claude Haiku' } as never).mockResolvedValue(null);
    const response = await asAgent();
    expect(response.status).toBe(404);
    expect((await response.json()).error).toMatchObject({ code: 'model_not_found' });
    expect(processChatCompletion).not.toHaveBeenCalled();
    expect(fresh.release).toHaveBeenCalledTimes(1);
  });

  it('lets the direct model call say what is wrong with a model it does not offer', async () => {
    jest.mocked(findOfferedModel).mockResolvedValue(null);
    await asAgent('model-Nobody');
    expect(beginExternalChatTurn).not.toHaveBeenCalled();
    expect(jest.mocked(processChatCompletion).mock.calls[0][10]).toEqual({ kind: 'plain' });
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
