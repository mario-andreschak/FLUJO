/**
 * Tests for scheduler-global "exclusive" mode (issue #171).
 *
 * Canonical Exclusive waits for scheduler-wide idle without blocking later
 * starts. Super-Exclusive owns the run-lifetime start barrier; an automation
 * that runs ALONE has both. `nonExclusiveBehavior` (queue | skip | error, default queue) controls blocked ordinary starts.
 *
 * Orthogonal to the per-execution `overlapStrategy` (#121): exclusivity is
 * mutual exclusion ACROSS executions; overlap is a single execution vs itself.
 * A manual runNow and flow-event (chained) fires bypass the exclusive gate.
 * The encryption-locked guard still takes precedence over everything.
 *
 * Same harness as overlapStrategy.test.ts: storage is mocked in-memory below
 * the service, runFlow is mocked (and blockable) at the lazy-import boundary,
 * and the encryption lock helper is flippable.
 *
 * The tests wait for what the scheduler does (a run starting, a fire parking
 * behind a gate), never for a fixed time, so a loaded CI machine cannot
 * reorder them (#1626).
 */
import { SchedulerService } from '@/backend/services/scheduler';
import type { RunRecord } from '@/shared/types/plannedExecution';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';

// --- in-memory storage ----------------------------------------------------

const store = new Map<string, unknown>();

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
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

let pendingRuns: Array<(result: unknown) => void> = [];
let onRunStarted: Array<() => void> = [];
const runFlowMock = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (...args: unknown[]) => runFlowMock(...args),
}));

const loadConversationStateMock = jest.fn();
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: (...args: unknown[]) => loadConversationStateMock(...args),
}));

// --- encryption lock state (flippable) ------------------------------------

let locked = false;
jest.mock('@/utils/encryption/secure', () => ({
  isEncryptionLocked: jest.fn(async () => locked),
}));

const completedResult = {
  status: 'completed',
  outputText: 'All done',
  usage: undefined,
  messages: [],
  conversationId: 'x',
  sharedState: {},
};

const ALONE = { startRestriction: 'exclusive', superExclusive: true };
const input = (overrides: Record<string, unknown> = {}) => ({
  name: 'Exclusive test',
  enabled: true,
  flowId: 'flow-1',
  prompt: 'do the thing',
  trigger: { type: 'schedule' as const, cron: '0 9 * * *' },
  ...overrides,
});

const readRuns = (id: string) => (store.get(`planned-execution-runs/${id}`) as RunRecord[]) ?? [];

/** Make runFlow hang until the test releases the Nth call via pendingRuns[n]. */
const blockRunFlow = () =>
  runFlowMock.mockImplementation(
    () => new Promise(resolve => {
      pendingRuns.push(resolve as (r: unknown) => void);
      for (const wake of onRunStarted.splice(0)) wake();
    })
  );

/** Resolves once runFlow has been entered `count` times: those runs really started. */
const runsStarted = async (count: number) => {
  while (runFlowMock.mock.calls.length < count) {
    await new Promise<void>(wake => onRunStarted.push(wake));
  }
};

// The workspace start barrier lives in the cancellation coordinator, shared by
// every SchedulerService in this process.
type AdmissionBarriers = Map<string, { waiters: Set<unknown> }>;
const admissionBarriers = () =>
  (globalThis as { __flujoAdmissionBarriers?: AdmissionBarriers }).__flujoAdmissionBarriers;
const admissionWaiters = () =>
  Array.from(admissionBarriers()?.values() ?? []).reduce((sum, barrier) => sum + barrier.waiters.size, 0);

const nextTurn = () => new Promise(resolve => setImmediate(resolve));
/** Wait, one event-loop turn at a time, until the scheduler reaches a state. */
const until = async (reached: () => boolean) => {
  while (!reached()) await nextTurn();
};

describe('SchedulerService exclusive mode (#171)', () => {
  let scheduler: SchedulerService;

  /** Fires held back by an exclusive gate or the workspace start barrier. */
  const parked = () => {
    const operations = scheduler.inspectOperations([]);
    return operations.exclusiveWaiting + operations.blockedByExclusive + admissionWaiters();
  };
  const parkedFires = (count: number) => until(() => parked() >= count);
  /** Nothing running and nothing left waiting to run: a skipped or cancelled fire can no longer start. */
  const idle = () => until(() => {
    const operations = scheduler.inspectOperations([]);
    return operations.runningRuns === 0 && operations.overlapQueued === 0 && parked() === 0
      && !admissionBarriers()?.size;
  });

  beforeEach(() => {
    store.clear();
    runFlowMock.mockReset();
    loadConversationStateMock.mockReset().mockResolvedValue(undefined);
    pendingRuns = [];
    onRunStarted = [];
    locked = false;
    admissionBarriers()?.clear();
    scheduler = new SchedulerService();
  });

  afterEach(async () => {
    runFlowMock.mockResolvedValue(completedResult);
    for (const release of pendingRuns.splice(0)) release(completedResult);
    await idle();
  });

  it('runs an exclusive execution immediately when the scheduler is idle', async () => {
    blockRunFlow();
    const { execution: exc } = await scheduler.create(input({ name: 'exc', ...ALONE }));

    const p = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await runsStarted(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(scheduler.isRunning(exc!.id)).toBe(true);

    pendingRuns[0](completedResult);
    const r = await p;
    expect(r.status).toBe('completed');
    // The lock is released — a fresh non-exclusive execution is not blocked.
    expect(scheduler.getStatus(exc!).exclusiveHolderId).toBeUndefined();
  });

  it('queues an exclusive fire while another execution runs, then acquires at idle', async () => {
    blockRunFlow();
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));
    const { execution: exc } = await scheduler.create(input({ name: 'exc', ...ALONE }));

    const pn = scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    await runsStarted(1);

    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await parkedFires(1);
    // Exclusive can't start while the non-exclusive run is in flight.
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(scheduler.isRunning(exc!.id)).toBe(false);

    pendingRuns[0](completedResult);
    await pn;
    await runsStarted(2);
    // Scheduler drained to idle → the exclusive acquired the lock and ran.
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    expect(scheduler.getStatus(exc!).exclusiveHolderId).toBe(exc!.id);

    pendingRuns[1](completedResult);
    const re = await pe;
    expect(re.status).toBe('completed');
  });

  it("defers non-exclusive fires while an exclusive holds the lock (behavior 'queue')", async () => {
    blockRunFlow();
    const { execution: exc } = await scheduler.create(
      input({ name: 'exc', ...ALONE, nonExclusiveBehavior: 'queue' })
    );
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));

    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await runsStarted(1);

    const pn = scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    await parkedFires(1);
    // Non-exclusive is deferred, not run, while the exclusive lock is held.
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(scheduler.getStatus(normal!).blockedByExclusive).toBe(true);

    pendingRuns[0](completedResult);
    await pe;
    await runsStarted(2);
    // Lock released → the deferred non-exclusive fire runs.
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    pendingRuns[1](completedResult);
    const rn = await pn;
    expect(rn.status).toBe('completed');
  });

  it("skips non-exclusive fires while an exclusive holds the lock (behavior 'skip')", async () => {
    blockRunFlow();
    const { execution: exc } = await scheduler.create(
      input({ name: 'exc', ...ALONE, nonExclusiveBehavior: 'skip' })
    );
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));

    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await runsStarted(1);

    const rn = await scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    expect(rn.status).toBe('skipped');
    expect(rn.error).toContain('exclusive');
    // The exclusive is the only real run.
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await pe;
    await idle();
    // The skipped fire never ran, even after release.
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it("rejects non-exclusive fires while an exclusive holds the lock (behavior 'error')", async () => {
    blockRunFlow();
    const { execution: exc } = await scheduler.create(
      input({ name: 'exc', ...ALONE, nonExclusiveBehavior: 'error' })
    );
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));

    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await runsStarted(1);

    const rn = await scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    expect(rn.status).toBe('error');
    expect(rn.error).toContain('exclusive');
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await pe;
  });

  it('serializes two exclusive executions fired together (only one holds the lock)', async () => {
    blockRunFlow();
    const { execution: e1 } = await scheduler.create(input({ name: 'e1', ...ALONE }));
    const { execution: e2 } = await scheduler.create(input({ name: 'e2', ...ALONE }));

    const p1 = scheduler.fire(e1!, { kind: 'schedule', summary: 'x1' });
    await runsStarted(1);
    const p2 = scheduler.fire(e2!, { kind: 'schedule', summary: 'x2' });
    await parkedFires(1);
    // e1 holds the lock; e2 waits.
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(scheduler.getStatus(e1!).exclusiveHolderId).toBe(e1!.id);

    pendingRuns[0](completedResult);
    await p1;
    await runsStarted(2);
    // e1 released → e2 acquired.
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    expect(scheduler.getStatus(e2!).exclusiveHolderId).toBe(e2!.id);

    pendingRuns[1](completedResult);
    const r2 = await p2;
    expect(r2.status).toBe('completed');
  });

  it('gives a waiting exclusive the idle window before a blocked non-exclusive backlog', async () => {
    blockRunFlow();
    const { execution: normal } = await scheduler.create(
      input({ name: 'normal', overlapStrategy: 'parallel' })
    );
    const { execution: exc } = await scheduler.create(
      input({ name: 'exc', ...ALONE, nonExclusiveBehavior: 'queue' })
    );
    const { execution: other } = await scheduler.create(input({ name: 'other' }));

    const pn = scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    await runsStarted(1);

    // Exclusive fires while 'normal' runs → waits for idle.
    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await parkedFires(1);
    // A non-exclusive fires while the exclusive is WAITING → deferred (the
    // waiting exclusive counts as "active" so the scheduler drains toward idle).
    const po = scheduler.fire(other!, { kind: 'schedule', summary: 'o1' });
    await parkedFires(2);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await pn;
    await runsStarted(2);
    // Idle window went to the exclusive, NOT the blocked non-exclusive.
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    expect(scheduler.getStatus(exc!).exclusiveHolderId).toBe(exc!.id);

    pendingRuns[1](completedResult);
    await pe;
    await runsStarted(3);
    // Exclusive released → the blocked non-exclusive finally runs.
    expect(runFlowMock).toHaveBeenCalledTimes(3);

    pendingRuns[2](completedResult);
    const ro = await po;
    expect(ro.status).toBe('completed');
  });

  it('allows separate Unrestricted executions to run together', async () => {
    blockRunFlow();
    const { execution: first } = await scheduler.create(input({
      name: 'first',
      startRestriction: 'unrestricted',
    }));
    const { execution: second } = await scheduler.create(input({
      name: 'second',
      startRestriction: 'unrestricted',
    }));

    const firstRun = scheduler.fire(first!, { kind: 'schedule', summary: 'first' });
    const secondRun = scheduler.fire(second!, { kind: 'schedule', summary: 'second' });
    await runsStarted(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    pendingRuns[0](completedResult);
    pendingRuns[1](completedResult);
    await Promise.all([firstRun, secondRun]);
  });

  it('canonical Exclusive waits for idle but does not block a later ordinary start', async () => {
    blockRunFlow();
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));
    const { execution: exclusive } = await scheduler.create(input({
      name: 'canonical-exclusive',
      startRestriction: 'exclusive',
      superExclusive: false,
    }));
    const { execution: later } = await scheduler.create(input({ name: 'later' }));

    const normalRun = scheduler.fire(normal!, { kind: 'schedule', summary: 'normal' });
    await runsStarted(1);
    const exclusiveRun = scheduler.fire(exclusive!, { kind: 'schedule', summary: 'exclusive' });
    await parkedFires(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await normalRun;
    await runsStarted(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    expect(scheduler.getStatus(exclusive!).exclusiveHolderId).toBeUndefined();

    const laterRun = scheduler.fire(later!, { kind: 'schedule', summary: 'later' });
    await runsStarted(3);
    expect(runFlowMock).toHaveBeenCalledTimes(3);

    pendingRuns[1](completedResult);
    pendingRuns[2](completedResult);
    await Promise.all([exclusiveRun, laterRun]);
  });

  it('serializes concurrent Super-Exclusive contenders', async () => {
    blockRunFlow();
    const { execution: first } = await scheduler.create(input({
      name: 'first-super-exclusive',
      startRestriction: 'unrestricted',
      superExclusive: true,
    }));
    const { execution: second } = await scheduler.create(input({
      name: 'second-super-exclusive',
      startRestriction: 'unrestricted',
      superExclusive: true,
    }));

    // Fired together, either contender may win the barrier; the other waits.
    const firstRun = scheduler.fire(first!, { kind: 'schedule', summary: 'first' });
    const secondRun = scheduler.fire(second!, { kind: 'schedule', summary: 'second' });
    await runsStarted(1);
    await parkedFires(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    pendingRuns[0](completedResult);
    await runsStarted(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    pendingRuns[1](completedResult);
    await expect(firstRun).resolves.toMatchObject({ status: 'completed' });
    await expect(secondRun).resolves.toMatchObject({ status: 'completed' });
  });

  it.each(['unrestricted', 'singleton', 'exclusive'] as const)(
    'Super-Exclusive blocks a later %s start until its run finishes',
    async (startRestriction) => {
      blockRunFlow();
      const { execution: blocker } = await scheduler.create(input({
        name: 'super-exclusive',
        startRestriction: 'unrestricted',
        superExclusive: true,
        nonExclusiveBehavior: 'queue',
      }));
      const { execution: candidate } = await scheduler.create(input({
        name: `candidate-${startRestriction}`,
        startRestriction,
      }));

      const blockerRun = scheduler.fire(blocker!, { kind: 'schedule', summary: 'blocker' });
      await runsStarted(1);
      const candidateRun = scheduler.fire(candidate!, { kind: 'schedule', summary: 'candidate' });
      await parkedFires(1);
      expect(runFlowMock).toHaveBeenCalledTimes(1);

      pendingRuns[0](completedResult);
      await blockerRun;
      await runsStarted(2);
      expect(runFlowMock).toHaveBeenCalledTimes(2);

      pendingRuns[1](completedResult);
      await candidateRun;
    },
  );

  it('the encryption-locked guard takes precedence over exclusive gating', async () => {
    const { execution: exc } = await scheduler.create(input({ ...ALONE }));
    locked = true;

    const record = await scheduler.fire(exc!, { kind: 'mcp-poll', summary: 'S' });
    expect(record.status).toBe('skipped');
    expect(record.error).toBe('encryption locked');
    expect(runFlowMock).not.toHaveBeenCalled();
    locked = false;
  });

  it('keeps every exclusive start past the former wait-queue limit', async () => {
    blockRunFlow();
    const { execution: normal } = await scheduler.create(
      input({ name: 'normal', overlapStrategy: 'parallel' })
    );
    const { execution: exc } = await scheduler.create(input({ name: 'exc', ...ALONE }));

    await scheduler.queueFire(normal!, { kind: 'schedule', summary: 'busy' });
    await runsStarted(1);
    for (let i = 0; i <= 50; i++) {
      await scheduler.queueFire(exc!, { kind: 'schedule', summary: `e${i}` });
    }
    await parkedFires(51);
    expect(scheduler.getStatus(exc!).waitingStarts).toBe(51);
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('releases the lock when the exclusive run finishes (a later non-exclusive is not blocked)', async () => {
    blockRunFlow();
    const { execution: exc } = await scheduler.create(input({ name: 'exc', ...ALONE }));
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));

    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await runsStarted(1);
    pendingRuns[0](completedResult);
    await pe;
    await idle();

    // Lock cleared → a non-exclusive fire runs straight away.
    const pn = scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    await runsStarted(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    expect(scheduler.getStatus(normal!).blockedByExclusive).toBe(false);

    pendingRuns[1](completedResult);
    const rn = await pn;
    expect(rn.status).toBe('completed');
  });

  it('does NOT gate flow-event (chained) fires — they run despite the exclusive lock', async () => {
    blockRunFlow();
    const { execution: exc } = await scheduler.create(
      input({ name: 'exc', ...ALONE, nonExclusiveBehavior: 'queue' })
    );
    const { execution: chained } = await scheduler.create(input({ name: 'chained' }));

    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await runsStarted(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    // A flow-event fire is emitted synchronously as another run finishes;
    // gating it could deadlock the chain, so it bypasses the exclusive lock.
    const pc = scheduler.fire(chained!, { kind: 'flow-event', summary: 'chain', chainDepth: 1 });
    await runsStarted(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    pendingRuns[0](completedResult);
    pendingRuns[1](completedResult);
    const [re, rc] = await Promise.all([pe, pc]);
    expect(re.status).toBe('completed');
    expect(rc.status).toBe('completed');
  });

  it('a manual runNow bypasses the exclusive lock (hard override)', async () => {
    blockRunFlow();
    const { execution: exc } = await scheduler.create(
      input({ name: 'exc', ...ALONE, nonExclusiveBehavior: 'queue' })
    );
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));

    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await runsStarted(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    // Explicit user action: starts immediately despite the exclusive lock.
    const manual = scheduler.runNow(normal!.id);
    await runsStarted(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    pendingRuns[0](completedResult);
    pendingRuns[1](completedResult);
    await pe;
    const { record } = await manual;
    expect(record?.status).toBe('completed');
  });

  it('rejects an invalid exclusive / nonExclusiveBehavior at create time', async () => {
    const bad = await scheduler.create({ ...input(), exclusive: 'yes' } as Parameters<typeof scheduler.create>[0]);
    expect(bad.execution).toBeUndefined();
    expect(bad.error).toMatch(/Exclusive/);

    const bad2 = await scheduler.create(
      input({ ...ALONE, nonExclusiveBehavior: 'nope' as unknown as 'queue' })
    );
    expect(bad2.execution).toBeUndefined();
    expect(bad2.error).toMatch(/other triggers/);
  });

  it('keeps exclusive waiters through a global pause and resumes them in place', async () => {
    blockRunFlow();
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));
    const { execution: exc } = await scheduler.create(input({ name: 'exc', ...ALONE }));

    const pn = scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    await runsStarted(1);
    const pe = scheduler.fire(exc!, { kind: 'schedule', summary: 'e1' });
    await parkedFires(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    await scheduler.setPaused(true);
    pendingRuns[0](completedResult);
    await pn;
    await nextTurn();
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(scheduler.getStatus(exc!).waitingStarts).toBe(1);

    await scheduler.setPaused(false);
    await runsStarted(2);
    pendingRuns[1](completedResult);
    expect((await pe).status).toBe('completed');
  });

  it('treats a run waiting for a person as idle, and waits for a resumed post-approval run before starting an Exclusive automation', async () => {
    let convId = '';
    let convState: Record<string, unknown> = {
      status: 'awaiting_tool_approval',
      messages: [],
      pendingToolCalls: [{ id: 'call-1', type: 'function', function: { name: 'send_email', arguments: '{}' } }],
    };
    loadConversationStateMock.mockImplementation(async (id: string) => (
      id === convId ? { conversationId: convId, ...convState } : undefined
    ));

    runFlowMock.mockImplementationOnce(async (flowInput: { conversationId: string }) => {
      convId = flowInput.conversationId;
      return {
        status: 'awaiting_tool_approval',
        outputText: '',
        messages: [],
        conversationId: convId,
        pendingToolCalls: convState.pendingToolCalls,
        sharedState: { conversationId: convId, ...convState },
      };
    });
    const { execution: normal } = await scheduler.create(input({ name: 'normal' }));
    const { execution: exc } = await scheduler.create(input({ name: 'exc', startRestriction: 'exclusive' }));

    const paused = await scheduler.fire(normal!, { kind: 'schedule', summary: 'n1' });
    expect(paused.status).toBe('needs_approval');
    expect(scheduler.inspectOperations([]).runningRuns).toBe(0);

    // While normal only waits for a person, an Exclusive automation can start immediately.
    runFlowMock.mockResolvedValueOnce(completedResult);
    const duringWait = await scheduler.fire(exc!, { kind: 'schedule', summary: 'e-while-asking' });
    expect(duringWait.status).toBe('completed');
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    // Person answers: conversation transitions to 'running' (tracked only in scheduler.open with asks: false).
    convState = { ...convState, status: 'running', pendingToolCalls: [] };
    touchConversationsInIndex([convId]);
    await until(() => scheduler.inspectOperations([]).runningRuns === 1);

    runFlowMock.mockResolvedValueOnce(completedResult);
    const duringResume = scheduler.fire(exc!, { kind: 'schedule', summary: 'e-while-resumed' });
    await parkedFires(1);
    expect(runFlowMock).toHaveBeenCalledTimes(2);

    // Resumed run finishes -> followQuestion removes it from open and drains exclusive.
    convState = { ...convState, status: 'completed', pendingToolCalls: [], messages: [{ role: 'assistant', content: 'done' }] };
    touchConversationsInIndex([convId]);
    const afterResume = await duringResume;
    expect(afterResume.status).toBe('completed');
    expect(runFlowMock).toHaveBeenCalledTimes(3);
  });
});
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: async (
    _id: string,
    task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>,
  ) => task({ assertOwned: async () => undefined }),
}));
