const mockCancelAllToolCalls = jest.fn();
const mockClearPendingApprovals = jest.fn();
const mockConversationStates = new Map<string, {
  status: string;
  logicalRunId?: string;
  conversationId?: string;
  isCancelled?: boolean;
}>();

jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => mockConversationStates,
}));
jest.mock('@/backend/execution/flow/toolCancelRegistry', () => ({
  cancelAllToolCalls: (...args: unknown[]) => mockCancelAllToolCalls(...args),
}));
jest.mock('@/backend/execution/flow/toolApprovalRegistry', () => ({
  clearPendingApprovals: (...args: unknown[]) => mockClearPendingApprovals(...args),
}));

const mockListPersonaFlowDispatches = jest.fn(async (
  ..._args: unknown[]
): Promise<Array<{ id: string; personaId: string; state: 'queued' | 'running' | 'waiting' }>> => []);
const mockCancelPersonaFlowDispatchById = jest.fn(async (..._args: unknown[]) => ({
  id: 'persona-dispatch',
}));

jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({
  listPersonaFlowDispatches: (...args: unknown[]) => mockListPersonaFlowDispatches(...args),
  cancelPersonaFlowDispatchById: (...args: unknown[]) =>
    mockCancelPersonaFlowDispatchById(...args),
}));

import { CallStopped } from '@/shared/utils/stoppedCall';
import {
  acquireWorkspaceRunBarrier,
  acquireWorkspaceRunBarrierWhenAvailable,
  cancelAllRunningConversations,
  registerCancellableRun,
  waitForWorkspaceRunAdmission,
  withWorkspaceRunAdmission,
} from '@/backend/execution/flow/cancellationCoordinator';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { runWithWorkspace } from '@/utils/workspace';

describe('workspace cancellation coordinator', () => {
  beforeEach(() => {
    mockConversationStates.clear();
    mockListPersonaFlowDispatches.mockResolvedValue([]);
    mockCancelPersonaFlowDispatchById.mockResolvedValue({ id: 'persona-dispatch' });
  });

  afterEach(() => {
    acquireWorkspaceRunBarrier('test-cleanup', { force: true })();
    jest.clearAllMocks();
  });

  it('holds new admissions until the barrier owner releases them', async () => {
    const release = acquireWorkspaceRunBarrier('owner');
    let admitted = false;
    const waiting = waitForWorkspaceRunAdmission('other').then(() => {
      admitted = true;
    });

    await Promise.resolve();
    expect(admitted).toBe(false);

    release();
    await waiting;
    expect(admitted).toBe(true);
  });

  it('atomically reserves the barrier for the next waiting owner', async () => {
    const releaseFirst = await acquireWorkspaceRunBarrierWhenAvailable('first');
    let secondAcquired = false;
    const waiting = acquireWorkspaceRunBarrierWhenAvailable('second').then((release) => {
      secondAcquired = true;
      return release;
    });

    await Promise.resolve();
    expect(secondAcquired).toBe(false);

    releaseFirst();
    const releaseSecond = await waiting;
    expect(secondAcquired).toBe(true);

    let thirdAdmitted = false;
    const third = waitForWorkspaceRunAdmission('third').then(() => {
      thirdAdmitted = true;
    });
    await Promise.resolve();
    expect(thirdAdmitted).toBe(false);

    releaseSecond();
    await third;
    expect(thirdAdmitted).toBe(true);
  });

  it('rejects an already-aborted run before registration', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled before admission');
    controller.abort(reason);

    await expect(registerCancellableRun({
      runId: 'already-cancelled',
      signal: controller.signal,
    })).rejects.toBe(reason);

    const report = await cancelAllRunningConversations({
      reason: 'Emergency test',
      timeoutMs: 0,
    });
    expect(report.directRunIds).not.toContain('already-cancelled');
  });

  it('fences a stale release when EMERGENCY replaces the current holder', async () => {
    const releaseFirst = acquireWorkspaceRunBarrier('first');
    const releaseEmergency = acquireWorkspaceRunBarrier('emergency', { force: true });
    releaseFirst();

    let admitted = false;
    const waiting = waitForWorkspaceRunAdmission('other').then(() => {
      admitted = true;
    });
    await Promise.resolve();
    expect(admitted).toBe(false);

    releaseEmergency();
    await waiting;
    expect(admitted).toBe(true);
  });

  it('actively aborts registered direct runs and reports their identities', async () => {
    const registration = await registerCancellableRun({
      runId: 'run-a',
      conversationId: 'conversation-a',
    });

    const report = await cancelAllRunningConversations({
      reason: 'Emergency test',
      timeoutMs: 0,
    });

    expect(registration.signal.aborted).toBe(true);
    expect(report.directRunIds).toContain('run-a');
    expect(report.conversationIds).toContain('conversation-a');
    expect(report.failures).toEqual([]);
    registration.release();
  });

  it('registers a direct run only after an active admission barrier releases', async () => {
    const releaseBarrier = acquireWorkspaceRunBarrier('emergency');
    let registered = false;
    const pending = registerCancellableRun({ runId: 'incoming' }).then((registration) => {
      registered = true;
      return registration;
    });

    await Promise.resolve();
    expect(registered).toBe(false);

    releaseBarrier();
    const registration = await pending;
    expect(registered).toBe(true);
    registration.release();
  });

  it('tells a chat that it is held back, and that it goes on', async () => {
    const heard: unknown[] = [];
    const stopListening = executionEventBus.subscribe('held-chat', event => heard.push(event));
    const release = acquireWorkspaceRunBarrier('holder');
    const waiting = withWorkspaceRunAdmission({ conversationId: 'held-chat' }, async () => 'done');
    const given = new AbortController();
    const stopped = withWorkspaceRunAdmission({ conversationId: 'held-chat', signal: given.signal }, async () => 'never');
    given.abort(new Error('Stop'));
    await expect(stopped).rejects.toThrow('Stop');
    release();
    await expect(waiting).resolves.toBe('done');
    await withWorkspaceRunAdmission({ conversationId: 'held-chat' }, async () => undefined);
    expect(heard).toMatchObject([
      { type: 'run:held' }, { type: 'run:held' }, { type: 'run:held', over: true }, { type: 'run:held', over: true },
    ]);
    stopListening();
  });

  it('lets in what the barrier holder starts, at any depth, and holds back everyone else', async () => {
    const release = acquireWorkspaceRunBarrier('holder');
    const order: string[] = [];
    const stranger = withWorkspaceRunAdmission({}, async () => { order.push('stranger'); });

    await withWorkspaceRunAdmission({ runId: 'holder' }, () =>
      withWorkspaceRunAdmission({}, async () => {
        order.push('subflow');
        await withWorkspaceRunAdmission({ runId: 'nested-run-with-its-own-id' }, async () => {
          (await registerCancellableRun({ conversationId: 'helper' })).release();
          order.push('helper');
        });
      }));
    expect(order).toEqual(['subflow', 'helper']);

    release();
    await stranger;
    expect(order).toEqual(['subflow', 'helper', 'stranger']);
  });

  it('ends the right to pass with the barrier it was given for', async () => {
    const releaseFirst = acquireWorkspaceRunBarrier('first');
    let releaseSecond!: () => void;
    let entered = false;
    let late!: Promise<void>;
    await withWorkspaceRunAdmission({ runId: 'first' }, async () => {
      releaseFirst();
      releaseSecond = acquireWorkspaceRunBarrier('second');
      late = withWorkspaceRunAdmission({}, async () => { entered = true; });
    });
    await Promise.resolve();
    expect(entered).toBe(false);
    releaseSecond();
    await late;
    expect(entered).toBe(true);
  });

  it('takes the barrier only when a Super-Exclusive run starts, and gives it back when that run ends', async () => {
    (await registerCancellableRun({ runId: 'work-ahead-of-it' })).release();

    let strangerIn = false;
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const stranger = running.then(() => withWorkspaceRunAdmission({}, async () => { strangerIn = true; }));
    await withWorkspaceRunAdmission({ runId: 'announced', superExclusive: true }, async () => {
      started();
      (await registerCancellableRun({ conversationId: 'subflow-of-the-announced-run' })).release();
      await new Promise((resolve) => setImmediate(resolve));
      expect(strangerIn).toBe(false);
    });
    await stranger;
    expect(strangerIn).toBe(true);

    await withWorkspaceRunAdmission({ runId: 'announced' }, async () => {
      (await registerCancellableRun({ runId: 'nothing-is-held-any-more' })).release();
    });
  });

  it('does not wait for a barrier its own parent holds, even when the run is Super-Exclusive itself', async () => {
    const release = acquireWorkspaceRunBarrier('parent');
    let strangerIn = false;
    const stranger = withWorkspaceRunAdmission({}, async () => { strangerIn = true; });

    await withWorkspaceRunAdmission({ runId: 'parent' }, () =>
      withWorkspaceRunAdmission({ runId: 'exclusive-child', superExclusive: true }, async () => undefined));
    await new Promise((resolve) => setImmediate(resolve));
    expect(strangerIn).toBe(false);

    release();
    await stranger;
  });

  it('stops waiting for the barrier when the run is cancelled', async () => {
    const release = acquireWorkspaceRunBarrier('holder');
    const controller = new AbortController();
    const reason = new Error('Stopped by the person');
    const task = jest.fn(async () => undefined);
    const waiting = withWorkspaceRunAdmission({ signal: controller.signal }, task);
    controller.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    expect(task).not.toHaveBeenCalled();
    release();
  });

  it('cancels multiple direct runs and active Persona dispatches', async () => {
    const first = await registerCancellableRun({ runId: 'run-a' });
    const second = await registerCancellableRun({ runId: 'run-b' });
    mockListPersonaFlowDispatches.mockResolvedValueOnce([{
      id: 'persona-dispatch',
      personaId: 'persona-a',
      state: 'running',
    }]);

    const report = await cancelAllRunningConversations({
      reason: 'Emergency test',
      timeoutMs: 0,
    });

    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    expect(report.directRunIds).toEqual(expect.arrayContaining(['run-a', 'run-b']));
    expect(report.personaDispatchIds).toContain('persona-dispatch');
    expect(mockCancelPersonaFlowDispatchById).toHaveBeenCalledWith({
      personaId: 'persona-a',
      dispatchId: 'persona-dispatch',
      reason: 'Emergency test',
    }, {
      waitForCompletion: true,
      timeoutMs: 0,
    });
    first.release();
    second.release();
  });

  it('does not cancel the initiating run', async () => {
    const initiating = await registerCancellableRun({ runId: 'initiator' });
    const other = await registerCancellableRun({ runId: 'other' });

    const report = await cancelAllRunningConversations({
      exceptRunId: 'initiator',
      reason: 'Emergency test',
      timeoutMs: 0,
    });

    expect(initiating.signal.aborted).toBe(false);
    expect(other.signal.aborted).toBe(true);
    expect(report.directRunIds).not.toContain('initiator');
    expect(report.directRunIds).toContain('other');
    initiating.release();
    other.release();
  });

  it('cancels active tool calls and pending approvals for live conversations', async () => {
    const state = {
      status: 'awaiting_tool_approval',
      logicalRunId: 'tool-run',
      conversationId: 'tool-conversation',
      isCancelled: false,
    };
    mockConversationStates.set('tool-conversation', state);

    const report = await cancelAllRunningConversations({
      reason: 'Emergency test',
      timeoutMs: 0,
    });

    expect(state.isCancelled).toBe(true);
    expect(mockCancelAllToolCalls).toHaveBeenCalledWith('tool-conversation', new CallStopped('emergency'));
    expect(mockCancelAllToolCalls).toHaveBeenCalledWith('tool-run', new CallStopped('emergency'));
    expect(mockClearPendingApprovals).toHaveBeenCalledWith('tool-conversation');
    expect(report.conversationIds).toContain('tool-conversation');
  });

  it('isolates direct cancellation between workspaces', async () => {
    const first = await runWithWorkspace('emergency-workspace-a', () =>
      registerCancellableRun({ runId: 'workspace-a-run' }));
    const second = await runWithWorkspace('emergency-workspace-b', () =>
      registerCancellableRun({ runId: 'workspace-b-run' }));

    const report = await runWithWorkspace('emergency-workspace-a', () =>
      cancelAllRunningConversations({ reason: 'Emergency test', timeoutMs: 0 }));

    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(report.directRunIds).toContain('workspace-a-run');
    expect(report.directRunIds).not.toContain('workspace-b-run');
    first.release();
    second.release();
  });

  it('reports a Persona cancellation failure deterministically', async () => {
    mockListPersonaFlowDispatches.mockResolvedValueOnce([{
      id: 'persona-dispatch',
      personaId: 'persona-a',
      state: 'queued',
    }]);
    mockCancelPersonaFlowDispatchById.mockRejectedValueOnce(new Error('mailbox unavailable'));

    const report = await cancelAllRunningConversations({
      reason: 'Emergency test',
      timeoutMs: 0,
    });

    expect(report.failures).toContainEqual({
      kind: 'persona',
      id: 'persona-dispatch',
      error: 'mailbox unavailable',
    });
  });
});
