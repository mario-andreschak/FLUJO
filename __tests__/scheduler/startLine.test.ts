/**
 * What happens to a start of an automation that cannot run right away, or that
 * was cut off: it waits, it is not lost, and it is not run twice.
 */
import { currentAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { SchedulerService } from '@/backend/services/scheduler';
import { appendRunRecords, loadLastRunRecord, loadRunHistoryPage, removeRunRecords } from '@/backend/services/scheduler/runHistory';
import type { ClearedStarts } from '@/backend/services/scheduler/startLine';
import { deleteTrashItemForGood, listTrash, restoreTrashItem } from '@/backend/services/trash';
import { listCollectionItems, saveCollectionItem, saveItem } from '@/utils/storage/backend';
import type { PlannedExecution, RunRecord, TriggerFirePayload } from '@/shared/types/plannedExecution';
import { waitUntil } from '../helpers/waitFor';

let scheduler: SchedulerService;
const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
  loadItem: jest.fn(async (key: string, fallback: unknown) =>
    store.has(key) ? structuredClone(store.get(key)) : fallback),
  saveItem: jest.fn(async (key: string, value: unknown) => { store.set(key, structuredClone(value)); }),
  clearItem: jest.fn(async (key: string) => { store.delete(key); }),
}));
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: async (_id: string, task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>) =>
    task({ assertOwned: async () => undefined }),
}));
const mockTicks: Array<(occurrence: Date) => Promise<void>> = [];
const mockFileFires: Array<(payload: {
  events: Array<{ event: 'add' | 'change' | 'unlink'; path: string }>;
  observedAt: string;
}) => Promise<void>> = [];
jest.mock('@/backend/services/scheduler/triggers/schedule', () => ({
  ...jest.requireActual('@/backend/services/scheduler/triggers/schedule'),
  armSchedule: jest.fn((_trigger: unknown, tick: (occurrence: Date) => Promise<void>) => {
    mockTicks.push(tick);
    return { dispose: jest.fn(), nextRun: () => null };
  }),
}));
jest.mock('@/backend/services/scheduler/triggers/fileWatch', () => ({
  armFileWatch: jest.fn((_trigger: unknown, onFire: (payload: {
    events: Array<{ event: 'add' | 'change' | 'unlink'; path: string }>;
    observedAt: string;
  }) => Promise<void>) => {
    mockFileFires.push(onFire);
    return { dispose: jest.fn() };
  }),
}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { isServerDisabled: jest.fn(async () => false) } }));
jest.mock('@/utils/encryption/secure', () => ({ isEncryptionLocked: jest.fn(async () => false) }));
jest.mock('@/backend/services/statistics', () => ({
  classifySchedulerSkip: jest.fn(() => 'other'),
  createStatisticsEvent: jest.fn((event: unknown) => event),
  recordStatisticsEvent: jest.fn(),
}));
const mockSteer = jest.fn();
jest.mock('@/backend/services/scheduler/eventSteering', () => ({
  steerEventWithRuntime: (...args: unknown[]) => mockSteer(...args),
}));

interface StartedRun { prompt: string; runId: string; actsFor?: string; finish: () => void }
const mockRuns: StartedRun[] = [];
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: jest.fn(({ prompt, runId }: { prompt: string; runId: string }) => new Promise(resolve => {
    const { currentStarter } = jest.requireActual<typeof import('@/backend/services/accounts/context')>('@/backend/services/accounts/context');
    mockRuns.push({ prompt, runId, actsFor: currentStarter(), finish: () => resolve({
      status: 'completed', outputText: 'Done', messages: [], conversationId: runId, sharedState: {},
    }) });
  })),
}));

/** What the saved chat of a run that was cut off comes to. Without one, nothing of the run is left. */
let mockChatAtRest: Promise<unknown> | undefined;
jest.mock('@/backend/services/scheduler/whenAtRest', () => ({
  whenAtRest: async (result: unknown) => result,
  resultAtRest: async () => mockChatAtRest,
}));

const input = (overrides: Record<string, unknown> = {}) => ({
  name: 'Inbox', enabled: true, flowId: 'flow-1', prompt: 'Sort the inbox',
  trigger: { type: 'webhook' as const, token: 'secret' }, ...overrides,
});
const webhook = (summary: string): TriggerFirePayload => ({ kind: 'webhook', summary, context: { body: summary } });
const create = async (overrides?: Record<string, unknown>) => (await scheduler.create(input(overrides))).execution!;
const startFiles = () => [...store.keys()].filter(key => key.startsWith('scheduler-starts/'));
const history = (id: string) => (store.get(`planned-execution-runs/${id}`) ?? []) as RunRecord[];
const waiting = (execution: PlannedExecution) => scheduler.getStatus(execution).waitingStarts;
const restart = async () => {
  global.__flujo_scheduler = scheduler = new SchedulerService();
  await scheduler.start();
};

beforeEach(() => {
  store.clear();
  mockRuns.length = 0;
  mockTicks.length = 0;
  mockFileFires.length = 0;
  mockSteer.mockReset();
  mockChatAtRest = undefined;
  global.__flujo_scheduler = scheduler = new SchedulerService();
});

describe('a start that waits', () => {
  it('is one small file without a copy of the automation, gone when its run has ended', async () => {
    const execution = await create();
    const { completion, runId } = await scheduler.queueFire(execution, webhook('one'));
    expect(startFiles()).toEqual([`scheduler-starts/${runId}`]);
    expect(JSON.stringify(store.get(`scheduler-starts/${runId}`))).not.toContain(execution.prompt);
    await waitUntil(() => mockRuns.length === 1);
    mockRuns[0].finish();
    await completion;
    expect(startFiles()).toEqual([]);
  });

  it('runs each durable file batch in order after storage recovers', async () => {
    const execution = await create({
      trigger: { type: 'file-watch', path: 'C:\\watched', events: ['add'] },
      overlapStrategy: 'skip',
    });
    const fire = mockFileFires.at(-1)!;
    const events = Array.from({ length: 51 }, (_, index) => ({
      event: 'add' as const,
      path: `C:\\watched\\${index}.txt`,
    }));
    jest.mocked(saveCollectionItem).mockRejectedValueOnce(new Error('disk full'));

    await fire({ events: events.slice(0, 50), observedAt: '2026-12-27T12:00:00.000Z' });
    await fire({ events: events.slice(50), observedAt: '2026-12-27T12:00:00.001Z' });
    await waitUntil(() => scheduler.getStatus(execution).lastTriggerError !== undefined);
    expect(Object.keys((store.get('scheduler-file-watch-intents') as {
      pending: Record<string, unknown>;
    }).pending)).toHaveLength(2);
    expect(mockRuns).toHaveLength(0);

    await Promise.resolve();
    await scheduler.reconcileDurableFileWatchIntents(true);
    await waitUntil(() => mockRuns.length === 1 && waiting(execution) === 1);
    expect(mockRuns[0].prompt.match(/"event": "add"/g)).toHaveLength(50);
    expect(startFiles()).toHaveLength(2);
    expect((store.get('scheduler-file-watch-intents') as {
      pending: Record<string, unknown>;
    }).pending).toEqual({});

    mockRuns[0].finish();
    await waitUntil(() => mockRuns.length === 2);
    expect(mockRuns[1].prompt.match(/"event": "add"/g)).toHaveLength(1);
    mockRuns[1].finish();
    await waitUntil(() => startFiles().length === 0);

    expect(history(execution.id)).toHaveLength(2);
    expect((store.get('scheduler-file-watch-intents') as {
      pending: Record<string, unknown>;
    }).pending).toEqual({});
  });

  it('shares thousands of files that change during a run between a few runs, each file once', async () => {
    const execution = await create({ trigger: { type: 'file-watch', path: 'C:\\watched', events: ['add'] }, overlapStrategy: 'skip' });
    const fire = mockFileFires.at(-1)!;
    const added = (path: string) => ({ event: 'add' as const, path });
    const photos = Array.from({ length: 1_200 }, (_, index) => `/watched/photo-${index}.jpg`);
    await fire({ events: [added('/watched/first.txt')], observedAt: '2026-12-27T12:00:00.000Z' });
    await waitUntil(() => mockRuns.length === 1);
    for (let at = 0; at < photos.length; at += 50) {
      await fire({ events: photos.slice(at, at + 50).map(added), observedAt: new Date(Date.UTC(2026, 11, 27, 13) + at).toISOString() });
    }
    await waitUntil(() => Object.keys((store.get('scheduler-file-watch-intents') as { pending: object }).pending).length === 0 && waiting(execution) === 3 && startFiles().length === 4);
    for (let run = 0; run < 4; run += 1) {
      await waitUntil(() => mockRuns.length === run + 1);
      mockRuns[run].finish();
    }
    await waitUntil(() => startFiles().length === 0);

    const told = mockRuns.slice(1).map(({ prompt }) => prompt.match(/photo-\d+\.jpg/g)!);
    expect(told.map(names => names.length)).toEqual([500, 500, 200]);
    expect(new Set(told.flat()).size).toBe(photos.length);
  });

  it.each([['parallel', 2, 0], ['queue', 1, 1], ['skip', 1, 1]] as const)('has the next changed files in the line while a run goes on: %s', async (overlapStrategy, atOnce, inLine) => {
    const execution = await create({ trigger: { type: 'file-watch', path: 'C:\\watched', events: ['add'] }, overlapStrategy });
    const fire = mockFileFires.at(-1)!;
    const put = (name: string, observedAt: string) => fire({ events: [{ event: 'add', path: `C:\\watched\\${name}` }], observedAt });
    await put('first.txt', '2026-12-27T12:00:00.000Z');
    await waitUntil(() => mockRuns.length === 1);
    await put('second.txt', '2026-12-27T12:05:00.000Z');
    await waitUntil(() => mockRuns.length === atOnce && (waiting(execution) ?? 0) === inLine && startFiles().length === 2);
    await waitUntil(() => Object.keys((store.get('scheduler-file-watch-intents') as { pending: object }).pending).length === 0);
    mockRuns[0].finish();
    await waitUntil(() => mockRuns.length === 2);
    mockRuns[1].finish();
    await waitUntil(() => startFiles().length === 0);
    expect(mockRuns.map(({ prompt }) => /first|second/.exec(prompt)?.[0])).toEqual(['first', 'second']);
    expect(history(execution.id)).toHaveLength(2);
  });

  it('runs after a restart with the settings saved then', async () => {
    const execution = await create();
    await scheduler.setPaused(true);
    await scheduler.queueFire(execution, webhook('one'));
    await waitUntil(() => waiting(execution) === 1);
    await scheduler.update(execution.id, { prompt: 'Sort it by date' });

    await restart();
    await waitUntil(() => waiting(execution) === 1);
    await scheduler.setPaused(false);
    await waitUntil(() => mockRuns.length === 1);
    expect(mockRuns[0].prompt).toContain('Sort it by date');
  });

  it('reuses a completed webhook delivery before and after restart', async () => {
    const execution = await create();
    const payload: TriggerFirePayload = {
      ...webhook('provider delivery'),
      deliveryId: 'webhook-provider-delivery',
    };
    const first = await scheduler.queueFire(execution, payload, 'delivery-provider');
    await waitUntil(() => mockRuns.length === 1);
    mockRuns[0].finish();
    const record = await first.completion;

    const retry = await scheduler.queueFire(execution, payload, 'delivery-provider');
    expect(await retry.completion).toEqual(record);
    expect(mockRuns).toHaveLength(1);

    await restart();
    const afterRestart = await scheduler.queueFire(execution, payload, 'delivery-provider');
    expect(await afterRestart.completion).toEqual(record);
    expect(mockRuns).toHaveLength(1);
    expect(history(execution.id)).toHaveLength(1);
  });

  it('keeps its place while the automation is switched off', async () => {
    const execution = await create();
    void scheduler.fire(execution, webhook('running'));
    await waitUntil(() => mockRuns.length === 1);
    const { completion } = await scheduler.queueFire(execution, webhook('waiting'));
    await waitUntil(() => waiting(execution) === 1);

    await scheduler.update(execution.id, { enabled: false });
    mockRuns[0].finish();
    await waitUntil(() => history(execution.id).length === 1);
    expect(waiting(execution)).toBe(1);

    await scheduler.update(execution.id, { enabled: true });
    await waitUntil(() => mockRuns.length === 2);
    mockRuns[1].finish();
    expect((await completion).triggerSummary).toBe('waiting');
  });

  it('is only dropped, with the run history, when the deleted automation goes for good', async () => {
    const execution = await create();
    void scheduler.fire(execution, webhook('running'));
    await waitUntil(() => mockRuns.length === 1);
    const { completion } = await scheduler.queueFire(execution, webhook('waiting'));
    await waitUntil(() => waiting(execution) === 1);
    const { undoId } = await scheduler.delete(execution.id);
    mockRuns[0].finish();
    await waitUntil(() => history(execution.id).length === 1);
    expect(startFiles()).toHaveLength(1);

    expect(await deleteTrashItemForGood(undoId!)).toBe(true);
    expect((await completion).status).toBe('skipped');
    expect(startFiles()).toEqual([]);
    expect(history(execution.id)).toEqual([]);
    expect(await listTrash()).toEqual([]);
  });

  it('comes back under its own id beside a new automation that took the old one', async () => {
    const execution = await create({ id: 'inbox' });
    const { undoId } = await scheduler.delete(execution.id);
    await create({ id: 'inbox', name: 'New inbox' });
    await restoreTrashItem<PlannedExecution>(undoId!, (payload, { deletedAt }, placeFor) => scheduler.restore(payload, deletedAt, placeFor));
    const names = (await scheduler.list()).map(entry => entry.execution.name);
    expect(names).toEqual(['New inbox', 'Inbox']);
  });
});

describe('starts that a person clears', () => {
  const undo = (undoId: string) => restoreTrashItem<ClearedStarts>(undoId, payload => scheduler.restoreStarts(payload));
  const line = async () => {
    const execution = await create();
    void scheduler.fire(execution, webhook('running'));
    await waitUntil(() => mockRuns.length === 1);
    for (const summary of ['first', 'second']) await scheduler.queueFire(execution, webhook(summary));
    await waitUntil(() => waiting(execution) === 2);
    return execution;
  };

  it('never run, also not after a restart, and the history names each of them', async () => {
    const execution = await line();
    expect(await scheduler.clearStarts(execution.id)).toEqual({ cleared: 2, undoId: expect.any(String) });
    expect(waiting(execution)).toBe(0);
    expect(history(execution.id).map(({ triggerSummary, status, reason }) => [triggerSummary, status, reason])).toEqual([
      ['first', 'skipped', { kind: 'left-out' }], ['second', 'skipped', { kind: 'left-out' }],
    ]);
    expect(startFiles()).toHaveLength(1);

    mockRuns[0].finish();
    await waitUntil(() => history(execution.id).length === 3);
    await restart();
    expect(waiting(execution)).toBe(0);
    expect(mockRuns).toHaveLength(1);
    expect(await scheduler.clearStarts(execution.id)).toEqual({ cleared: 0 });
  });

  it('take their old places again with Undo, also after a restart, before a start that came later', async () => {
    const execution = await line();
    const { undoId } = (await scheduler.clearStarts(execution.id))!;
    await scheduler.queueFire(execution, webhook('later'));
    await undo(undoId!);
    await waitUntil(() => waiting(execution) === 3);
    expect(history(execution.id)).toEqual([]);
    expect(await listTrash()).toEqual([]);

    await scheduler.setPaused(true);
    await restart();
    await waitUntil(() => waiting(execution) === 3);
    await scheduler.setPaused(false);
    for (const [index, summary] of ['first', 'second', 'later'].entries()) {
      await waitUntil(() => mockRuns.length === index + 2);
      expect(mockRuns[index + 1].prompt).toContain(summary);
      mockRuns[index + 1].finish();
    }
  });

  it('can come back after a restart', async () => {
    const execution = await line();
    const { undoId } = (await scheduler.clearStarts(execution.id))!;
    await restart();
    await undo(undoId!);
    await waitUntil(() => mockRuns.length === 2);
    expect(mockRuns[1].prompt).toContain('first');
  });

  it('run for the person who pressed "Run now", whoever clears them and brings them back', async () => {
    const as = <T>(userId: string, task: () => T) => runWithAccountPrincipal({ kind: 'session', userId, sessionId: `s_${userId}`, generation: 1 }, task);
    const execution = await create();
    void scheduler.fire(execution, webhook('running'));
    await waitUntil(() => mockRuns.length === 1);
    await as('u_anna', () => scheduler.queueRunNow(execution.id));
    await waitUntil(() => waiting(execution) === 1);
    const { undoId } = (await as('u_ben', () => scheduler.clearStarts(execution.id)))!;
    await as('u_ben', () => undo(undoId!));
    await waitUntil(() => waiting(execution) === 1);
    mockRuns[0].finish();
    await waitUntil(() => mockRuns.length === 2);
    expect(mockRuns[1].actsFor).toBe('u_anna');
  });

  it('are not found again by the poll that found them, and stay when Undo brought them back', async () => {
    const execution = await create();
    void scheduler.fire(execution, webhook('running'));
    await waitUntil(() => mockRuns.length === 1);
    const { completion } = await scheduler.queueFire(execution, { kind: 'mcp-poll', summary: 'new mail', context: {} });
    await waitUntil(() => waiting(execution) === 1);
    const { undoId } = (await scheduler.clearStarts(execution.id))!;
    expect(await completion).toMatchObject({ status: 'skipped', conditionRejected: true });

    await undo(undoId!);
    await scheduler.setPaused(true);
    await restart();
    await waitUntil(() => waiting(execution) === 1);
  });
});

test('what a person cleared goes out of a long history again, also out of its packed pages', async () => {
  const record = (runId: string): RunRecord => ({ runId, conversationId: '', firedAt: '2026-12-25T08:00:00.000Z', status: 'skipped', triggerSummary: runId });
  await appendRunRecords('long', [record('real')]);
  const cleared = Array.from({ length: 250 }, (_, index) => `cleared-${index}`);
  await appendRunRecords('long', cleared.map(record));
  await removeRunRecords('long', cleared);
  expect((await loadRunHistoryPage('long')).entries.map(({ runId }) => runId)).toEqual(['real']);
  expect((await loadLastRunRecord('long'))?.runId).toBe('real');
});

afterAll(() => { global.__flujo_scheduler = undefined; });

describe('a run that FLUJO did not finish', () => {
  const cutOff = async () => {
    const execution = await create();
    const { runId } = await scheduler.queueFire(execution, webhook('invoice 17'));
    await waitUntil(() => mockRuns.length === 1);
    return { execution, runId };
  };

  it('is not repeated by itself, says so in the history and can be run again with the same data', async () => {
    const { execution, runId } = await cutOff();
    await restart();
    await waitUntil(() => history(execution.id).length === 1);
    expect(mockRuns).toHaveLength(1);
    expect(history(execution.id)[0]).toMatchObject({ runId, status: 'error', interrupted: true });

    // Another restart keeps the offer and adds nothing.
    await restart();
    await waitUntil(() => waiting(execution) === 0);
    expect(history(execution.id)).toHaveLength(1);

    const { completion } = await scheduler.queueRunNow(execution.id, runId);
    await waitUntil(() => mockRuns.length === 2);
    expect(mockRuns[1].prompt).toContain('invoice 17');
    mockRuns[1].finish();
    expect((await completion!).status).toBe('completed');
    expect(history(execution.id)[0].interrupted).toBeUndefined();
    expect(startFiles()).toEqual([]);
  });

  it('is running until its chat, which goes on by itself, has ended, and later starts wait for it', async () => {
    const { execution, runId } = await cutOff();
    let end!: (result: unknown) => void;
    mockChatAtRest = new Promise((resolve) => { end = resolve; });
    await restart();
    await waitUntil(() => scheduler.isRunning(execution.id));
    const { waits } = await scheduler.queueFire(execution, webhook('invoice 18'));
    await waits;
    expect(mockRuns).toHaveLength(1);

    end({ status: 'completed', outputText: 'Paid', messages: [], conversationId: runId, sharedState: {} });
    await waitUntil(() => mockRuns.length === 2);
    expect(history(execution.id)).toEqual([expect.objectContaining({ runId, status: 'completed', outputText: 'Paid', triggerSummary: 'invoice 17' })]);
    mockRuns[1].finish();
    await waitUntil(() => startFiles().length === 0);
  });

  it('says that it did not finish when its chat may not go on by itself', async () => {
    const { execution, runId } = await cutOff();
    mockChatAtRest = Promise.resolve({ status: 'error', messages: [], conversationId: runId, sharedState: { recovery: { classification: 'interrupted' } } });
    await restart();
    await waitUntil(() => history(execution.id).length === 1);
    expect(history(execution.id)[0]).toMatchObject({ runId, status: 'error', interrupted: true });
  });

  it('is left alone when its result was already saved', async () => {
    const { execution, runId } = await cutOff();
    const start = structuredClone(store.get(`scheduler-starts/${runId}`));
    mockRuns[0].finish();
    await waitUntil(() => startFiles().length === 0);
    store.set(`scheduler-starts/${runId}`, start);

    await restart();
    await waitUntil(() => startFiles().length === 0);
    expect(history(execution.id)).toEqual([expect.objectContaining({ runId, status: 'completed' })]);
    expect(mockRuns).toHaveLength(1);
  });
});

describe('storage trouble', () => {
  it('a line that cannot be read does not stop any automation', async () => {
    await create({ trigger: { type: 'schedule', cron: '0 9 * * *' } });
    jest.mocked(listCollectionItems).mockRejectedValueOnce(new Error('disk'));
    mockTicks.length = 0;
    await restart();
    expect(mockTicks).toHaveLength(1);
  });

  it('a start that cannot be written runs anyway, except when its sender can send it again', async () => {
    const execution = await create();
    const failed = () => jest.mocked(saveCollectionItem).mockRejectedValueOnce(new Error('disk full'));
    failed();
    await expect(scheduler.queueFire(execution, webhook('one'))).rejects.toThrow('disk full');
    expect(mockRuns).toHaveLength(0);

    failed();
    await scheduler.queueRunNow(execution.id);
    await waitUntil(() => mockRuns.length === 1);
    expect(scheduler.getStatus(execution).lastTriggerError).toMatch(/could not save this start/);
  });

  it('an occurrence is written down before the schedule moves past it', async () => {
    const execution = await create({ trigger: { type: 'schedule', cron: '0 9 * * *' } });
    const occurrence = new Date(Date.now() + 60_000);
    let startsAtAdvance = -1;
    const save = jest.mocked(saveItem);
    const original = save.getMockImplementation()!;
    save.mockImplementation(async (key, value, ...rest) => {
      if (String(key).startsWith('planned-execution-state/')) startsAtAdvance = startFiles().length;
      return original(key, value, ...rest);
    });
    void mockTicks.at(-1)!(occurrence);
    await waitUntil(() => mockRuns.length === 1);
    save.mockImplementation(original);
    expect(startsAtAdvance).toBe(1);
    expect(store.get(`planned-execution-state/${execution.id}`)).toMatchObject({
      lastScheduledFireAt: occurrence.toISOString(),
    });
  });
});

describe('Run now', () => {
  it('starts also while the automation is off and everything is paused', async () => {
    const execution = await create({ enabled: false });
    await scheduler.setPaused(true);
    const result = scheduler.runNow(execution.id);
    await waitUntil(() => mockRuns.length === 1);
    mockRuns[0].finish();
    expect((await result).record).toMatchObject({ status: 'completed' });
  });

  it('answers that it waits when a run is going', async () => {
    const execution = await create();
    void scheduler.fire(execution, webhook('running'));
    await waitUntil(() => mockRuns.length === 1);
    expect(await scheduler.runNow(execution.id)).toEqual({
      queued: { runId: expect.any(String), queuedAt: expect.any(String) },
    });
  });

  it('runs beside another run when the automation allows it', async () => {
    const execution = await create({ overlapStrategy: 'parallel' });
    void scheduler.fire(execution, webhook('running'));
    await waitUntil(() => mockRuns.length === 1);
    await scheduler.queueRunNow(execution.id);
    await waitUntil(() => mockRuns.length === 2);
  });
});

it('a poll that waits is dropped when its automation is switched off, because it finds the change again', async () => {
  const execution = await create();
  void scheduler.fire(execution, webhook('running'));
  await waitUntil(() => mockRuns.length === 1);
  const { completion } = await scheduler.queueFire(execution, { kind: 'mcp-poll', summary: 'poll' });
  await waitUntil(() => waiting(execution) === 1);
  await scheduler.update(execution.id, { enabled: false });
  mockRuns[0].finish();
  expect((await completion).status).toBe('skipped');
  await waitUntil(() => startFiles().length === 0);
});

it('an event a busy chat could not take goes to that chat later and starts no second run', async () => {
  const execution = await create();
  const steer = {
    conversationId: 'chat-1', messageId: 'event-1', content: 'New mail',
    provenance: { executionId: execution.id, executionName: 'Inbox', serverName: 'mail', source: 'events' as const },
  };
  mockSteer.mockResolvedValueOnce({ kind: 'busy', reason: 'long step' });
  const { completion } = await scheduler.queueFire(execution, { kind: 'mcp-event', summary: 'mail' }, 'event-run', steer);
  await waitUntil(() => waiting(execution) === 1);
  expect(store.get('scheduler-starts/event-run')).toMatchObject({ steer });

  const anna = 'u_anna000000000000000';
  await runWithAccountPrincipal({ kind: 'session', userId: anna, sessionId: 's_anna', generation: 1 },
    () => scheduler.update(execution.id, { prompt: 'Sort it by date' }));
  const actsFor: Array<string | undefined> = [];
  mockSteer.mockImplementationOnce(async () => { actsFor.push(currentAutomationStarter()); return { kind: 'delivered', via: 'run' }; });
  await scheduler.reconcile();
  expect(await completion).toMatchObject({ conversationId: 'chat-1', status: 'completed' });
  expect(mockSteer).toHaveBeenCalledTimes(2);
  expect(actsFor).toEqual([anna]);
  expect(mockRuns).toHaveLength(0);
  expect(startFiles()).toEqual([]);
});
