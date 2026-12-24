/**
 * Detached subflow workers with durable job handles (#386, Phase 6 step 2).
 *
 * The whole point of `invocationMode: 'detached'` is that the model gets a
 * durable handle back BEFORE the child finishes and keeps working. These tests
 * pin that contract end to end against the real task store (storage mocked
 * in-memory, write chain and id gate real) with `runSubflowLanes` stubbed:
 *
 *  - start returns `working` while the child is still pending, and the handle is
 *    already persisted (a crash before completion is visible, not invisible);
 *  - the child's terminal state is written back to the store;
 *  - a child error becomes `failed` + `child-error`, never a thrown exception;
 *  - past the number of places a launch waits for a free place and says so
 *    (#1706), instead of being refused;
 *  - cancel aborts the worker and a late child completion cannot resurrect the
 *    task to `completed`;
 *  - child identity, parent lineage and runtime authority follow the handle.
 */
jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual('@/utils/storage/backend');
  const items = new Map<string, string>();
  return {
    ...actual,
    __reset: () => items.clear(),
    saveCollectionItem: jest.fn(async (collection: string, id: string, value: unknown) => {
      actual.assertSafeCollectionId(id);
      items.set(`${collection}/${id}`, JSON.stringify(value));
    }),
    loadCollectionItem: jest.fn(async (collection: string, id: string, fallback: unknown) => {
      actual.assertSafeCollectionId(id);
      const hit = items.get(`${collection}/${id}`);
      return hit === undefined ? fallback : JSON.parse(hit);
    }),
    listCollectionItems: jest.fn(async (collection: string) =>
      [...items.entries()]
        .filter(([key]) => key.startsWith(`${collection}/`))
        .map(([, value]) => JSON.parse(value))),
    deleteCollectionItem: jest.fn(async (collection: string, id: string) => {
      items.delete(`${collection}/${id}`);
    }),
    loadItem: jest.fn(async (_key: unknown, defaultValue: unknown) => defaultValue),
  };
});

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));
// Live state is read through the dependency-free registry; share this suite's map.
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => jest.requireMock<{ FlowExecutor: { conversationStates: Map<string, unknown> } }>('@/backend/execution/flow/FlowExecutor').FlowExecutor.conversationStates,
}));

jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));
const publishCompletionMock = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/backend/execution/flow/subflowCommunication', () => ({
  publishSubflowCompletion: (...args: unknown[]) => publishCompletionMock(...args),
}));

const runSubflowLanesMock = jest.fn();
jest.mock('@/backend/execution/flow/nodes/SubflowNode', () => ({
  runSubflowLanes: (...args: unknown[]) => runSubflowLanesMock(...args),
}));

const getFlowMock = jest.fn();
jest.mock('@/backend/services/flow', () => ({
  flowService: {
    getFlow: (...args: unknown[]) => getFlowMock(...args),
    readFlowExecutionSnapshot: async (id: string) => ({ workspaceId: getCurrentWorkspace(), flow: await getFlowMock(id) }),
  },
}));

import {
  buildDetachedSubflowTool,
  detachedJobRegistry,
  executeDetachedSubflowStart,
  executeTaskCancel,
  executeTaskGet,
} from '@/backend/execution/flow/handlers/subflowDetachedInvocation';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { runFlow } from '@/backend/execution/flow/runFlow';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import {
  _clearSubflowTaskSettingsCache,
  createTask,
  getTask,
  listTasks,
} from '@/backend/services/subflowTasks';
import { snapshotBehaviorFlowDependencies } from '@/backend/services/enduringAgents/behaviorRevisions';
import type { Flow } from '@/shared/types/flow';
import { getCurrentWorkspace } from '@/utils/workspace';
import { DEFAULT_SUBFLOW_TASK_SETTINGS, SUBFLOW_TASK_SCHEME } from '@/shared/types/subflowTasks';
import type { SharedState, SubflowNodePrepResult } from '@/backend/execution/flow/types';
import * as backend from '@/utils/storage/backend';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { _setStatisticsDirForTests, flushStatisticsEvents, readStatisticsEvents } from '@/backend/services/statistics';
import { describeStatisticsRun, forgetStatisticsRun } from '@/backend/services/statistics/runContext';
import { setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';
import { WAITING_FOR_A_PLACE } from '@/backend/execution/flow/backgroundChildJob';
import {
  ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS, antigravitySignInRunCount, withAntigravitySignInRun, _resetAntigravitySignInForTests,
} from '@/backend/services/model/adapters/antigravitySignIn';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;
const TOOL = 'start_subflow_worker';

/** A promise whose resolution the test controls, so "still running" is assertable. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const seedParent = (conversationId = 'conv-parent'): SharedState => {
  const state = {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow-parent',
    conversationId,
    status: 'running',
    runDepth: 0,
    logicalRunId: 'parent-run-1',
    subflowDetachedToolNameMap: { [TOOL]: 'subflow-node-1' },
  } as unknown as SharedState;
  conversationStates.set(conversationId, state);
  return state;
};

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

/** The job starts the child after it took its place, a few storage reads later. */
const until = async (condition: () => boolean) => {
  for (let tries = 0; tries < 500 && !condition(); tries++) await new Promise(resolve => setImmediate(resolve));
  expect(condition()).toBe(true);
};

beforeEach(() => {
  setAgentCapacitySettings({ maxHelpers: 4 });
  (backend as unknown as { __reset: () => void }).__reset();
  _clearSubflowTaskSettingsCache();
  conversationStates.clear();
  detachedJobRegistry.clear();
  runSubflowLanesMock.mockReset();
  getFlowMock.mockReset().mockResolvedValue({
    id: 'flow-parent',
    nodes: [
      {
        id: 'subflow-node-1',
        type: 'subflow',
        data: {
          label: 'Worker',
          properties: { subflowId: 'flow-child', promptTemplate: 'default task' },
        },
      },
    ],
    edges: [],
  });
  publishCompletionMock.mockReset().mockResolvedValue(undefined);
});

describe('detached subflow tool definition', () => {
  it('advertises the durable handle contract and the poll/cancel companions', () => {
    const tool = buildDetachedSubflowTool(TOOL, { id: 'flow-child', label: 'Worker' }, 'Run the worker.', true);
    expect(tool.name).toBe(TOOL);
    expect(tool.description).toContain('in the background and returns a task handle at once');
    expect(tool.description).toContain('subflow_task_get');
    expect(tool.description).toContain('subflow_task_cancel');
    expect(tool.inputSchema.required).toEqual(['task']);

    const optional = buildDetachedSubflowTool(TOOL, { id: 'flow-child', label: 'Worker' }, 'Run.', false);
    expect(optional.inputSchema.required).toEqual([]);
  });
});

describe('executeDetachedSubflowStart', () => {
  it('returns a durable working handle before the child finishes, then records completion', async () => {
    const child = deferred<{ success: boolean; outputText?: string }>();
    runSubflowLanesMock.mockReturnValue(child.promise);
    const parent = seedParent();

    const started = await executeDetachedSubflowStart(TOOL, { task: 'crunch the numbers' }, {
      conversationId: 'conv-parent',
    });

    expect(started.success).toBe(true);
    const handle = started.data as { taskId: string; uri: string; status: string; pollInterval: number };
    expect(handle.status).toBe('working');
    expect(handle.uri).toBe(`${SUBFLOW_TASK_SCHEME}${handle.taskId}`);
    expect(handle.pollInterval).toBe(DEFAULT_SUBFLOW_TASK_SETTINGS.defaultPollIntervalMs);

    // The child is still running: the handle is already durable and pollable.
    expect(detachedJobRegistry.has(handle.taskId)).toBe(true);
    expect((await getTask(handle.taskId))!.status).toBe('working');
    expect(parent.launchedTaskIds).toEqual([handle.taskId]);

    const polled = await executeTaskGet(handle.taskId, { conversationId: 'conv-parent' });
    expect(polled.success).toBe(true);
    expect((polled.data as { task: { status: string } }).task.status).toBe('working');

    // The handle must address the real child and preserve cancellation ancestry.
    await until(() => runSubflowLanesMock.mock.calls.length === 1);
    const prep = runSubflowLanesMock.mock.calls[0][0] as SubflowNodePrepResult & { parentRunId?: string };
    expect(prep.persistConversation).toBe(true);
    expect(prep.parentRunId).toBe('conv-parent');
    expect(prep.lanes).toHaveLength(1);
    expect(prep.lanes![0].conversationId).toBe((await getTask(handle.taskId))!.childConversationId);
    expect(started.data).toMatchObject({ childConversationId: prep.lanes![0].conversationId, parentConversationId: 'conv-parent' });
    expect((await getTask(handle.taskId))!.originLogicalRunId).toBe('parent-run-1');
    // The child stops with its job (Stop, cancel) and when it stalls; there is no runtime limit any more (#1706).
    expect(prep.abortSignal?.aborted).toBe(false);
    expect(prep.lanes![0].input).toEqual({ prompt: 'crunch the numbers' });
    expect(started.data).toMatchObject({ elapsedMinutes: 0 });
    expect(started.data).not.toHaveProperty('stopsAfterMinutes');

    child.resolve({ success: true, outputText: 'the answer is 42' });
    await detachedJobRegistry.get(handle.taskId)?.promise;
    await flush();

    const done = await getTask(handle.taskId);
    expect(done!.status).toBe('completed');
    expect(done!.outputText).toBe('the answer is 42');
    expect(detachedJobRegistry.has(handle.taskId)).toBe(false);
    expect(publishCompletionMock).toHaveBeenCalledWith(expect.objectContaining({ taskId: handle.taskId, status: 'completed' }));
  });

  it('counts for the agent, chat and person of its parent run, also when that ended long before', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-detached-'));
    const previous = _setStatisticsDirForTests(folder);
    try {
      const child = deferred<{ success: boolean }>();
      runSubflowLanesMock.mockReturnValue(child.promise);
      seedParent();
      const context = { flow: { id: 'flow-parent' }, conversationId: 'conv-parent', personId: 'person-1', startedAt: '2026-07-30T10:00:00.000Z' };
      describeStatisticsRun('parent-run-1', { context, personaAttribution: { personaId: 'persona-1' } });
      const { taskId } = (await executeDetachedSubflowStart(TOOL, { task: 'go' }, { conversationId: 'conv-parent' })).data as { taskId: string };
      forgetStatisticsRun('parent-run-1');
      const { promise } = detachedJobRegistry.get(taskId)!;
      child.resolve({ success: true });
      await promise;
      await flushStatisticsEvents();
      const days = (await fs.readdir(folder)).map(file => file.slice(0, 10));
      expect((await Promise.all(days.map(readStatisticsEvents))).flat()).toEqual([expect.objectContaining({
        type: 'subflow.invocation', runId: 'parent-run-1', run: context, personaAttribution: { personaId: 'persona-1' },
      })]);
    } finally {
      _setStatisticsDirForTests(previous);
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it('falls back to the node prompt template when no task argument is supplied', async () => {
    runSubflowLanesMock.mockResolvedValue({ success: true, outputText: 'ok' });
    seedParent();

    const started = await executeDetachedSubflowStart(TOOL, {}, { conversationId: 'conv-parent' });
    expect(started.success).toBe(true);
    // The worker is launched without being awaited, so let the job settle first.
    await detachedJobRegistry.get((started.data as { taskId: string }).taskId)?.promise;
    const prep = runSubflowLanesMock.mock.calls[0][0] as SubflowNodePrepResult;
    expect(prep.lanes![0].input).toEqual({ prompt: 'default task' });
  });

  it('refuses a start with no task when the subflow has no input of its own (#1701)', async () => {
    seedParent();
    getFlowMock.mockResolvedValue({ id: 'flow-parent', nodes: [{ id: 'subflow-node-1', type: 'subflow',
      data: { label: 'Worker', properties: { subflowId: 'flow-child' } } }], edges: [] });
    await expect(executeDetachedSubflowStart(TOOL, { task: '  ' }, { conversationId: 'conv-parent' })).resolves.toEqual({
      success: false, error: expect.stringMatching(/^The "task" argument is empty; .+ has no instruction of its own\. Call again with the brief\.$/),
    });
    expect(runSubflowLanesMock).not.toHaveBeenCalled();
  });

  it('records a child failure as failed/child-error instead of throwing', async () => {
    runSubflowLanesMock.mockResolvedValue({ success: false, error: 'child blew up' });
    seedParent();

    const started = await executeDetachedSubflowStart(TOOL, { task: 'go' }, { conversationId: 'conv-parent' });
    const { taskId } = started.data as { taskId: string };
    await detachedJobRegistry.get(taskId)?.promise;
    await flush();

    const failed = await getTask(taskId);
    expect(failed!.status).toBe('failed');
    expect(failed!.error).toBe('child blew up');
    expect(failed!.failureReason).toBe('child-error');
  });

  it('keeps watching a child it continued: a wait the AI announced is not taken for silence', async () => {
    setAgentCapacitySettings({ maxHelpers: 4, stallMinutes: 1 });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      runSubflowLanesMock.mockImplementation((prep: SubflowNodePrepResult) => new Promise((resolve) => {
        prep.abortSignal!.addEventListener('abort', () => resolve({ success: false, error: 'stopped' }));
      }));
      const answered = deferred<unknown>();
      const runFlowMock = jest.mocked(runFlow);
      runFlowMock.mockReset().mockReturnValue(answered.promise as ReturnType<typeof runFlow>);
      seedParent();
      const started = await executeDetachedSubflowStart(TOOL, { task: 'go' }, { conversationId: 'conv-parent' });
      const { taskId } = started.data as { taskId: string };
      const job = detachedJobRegistry.get(taskId)?.promise;
      await until(() => runSubflowLanesMock.mock.calls.length === 1);
      while (!runFlowMock.mock.calls.length) {
        await jest.advanceTimersByTimeAsync(10_000);
        await new Promise(resolve => setImmediate(resolve));
      }
      runFlowMock.mock.calls[0][0].emit!({ type: 'recovery:retry', retryAt: Date.now() + 30 * 60_000 } as ExecutionEvent);
      await jest.advanceTimersByTimeAsync(29 * 60_000);
      expect(runFlowMock).toHaveBeenCalledTimes(1);
      expect(runFlowMock.mock.calls[0][0].abortSignal!.aborted).toBe(false);
      answered.resolve({ status: 'completed', outputText: 'after the wait' });
      await job;
      expect(await getTask(taskId)).toMatchObject({ status: 'completed', outputText: 'after the wait' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('records a thrown worker error as failed/child-error', async () => {
    runSubflowLanesMock.mockRejectedValue(new Error('worker exploded'));
    seedParent();

    const started = await executeDetachedSubflowStart(TOOL, { task: 'go' }, { conversationId: 'conv-parent' });
    const { taskId } = started.data as { taskId: string };
    await detachedJobRegistry.get(taskId)?.promise;
    await flush();

    const failed = await getTask(taskId);
    expect(failed!.status).toBe('failed');
    expect(failed!.error).toBe('worker exploded');
    expect(failed!.failureReason).toBe('child-error');
  });

  it('waits for a free place past the number of places instead of refusing (#1706)', async () => {
    setAgentCapacitySettings({ maxHelpers: 1 });
    seedParent();
    const first = deferred<{ success: boolean; outputText?: string }>();
    runSubflowLanesMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ success: true, outputText: 'second done' });

    const one = await executeDetachedSubflowStart(TOOL, { task: 'first' }, { conversationId: 'conv-parent' });
    await until(() => runSubflowLanesMock.mock.calls.length === 1);
    const two = await executeDetachedSubflowStart(TOOL, { task: 'second' }, { conversationId: 'conv-parent' });
    expect(two.success).toBe(true);
    expect(two.data).toMatchObject({ status: 'working', statusMessage: WAITING_FOR_A_PLACE });
    const secondId = (two.data as { taskId: string }).taskId;
    await until(() => Boolean(detachedJobRegistry.get(secondId)));
    await flush();
    expect(runSubflowLanesMock).toHaveBeenCalledTimes(1);
    const polled = await executeTaskGet(secondId, { conversationId: 'conv-parent' });
    expect((polled.data as { task: { statusMessage?: string } }).task.statusMessage).toBe(WAITING_FOR_A_PLACE);

    first.resolve({ success: true, outputText: 'first done' });
    await detachedJobRegistry.get((one.data as { taskId: string }).taskId)?.promise;
    await detachedJobRegistry.get(secondId)?.promise;
    expect(runSubflowLanesMock).toHaveBeenCalledTimes(2);
    expect(await getTask(secondId)).toMatchObject({ status: 'completed', outputText: 'second done' });
    expect((await getTask(secondId))!.statusMessage).toBeUndefined();
  });

  it('refuses an unknown tool name and a conversation-less call', async () => {
    seedParent();
    await expect(executeDetachedSubflowStart('start_subflow_ghost', {}, { conversationId: 'conv-parent' }))
      .resolves.toEqual({ success: false, error: 'Unknown detached subflow tool "start_subflow_ghost".' });
    await expect(executeDetachedSubflowStart(TOOL, {}, {}))
      .resolves.toEqual({ success: false, error: 'No active conversation to start a detached subflow.' });
  });

  it('refuses when the target subflow node has no configured subflowId', async () => {
    seedParent();
    getFlowMock.mockResolvedValue({
      id: 'flow-parent',
      nodes: [{ id: 'subflow-node-1', type: 'subflow', data: { label: 'Worker', properties: {} } }],
      edges: [],
    });

    const result = await executeDetachedSubflowStart(TOOL, { task: 'go' }, { conversationId: 'conv-parent' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('no configured subflowId');
  });

  it('makes the worker wait for its own Antigravity run instead of using the run of the model that started it (#1478)', async () => {
    seedParent();
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const holders = Array.from({ length: ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS - 1 }, () => deferred<void>());
    const others = holders.map(holder => withAntigravitySignInRun({}, () => holder.promise));
    const waited = jest.fn();
    runSubflowLanesMock.mockImplementation(() =>
      withAntigravitySignInRun({ onWaiting: waited }, async () => ({ success: true, outputText: 'worker done' })));
    try {
      let taskId = '';
      await withAntigravitySignInRun({}, async () => {
        const started = await executeDetachedSubflowStart(TOOL, { task: 'crunch' }, { conversationId: 'conv-parent' });
        taskId = (started.data as { taskId: string }).taskId;
        for (let tries = 0; tries < 500 && !waited.mock.calls.length; tries++) await settle();
        expect(waited).toHaveBeenCalledTimes(1);
        expect(antigravitySignInRunCount()).toEqual({ running: ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS, waiting: 1 });
      });
      await detachedJobRegistry.get(taskId)?.promise;
      expect((await getTask(taskId))!.outputText).toBe('worker done');
    } finally {
      for (const holder of holders) holder.resolve();
      await Promise.all(others);
      _resetAntigravitySignInForTests();
    }
  });
});

describe('subflow_task_get / subflow_task_cancel', () => {
  it('returns a structured error for an unknown task instead of throwing', async () => {
    await expect(executeTaskGet('does-not-exist')).resolves.toEqual({ success: false, error: 'Task not found.' });
    await expect(executeTaskCancel('does-not-exist')).resolves.toEqual({ success: false, error: 'Task not found.' });
  });

  it('cancels a running job and a late child completion cannot resurrect it', async () => {
    const child = deferred<{ success: boolean; outputText?: string }>();
    runSubflowLanesMock.mockReturnValue(child.promise);
    seedParent();

    const started = await executeDetachedSubflowStart(TOOL, { task: 'long job' }, {
      conversationId: 'conv-parent',
    });
    const { taskId } = started.data as { taskId: string };
    const entry = detachedJobRegistry.get(taskId)!;

    const cancelled = await executeTaskCancel(taskId, { conversationId: 'conv-parent' });
    expect(cancelled.success).toBe(true);
    expect((cancelled.data as { status: string }).status).toBe('cancelled');
    expect(entry.controller.signal.aborted).toBe(true);

    child.resolve({ success: true, outputText: 'too late' });
    await entry.promise;
    await flush();

    const final = await getTask(taskId);
    expect(final!.status).toBe('cancelled');
    expect(final!.outputText).toBeUndefined();
  });

  it('surfaces the completed result through the poll tool', async () => {
    runSubflowLanesMock.mockResolvedValue({ success: true, outputText: 'done and dusted' });
    seedParent();

    const started = await executeDetachedSubflowStart(TOOL, { task: 'go' }, { conversationId: 'conv-parent' });
    const { taskId } = started.data as { taskId: string };
    await detachedJobRegistry.get(taskId)?.promise;
    await flush();

    const polled = await executeTaskGet(taskId, { conversationId: 'conv-parent' });
    expect(polled.success).toBe(true);
    const body = polled.data as { task: { status: string; taskId: string }; result?: string };
    expect(body.task.status).toBe('completed');
    expect(body.task.taskId).toBe(taskId);
    expect(body.result).toBe('done and dusted');
  });

  it('denies unrelated callers, absent context, child cancellation and stale parent runs', async () => {
    const parent = seedParent();
    seedParent('other-parent');
    seedParent('conv-child');
    const task = (await createTask({ originConversationId: 'conv-parent', originLogicalRunId: 'parent-run-1', flowId: 'flow-child', childConversationId: 'conv-child', input: { prompt: 'work' } }))!;
    await expect(executeTaskGet(task.taskId)).resolves.toMatchObject({ success: false });
    await expect(executeTaskGet(task.taskId, { conversationId: 'other-parent' })).resolves.toMatchObject({ success: false });
    await expect(executeTaskCancel(task.taskId, { conversationId: 'other-parent' })).resolves.toMatchObject({ success: false });
    await expect(executeTaskGet(task.taskId, { conversationId: 'conv-child' })).resolves.toMatchObject({ success: true });
    await expect(executeTaskCancel(task.taskId, { conversationId: 'conv-child' })).resolves.toMatchObject({ success: false });
    parent.logicalRunId = 'later-parent-run';
    await expect(executeTaskCancel(task.taskId, { conversationId: 'conv-parent' })).resolves.toMatchObject({ success: false });
    expect((await getTask(task.taskId))!.status).toBe('working');
  });

  it('passes pinned Persona dependencies and only child fencing, keeping completed work successful if parent notification fails', async () => {
    const parent = seedParent();
    const authority = {
      signal: new AbortController().signal,
      assertCurrent: jest.fn(async () => undefined),
      commitWhileCurrent: async <T>(work: () => Promise<T>) => work(),
      authorizePersonaCoreMcp: jest.fn(async () => undefined),
      pollRelatedInputs: jest.fn(async () => undefined),
      commitPersonaMemoryMaintenance: jest.fn(async () => undefined),
    };
    const attribution = { personaId: 'persona-1', activityId: 'activity-1', behaviorRevisionId: 'revision-1' };
    parent.executionAuthority = authority;
    parent.personaAttribution = attribution as SharedState['personaAttribution'];
    const child: Flow = { id: 'flow-child', name: 'Pinned worker', nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start' } },
      { id: 'finish', type: 'finish', position: { x: 1, y: 0 }, data: { type: 'finish', label: 'Finish' } },
    ], edges: [{ id: 'end', source: 'start', target: 'finish' }] };
    getFlowMock.mockResolvedValue(child);
    parent.flowSnapshot = await snapshotBehaviorFlowDependencies({ id: 'flow-parent', name: 'Pinned supervisor', nodes: [
      { id: 'subflow-node-1', type: 'subflow', position: { x: 0, y: 0 }, data: { type: 'subflow', label: 'Worker', properties: { subflowId: child.id } } },
    ], edges: [] });
    getFlowMock.mockClear().mockRejectedValue(new Error('The mutable source worker was deleted.'));
    runSubflowLanesMock.mockResolvedValue({ success: true, outputText: 'done' });
    publishCompletionMock.mockRejectedValue(new Error('parent lease expired'));
    const started = await executeDetachedSubflowStart(TOOL, { task: 'Do the pinned work.' }, { conversationId: 'conv-parent' });
    expect(started.success).toBe(true);
    const taskId = (started.data as { taskId: string }).taskId;
    await detachedJobRegistry.get(taskId)?.promise;
    const preparation = runSubflowLanesMock.mock.calls[0][0] as SubflowNodePrepResult;
    expect(preparation.personaAttribution).toBe(attribution);
    expect(preparation.parentFlowSnapshot).toBe(parent.flowSnapshot);
    expect(preparation.executionAuthority).not.toBe(authority);
    expect(preparation.executionAuthority!.signal).toBe(authority.signal);
    expect(Object.keys(preparation.executionAuthority!).sort()).toEqual(['assertCurrent', 'commitWhileCurrent', 'signal']);
    await preparation.executionAuthority!.assertCurrent();
    await expect(preparation.executionAuthority!.commitWhileCurrent!(async () => 'fenced')).resolves.toBe('fenced');
    expect(authority.assertCurrent).toHaveBeenCalled();
    expect(authority.authorizePersonaCoreMcp).not.toHaveBeenCalled();
    expect(authority.pollRelatedInputs).not.toHaveBeenCalled();
    expect(authority.commitPersonaMemoryMaintenance).not.toHaveBeenCalled();
    expect(getFlowMock).not.toHaveBeenCalled();
    expect(await getTask(taskId)).toMatchObject({ status: 'completed', outputText: 'done',
      flowSnapshot: parent.flowSnapshot.executionDependencies!.flows[0].flowSnapshot, personaAttribution: attribution });
  });

  it('rejects an attributed parent without immutable dependencies before admitting a detached task', async () => {
    const parent = seedParent();
    parent.executionAuthority = {
      signal: new AbortController().signal, assertCurrent: async () => undefined,
      commitWhileCurrent: async <T>(work: () => Promise<T>) => work(),
    };
    parent.personaAttribution = { personaId: 'persona-1', activityId: 'activity-1' };
    await expect(executeDetachedSubflowStart(TOOL, {}, { conversationId: 'conv-parent' })).resolves.toMatchObject({
      success: false, error: expect.stringContaining('missing its pinned parent snapshot'),
    });
    expect(await listTasks()).toEqual([]);
    expect(runSubflowLanesMock).not.toHaveBeenCalled();
    expect(detachedJobRegistry.size).toBe(0);
  });
});


it('accepts every concurrent launch and runs only as many at once as there are places', async () => {
  seedParent();
  const child = deferred<{ success: boolean; outputText?: string }>();
  runSubflowLanesMock.mockReturnValue(child.promise);
  const results = await Promise.all(Array.from({ length: 6 }, () => executeDetachedSubflowStart(TOOL, { task: 'work' }, { conversationId: 'conv-parent' })));
  expect(results.filter(result => result.success)).toHaveLength(6);
  await until(() => runSubflowLanesMock.mock.calls.length === 4);
  await flush();
  expect(runSubflowLanesMock).toHaveBeenCalledTimes(4);
  const jobs = [...detachedJobRegistry.values()].map(entry => entry.promise);
  child.resolve({ success: true, outputText: 'done' });
  await Promise.all(jobs);
  expect(runSubflowLanesMock).toHaveBeenCalledTimes(6);
});
