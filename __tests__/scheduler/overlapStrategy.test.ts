/**
 * Tests for the configurable trigger overlap behavior (issue #121).
 *
 * When a trigger fires while a previous run for the SAME execution is still in
 * flight, `overlapStrategy` decides what happens:
 *   - 'skip'     — record a `skipped` run only when the person chose it.
 *   - 'error'    — record an `error` run, don't run.
 *   - 'parallel' — run concurrently; overlapping runs are allowed.
 *   - 'queue'    — defer the fire (FIFO) and run it once the current one ends.
 * Missing policy defaults to queue, and manual `runNow` always joins that line.
 * The encryption-locked guard
 * still takes precedence over every strategy.
 *
 * Storage is mocked in-memory (below the service, so envelope/ring-buffer/state
 * logic runs through real code); runFlow is mocked at the boundary the service
 * lazy-imports; and the encryption lock helper is mocked so we can flip it.
 */
import { SchedulerService } from '@/backend/services/scheduler';
import { StorageKey } from '@/shared/types/storage';
import type { RunRecord } from '@/shared/types/plannedExecution';
import { nextTurn, waitUntil } from '../helpers/waitFor';

// --- in-memory storage ----------------------------------------------------

const store = new Map<string, unknown>();

jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key: string, defaultValue: unknown) =>
    store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : defaultValue
  ),
  saveItem: jest.fn(async (key: string, value: unknown) => {
    store.set(key, JSON.parse(JSON.stringify(value)));
  }),
  clearItem: jest.fn(async (key: string) => {
    store.delete(key);
  }),
}));

// --- runFlow mock (blockable) ---------------------------------------------

/** Resolvers for each in-flight runFlow call, so a test can control timing. */
let pendingRuns: Array<(result: unknown) => void> = [];
const runFlowMock = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (...args: unknown[]) => runFlowMock(...args),
}));

// The mcp-event trigger subscribes when armed; these tests only exercise fire().
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    pinServer: jest.fn(),
    unpinServer: jest.fn(),
    isServerDisabled: jest.fn(async () => false),
    getClient: jest.fn(() => undefined),
    forceReconnect: jest.fn(async () => ({ success: true })),
    subscribeServerEvent: jest.fn(async () => ({ id: 'sub', refreshBefore: null })),
  },
}));

// --- encryption lock state (flippable) ------------------------------------

let locked = false;
jest.mock('@/utils/encryption/secure', () => ({
  isEncryptionLocked: jest.fn(async () => locked),
}));

const mockRecordStatisticsEvent = jest.fn();
jest.mock('@/backend/services/statistics', () => ({
  classifySchedulerSkip: jest.fn(() => 'unknown'),
  createStatisticsEvent: jest.fn((event: Record<string, unknown>) => event),
  recordStatisticsEvent: jest.fn((event: Record<string, unknown>) => {
    const result = mockRecordStatisticsEvent(event);
    mockNotifyProgress();
    return result;
  }),
}));

const completedResult = {
  status: 'completed',
  outputText: 'All done',
  usage: undefined,
  messages: [],
  conversationId: 'x',
  sharedState: {},
};

const input = (overrides: Record<string, unknown> = {}) => ({
  name: 'Overlap test',
  enabled: true,
  flowId: 'flow-1',
  prompt: 'do the thing',
  trigger: { type: 'schedule' as const, cron: '0 9 * * *' },
  ...overrides,
});

const readRuns = (id: string) => (store.get(`planned-execution-runs/${id}`) as RunRecord[]) ?? [];


/** Wakes `until` whenever the service starts a run or records a fire. */
let progressWaiters: Array<() => void> = [];
function mockNotifyProgress() {
  for (const wake of progressWaiters.splice(0)) wake();
}

/** Resolves once the service under test has done what `condition` checks for. */
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await new Promise<void>(resolve => progressWaiters.push(resolve));
}
const runsStarted = (count: number) => until(() => runFlowMock.mock.calls.length >= count);
const firesQueued = (count: number) => until(() => mockRecordStatisticsEvent.mock.calls
  .filter(([event]) => event.type === 'scheduler.fire' && event.outcome === 'queued').length >= count);

/**
 * A run that must not happen would start before the scheduler settles what it
 * was waiting on: wait for that settlement, or for the extra run, whichever
 * comes first, then check the count.
 */
const settledOrStarted = (settled: Promise<unknown>, runs: number) =>
  Promise.race([settled, runsStarted(runs)]);

/** Make runFlow hang until the test releases the Nth call via pendingRuns[n]. */
const blockRunFlow = () =>
  runFlowMock.mockImplementation(() => {
    const run = new Promise(resolve => pendingRuns.push(resolve as (r: unknown) => void));
    mockNotifyProgress();
    return run;
  });

describe('SchedulerService overlap strategy (#121)', () => {
  let scheduler: SchedulerService;

  beforeEach(() => {
    store.clear();
    runFlowMock.mockReset();
    pendingRuns = [];
    progressWaiters = [];
    locked = false;
    mockRecordStatisticsEvent.mockReset();
    scheduler = new SchedulerService();
  });

  it('defaults to a durable FIFO line when no overlap strategy is set', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input());

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    expect(scheduler.isRunning(execution!.id)).toBe(true);
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(store.get('scheduler_start_line')).toMatchObject({
      starts: [expect.objectContaining({ runId: expect.any(String), payload: { kind: 'schedule', summary: 'first' } })],
    });

    const p2 = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    await firesQueued(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(store.get('scheduler_start_line')).toMatchObject({
      starts: [
        expect.objectContaining({ payload: { kind: 'schedule', summary: 'first' } }),
        expect.objectContaining({ payload: { kind: 'schedule', summary: 'second' } }),
      ],
    });

    pendingRuns[0](completedResult);
    expect((await p1).status).toBe('completed');
    await runsStarted(2);
    pendingRuns[1](completedResult);
    expect((await p2).status).toBe('completed');
    expect(store.get('scheduler_start_line')).toMatchObject({ starts: [] });
    expect(scheduler.isRunning(execution!.id)).toBe(false);
  });

  it('recovers the durable line in order after restart', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input());
    const queuedAt = new Date().toISOString();
    store.set('scheduler_start_line', {
      version: 1,
      nextSequence: 3,
      starts: [
        { schemaVersion: 1, id: 'start-first', sequence: 1, execution, payload: { kind: 'schedule', summary: 'first' }, runId: 'run-first', bypassOverlap: false, queuedAt },
        { schemaVersion: 1, id: 'start-second', sequence: 2, execution, payload: { kind: 'schedule', summary: 'second' }, runId: 'run-second', bypassOverlap: false, queuedAt },
      ],
    });

    scheduler = new SchedulerService();
    await scheduler.start();
    await runsStarted(1);
    await firesQueued(1);
    expect(scheduler.getStatus(execution!)).toMatchObject({ waitingStarts: 1, oldestWaitingAt: queuedAt });

    pendingRuns[0](completedResult);
    await runsStarted(2);
    pendingRuns[1](completedResult);
    await waitUntil(() => (store.get('scheduler_start_line') as { starts: unknown[] }).starts.length === 0);
    expect(readRuns(execution!.id).map(record => record.triggerSummary)).toEqual(['first', 'second']);
  });

  it('enforces Singleton through the configured non-parallel overlap policy', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({
      startRestriction: 'singleton',
      overlapStrategy: 'skip',
    }));

    const first = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    const second = await scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });

    expect(second.status).toBe('skipped');
    expect(second.error).toBe('Previous run still in progress');
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await first;
    expect(scheduler.isRunning(execution!.id)).toBe(false);
  });

  it('never skips an event a sender was told arrived, even on the skip setting', async () => {
    blockRunFlow();
    const trigger = { type: 'mcp-event' as const, serverName: 'chat', eventName: 'message.received', secret: '' };
    const { execution } = await scheduler.create(input({ trigger, overlapStrategy: 'skip' }));

    const first = scheduler.fire(execution!, { kind: 'mcp-event', summary: 'first' });
    await runsStarted(1);
    const second = scheduler.fire(execution!, { kind: 'mcp-event', summary: 'second' });
    await settledOrStarted(Promise.race([second, waitUntil(() => scheduler.inspectOperations([]).overlapQueued === 1)]), 2);
    expect(scheduler.inspectOperations([]).overlapQueued).toBe(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await first;
    await runsStarted(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    pendingRuns[1](completedResult);
    expect((await second).status).toBe('completed');
  });

  it('generates a signing secret and requires a server and event', async () => {
    const trigger = { type: 'mcp-event' as const, serverName: 'chat', eventName: 'message.received', secret: '' };
    const { execution } = await scheduler.create(input({ trigger, enabled: false }));
    expect((execution!.trigger as { secret: string }).secret).toMatch(/^whsec_/);
    const invalid = await scheduler.create(input({ trigger: { ...trigger, eventName: '' }, enabled: false }));
    expect(invalid.error).toMatch(/server and event/);
  });

  it("'error' records an error run for the overlapping fire and does not run it", async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'error' }));

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);

    const second = await scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    expect(second.status).toBe('error');
    expect(second.error).toBe('Overlapping run rejected (overlapStrategy=error)');
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await p1;

    const statuses = readRuns(execution!.id).map(r => r.status).sort();
    expect(statuses).toEqual(['completed', 'error']);
  });

  it("'parallel' runs concurrent fires and tracks them all (earliest runningSince)", async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'parallel' }));

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    const p2 = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    await runsStarted(2);

    // Both runs are actually in flight.
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    const status = scheduler.getStatus(execution!);
    expect(status.running).toBe(true);
    expect(status.runningSince).toBeTruthy();

    pendingRuns[0](completedResult);
    pendingRuns[1](completedResult);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe('completed');
    expect(r2.status).toBe('completed');
    // Both cleaned up.
    expect(scheduler.isRunning(execution!.id)).toBe(false);
    expect(readRuns(execution!.id)).toHaveLength(2);
  });

  it("'queue' keeps the order of arrival when the checks of an earlier fire take longer", async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'queue' }));
    const first = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);

    const load = scheduler.get.bind(scheduler);
    let finishCheck = () => {};
    const checked = new Promise<void>(resolve => { finishCheck = resolve; });
    jest.spyOn(scheduler, 'get').mockImplementationOnce(async id => { await checked; return load(id); });
    const second = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    const third = scheduler.fire(execution!, { kind: 'schedule', summary: 'third' });
    await firesQueued(1);
    finishCheck();
    await firesQueued(2);

    pendingRuns[0](completedResult);
    await first;
    await runsStarted(2);
    pendingRuns[1](completedResult);
    expect((await Promise.race([second, third])).triggerSummary).toBe('second');
    await runsStarted(3);
    pendingRuns[2](completedResult);
    expect((await third).triggerSummary).toBe('third');
  });

  it("'queue' defers overlapping fires and runs them FIFO after the current one", async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'queue' }));

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    const p2 = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    const p3 = scheduler.fire(execution!, { kind: 'schedule', summary: 'third' });
    await firesQueued(2);

    // Only the first is running; the other two are queued.
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(mockRecordStatisticsEvent.mock.calls.map(([event]) => event)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'scheduler.fire',
          runId: expect.any(String),
          outcome: 'fired',
          conversationId: expect.any(String),
          plannedExecution: { id: execution!.id, name: execution!.name },
        }),
        expect.objectContaining({
          type: 'scheduler.fire',
          runId: expect.any(String),
          outcome: 'queued',
          plannedExecution: { id: execution!.id, name: execution!.name },
        }),
      ]),
    );

    pendingRuns[0](completedResult);
    const r1 = await p1;
    await runsStarted(2);
    // Second dequeued and now running.
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    pendingRuns[1](completedResult);
    const r2 = await p2;
    await runsStarted(3);
    // Third dequeued and now running.
    expect(runFlowMock).toHaveBeenCalledTimes(3);

    pendingRuns[2](completedResult);
    const r3 = await p3;

    expect(r1.triggerSummary).toBe('first');
    expect(r2.triggerSummary).toBe('second');
    expect(r3.triggerSummary).toBe('third');
    [r1, r2, r3].forEach(r => expect(r.status).toBe('completed'));
    expect(mockRecordStatisticsEvent.mock.calls.filter(
      ([event]) => event.type === 'scheduler.fire' && event.outcome === 'fired'
    )).toHaveLength(3);
    expect(mockRecordStatisticsEvent.mock.calls.filter(
      ([event]) => event.type === 'scheduler.fire' && event.outcome === 'queued'
    )).toHaveLength(2);
    expect(scheduler.isRunning(execution!.id)).toBe(false);
  });

  it("'queue' keeps every fire after the former queue-depth cap", async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'queue' }));

    void scheduler.fire(execution!, { kind: 'schedule', summary: 'running' });
    await runsStarted(1);
    for (let i = 0; i < 51; i++) {
      void scheduler.fire(execution!, { kind: 'schedule', summary: `q${i}` });
    }
    await firesQueued(51);

    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(readRuns(execution!.id)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 'skipped', error: expect.stringContaining('queue full') })]),
    );
    expect((store.get('scheduler_start_line') as { starts: unknown[] }).starts).toHaveLength(52);
  });

  it('Run now always starts or joins the durable line, even when skip was chosen', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'skip' }));

    const scheduled = scheduler.fire(execution!, { kind: 'schedule', summary: 'scheduled' });
    await runsStarted(1);
    const firstManual = await scheduler.queueRunNow(execution!.id);
    const secondManual = await scheduler.queueRunNow(execution!.id);

    expect(firstManual).toMatchObject({ queued: true, runId: expect.any(String), queuedAt: expect.any(String) });
    expect(secondManual).toMatchObject({ queued: true, runId: expect.any(String), queuedAt: expect.any(String) });
    await firesQueued(2);
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(scheduler.getStatus(execution!)).toMatchObject({ waitingStarts: 2, oldestWaitingAt: expect.any(String) });

    pendingRuns[0](completedResult);
    await scheduled;
    await runsStarted(2);
    pendingRuns[1](completedResult);
    await runsStarted(3);
    pendingRuns[2](completedResult);
    await waitUntil(() => scheduler.getStatus(execution!).waitingStarts === 0);
    expect(runFlowMock).toHaveBeenCalledTimes(3);
  });

  it('the encryption-locked guard takes precedence over the overlap strategy', async () => {
    const { execution } = await scheduler.create(input({ overlapStrategy: 'error' }));
    locked = true;

    const record = await scheduler.fire(execution!, { kind: 'schedule', summary: 'S' });

    // Not an overlap 'error' — the encryption guard wins and skips.
    expect(record.status).toBe('skipped');
    expect(record.error).toBe('encryption locked');
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid overlapStrategy at create time', async () => {
    const result = await scheduler.create(
      input({ overlapStrategy: 'sometimes' as unknown as 'skip' })
    );
    expect(result.execution).toBeUndefined();
    expect(result.error).toMatch(/Overlap strategy/);
  });

  // --- lifecycle vs. the overlap queue (issue #122) -----------------------

  it('delete while queued: no zombie run, storage stays deleted, awaiter resolves skipped', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'queue' }));
    const id = execution!.id;

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    const p2 = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    await firesQueued(1);
    // Only the first is running; the second is queued.
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    const deleted = await scheduler.delete(id);
    expect(deleted).toMatchObject({ success: true, undoId: expect.any(String) });
    expect(scheduler.inspectOperations([]).overlapQueued).toBe(0);

    // Release the in-flight run; its finally → drainQueue must NOT re-fire the
    // queued fire for the just-deleted execution.
    pendingRuns[0](completedResult);
    await p1;
    await settledOrStarted(p2, 2);

    // The queued fire never ran.
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    // The running copy finishes into history even though the card is already gone.
    expect(store.has(`planned-execution-runs/${id}`)).toBe(true);
    await expect(scheduler.restoreDeleted(deleted.undoId!)).resolves.toMatchObject({
      success: true,
      execution: { id },
    });
    // The queued awaiter settled skipped (never hangs).
    const r2 = await p2;
    expect(r2.status).toBe('skipped');
    expect(r2.error).toBe('execution deleted');
  });

  it('shows starts that arrive while paused with their waiting time', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'queue' }));
    await scheduler.setPaused(true);

    const queued = scheduler.fire(execution!, { kind: 'schedule', summary: 'while paused' });
    await waitUntil(() => (store.get('scheduler_start_line') as { starts?: unknown[] } | undefined)?.starts?.length === 1);
    expect(scheduler.getStatus(execution!)).toMatchObject({
      waitingStarts: 1,
      oldestWaitingAt: expect.any(String),
    });
    expect(runFlowMock).not.toHaveBeenCalled();

    await scheduler.setPaused(false);
    await runsStarted(1);
    pendingRuns[0](completedResult);
    expect((await queued).status).toBe('completed');
  });

  it('pause keeps queued work and resumes it in place', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'queue' }));

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    const p2 = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    await firesQueued(1);

    await scheduler.setPaused(true);
    expect(scheduler.inspectOperations([]).overlapQueued).toBe(1);
    pendingRuns[0](completedResult);
    await p1;
    await nextTurn();
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    await scheduler.setPaused(false);
    await runsStarted(2);
    pendingRuns[1](completedResult);
    expect((await p2).status).toBe('completed');
  });

  it('drainQueue re-checks existence (defense-in-depth) and never runs a vanished execution', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(input({ overlapStrategy: 'queue' }));
    const id = execution!.id;

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    const p2 = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    await firesQueued(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    // Simulate the raced case: the execution disappears from storage WITHOUT
    // going through delete() (so this.queued still holds the deferred fire).
    // The drainQueue re-check must catch it before re-entering fire().
    store.set(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: [] });

    pendingRuns[0](completedResult);
    await p1;
    await settledOrStarted(p2, 2);

    // drainQueue reloaded get(id) → null → resolved skipped, no re-fire.
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    const r2 = await p2;
    expect(r2.status).toBe('skipped');
    expect(r2.error).toBe('execution deleted');
  });

  it('update keeps queued work and runs it with the latest settings', async () => {
    blockRunFlow();
    const { execution } = await scheduler.create(
      input({ overlapStrategy: 'queue', prompt: 'OLD' })
    );
    const id = execution!.id;

    const p1 = scheduler.fire(execution!, { kind: 'schedule', summary: 'first' });
    await runsStarted(1);
    const p2 = scheduler.fire(execution!, { kind: 'schedule', summary: 'second' });
    await firesQueued(1);

    await scheduler.update(id, { prompt: 'NEW' });
    expect(scheduler.inspectOperations([]).overlapQueued).toBe(1);
    pendingRuns[0](completedResult);
    await p1;
    await runsStarted(2);
    expect(runFlowMock.mock.calls[1][0].prompt).toContain('NEW');
    pendingRuns[1](completedResult);
    expect((await p2).status).toBe('completed');
  });
});
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: async (
    _id: string,
    task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>,
  ) => task({ assertOwned: async () => undefined }),
}));
