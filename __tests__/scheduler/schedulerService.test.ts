import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
afterEach(async () => {
  // fire() queues statistics independently of its result. Finish those writes
  // while the private profile and data root still belong to this test.
  const { flushStatisticsEvents } = await import('@/backend/services/statistics');
  await flushStatisticsEvents();
  await privateFixture?.restore();
});
/**
 * Tests for the SchedulerService (Planned Executions #10).
 *
 * The storage layer is mocked with an in-memory map (below the service, so the
 * envelope/ring-buffer/state logic runs through real code), and runFlow is
 * mocked at the module boundary the service lazy-imports. Croner is real; all
 * schedules used here fire far in the future, so nothing fires by timer during
 * a test — fires are driven via runNow()/reconcile() (catch-up).
 */
import { SchedulerService } from '@/backend/services/scheduler';
import { restoreTrashItem } from '@/backend/services/trash';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { waitingSaves } from '@/utils/durableSave';
import { waitUntil } from '../helpers/waitFor';
import { loadItem } from '@/utils/storage/backend';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import type {
  PlannedExecutionsFile,
  PlannedExecutionState,
  RunRecord,
} from '@/shared/types/plannedExecution';

// --- in-memory storage --------------------------------------------------

const store = new Map<string, unknown>();
let diskFull = false;

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
  loadItem: jest.fn(async (key: string, defaultValue: unknown) =>
    store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : defaultValue
  ),
  saveItem: jest.fn(async (key: string, value: unknown) => {
    if (diskFull && key.startsWith('planned-execution-runs/')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    store.set(key, JSON.parse(JSON.stringify(value)));
  }),
  clearItem: jest.fn(async (key: string) => {
    store.delete(key);
  }),
}));

// --- runFlow mock ---------------------------------------------------------

const runFlowMock = jest.fn();
const checkConditionMock = jest.fn();
jest.mock('@/backend/services/scheduler/triggers/llmGate', () => ({
  DEFAULT_MAX_CALLS_PER_DAY: 500,
  evaluateTriggerAiGate: (...args: unknown[]) => checkConditionMock(...args),
}));
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (...args: unknown[]) => runFlowMock(...args),
}));

const completedResult = {
  status: 'completed',
  outputText: 'All done',
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0, byNode: {} },
  messages: [],
  conversationId: 'x',
  sharedState: {},
};

// --- helpers ----------------------------------------------------------------

const scheduleInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'Daily digest',
  enabled: true,
  flowId: 'flow-1',
  prompt: 'Summarize the news',
  trigger: { type: 'schedule' as const, cron: '0 9 * * *' },
  ...overrides,
});

const readFile = () => store.get('planned_executions') as PlannedExecutionsFile | undefined;
const readRuns = (id: string) => (store.get(`planned-execution-runs/${id}`) as RunRecord[]) ?? [];
const readState = (id: string) => store.get(`planned-execution-state/${id}`) as PlannedExecutionState | undefined;

describe('SchedulerService', () => {
  let scheduler: SchedulerService;

  beforeEach(async () => {
    store.clear();
    diskFull = false;
    runFlowMock.mockReset();
    runFlowMock.mockResolvedValue(completedResult);
    checkConditionMock.mockReset().mockResolvedValue({ fire: true, reason: 'condition met' });
    scheduler = new SchedulerService();
    privateFixture = await installPrivateProfileFixture(metadata => { store.set('encryption_key', metadata); });
});

  it('lists the automations with their next run before it has started, and tells the pages once they are armed', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    await scheduler.create(scheduleInput({ name: 'Off', enabled: false }));
    const restarted = new SchedulerService();
    const [daily, off] = await restarted.list();
    expect(daily.status).toMatchObject({ armed: false, notArmedReason: 'starting', nextRun: scheduler.getStatus(execution!).nextRun });
    expect(off.status).toMatchObject({ armed: false, notArmedReason: 'disabled' });

    const heard: string[] = [];
    const stop = followWorkspaceChanges((topic) => heard.push(topic));
    await restarted.start();
    stop();
    expect(heard).toContain('automations');
    const [armed] = await restarted.list();
    expect(armed.status).toMatchObject({ armed: true, notArmedReason: undefined });

    await restarted.setPaused(true);
    expect((await new SchedulerService().list())[0].status.notArmedReason).toBe('paused');
  });

  it('starts many automations with a few looks at their file, not one for each', async () => {
    for (let number = 0; number < 40; number++) await scheduler.create(scheduleInput({ name: `Automation ${number}` }));
    jest.mocked(loadItem).mockClear();
    const restarted = new SchedulerService();
    await restarted.start();
    expect((await restarted.list()).filter(({ status }) => status.armed)).toHaveLength(40);
    expect(jest.mocked(loadItem).mock.calls.filter(([key]) => key === 'planned_executions').length).toBeLessThan(15);
  });

  it('creates an execution, persists the envelope, and arms the schedule', async () => {
    const { execution, error } = await scheduler.create(scheduleInput());
    expect(error).toBeUndefined();
    expect(execution?.id).toBeTruthy();

    const file = readFile();
    expect(file?.executions).toHaveLength(1);
    expect(file?.paused).toBe(false);

    const status = scheduler.getStatus(execution!);
    expect(status.armed).toBe(true);
    expect(status.nextRun).toBeTruthy();

    // A fresh schedule primes the catch-up baseline without firing.
    expect(readState(execution!.id)?.lastScheduledFireAt).toBeTruthy();
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it.each(['schedule', 'schedule-catchup', 'webhook', 'file', 'mcp-poll', 'url-watch', 'flow-event'] as const)(
    'rejects a %s event before starting the automation',
    async kind => {
      const { execution } = await scheduler.create(scheduleInput({
        aiGate: { mode: 'llm-gate', modelId: 'checker', condition: 'urgent only' },
        emergency: true,
      }));
      checkConditionMock.mockResolvedValue({ fire: false, reason: 'not urgent' });
      const record = await scheduler.fire(execution!, { kind, summary: 'An event', context: { priority: 'low' } });
      expect(record).toMatchObject({ status: 'skipped', conditionRejected: true });
      expect(record.error).toContain('not urgent');
      expect(runFlowMock).not.toHaveBeenCalled();
      expect(checkConditionMock).toHaveBeenCalledWith(
        expect.objectContaining({ kind, context: { priority: 'low' } }),
        execution!.aiGate, undefined,
      );
      expect(readRuns(execution!.id)).toHaveLength(1);
    },
  );

  it('says a run finished only when its row is stored, once, and lets automations change meanwhile', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    diskFull = true;
    let finished = false;
    const run = scheduler.runNow(execution!.id).then(result => { finished = true; return result; });
    await waitUntil(() => waitingSaves().some(save => save.kind === 'automation' && save.problem === 'full'));
    const { execution: other } = await scheduler.create(scheduleInput({ name: 'Another' }));
    expect(other).toBeTruthy();
    expect(finished).toBe(false);

    diskFull = false;
    const { record } = await run;
    expect(record?.status).toBe('completed');
    expect(readRuns(execution!.id).map(row => row.runId)).toEqual([record!.runId]);
    expect(waitingSaves()).toEqual([]);
  });

  it('answers a fire that starts nothing at once, and stores its row when there is space again', async () => {
    const { execution } = await scheduler.create(scheduleInput({ aiGate: { mode: 'llm-gate', modelId: 'checker', condition: 'ready' } }));
    checkConditionMock.mockResolvedValue({ fire: false, reason: 'not ready' });
    diskFull = true;
    const record = await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(record.status).toBe('skipped');
    expect(readRuns(execution!.id)).toEqual([]);
    diskFull = false;
    await waitUntil(() => readRuns(execution!.id).length === 1);
  });

  it('starts work only after a yes, and preserves Run now as an explicit override', async () => {
    const { execution } = await scheduler.create(scheduleInput({
      aiGate: { mode: 'flow-gate', flowId: 'checker', condition: 'ready' },
    }));
    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).toBe('completed');
    checkConditionMock.mockRejectedValue(new Error('checker unavailable'));
    expect((await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' })).status).toBe('error');
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    const manual = await scheduler.runNow(execution!.id);
    expect(manual.record?.status).toBe('completed');
    expect(checkConditionMock).toHaveBeenCalledTimes(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);
  });

  it('persists the daily allowance and permits clearing the condition with null', async () => {
    const { execution } = await scheduler.create(scheduleInput({
      aiGate: { mode: 'llm-gate', modelId: 'checker', condition: 'ready', maxCallsPerDay: 1 },
    }));
    await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    const limited = await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(limited.error).toMatch(/budget reached/);
    expect(checkConditionMock).toHaveBeenCalledTimes(1);
    expect(readState(execution!.id)?.llmCallsCount).toBe(1);
    const updated = await scheduler.update(execution!.id, { aiGate: null });
    expect(updated.execution?.aiGate).toBeNull();
    expect((await scheduler.fire(updated.execution!, { kind: 'schedule', summary: 'Schedule' })).status).toBe('completed');
    expect(checkConditionMock).toHaveBeenCalledTimes(1);
  });

  it('revokes a positive verdict if the automation is disabled during the check, and checks again once it is on', async () => {
    const { execution } = await scheduler.create(scheduleInput({
      aiGate: { mode: 'flow-gate', flowId: 'checker', condition: 'ready' },
    }));
    checkConditionMock.mockImplementationOnce(async () => {
      await scheduler.update(execution!.id, { enabled: false });
      return { fire: true, reason: 'ready' };
    });
    const record = scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    await waitUntil(() => scheduler.getStatus(execution!).waitingStarts === 1);
    expect(runFlowMock).not.toHaveBeenCalled();
    await scheduler.update(execution!.id, { enabled: true });
    expect((await record).status).toBe('completed');
    expect(checkConditionMock).toHaveBeenCalledTimes(2);
  });

  it('reuses the verdict when a queued event is admitted after the current run', async () => {
    const { execution } = await scheduler.create(scheduleInput({
      overlapStrategy: 'queue',
      aiGate: { mode: 'llm-gate', modelId: 'checker', condition: 'ready' },
    }));
    let release!: () => void;
    let started!: () => void;
    const firstStarted = new Promise<void>(resolve => { started = resolve; });
    runFlowMock.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve(completedResult);
      started();
    }));
    const first = scheduler.fire(execution!, { kind: 'schedule', summary: 'First' });
    await firstStarted;
    const second = scheduler.fire(execution!, { kind: 'schedule', summary: 'Second' });
    await Promise.race([second, waitUntil(() => scheduler.inspectOperations([]).overlapQueued === 1)]);
    expect(scheduler.inspectOperations([]).overlapQueued).toBe(1);
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    release();
    const records = await Promise.all([first, second]);
    expect(records.map(record => record.status)).toEqual(['completed', 'completed']);
    expect(checkConditionMock).toHaveBeenCalledTimes(2);
  });

  it('normalizes legacy restrictions and lets canonical patches take precedence', async () => {
    const created = await scheduler.create({ ...scheduleInput(), exclusive: true } as Parameters<typeof scheduler.create>[0]);
    expect(created.error).toBeUndefined();
    expect(created.execution).not.toHaveProperty('exclusive');
    expect(created.execution).toMatchObject({
      startRestriction: 'exclusive',
      superExclusive: true,
      emergency: false,
    });

    const updated = await scheduler.update(created.execution!.id, {
      startRestriction: 'unrestricted',
      superExclusive: false,
    });
    expect(updated.error).toBeUndefined();
    expect(updated.execution).toMatchObject({
      startRestriction: 'unrestricted',
      superExclusive: false,
      emergency: false,
    });
  });

  it('rejects Singleton with parallel overlap after create and patch merging', async () => {
    const invalidCreate = await scheduler.create(scheduleInput({
      startRestriction: 'singleton',
      overlapStrategy: 'parallel',
    }));
    expect(invalidCreate.error).toMatch(/Singleton.*parallel/i);
    expect(readFile()).toBeUndefined();

    const created = await scheduler.create(scheduleInput({ overlapStrategy: 'parallel' }));
    const invalidPatch = await scheduler.update(created.execution!.id, {
      startRestriction: 'singleton',
    });
    expect(invalidPatch.error).toMatch(/Singleton.*parallel/i);
    expect((await scheduler.get(created.execution!.id))?.startRestriction).toBe('unrestricted');
  });

  it.each([
    [{ startRestriction: 'invalid' }, /Start restriction/i],
    [{ superExclusive: 'yes' }, /Super-Exclusive/i],
    [{ emergency: 'yes' }, /Emergency/i],
  ])('rejects malformed canonical restriction fields %#', async (overrides, expectedError) => {
    const result = await scheduler.create(scheduleInput(overrides));

    expect(result.execution).toBeUndefined();
    expect(result.error).toMatch(expectedError);
    expect(readFile()).toBeUndefined();
  });

  it('persists folder organization without re-arming runtime triggers', async () => {
    const { execution } = await scheduler.create(scheduleInput({ folder: '  Operations  ' }));
    expect(execution?.folder).toBe('Operations');

    const reconcile = jest.spyOn(scheduler, 'reconcile');
    const moved = await scheduler.update(execution!.id, { folder: '  Reporting  ' });
    expect(moved.execution?.folder).toBe('Reporting');
    expect(readFile()?.executions[0].folder).toBe('Reporting');
    expect(reconcile).not.toHaveBeenCalled();

    const cleared = await scheduler.update(execution!.id, { folder: '' });
    expect(cleared.execution?.folder).toBeUndefined();
    expect(readFile()?.executions[0].folder).toBeUndefined();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('rejects an invalid cron pattern', async () => {
    const { error } = await scheduler.create(
      scheduleInput({ trigger: { type: 'schedule', cron: 'not a cron' } })
    );
    expect(error).toMatch(/Invalid schedule/);
    expect(readFile()).toBeUndefined();
  });

  it('does not arm disabled executions or anything while paused', async () => {
    const { execution } = await scheduler.create(scheduleInput({ enabled: false }));
    expect(scheduler.getStatus(execution!).armed).toBe(false);

    await scheduler.update(execution!.id, { enabled: true });
    expect(scheduler.getStatus((await scheduler.get(execution!.id))!).armed).toBe(true);

    await scheduler.setPaused(true);
    expect(scheduler.getStatus((await scheduler.get(execution!.id))!).armed).toBe(false);
  });

  it('reports WHY a trigger is not armed so the UI need not guess (issue #118)', async () => {
    // Armed: no reason.
    const { execution } = await scheduler.create(scheduleInput());
    const armed = scheduler.getStatus(execution!);
    expect(armed.armed).toBe(true);
    expect(armed.notArmedReason).toBeUndefined();

    // Disabled (own toggle off) takes precedence over the global switch.
    await scheduler.update(execution!.id, { enabled: false });
    const disabled = scheduler.getStatus((await scheduler.get(execution!.id))!);
    expect(disabled.armed).toBe(false);
    expect(disabled.notArmedReason).toBe('disabled');

    // Enabled but globally paused -> 'paused', not the misleading bare 'Not armed'.
    await scheduler.update(execution!.id, { enabled: true });
    await scheduler.setPaused(true);
    const paused = scheduler.getStatus((await scheduler.get(execution!.id))!);
    expect(paused.armed).toBe(false);
    expect(paused.notArmedReason).toBe('paused');

    // A disabled execution while paused still reports 'disabled' (its own state wins).
    await scheduler.update(execution!.id, { enabled: false });
    const both = scheduler.getStatus((await scheduler.get(execution!.id))!);
    expect(both.notArmedReason).toBe('disabled');
  });

  it('runNow runs the flow headlessly (ephemeral, no approvals) and records the outcome', async () => {
    const { execution } = await scheduler.create(scheduleInput({ tell: 'never' }));
    const { record } = await scheduler.runNow(execution!.id);

    expect(runFlowMock).toHaveBeenCalledTimes(1);
    const input = runFlowMock.mock.calls[0][0];
    expect(input.flowId).toBe('flow-1');
    expect(input.source).toBe('schedule');
    expect(input.mode).toBe('ephemeral');
    expect(input.requireApproval).toBe(false);
    expect(input.userTurn).toBe(true);
    // The user prompt leads; run info (timing metadata) is appended after it.
    expect(input.prompt).toMatch(/^Summarize the news\n\n\[Run info/);

    expect(record?.status).toBe('completed');
    expect(record?.outputText).toBe('All done');
    expect(record?.usage?.totalTokens).toBe(15);

    const runs = readRuns(execution!.id);
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe('completed');
  });

  it.each([{}, { tell: 'problems' }, { saveConversations: true }] as const)('keeps the chat of a run the person may hear of: %j', async more => {
    const { execution } = await scheduler.create(scheduleInput(more));
    await scheduler.runNow(execution!.id);
    expect(runFlowMock.mock.calls[0][0].mode).toBe('conversation');
  });

  it('appends run info (timing + trigger data) to the prompt as a fenced block', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    await scheduler.fire(execution!, {
      kind: 'webhook',
      summary: 'Webhook',
      context: { hello: 'world' },
    });
    const prompt = runFlowMock.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('Summarize the news');
    expect(prompt).toContain('Run info');
    // Trigger data nested under "data", labeled untrusted.
    expect(prompt).toContain('"hello": "world"');
    expect(prompt).toContain('"data"');
    // Timing metadata: current time, trigger kind, no previous run yet, and
    // the armed schedule's next occurrence.
    expect(prompt).toContain('"now"');
    expect(prompt).toContain('"trigger": "webhook"');
    expect(prompt).toContain('"lastRun": null');
    expect(prompt).toMatch(/"nextPlannedRun": "\d{4}-/);
    // #135: the previous run's final answer is no longer force-fed into the
    // prompt — output chaining is now explicit via the signal/flow-event bus.
    expect(prompt).not.toContain('lastOutput');
  });

  it('reports the previous run in the next run info', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    const first = await scheduler.runNow(execution!.id);
    await scheduler.runNow(execution!.id);

    const secondPrompt = runFlowMock.mock.calls[1][0].prompt as string;
    expect(secondPrompt).toContain(`"at": "${first.record!.firedAt}"`);
    expect(secondPrompt).toContain('"status": "completed"');
  });

  it('reports an intervening errored attempt via lastRun.status (no output chaining)', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    await scheduler.runNow(execution!.id); // produces "All done"

    // An errored run with no outputText in between.
    runFlowMock.mockRejectedValueOnce(new Error('crashed'));
    await scheduler.runNow(execution!.id);

    await scheduler.runNow(execution!.id);
    const thirdPrompt = runFlowMock.mock.calls[2][0].prompt as string;
    // lastRun reports the errored attempt; #135: no lastOutput chaining anymore.
    expect(thirdPrompt).toContain('"status": "error"');
    expect(thirdPrompt).not.toContain('lastOutput');
  });

  it('records an error run when the flow ends non-completed or throws', async () => {
    const { execution } = await scheduler.create(scheduleInput());

    runFlowMock.mockResolvedValueOnce({ ...completedResult, status: 'error', error: { message: 'boom' } });
    const first = await scheduler.runNow(execution!.id);
    expect(first.record?.status).toBe('error');
    expect(first.record?.error).toBe('boom');

    runFlowMock.mockRejectedValueOnce(new Error('crashed'));
    const second = await scheduler.runNow(execution!.id);
    expect(second.record?.status).toBe('error');
    expect(second.record?.error).toBe('crashed');

    expect(readRuns(execution!.id)).toHaveLength(2);
  });

  it('skips an overlapping fire and records it when that rule was chosen', async () => {
    const { execution } = await scheduler.create(scheduleInput({ overlapStrategy: 'skip' }));

    let release!: () => void;
    runFlowMock.mockImplementationOnce(
      () => new Promise(resolve => { release = () => resolve(completedResult); })
    );

    const firstRun = scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    await waitUntil(() => runFlowMock.mock.calls.length === 1);
    const skipped = await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });

    expect(skipped.status).toBe('skipped');
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    release();
    const first = await firstRun;
    expect(first.status).toBe('completed');
    const statuses = readRuns(execution!.id).map(r => r.status).sort();
    expect(statuses).toEqual(['completed', 'skipped']);
  });

  it('exposes a live running flag + runningSince while a fire is in flight (issue #50)', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    // Nothing running yet.
    expect(scheduler.getStatus(execution!).running).toBe(false);
    expect(scheduler.getStatus(execution!).runningSince).toBeUndefined();

    let signalEntered!: () => void;
    const entered = new Promise<void>(resolve => { signalEntered = resolve; });
    let release!: () => void;
    const heldResult = new Promise<typeof completedResult>(resolve => {
      release = () => resolve(completedResult);
    });
    runFlowMock.mockImplementationOnce(() => {
      signalEntered();
      return heldResult;
    });

    const inFlight = scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    try {
      // Admission can await filesystem work. Observe actual flow entry instead
      // of assuming a fixed timer delay means the running lock was acquired.
      await Promise.race([
        entered,
        inFlight.then(() => { throw new Error('Fire settled before entering the held flow fixture.'); }),
      ]);

      const during = scheduler.getStatus(execution!);
      expect(during.running).toBe(true);
      expect(during.runningSince).toMatch(/^\d{4}-/); // ISO start time for the elapsed timer
    } finally {
      // Settle this exact fire even if an assertion fails, before the next
      // beforeEach clears storage and resets the shared flow mock.
      release();
      await inFlight;
    }

    // Cleared once the run resolves (finally deletes the entry).
    const after = scheduler.getStatus(execution!);
    expect(after.running).toBe(false);
    expect(after.runningSince).toBeUndefined();
  });

  it.each([['0 9 * * *', undefined], ['0 9 * * 1', undefined], ['*/30 * * * *', true]] as const)(
    'makes up once for a missed start by itself when it runs once a day at most, else when asked: %s', async (cron, catchUp) => {
    const { execution } = await scheduler.create(scheduleInput({ trigger: { type: 'schedule', cron, catchUp } }));
    // Simulate "FLUJO was closed for two weeks": backdate the last fire stamp.
    const twoWeeksAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    store.set(`planned-execution-state/${execution!.id}`, { lastScheduledFireAt: twoWeeksAgo });
    const saved = readFile()!;
    store.set('planned_executions', { ...saved, executions: saved.executions.map(item => ({ ...item, updatedAt: twoWeeksAgo })) });

    await scheduler.reconcile();
    // The catch-up fire is deliberately not awaited by reconcile; wait for its record.
    await waitUntil(() => readRuns(execution!.id).length === 1);

    expect(runFlowMock).toHaveBeenCalledTimes(1);
    const runs = readRuns(execution!.id);
    expect(runs).toHaveLength(1);
    expect(runs[0].cause).toEqual({ kind: 'schedule-catchup', due: expect.any(String) });
    expect(runFlowMock.mock.calls[0][0].prompt).toMatch(/comes late.*Say in one short sentence/);

    // The stamp advanced, so a second reconcile must NOT fire again.
    // A catch-up fire starts inside reconcile: wait for any it started to finish.
    const fires = jest.spyOn(scheduler, 'fire');
    await scheduler.reconcile();
    await Promise.all(fires.mock.results.map(result => result.value));
    expect(fires).not.toHaveBeenCalled();
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('catch-up off: a missed run is skipped silently', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    store.set(`planned-execution-state/${execution!.id}`, { lastScheduledFireAt: twoDaysAgo });

    const fires = jest.spyOn(scheduler, 'fire');
    await scheduler.reconcile();
    await Promise.all(fires.mock.results.map(result => result.value));
    expect(fires).not.toHaveBeenCalled();
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('moves an execution to trash with its history and restores it', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    await scheduler.runNow(execution!.id);
    expect(readRuns(execution!.id)).toHaveLength(1);

    const result = await scheduler.delete(execution!.id);
    expect(result).toMatchObject({ success: true, undoId: expect.any(String) });
    expect(readFile()?.executions).toHaveLength(0);
    expect(readRuns(execution!.id)).toHaveLength(1);
    expect(scheduler.getStatus(execution!).armed).toBe(false);

    await expect(restoreTrashItem<PlannedExecution>(result.undoId!, (deleted, { deletedAt }, placeFor) => scheduler.restore(deleted, deletedAt, placeFor)))
      .resolves.toMatchObject({ kind: 'automation', itemId: execution!.id });
    expect((await scheduler.get(execution!.id))?.name).toBe(execution!.name);
    expect(readRuns(execution!.id)).toHaveLength(1);
  });

  it('update rejects unknown ids and invalid patches', async () => {
    const missing = await scheduler.update('nope', { name: 'x' });
    expect(missing.error).toMatch(/No planned execution/);

    const { execution } = await scheduler.create(scheduleInput());
    const invalid = await scheduler.update(execution!.id, {
      trigger: { type: 'schedule', cron: '?????garbage' },
    });
    expect(invalid.error).toMatch(/Invalid schedule/);
    // The stored config is unchanged.
    expect((await scheduler.get(execution!.id))?.trigger).toEqual({
      type: 'schedule',
      cron: '0 9 * * *',
    });
  });

  it('makes a UUID when the caller sends no id (#1350)', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    expect(execution?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect((await scheduler.get(execution!.id))?.id).toBe(execution!.id);
  });

  it('accepts a client-supplied UUID id and round-trips it', async () => {
    const id = 'a388f4f8-132c-44d8-a412-ed082456b029';
    const { execution } = await scheduler.create(scheduleInput({ id }));
    expect(execution?.id).toBe(id);
  });

  it('accepts a deterministic package-style id and round-trips it (issue #113)', async () => {
    const id = 'pkg--demo';
    const { execution, error } = await scheduler.create(scheduleInput({ id }));
    expect(error).toBeUndefined();
    expect(execution?.id).toBe(id);
    // It really persisted under the deterministic id.
    expect((await scheduler.get(id))?.id).toBe(id);
  });

  it('rejects a duplicate id with a conflict flag (issue #113)', async () => {
    const id = 'pkg--demo';
    await scheduler.create(scheduleInput({ id }));
    const dup = await scheduler.create(scheduleInput({ id }));
    expect(dup.error).toMatch(/already exists/);
    expect(dup.conflict).toBe(true);
  });

  it('rejects path-traversal / injection / oversized ids before any storage key is built (issue #113)', async () => {
    const badIds = ['../../etc', 'a/b', 'a\\b', '..', '', 'a'.repeat(129), 'bad id', 'bad id'];
    for (const id of badIds) {
      const result = await scheduler.create(scheduleInput({ id }));
      expect(result.execution).toBeUndefined();
      expect(result.error).toMatch(/id must be/);
    }
    // Nothing was persisted for any of them.
    expect(readFile()?.executions ?? []).toHaveLength(0);
  });

  it('publishes a FlowRunEvent for a completed fire, but not for a skipped one (issue #116)', async () => {
    const { getFlowRunEventBus } = await import(
      '@/backend/services/scheduler/flowRunEventBus'
    );
    const events: unknown[] = [];
    const unsub = getFlowRunEventBus().subscribe((e) => events.push(e));

    const { execution } = await scheduler.create(scheduleInput({ overlapStrategy: 'skip' }));
    await scheduler.fire(execution!, {
      kind: 'webhook',
      summary: 'Webhook',
      context: { hi: 1 },
      chainDepth: 1,
    });

    expect(events).toHaveLength(1);
    const event = events[0] as Record<string, unknown>;
    expect(event.flowId).toBe('flow-1');
    expect(event.executionId).toBe(execution!.id);
    expect(event.status).toBe('completed');
    expect(event.outputText).toBe('All done');
    expect(event.firedBy).toBe('webhook');
    // chainDepth is threaded through from the fire payload.
    expect(event.chainDepth).toBe(1);

    // An overlap-skipped fire must NOT publish.
    let release!: () => void;
    runFlowMock.mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve(completedResult); })
    );
    const inFlight = scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    await waitUntil(() => runFlowMock.mock.calls.length === 2);
    const skipped = await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(skipped.status).toBe('skipped');
    release();
    await inFlight;

    // Only the two completed fires published (the skip did not).
    expect(events).toHaveLength(2);
    unsub();
  });

  it('tags a scheduler fire with source "schedule" and the planned execution id (issue #113)', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    await scheduler.runNow(execution!.id);
    const input = runFlowMock.mock.calls[0][0];
    expect(input.source).toBe('schedule');
    expect(input.plannedExecutionId).toBe(execution!.id);
  });

  it('generates a webhook token server-side when absent', async () => {
    const { execution } = await scheduler.create(
      scheduleInput({ trigger: { type: 'webhook', token: '' } })
    );
    const trigger = execution!.trigger;
    expect(trigger.type).toBe('webhook');
    if (trigger.type === 'webhook') {
      expect(trigger.token.length).toBeGreaterThan(10);
    }
  });

  it('the run history keeps every run', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    const { appendRunRecord } = await import('@/backend/services/scheduler/runHistory');
    for (let i = 0; i < 105; i++) {
      await appendRunRecord(execution!.id, {
        runId: `run-${i}`,
        conversationId: '',
        firedAt: new Date().toISOString(),
        status: 'completed',
        triggerSummary: 'Test',
      });
    }
    const runs = readRuns(execution!.id);
    expect(runs).toHaveLength(105);
    expect(runs[0].runId).toBe('run-0');
  });

  it('concurrent history appends do not lose records', async () => {
    const { appendRunRecord } = await import('@/backend/services/scheduler/runHistory');
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        appendRunRecord('exec-x', {
          runId: `run-${i}`,
          conversationId: '',
          firedAt: new Date().toISOString(),
          status: 'completed',
          triggerSummary: 'Test',
        })
      )
    );
    expect(readRuns('exec-x')).toHaveLength(10);
  });
});
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: async (
    _id: string,
    task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>,
  ) => task({ assertOwned: async () => undefined }),
}));
