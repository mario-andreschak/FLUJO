import type { SharedState } from '@/backend/execution/flow/types';
import type { HeldToolCall } from '@/shared/types/approval';
import type { MCPServerConfig } from '@/shared/types/mcp';

const mockPersistConversationState = jest.fn();
jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: (...args: unknown[]) => mockPersistConversationState(...args),
}));

import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { savePendingInput } from '@/backend/execution/flow/pendingInputs';
import { askQuestions } from '@/backend/execution/flow/handlers/runQuestionTool';
import { waitForLiveToolDecision } from '@/backend/execution/flow/toolApprovalGate';
import {
  clearPendingQuestions,
  listPendingQuestions,
} from '@/backend/services/questionRegistry';
import {
  clearPendingApprovals,
  listPendingToolCalls,
} from '@/backend/execution/flow/toolApprovalRegistry';
import { createElicitationHandler } from '@/backend/services/mcp/elicitation';
import {
  clearAllElicitations,
  listPendingElicitations,
} from '@/backend/services/mcp/elicitationRegistry';
import {
  withToolCallInFlight,
  withToolCallOfRun,
} from '@/backend/services/mcp/toolCallsInFlight';

const failure = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
const installed = new Set<string>();

function stateOf(conversationId: string): SharedState {
  return {
    conversationId,
    flowId: 'flow',
    status: 'running',
    trackingInfo: { executionId: `exec-${conversationId}`, startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    title: conversationId,
    createdAt: 1,
    updatedAt: 2,
    unattended: false,
  } as SharedState;
}

function install(state: SharedState, key = state.conversationId!): SharedState {
  installed.add(key);
  getConversationStates().set(key, state);
  return state;
}

beforeEach(() => {
  mockPersistConversationState.mockImplementation(async (_key: unknown, state: SharedState) => {
    state.appNamesAt ??= 4;
    throw failure;
  });
});

afterEach(() => {
  for (const key of installed) {
    clearPendingQuestions(key);
    clearPendingApprovals(key);
    getConversationStates().delete(key);
  }
  installed.clear();
  clearAllElicitations();
  mockPersistConversationState.mockReset();
});

it('rolls every connected chat back when a new prompt cannot be saved', async () => {
  const parent = install({
    ...stateOf('parent'),
    messages: [{
      id: 'asked',
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'parent-call',
        type: 'function',
        function: { name: 'helper', arguments: '{}' },
      }],
      timestamp: 1,
    }],
  } as SharedState, 'parent-run');
  const child = install({
    ...stateOf('child'),
    ephemeral: true,
    parentRunId: 'parent-run',
    subflowLane: { laneIndex: 0, toolCallId: 'parent-call' },
    recovery: { updatedAt: 3 },
  } as unknown as SharedState);

  await expect(savePendingInput(child, {
    kind: 'question',
    id: 'question',
    toolCallId: 'question',
    text: 'Choose',
    questions: [{ prompt: 'Choose', options: ['A'], multiple: false }],
  })).rejects.toBe(failure);

  expect(child).toMatchObject({ ephemeral: true, updatedAt: 2, recovery: { updatedAt: 3 } });
  expect(child.pendingInputs).toBeUndefined();
  expect(child.appNamesAt).toBeUndefined();
  expect(parent).toMatchObject({ updatedAt: 2 });
  expect(parent.pendingInputs).toBeUndefined();
  expect(parent.helperCalls).toBeUndefined();
  expect(parent.appNamesAt).toBeUndefined();
});

it('withdraws a live question when its first save fails', async () => {
  const conversationId = 'question-save-fails';
  const state = install(stateOf(conversationId));

  await expect(askQuestions(
    [{ prompt: 'Choose', options: ['A'], multiple: false }],
    { conversationId, questionId: 'question' },
  )).rejects.toBe(failure);

  expect(listPendingQuestions(conversationId)).toEqual([]);
  expect(state.pendingInputs).toBeUndefined();
});

it('withdraws a live approval when its first save fails', async () => {
  const conversationId = 'approval-save-fails';
  const state = install(stateOf(conversationId));
  const toolCall: HeldToolCall = {
    id: 'approval',
    type: 'function',
    function: { name: 'send', arguments: '{}' },
  };

  await expect(waitForLiveToolDecision(conversationId, toolCall, {
    askedBy: { conversationId },
  })).rejects.toBe(failure);

  expect(listPendingToolCalls(conversationId)).toEqual([]);
  expect(state.pendingInputs).toBeUndefined();
});

it('withdraws a live form when its first save fails', async () => {
  const conversationId = 'form-save-fails';
  const state = install(stateOf(conversationId));
  const config = {
    name: 'form-server',
    transport: 'streamable',
  } as MCPServerConfig;
  const ask = createElicitationHandler(config);

  const requested = withToolCallOfRun({
    conversationId,
    toolCallId: 'form-call',
  }, () => withToolCallInFlight(config.name, {
    toolName: 'ask',
  }, async () => ({
    success: true,
    data: await ask({
      params: {
        mode: 'form',
        message: 'Choose',
        requestedSchema: { type: 'object', properties: {} },
      },
    }),
  })));

  await expect(requested).rejects.toBe(failure);
  expect(listPendingElicitations(conversationId)).toEqual([]);
  expect(state.pendingInputs).toBeUndefined();
});
