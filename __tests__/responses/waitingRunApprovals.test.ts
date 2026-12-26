/**
 * A run that an outside app or a linked machine started and that paused for a tool approval goes on, once decided,
 * for whoever started it (#1954): never with FLUJO's own rights, and with the linked machine's Stop still on it.
 */
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/app/v1/chat/completions/chatCompletionService', () => ({
  processChatCompletion: jest.fn(async () => new Response('{}')),
  createStreamingResponse: jest.fn(),
  reserveCompletionStreamWhenAvailable: jest.fn(),
  completionStreamCapacityResponse: jest.fn(),
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: jest.fn() }));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ appendRawForState: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/resumeAfterApproval', () => ({
  applyApprovalDecision: jest.fn(async (state: { status: string }) => {
    state.status = 'running';
    return { outcome: 'ready', appendedMessages: [] };
  }),
}));

import { decideRunApprovals } from '@/app/v1/agentRuns/waitingRuns';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { linkedMachineMark } from '@/backend/services/fleet/fleetCaller';
import { waitUntil } from '../helpers/waitFor';

function paused(modelCaller?: 'outside-app') {
  return {
    conversationId: 'c', flowId: 'f', status: 'awaiting_tool_approval', requireApproval: true, messages: [{ role: 'user', content: 'Write it.' }],
    pendingToolCalls: [{ id: 'r1', type: 'function', function: { name: 'files__write', arguments: '{}' } }],
    flowSnapshot: { id: 'f', name: 'Writer', nodes: [], edges: [] },
    ...(modelCaller ? { modelCaller } : {}),
  };
}

beforeEach(() => jest.clearAllMocks());

it('lets a run a linked machine started go on for that machine once its approval is decided', async () => {
  jest.mocked(loadConversationState).mockResolvedValue(paused('outside-app') as never);
  expect(await decideRunApprovals('c', [{ toolCallId: 'r1', approve: true }], { fleet: { kind: 'agent' } })).toBe(true);
  await waitUntil(() => jest.mocked(processChatCompletion).mock.calls.length === 1);
  const [data, flujo, requireApproval, , conversationId, , , , , , fleet] = jest.mocked(processChatCompletion).mock.calls[0];
  expect(data).toMatchObject({ model: 'flow-Writer' });
  expect([flujo, requireApproval, conversationId, fleet]).toEqual([false, 'ask', 'c', { kind: 'agent' }]);
});

it('keeps the linked machine\'s mark on its run when the person here decides', async () => {
  jest.mocked(loadConversationState).mockResolvedValue({ ...paused(), linkedMachine: 'm_abcdefghijklmnopqrstuvwxyz' } as never);
  let mark: string | undefined;
  jest.mocked(processChatCompletion).mockImplementationOnce(async () => { mark = linkedMachineMark(); return new Response('{}') as never; });
  await decideRunApprovals('c', [{ toolCallId: 'r1', approve: true }]);
  expect(mark).toBe('m_abcdefghijklmnopqrstuvwxyz');
});

it('lets a run of this FLUJO go on as before', async () => {
  jest.mocked(loadConversationState).mockResolvedValue(paused() as never);
  expect(await decideRunApprovals('c', [{ toolCallId: 'r1', approve: true }])).toBe(true);
  const [, flujo, , , , , , , , , fleet] = jest.mocked(processChatCompletion).mock.calls[0];
  expect([flujo, fleet]).toEqual([true, undefined]);
});
