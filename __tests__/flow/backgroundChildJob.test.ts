/**
 * One background child from place to terminal record (#1706): a quiet child
 * with nothing under way is continued after growing pauses, one with an open
 * request is left alone, a real circle ends with a clear message; the place is
 * always given back.
 */
const tasks = new Map<string, Record<string, unknown>>();
jest.mock('@/backend/services/subflowTasks', () => ({
  getTask: jest.fn(async (id: string) => tasks.get(id) ?? null),
  patchTask: jest.fn(async (id: string, patch: Record<string, unknown>, options: { ifStatus?: string } = {}) => {
    const current = tasks.get(id);
    if (!current) return null;
    if (options.ifStatus && current.status !== options.ifStatus) return current;
    const next = { ...current, ...patch };
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete next[key];
    tasks.set(id, next);
    return next;
  }),
}));
const publish = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/backend/execution/flow/subflowCommunication', () => ({
  publishSubflowCompletion: (...args: unknown[]) => publish(...args),
}));

import { runBackgroundChildJob, WAITING_FOR_A_PLACE, type BackgroundAttempt } from '@/backend/execution/flow/backgroundChildJob';
import { setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';
import { acquireBackgroundPlace, backgroundPlaceDiagnostics } from '@/backend/execution/flow/backgroundPlaces';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';
import { registerToolCall, releaseToolCall } from '@/backend/execution/flow/toolCancelRegistry';
import { waitUntil } from '../helpers/waitFor';

function task(id: string): SubflowTaskRecord {
  const record = {
    version: 1, taskId: id, uri: `flujo://task/${id}`, status: 'working', pollInterval: 2000, createdAt: 1, updatedAt: 1,
    originConversationId: 'parent', flowId: 'helper-x', childConversationId: `child-${id}`, input: { prompt: 'go' },
  } as SubflowTaskRecord;
  tasks.set(id, record as unknown as Record<string, unknown>);
  return record;
}

beforeEach(() => {
  tasks.clear();
  publish.mockClear();
  getConversationStates().clear();
  setAgentCapacitySettings({ maxHelpers: 4 });
});
afterEach(() => {
  setAgentCapacitySettings({});
  expect(backgroundPlaceDiagnostics().running).toBe(0);
});

it('records a completed child and delivers it to the parent when asked', async () => {
  const done = await runBackgroundChildJob({
    task: task('t1'), owner: 'parent', controller: new AbortController(), stallMs: 60_000, deliverToParent: true,
    run: async () => ({ status: 'completed', outputText: 'result' }),
  });
  expect(done).toMatchObject({ status: 'completed', outputText: 'result' });
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ taskId: 't1', status: 'completed' }));
});

it('keeps the result for the caller only when it collects it itself', async () => {
  await runBackgroundChildJob({
    task: task('t2'), owner: 'parent', controller: new AbortController(), stallMs: 60_000, deliverToParent: false,
    run: async () => ({ status: 'failed', error: 'boom' }),
  });
  expect(tasks.get('t2')).toMatchObject({ status: 'failed', failureReason: 'child-error', error: 'boom' });
  expect(publish).not.toHaveBeenCalled();
});

it('marks a waiting child and clears the note once it runs', async () => {
  setAgentCapacitySettings({ maxHelpers: 1 });
  const holder = await acquireBackgroundPlace({ owner: 'other' });
  const states: string[] = [];
  const job = runBackgroundChildJob({
    task: task('t3'), owner: 'parent', controller: new AbortController(), stallMs: 60_000, deliverToParent: false,
    onState: (state) => states.push(state),
    run: async () => ({ status: 'completed', outputText: 'later' }),
  });
  for (let i = 0; i < 20 && tasks.get('t3')?.statusMessage !== WAITING_FOR_A_PLACE; i++) await new Promise(resolve => setImmediate(resolve));
  expect(tasks.get('t3')).toMatchObject({ statusMessage: WAITING_FOR_A_PLACE });
  expect(hasRunHere('child-t3')).toBe(true);
  holder.release();
  await job;
  expect(hasRunHere('child-t3')).toBe(false);
  expect(states).toEqual(['waiting', 'running', 'completed']);
  expect(tasks.get('t3')!.statusMessage).toBeUndefined();
  expect(tasks.get('t3')!.waitingSince).toBeUndefined();
});

it('continues past the old one-restart ceiling while the work changes', async () => {
  jest.useFakeTimers();
  try {
    const attempts: BackgroundAttempt[] = [];
    const run = jest.fn((attempt: BackgroundAttempt) => {
      attempts.push(attempt);
      if (attempts.length === 3) return Promise.resolve({ status: 'completed' as const, outputText: 'done' });
      return new Promise<{ status: 'cancelled' }>((resolve) => attempt.signal.addEventListener('abort', () => {
        getConversationStates().set('child-t4', {
          status: 'running', updatedAt: Date.now(), currentNodeId: 'worker',
          messages: [{ role: 'assistant', content: `new work ${attempts.length}` }],
        } as any);
        resolve({ status: 'cancelled' });
      }));
    });
    const job = runBackgroundChildJob({
      task: task('t4'), owner: 'parent', controller: new AbortController(), stallMs: 300, deliverToParent: true, run,
    });
    await jest.advanceTimersByTimeAsync(3_000);
    expect(await job).toMatchObject({ status: 'completed', outputText: 'done' });
    expect(run).toHaveBeenCalledTimes(3);
    expect(attempts.map(attempt => attempt.restart)).toEqual([false, true, true]);
  } finally {
    jest.useRealTimers();
  }
});

it('ends an actual circle of the same tool call and result with a clear message', async () => {
  const state = { status: 'running', updatedAt: 1, currentNodeId: 'worker', messages: [] as any[] };
  getConversationStates().set('child-t5', state as any);
  const run = jest.fn((attempt: BackgroundAttempt) =>
    new Promise<{ status: 'cancelled' }>((resolve) => attempt.signal.addEventListener('abort', () => {
      const callId = `call-${state.messages.length}`;
      state.messages.push(
        { role: 'assistant', content: '', tool_calls: [{ id: callId, type: 'function', function: { name: 'look_up', arguments: '{"item":"same"}' } }] },
        { role: 'tool', tool_call_id: callId, content: 'same result' },
      );
      resolve({ status: 'cancelled' });
    })));
  const done = await runBackgroundChildJob({
    task: task('t5'), owner: 'parent', controller: new AbortController(), stallMs: 300, deliverToParent: false, run,
  });
  expect(run).toHaveBeenCalledTimes(2);
  expect(done).toMatchObject({ status: 'failed', failureReason: 'stalled' });
  expect(done.error).toContain('same tool call returned the same result');
});

it('leaves a child that cannot safely be repeated running until Stop', async () => {
  jest.useFakeTimers();
  try {
    const controller = new AbortController();
    const run = jest.fn((attempt: BackgroundAttempt) =>
      new Promise<{ status: 'cancelled' }>((resolve) => attempt.signal.addEventListener('abort', () => resolve({ status: 'cancelled' }))));
    const job = runBackgroundChildJob({
      task: task('t9'), owner: 'parent', controller, stallMs: 300, deliverToParent: false,
      canRestart: async () => false, run,
    });
    await jest.advanceTimersByTimeAsync(700);
    expect(run).toHaveBeenCalledTimes(1);
    expect(tasks.get('t9')!.statusMessage).toMatch(/^no news since \d{4}-/);
    expect(backgroundPlaceDiagnostics().running).toBe(0);
    run.mock.calls[0][0].touch();
    await jest.advanceTimersByTimeAsync(260);
    expect(tasks.get('t9')!.statusMessage).toBeUndefined();
    await jest.advanceTimersByTimeAsync(700);
    expect(tasks.get('t9')!.statusMessage).toMatch(/^no news since/);
    controller.abort();
    expect(await job).toMatchObject({ status: 'cancelled' });
  } finally {
    jest.useRealTimers();
  }
});

it.each(['a slow answer of its AI', 'a child of its own'])('never cuts off a quiet child that waits for %s', async (kind) => {
  jest.useFakeTimers();
  try {
    const open = 'child-t12';
    const grandchild = new AbortController();
    const release = kind === 'a child of its own'
      ? () => grandchild.abort()
      : () => releaseToolCall(open, 'model-1');
    if (kind === 'a child of its own') {
      void runBackgroundChildJob({
        task: { ...task('t13'), originConversationId: open }, owner: 'parent', controller: grandchild, stallMs: 60 * 60_000, deliverToParent: false,
        run: (attempt) => new Promise((resolve) => attempt.signal.addEventListener('abort', () => resolve({ status: 'cancelled' }))),
      });
    } else registerToolCall(open, 'model-1');
    const run = jest.fn((attempt: BackgroundAttempt) => attempt.restart
      ? Promise.resolve({ status: 'completed' as const, outputText: 'continued' })
      : new Promise<{ status: 'cancelled' }>((resolve) => attempt.signal.addEventListener('abort', () => resolve({ status: 'cancelled' }))));
    const job = runBackgroundChildJob({
      task: task('t12'), owner: 'parent', controller: new AbortController(), stallMs: 300, deliverToParent: false, run,
    });
    await jest.advanceTimersByTimeAsync(25 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(tasks.get('t12')!.statusMessage).toMatch(/^no news since/);
    release();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(await job).toMatchObject({ status: 'completed', outputText: 'continued' });
  } finally {
    jest.useRealTimers();
  }
});

it('gives a continued child ever more time to stay quiet', async () => {
  jest.useFakeTimers();
  try {
    const startedAt: number[] = [];
    const quietFor: number[] = [];
    const controller = new AbortController();
    const job = runBackgroundChildJob({
      task: task('t14'), owner: 'parent', controller, stallMs: 1_000, deliverToParent: false,
      run: (attempt) => new Promise((resolve) => {
        startedAt.push(Date.now());
        attempt.signal.addEventListener('abort', () => { quietFor.push(Date.now() - startedAt.at(-1)!); resolve({ status: 'cancelled' }); });
      }),
    });
    await jest.advanceTimersByTimeAsync(20_000);
    controller.abort();
    await job;
    expect(quietFor.slice(0, 3)).toEqual([1_000, 2_000, 4_000]);
  } finally {
    jest.useRealTimers();
  }
});

it('a child that keeps reporting progress is never stopped', async () => {
  jest.useFakeTimers();
  try {
    let touch: (() => void) | undefined;
    let finish: ((result: { status: 'completed'; outputText: string }) => void) | undefined;
    const job = runBackgroundChildJob({
      task: task('t6'), owner: 'parent', controller: new AbortController(), stallMs: 300, deliverToParent: false,
      run: (attempt) => new Promise((resolve) => { touch = attempt.touch; finish = resolve; }),
    });
    for (let i = 0; i < 50 && !touch; i++) await Promise.resolve();
    expect(touch).toBeDefined();
    // Two seconds of work, with progress every 150 ms: far past the 300 ms stall time.
    for (let i = 0; i < 14; i++) {
      await jest.advanceTimersByTimeAsync(150);
      touch!();
    }
    finish!({ status: 'completed', outputText: 'slow but alive' });
    expect(await job).toMatchObject({ status: 'completed', outputText: 'slow but alive' });
  } finally {
    jest.useRealTimers();
  }
});

it('a child that waits for a busy model until the time it named is not stopped meanwhile', async () => {
  jest.useFakeTimers();
  try {
    let touch: BackgroundAttempt['touch'] | undefined;
    let finish: ((result: { status: 'completed'; outputText: string }) => void) | undefined;
    const run = jest.fn((attempt: BackgroundAttempt) => new Promise<{ status: 'completed'; outputText: string } | { status: 'cancelled' }>((resolve) => {
      touch = attempt.touch;
      finish = resolve;
      attempt.signal.addEventListener('abort', () => resolve({ status: 'cancelled' }));
    }));
    const job = runBackgroundChildJob({
      task: task('t8'), owner: 'parent', controller: new AbortController(), stallMs: 300, deliverToParent: false, run,
    });
    for (let i = 0; i < 50 && !touch; i++) await Promise.resolve();
    // The model said "come back in two seconds": far past the 300 ms stall time, but announced.
    touch!(Date.now() + 2_000);
    await jest.advanceTimersByTimeAsync(2_100);
    finish!({ status: 'completed', outputText: 'answered after the wait' });
    expect(await job).toMatchObject({ status: 'completed', outputText: 'answered after the wait' });
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it('gives its place back while its starter holds it back, then runs', async () => {
  setAgentCapacitySettings({ maxHelpers: 1 });
  const holder = await acquireBackgroundPlace({ owner: 'other' });
  let pause: Promise<void> | undefined;
  let goOn!: () => void;
  const run = jest.fn(async () => ({ status: 'completed' as const, outputText: 'after the pause' }));
  const job = runBackgroundChildJob({
    task: task('t9'), owner: 'parent', controller: new AbortController(), stallMs: 60_000, deliverToParent: false,
    heldBack: () => pause, run,
  });
  await waitUntil(() => backgroundPlaceDiagnostics().waiting === 1);
  pause = new Promise(resolve => { goOn = resolve; });
  holder.release();
  (await acquireBackgroundPlace({ owner: 'other' })).release();
  await waitUntil(() => backgroundPlaceDiagnostics().running === 0);
  expect(run).not.toHaveBeenCalled();
  pause = undefined;
  goOn();
  expect(await job).toMatchObject({ status: 'completed', outputText: 'after the pause' });
  expect(tasks.get('t9')!.statusMessage).toBeUndefined();
});

it('Stop while its starter holds it back ends the task as cancelled', async () => {
  const controller = new AbortController();
  const run = jest.fn(async () => ({ status: 'completed' as const }));
  const job = runBackgroundChildJob({
    task: task('t10'), owner: 'parent', controller, stallMs: 60_000, deliverToParent: false, run,
    heldBack: (signal) => signal.aborted ? undefined : new Promise(resolve => signal.addEventListener('abort', () => resolve())),
  });
  controller.abort();
  expect(await job).toMatchObject({ status: 'cancelled' });
  expect(run).not.toHaveBeenCalled();
});

it('Stop while waiting for a place ends the task as cancelled', async () => {
  setAgentCapacitySettings({ maxHelpers: 1 });
  const holder = await acquireBackgroundPlace({ owner: 'other' });
  const controller = new AbortController();
  const job = runBackgroundChildJob({
    task: task('t7'), owner: 'parent', controller, stallMs: 60_000, deliverToParent: false,
    run: async () => ({ status: 'completed' }),
  });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  expect(await job).toMatchObject({ status: 'cancelled' });
  holder.release();
});
