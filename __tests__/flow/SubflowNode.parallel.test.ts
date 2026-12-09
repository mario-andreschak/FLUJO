/**
 * Tests for parallel (fan-out/join) SubflowNode execution (issue #102).
 *
 * runFlow and the flow service are mocked so no real flow engine runs. What's
 * pinned here is the node's fan-out contract: bounded concurrency, deterministic
 * child-order join, both error strategies, same-depth siblings (concurrency does
 * not deepen the call tree), lane-separable folded events with no raw run:done
 * leaking onto the parent channel, and byte-for-byte-unchanged single-child
 * behavior.
 */

const runFlowMock = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (...a: unknown[]) => runFlowMock(...a),
}));

jest.mock('@/backend/services/flow/index', () => ({
  flowService: { getFlow: jest.fn(async (id: string) => ({ id, name: `flow-${id}` })) },
}));

import { SubflowNode, runSubflowLanes } from '@/backend/execution/flow/nodes/SubflowNode';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { ERROR_ACTION } from '@/backend/execution/flow/types';
import type { SharedState, SubflowNodeParams, SubflowNodePrepResult } from '@/backend/execution/flow/types';

import { nextTurn, waitUntil } from '../helpers/waitFor';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function makeShared(overrides: Record<string, unknown> = {}): SharedState {
  return {
    conversationId: 'conv-1',
    runDepth: 0,
    messages: [],
    trackingInfo: { nodeExecutionTracker: [] },
    ...overrides,
  } as unknown as SharedState;
}

function makeParams(properties: Record<string, unknown>): SubflowNodeParams {
  return {
    id: 'sub-1',
    type: 'subflow',
    // promptTemplate (no inputMode) => 'isolated', so the fan-out input is a
    // single deterministic prompt fed to every lane.
    properties: { promptTemplate: 'GO', ...properties },
  } as unknown as SubflowNodeParams;
}

/** A node wired with one successor so post() has somewhere to hand off. */
function makeNode(): SubflowNode {
  const node = new SubflowNode();
  (node as unknown as { successors: Record<string, unknown> }).successors = { NEXT: {} };
  return node;
}

beforeEach(() => {
  runFlowMock.mockReset();
});

describe('SubflowNode fan-out (issue #102)', () => {
  it('rejects fabricated lane prep from a protected parent before starting any child', async () => {
    const parent = makeShared({ conversationId: 'protected-lane-parent', executionExtensionOwned: true });
    FlowExecutor.conversationStates.set(parent.conversationId!, parent);
    try {
      await expect(runSubflowLanes({
        nodeId: 'sub-1', nodeType: 'subflow', depth: 1, parentRunId: parent.conversationId,
        showSteps: false, lanes: [{ subflowId: 'child', input: { prompt: 'private input' } }],
      } as unknown as SubflowNodePrepResult, runFlowMock, { nodeId: 'sub-1', nodeType: 'subflow' }, { prompt: 'private input' }))
        .rejects.toMatchObject({ code: 'execution_subflow_child_authority_required' });
      expect(runFlowMock).not.toHaveBeenCalled();
    } finally {
      FlowExecutor.conversationStates.delete(parent.conversationId!);
    }
  });

  it('rejects protected lane prep even when its parent is no longer in memory', async () => {
    await expect(runSubflowLanes({
      nodeId: 'sub-1', nodeType: 'subflow', depth: 1, parentRunId: 'missing-parent',
      executionExtensionOwned: true, showSteps: false,
      lanes: [{ subflowId: 'child', input: { prompt: 'private input' } }],
    } as unknown as SubflowNodePrepResult, runFlowMock, { nodeId: 'sub-1', nodeType: 'subflow' }, { prompt: 'private input' }))
      .rejects.toMatchObject({ code: 'execution_subflow_child_authority_required' });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it.each([
    { subflowId: 'child' },
    { parallelSubflowIds: ['child-a', 'child-b'] },
  ])('refuses protected parent child admission before either run path', async properties => {
    const shared = makeShared({
      executionExtensionContext: {} as never,
      handoffInput: { targetNodeId: 'sub-1', prompt: 'private parent input' },
    });
    await expect(makeNode().prep(shared, makeParams(properties)))
      .rejects.toMatchObject({ code: 'execution_subflow_child_authority_required' });
    expect(shared.handoffInput).toMatchObject({ prompt: 'private parent input' });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('falls back to the configured prompt when a parallel handoff omits prompt', async () => {
    const node = makeNode();
    const shared = makeShared({
      handoffInput: {
        targetNodeId: 'sub-1',
        parallelFlows: ['a', 'b'],
      },
    });

    const prep = await node.prep(shared, makeParams({
      allowCallerFanout: true,
      parallelSubflowIds: ['fallback'],
    }));

    expect(prep.inputText).toBe('GO');
    expect(prep.lanes?.map((lane) => lane.subflowId)).toEqual(['a', 'b']);
    expect(shared.handoffInput).toBeUndefined();
  });

  it('runs lanes through a bounded worker pool (concurrencyLimit)', async () => {
    let active = 0;
    let maxActive = 0;
    runFlowMock.mockImplementation(async ({ flowId }: { flowId: string }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      // Stay busy until two lanes run at once (or the last one started), so an
      // unbounded pool would show more than two.
      await nextTurn();
      await waitUntil(() => maxActive >= 2 || runFlowMock.mock.calls.length >= 5, { waitingFor: 'two lanes at once' });
      active -= 1;
      return { status: 'completed', outputText: `out-${flowId}` };
    });

    const node = makeNode();
    const params = makeParams({ parallelSubflowIds: ['f0', 'f1', 'f2', 'f3', 'f4'], concurrencyLimit: 2 });
    const prep = await node.prep(makeShared(), params);
    const exec = await node.execCore(prep);

    expect(runFlowMock).toHaveBeenCalledTimes(5);
    expect(maxActive).toBeLessThanOrEqual(2); // bounded
    expect(maxActive).toBeGreaterThan(1); // genuinely concurrent
    expect(exec.success).toBe(true);
    expect(exec.lanes).toHaveLength(5);
  });

  it('resolves {{scene_id}} independently from each lane JSON input', async () => {
    const node = makeNode();
    const prep = await node.prep(makeShared(), makeParams({
      subflowId: 'child',
      mapOverList: true,
      itemSplit: 'json-array',
      promptTemplate: '[{"scene_id":"opening"},{"scene_id":"finale"}]',
      sessionScope: 'per-key',
      sessionKey: '{{scene_id}}',
    }));

    expect(prep.lanes?.map((lane) => lane.sessionKey)).toEqual(['opening', 'finale']);
  });

  it('serialises equal session keys while allowing another key to use the bounded pool', async () => {
    const releaseFirstA = deferred();
    const bStarted = deferred();
    const started: string[] = [];
    const events: Array<Record<string, unknown>> = [];
    const laneInputs: Array<Record<string, unknown>> = [];
    let activeA = 0;
    let maxActiveA = 0;
    runFlowMock.mockImplementation(async ({ prompt, emit, lane }: {
      prompt: string;
      emit?: (event: Record<string, unknown>) => void;
      lane?: Record<string, unknown>;
    }) => {
      started.push(prompt);
      laneInputs.push(lane ?? {});
      emit?.({ type: 'run:start', flowId: 'child' });
      if (prompt.startsWith('a')) {
        activeA += 1;
        maxActiveA = Math.max(maxActiveA, activeA);
        if (prompt === 'a1') await releaseFirstA.promise;
        activeA -= 1;
      } else {
        bStarted.resolve();
      }
      emit?.({ type: 'run:done', status: 'completed' });
      return { status: 'completed', outputText: prompt };
    });

    const node = makeNode();
    const shared = makeShared({
      emit: (event: Record<string, unknown>) => events.push(event),
      handoffInput: {
        targetNodeId: 'sub-1',
        tasks: ['a1', 'a2', 'b'],
        sessionKeys: ['same', 'same', 'other'],
      },
    });
    FlowExecutor.conversationStates.set(shared.conversationId!, shared);
    const prep = await node.prep(shared, makeParams({
      subflowId: 'child',
      sessionScope: 'per-key',
      sessionKey: 'authored-default',
      saveConversation: true,
      concurrencyLimit: 2,
    }));
    expect(prep.lanes?.map((lane) => lane.sessionKey)).toEqual(['same', 'same', 'other']);
    const execution = node.execCore(prep);

    await bStarted.promise;
    expect(started).toEqual(['a1', 'b']);
    expect(maxActiveA).toBe(1);
    releaseFirstA.resolve();
    const exec = await execution;

    expect(started).toEqual(['a1', 'b', 'a2']);
    expect(maxActiveA).toBe(1);
    expect(exec.outputText).toBe('a1\n\na2\n\nb');
    expect(laneInputs.map((lane) => ({
      key: lane.sessionKey,
      visit: lane.sessionVisit,
      hasIdentity: typeof lane.sessionIdentity === 'string',
    }))).toEqual([
      { key: 'same', visit: 1, hasIdentity: true },
      { key: 'other', visit: 1, hasIdentity: true },
      { key: 'same', visit: 2, hasIdentity: true },
    ]);
    expect(events.filter((event) => event.type === 'subflow:start').map((event) => ({
      key: event.sessionKey,
      visit: event.sessionVisit,
    }))).toEqual([
      { key: 'same', visit: 1 },
      { key: 'other', visit: 1 },
      { key: 'same', visit: 2 },
    ]);
    FlowExecutor.conversationStates.delete(shared.conversationId!);
  });

  it('joins lane outputs in child order regardless of completion order', async () => {
    const finished: string[] = [];
    const waitsFor: Record<string, string> = { a: 'c', c: 'b' }; // 'b' finishes first, then 'c', then 'a'
    runFlowMock.mockImplementation(async ({ flowId }: { flowId: string }) => {
      const before = waitsFor[flowId];
      if (before) await waitUntil(() => finished.includes(before), { waitingFor: `lane ${before} to finish first` });
      finished.push(flowId);
      return { status: 'completed', outputText: `OUT_${flowId}` };
    });

    const node = makeNode();
    const prep = await node.prep(
      makeShared(),
      makeParams({ parallelSubflowIds: ['a', 'b', 'c'], joinSeparator: '|', concurrencyLimit: 3 }),
    );
    const exec = await node.execCore(prep);

    expect(finished).toEqual(['b', 'c', 'a']);
    expect(exec.outputText).toBe('OUT_a|OUT_b|OUT_c'); // child order, not completion order
    expect(exec.partial).toBe(false);
  });

  it('collect-all: folds successes plus a failure summary and still succeeds (partial)', async () => {
    runFlowMock.mockImplementation(async ({ flowId }: { flowId: string }) => {
      if (flowId === 'b') {
        return { status: 'error', outputText: '', error: { message: 'boom-b', statusCode: 500 } };
      }
      return { status: 'completed', outputText: `OUT_${flowId}` };
    });

    const node = makeNode();
    const params = makeParams({
      parallelSubflowIds: ['a', 'b', 'c'],
      joinSeparator: '\n',
      errorStrategy: 'collect-all',
      concurrencyLimit: 3,
    });
    const prep = await node.prep(makeShared(), params);
    const exec = await node.execCore(prep);

    expect(exec.success).toBe(true);
    expect(exec.partial).toBe(true);
    expect(exec.outputText).toContain('OUT_a');
    expect(exec.outputText).toContain('OUT_c');
    expect(exec.outputText).not.toContain('OUT_b');
    expect(exec.outputText).toContain('boom-b'); // failure summary

    const shared = makeShared();
    const action = await node.post(prep, exec, shared, params);
    expect(action).toBe('NEXT'); // still hands off on partial success
    expect(shared.lastResponse).toBe(exec.outputText);
  });

  it('fail-fast: the first lane error fails the whole node (ERROR_ACTION), stopping further lanes', async () => {
    runFlowMock.mockImplementation(async ({ flowId }: { flowId: string }) => {
      if (flowId === 'a') {
        return { status: 'error', outputText: '', error: { message: 'boom-a', statusCode: 500 } };
      }
      await nextTurn();
      return { status: 'completed', outputText: `OUT_${flowId}` };
    });

    const node = makeNode();
    const params = makeParams({
      parallelSubflowIds: ['a', 'b', 'c'],
      errorStrategy: 'fail-fast',
      concurrencyLimit: 1, // sequential so 'a' fails before b/c start
    });
    const prep = await node.prep(makeShared(), params);
    const exec = await node.execCore(prep);

    expect(exec.success).toBe(false);
    expect(exec.error).toContain('boom-a');
    expect(runFlowMock).toHaveBeenCalledTimes(1); // b and c never started

    const shared = makeShared();
    const action = await node.post(prep, exec, shared, params);
    expect(action).toBe(ERROR_ACTION);
  });

  it('fails when every lane fails', async () => {
    runFlowMock.mockResolvedValue({ status: 'error', outputText: '', error: { message: 'nope', statusCode: 500 } });
    const node = makeNode();
    const params = makeParams({ parallelSubflowIds: ['a', 'b'], errorStrategy: 'collect-all', concurrencyLimit: 2 });
    const prep = await node.prep(makeShared(), params);
    const exec = await node.execCore(prep);
    expect(exec.success).toBe(false);
    expect(exec.error).toContain('All queued subflow jobs failed');
  });

  it('runs every lane at the same depth (concurrency does not deepen the call tree)', async () => {
    runFlowMock.mockResolvedValue({ status: 'completed', outputText: 'x' });
    const node = makeNode();
    const prep = await node.prep(makeShared({ runDepth: 2 }), makeParams({ parallelSubflowIds: ['a', 'b'] }));
    await node.execCore(prep);

    const depths = runFlowMock.mock.calls.map((c) => (c[0] as { depth: number }).depth);
    expect(depths).toEqual([3, 3]); // parent runDepth 2 -> +1; siblings not nested
  });

  it('stamps distinct laneIndex/laneCount on folded events and never leaks a raw run:done', async () => {
    runFlowMock.mockImplementation(
      async ({ flowId, emit }: { flowId: string; emit?: (e: Record<string, unknown>) => void }) => {
        emit?.({ type: 'run:start', flowId });
        emit?.({ type: 'message', message: { role: 'assistant', content: `m-${flowId}`, id: 'x', timestamp: 1 } });
        emit?.({ type: 'run:done', status: 'completed' });
        return { status: 'completed', outputText: `OUT_${flowId}` };
      },
    );

    const events: Array<Record<string, unknown>> = [];
    const node = makeNode();
    const shared = makeShared({ emit: (e: Record<string, unknown>) => events.push(e) });
    const prep = await node.prep(shared, makeParams({ parallelSubflowIds: ['a', 'b'], concurrencyLimit: 2 }));
    await node.execCore(prep);

    // Raw run boundaries are translated per lane; a raw run:done on the parent
    // channel would kill the parent SSE stream.
    expect(events.some((e) => e.type === 'run:done')).toBe(false);
    expect(events.some((e) => e.type === 'run:start')).toBe(false);

    const starts = events.filter((e) => e.type === 'subflow:start');
    expect(starts.map((e) => e.laneIndex).sort()).toEqual([0, 1]);
    expect(starts.every((e) => e.laneCount === 2)).toBe(true);

    const msgs = events.filter((e) => e.type === 'message');
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((e) => typeof e.laneIndex === 'number')).toBe(true);
  });
});

describe('SubflowNode one-item queue', () => {
  it('runs one child, folds output, hands off, and emits one worker row', async () => {
    runFlowMock.mockImplementation(
      async ({ emit }: { emit?: (e: Record<string, unknown>) => void }) => {
        emit?.({ type: 'run:start', flowId: 'solo' });
        emit?.({ type: 'run:done', status: 'completed' });
        return { status: 'completed', outputText: 'SOLO_OUT' };
      },
    );

    const events: Array<Record<string, unknown>> = [];
    const node = makeNode();
    const shared = makeShared({ emit: (e: Record<string, unknown>) => events.push(e) });
    const params = makeParams({ subflowId: 'solo' });
    const prep = await node.prep(shared, params);
    const exec = await node.execCore(prep);

    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(exec.success).toBe(true);
    expect(exec.outputText).toBe('SOLO_OUT');
    expect(exec.lanes).toHaveLength(1);

    const action = await node.post(prep, exec, shared, params);
    expect(action).toBe('NEXT');
    expect(shared.lastResponse).toBe('SOLO_OUT');

    const start = events.find((e) => e.type === 'subflow:start');
    expect(start).toMatchObject({ laneIndex: 0, laneCount: 1 });
    expect(events.some((e) => e.type === 'run:done')).toBe(false);
  });

  it('single-child failure -> ERROR_ACTION', async () => {
    runFlowMock.mockResolvedValue({ status: 'error', outputText: '', error: { message: 'solo-fail', statusCode: 500 } });
    const node = makeNode();
    const shared = makeShared();
    const params = makeParams({ subflowId: 'solo' });
    const prep = await node.prep(shared, params);
    const exec = await node.execCore(prep);
    expect(exec.success).toBe(false);
    const action = await node.post(prep, exec, shared, params);
    expect(action).toBe(ERROR_ACTION);
  });
});
