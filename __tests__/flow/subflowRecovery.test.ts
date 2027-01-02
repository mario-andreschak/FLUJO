const runFlowMock = jest.fn(async (..._args: any[]): Promise<any> => undefined);
const persistConversationStateMock = jest.fn(async (..._args: unknown[]) => undefined);
const listCollectionItemsMock = jest.fn(async (..._args: unknown[]) => []);
const loadCollectionItemMock = jest.fn(async (..._args: unknown[]) => undefined);
const listConversationSummariesMock = jest.fn(async (..._args: unknown[]): Promise<any[]> => []);
const lookAtEveryChatMock = jest.fn((...args: unknown[]) => listConversationSummariesMock(...args));

jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({
  knownConversationSummaries: (...args: unknown[]) => listConversationSummariesMock(...args),
  listConversationSummaries: (...args: unknown[]) => lookAtEveryChatMock(...args),
}));

jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: (...args: unknown[]) => persistConversationStateMock(...args),
}));
jest.mock('@/utils/storage/backend', () => ({
  assertSafeCollectionId: jest.fn(),
  listCollectionItems: (...args: unknown[]) => listCollectionItemsMock(...args),
  loadCollectionItem: (...args: unknown[]) => loadCollectionItemMock(...args),
  loadItem: (key: string) => loadCollectionItemMock('conversations', key.replace('conversations/', ''), undefined),
  withConversationSnapshot: async (id: string, consume: (state: unknown) => Promise<unknown>) => consume(await loadCollectionItemMock('conversations', id, undefined)),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import {
  getSubflowRecoveryOptions,
  reportSubflowRunOutcome,
  acknowledgeSubflowContinuation,
  syncLaneFromPersistedChild,
  retrySubflowRecoveryScope,
} from '@/backend/execution/flow/subflowRecovery';
import type { SharedState, SubflowInvocation } from '@/backend/execution/flow/types';
import type { SubflowRunner } from '@/backend/execution/flow/subflowRecovery';

const runFlow: SubflowRunner = (input) => runFlowMock(input);

function parentState(invocation: SubflowInvocation): SharedState {
  return {
    logicalRunId: 'parent-run',
    conversationId: 'parent',
    flowId: 'parent-flow',
    currentNodeId: 'sub-node',
    status: 'error',
    source: 'chat',
    title: 'Parent',
    createdAt: 1,
    updatedAt: 1,
    messages: [],
    trackingInfo: { executionId: 'parent-exec', startTime: 1, nodeExecutionTracker: [] },
    subflowInvocations: { [invocation.id]: invocation },
    activeSubflowInvocationByNode: { 'sub-node': invocation.id },
  } as SharedState;
}

describe('subflow recovery coordinator', () => {
  beforeEach(() => {
    FlowExecutor.conversationStates.clear();
    runFlowMock.mockReset();
    persistConversationStateMock.mockClear();
    listCollectionItemsMock.mockClear();
    loadCollectionItemMock.mockClear();
    listConversationSummariesMock.mockReset().mockResolvedValue([]);
  });

  it('recovers the same admitted multimodal fallback from a completed child without changing its history', async () => {
    const messages = [
      { id: 'result', role: 'assistant', content: [{ type: 'text', text: 'exact ' }, { type: 'text', text: 'result' }], timestamp: 1 },
      { id: 'finish', role: 'assistant', content: '', tool_calls: [{ id: 'finish-call', type: 'function', function: { name: 'finish', arguments: '{}' } }], timestamp: 2 },
    ];
    FlowExecutor.conversationStates.set('multimodal-child', { conversationId: 'multimodal-child', status: 'completed', lastResponse: '', messages } as SharedState);
    const lane = { id: 'lane', index: 0, count: 1, subflowId: 'child', conversationId: 'multimodal-child', status: 'running' as const, attempt: 1, updatedAt: 1 };
    const before = JSON.stringify(messages);
    await expect(syncLaneFromPersistedChild(lane)).resolves.toBe(true);
    expect(lane).toMatchObject({ outputText: 'exact result', status: 'completed', attempt: 1 });
    expect(JSON.stringify(messages)).toBe(before); expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('does not hydrate unrelated histories when an ordinary failed chat opens recovery', async () => {
    FlowExecutor.conversationStates.set('ordinary', {
      conversationId: 'ordinary', status: 'error', messages: [],
    } as unknown as SharedState);
    listConversationSummariesMock.mockResolvedValue([
      { id: 'unrelated-root', status: 'error' },
      { id: 'unrelated-child', parentConversationId: 'unrelated-root', rootConversationId: 'unrelated-root', status: 'error' },
    ]);
    await expect(getSubflowRecoveryOptions('ordinary')).resolves.toMatchObject({
      hasRecoverableFamily: false, canRetryBranch: true, deepestFailedCount: 1,
    });
    expect(listCollectionItemsMock).not.toHaveBeenCalled();
    expect(loadCollectionItemMock).not.toHaveBeenCalled();
    expect(lookAtEveryChatMock).not.toHaveBeenCalled();
  });

  it('stops an obsolete recovery read before hydrating conversation state', async () => {
    const controller = new AbortController();
    controller.abort(new Error('View changed'));
    await expect(getSubflowRecoveryOptions('ordinary', controller.signal)).rejects.toThrow('View changed');
    expect(loadCollectionItemMock).not.toHaveBeenCalled();
    expect(listConversationSummariesMock).not.toHaveBeenCalled();
  });

  it('keeps the public request ceiling when it retries a failed child', async () => {
    const failed = {
      conversationId: 'retry-child', flowId: 'child-flow', status: 'error', source: 'subflow',
      title: 'Retry child', createdAt: 1, updatedAt: 1, messages: [],
      requestModelOverrides: { maxTokens: 50 },
      recovery: { classification: 'permanent_failure' },
      trackingInfo: { executionId: 'retry-exec', startTime: 1, nodeExecutionTracker: [] },
    } as unknown as SharedState;
    FlowExecutor.conversationStates.set('retry-child', failed);
    runFlowMock.mockResolvedValue({
      status: 'completed', conversationId: 'retry-child', outputText: 'done',
      sharedState: { ...failed, status: 'completed' },
    });

    await retrySubflowRecoveryScope('retry-child', 'branch', runFlow);

    expect(runFlowMock).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'retry-child', userTurn: false,
      requestModelOverrides: { maxTokens: 50 },
    }));
  });

  it('records a recovered child result and resumes its parked parent exactly once', async () => {
    const invocation: SubflowInvocation = {
      version: 1,
      id: 'inv-1',
      parentConversationId: 'parent',
      parentNodeId: 'sub-node',
      status: 'blocked',
      depth: 1,
      showSteps: true,
      concurrencyLimit: 2,
      joinSeparator: '\n\n',
      errorStrategy: 'fail-fast',
      lanes: [{
        id: 'lane-1',
        index: 0,
        count: 1,
        subflowId: 'child-flow',
        conversationId: 'child',
        status: 'cancelled',
        attempt: 1,
        error: 'cancelled',
        updatedAt: 1,
      }],
      createdAt: 1,
      updatedAt: 1,
    };
    const parent = parentState(invocation);
    parent.requestModelOverrides = { maxTokens: 50 };
    FlowExecutor.conversationStates.set('parent', parent);
    const child = {
      conversationId: 'child',
      parentRunId: 'parent',
      parentConversationId: 'parent',
      subflowLane: {
        laneIndex: 0,
        invocationId: 'inv-1',
        laneId: 'lane-1',
        parentNodeId: 'sub-node',
        conversationId: 'child',
      },
      recovery: { classification: 'completed' },
      messages: [],
    } as unknown as SharedState;

    runFlowMock.mockResolvedValue({
      status: 'completed',
      conversationId: 'parent',
      outputText: 'parent done',
      sharedState: parent,
    });

    await reportSubflowRunOutcome({
      status: 'completed',
      conversationId: 'child',
      outputText: 'recovered output',
      sharedState: child,
    }, runFlow);

    expect(invocation.lanes[0]).toMatchObject({
      status: 'completed',
      outputText: 'recovered output',
      error: undefined,
    });
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(runFlowMock.mock.calls[0][0]).toMatchObject({
      conversationId: 'parent',
      userTurn: false,
      source: 'chat',
      requestModelOverrides: { maxTokens: 50 },
    });
  });

  const helperOf = (at: number, status: SharedState['status'], lastResponse = ''): SharedState => ({
    conversationId: `child-${at}`, parentRunId: 'parent', parentConversationId: 'parent', status, lastResponse, messages: [],
    subflowLane: { laneIndex: at, invocationId: 'inv-saved-late', laneId: `lane-${at}`, parentNodeId: 'sub-node', conversationId: `child-${at}` },
  } as unknown as SharedState);
  const parentSavedBefore = (helpers: SharedState[]): SharedState => {
    const parent = parentState({
      version: 1, id: 'inv-saved-late', parentConversationId: 'parent', parentNodeId: 'sub-node', status: 'running', depth: 1,
      showSteps: true, concurrencyLimit: 3, joinSeparator: '\n\n', errorStrategy: 'fail-fast', createdAt: 1, updatedAt: 1,
      lanes: helpers.map(({ conversationId }, index) => ({
        id: `lane-${index}`, index, count: helpers.length, subflowId: 'child-flow', conversationId: conversationId!,
        status: 'running', attempt: 1, updatedAt: 1,
      })),
    });
    for (const state of [parent, ...helpers]) FlowExecutor.conversationStates.set(state.conversationId!, state);
    runFlowMock.mockImplementation(async () => {
      parent.status = 'completed';
      return { status: 'completed', conversationId: 'parent', outputText: 'parent done', sharedState: parent };
    });
    return parent;
  };
  const ends = (helper: SharedState, outputText: string) => {
    helper.status = 'completed';
    return reportSubflowRunOutcome({ status: 'completed', conversationId: helper.conversationId!, outputText, sharedState: helper }, runFlow);
  };

  it('goes on with the parent although FLUJO ended before the parent noted that the first helper had finished', async () => {
    const helpers = [helperOf(0, 'completed', 'first'), helperOf(1, 'error'), helperOf(2, 'error')];
    const parent = parentSavedBefore(helpers);

    await ends(helpers[1], 'second');
    expect(runFlowMock).not.toHaveBeenCalled();
    await ends(helpers[2], 'third');

    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(parent.subflowInvocations!['inv-saved-late'].lanes.map(({ status, outputText }) => [status, outputText])).toEqual([
      ['completed', 'first'], ['completed', 'second'], ['completed', 'third'],
    ]);
  });

  it('goes on with the parent once when its last helpers end at the same moment', async () => {
    const helpers = [helperOf(0, 'completed', 'first'), helperOf(1, 'error'), helperOf(2, 'error')];
    parentSavedBefore(helpers);
    await Promise.all([ends(helpers[1], 'second'), ends(helpers[2], 'third'), ends(helpers[2], 'third')]);
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('offers active siblings and deepest leaves, but ignores an already-folded family', async () => {
    const invocation: SubflowInvocation = {
      version: 1,
      id: 'inv-family',
      parentConversationId: 'parent',
      parentNodeId: 'sub-node',
      status: 'blocked',
      depth: 1,
      showSteps: true,
      concurrencyLimit: 2,
      joinSeparator: '\n\n',
      errorStrategy: 'collect-all',
      lanes: [
        {
          id: 'lane-1', index: 0, count: 2, subflowId: 'child-flow', conversationId: 'child-1',
          status: 'error', attempt: 1, error: 'failed 1', updatedAt: 1,
        },
        {
          id: 'lane-2', index: 1, count: 2, subflowId: 'child-flow', conversationId: 'child-2',
          status: 'cancelled', attempt: 1, error: 'cancelled 2', updatedAt: 1,
        },
      ],
      createdAt: 1,
      updatedAt: 1,
    };
    const parent = parentState(invocation);
    const child = (id: string, laneId: string): SharedState => ({
      conversationId: id,
      parentRunId: 'parent',
      parentConversationId: 'parent',
      rootConversationId: 'parent',
      status: 'error',
      messages: [],
      subflowLane: { invocationId: 'inv-family', laneId, conversationId: id },
      recovery: { classification: 'permanent_failure' },
    } as unknown as SharedState);
    FlowExecutor.conversationStates.set('parent', parent);
    FlowExecutor.conversationStates.set('child-1', child('child-1', 'lane-1'));
    FlowExecutor.conversationStates.set('child-2', child('child-2', 'lane-2'));

    await expect(getSubflowRecoveryOptions('child-1')).resolves.toMatchObject({
      hasRecoverableFamily: true,
      incompleteSiblingCount: 2,
      deepestFailedCount: 2,
      canRetryBranch: true,
      canRetrySiblings: true,
      canRetryDeepest: true,
    });
    await expect(getSubflowRecoveryOptions('parent')).resolves.toMatchObject({
      hasRecoverableFamily: true,
      incompleteSiblingCount: 2,
      deepestFailedCount: 2,
      canRetryBranch: true,
      canRetrySiblings: false,
      canRetryDeepest: true,
    });

    invocation.status = 'folded';
    invocation.foldedAt = Date.now();
    invocation.foldReceipt = { version: 1, id: 'inv-family:fold:v1', action: 'NEXT', messageIds: [] };
    await expect(getSubflowRecoveryOptions('parent')).resolves.toMatchObject({
      hasRecoverableFamily: true, incompleteSiblingCount: 0, canRetryBranch: true, canRetrySiblings: false,
    });
    expect(acknowledgeSubflowContinuation(parent, 'sub-node')).toBe(true);
    expect(parent.activeSubflowInvocationByNode?.['sub-node']).toBeUndefined();
    expect(invocation.foldReceipt.continuedAt).toEqual(expect.any(Number));
    parent.status = 'completed';
    await expect(getSubflowRecoveryOptions('child-1')).resolves.toMatchObject({
      hasRecoverableFamily: false,
      incompleteSiblingCount: 0,
      deepestFailedCount: 0,
      canRetryBranch: true,
      canRetrySiblings: false,
      canRetryDeepest: false,
    });
  });

  it('never resumes a meeting-owned participant outside MeetingEngine', async () => {
    const invocation: SubflowInvocation = {
      version: 1,
      id: 'inv-meeting',
      parentConversationId: 'parent',
      parentNodeId: 'sub-node',
      status: 'blocked',
      depth: 1,
      showSteps: true,
      concurrencyLimit: 1,
      joinSeparator: '\n\n',
      errorStrategy: 'fail-fast',
      lanes: [{
        id: 'lane-meeting',
        index: 0,
        count: 1,
        subflowId: 'child-flow',
        conversationId: 'child',
        status: 'error',
        attempt: 1,
        error: 'failed',
        updatedAt: 1,
      }],
      createdAt: 1,
      updatedAt: 1,
    };
    const parent = parentState(invocation);
    parent.source = 'meeting';
    parent.meetingParticipant = {
      protocolVersion: 1,
      meetingId: 'meeting-1',
      participantId: 'participant-1',
      participantName: 'Participant',
      role: 'participant',
    };
    FlowExecutor.conversationStates.set('parent', parent);

    const child = {
      conversationId: 'child',
      parentRunId: 'parent',
      parentConversationId: 'parent',
      rootConversationId: 'parent',
      subflowLane: {
        invocationId: 'inv-meeting',
        laneId: 'lane-meeting',
        conversationId: 'child',
      },
      recovery: { classification: 'completed' },
      messages: [],
    } as unknown as SharedState;

    await reportSubflowRunOutcome({
      status: 'completed',
      conversationId: 'child',
      outputText: 'child output',
      sharedState: child,
    }, runFlow);

    expect(runFlowMock).not.toHaveBeenCalled();
    await expect(getSubflowRecoveryOptions('parent')).resolves.toMatchObject({
      hasRecoverableFamily: false,
      canRetryBranch: false,
      canRetrySiblings: false,
      canRetryDeepest: false,
    });
  });
});
