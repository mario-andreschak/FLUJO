import { SchedulerService } from '@/backend/services/scheduler';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { rightAfter, type PlannedExecution, type RunRecord } from '@/shared/types/plannedExecution';

const mockStore = new Map<string, unknown>();
const mockRunFlow = jest.fn();

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => mockStore),
  loadItem: jest.fn(async (key: string, fallback: unknown) =>
    mockStore.has(key) ? structuredClone(mockStore.get(key)) : fallback),
  saveItem: jest.fn(async (key: string, value: unknown) => {
    mockStore.set(key, structuredClone(value));
  }),
  clearItem: jest.fn(async (key: string) => { mockStore.delete(key); }),
}));
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: jest.fn(async (
    _id: string,
    task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>,
  ) => task({ assertOwned: async () => undefined })),
}));
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (...args: unknown[]) => mockRunFlow(...args),
}));
jest.mock('@/utils/encryption/secure', () => ({ isEncryptionLocked: async () => false }));
// Saving and each automatic fire look at the accounts file on disk (#574); this suite's storage is in memory.
jest.mock('@/backend/services/sharedValues/agreedPlaces', () => ({ placesChosen: async () => undefined }));
jest.mock('@/backend/services/accounts/background', () => ({ backgroundWorkPause: async () => ({ paused: false }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: async () => null } }));

const input = {
  name: 'Quarter-hour check', enabled: true, flowId: 'flow-probe', prompt: 'Check',
  trigger: { type: 'schedule' as const, cron: '*/15 * * * *', timezone: 'America/Bogota', catchUp: true },
};
const rows = (id: string) => (mockStore.get(`planned-execution-runs/${id}`) ?? []) as RunRecord[];
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

describe('cron occurrence accounting across re-enable/reconcile (#539)', () => {
  let scheduler: SchedulerService;
  let execution: PlannedExecution;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-01T12:56:24.689Z') });
    mockStore.clear();
    jest.clearAllMocks();
    jest.mocked(loadItem).mockImplementation(async (key, fallback) =>
      (mockStore.has(key) ? structuredClone(mockStore.get(key)) : fallback) as typeof fallback);
    jest.mocked(saveItem).mockImplementation(async (key, value) => {
      mockStore.set(key, structuredClone(value));
    });
    mockRunFlow.mockResolvedValue({
      status: 'completed', outputText: 'healthy', messages: [], sharedState: {},
      conversationId: 'probe',
    });
    scheduler = new SchedulerService();
  });

  afterEach(async () => {
    await scheduler.setPaused(true);
    jest.useRealTimers();
  });

  it('retains an unchanged timer while reconcile reads storage across the due boundary', async () => {
    execution = (await scheduler.create(input)).execution!;
    const gate = deferred();
    jest.mocked(loadItem).mockImplementationOnce(async (key, fallback) => {
      await gate.promise;
      return (mockStore.get(key) ?? fallback) as typeof fallback;
    });
    const reconciling = scheduler.reconcile();
    await flush();
    await jest.advanceTimersByTimeAsync(216000);
    gate.resolve();
    await reconciling;
    await flush();
    expect(mockRunFlow).toHaveBeenCalledTimes(1);
    expect(rows(execution.id)).toHaveLength(1);
    expect(rows(execution.id)[0].status).toBe('completed');
    expect(scheduler.getStatus(execution).nextRun).toBe('2026-10-01T13:15:00.000Z');
  });

  it('accounts exactly once for the first due tick when re-enable cursor loading crosses it', async () => {
    execution = (await scheduler.create({ ...input, enabled: false })).execution!;
    mockStore.set(`planned-execution-state/${execution.id}`, {
      lastScheduledFireAt: '2026-10-01T12:45:00.003Z',
    });
    const gate = deferred();
    const normalLoad = jest.mocked(loadItem).getMockImplementation()!;
    jest.mocked(loadItem).mockImplementation(async (key, fallback) => {
      if (key === `planned-execution-state/${execution.id}`) {
        jest.mocked(loadItem).mockImplementation(normalLoad);
        await gate.promise;
      }
      return (mockStore.get(key) ?? fallback) as typeof fallback;
    });
    const enabling = scheduler.update(execution.id, { enabled: true });
    await flush();
    await jest.advanceTimersByTimeAsync(216000);
    await flush();
    expect(mockRunFlow).not.toHaveBeenCalled();
    gate.resolve();
    await enabling;
    await flush();
    expect(mockRunFlow).toHaveBeenCalledTimes(1);
    expect(rows(execution.id)[0]).toMatchObject({ status: 'completed', triggerSummary: 'Schedule' });
    expect(mockStore.get(`planned-execution-state/${execution.id}`)).toMatchObject({
      lastScheduledFireAt: '2026-10-01T13:00:00.000Z',
    });
    expect(mockRunFlow.mock.calls[0][0].prompt).toContain('2026-10-01T13:00:00.000Z');
  });

  it.each([
    ['was switched off', (): Promise<unknown> => scheduler.update(execution.id, { enabled: false }), (): Promise<unknown> => scheduler.update(execution.id, { enabled: true })],
    ['was paused with all others', (): Promise<unknown> => scheduler.setPaused(true), (): Promise<unknown> => scheduler.setPaused(false)],
    ['had other times', async (): Promise<unknown> => undefined, (): Promise<unknown> => scheduler.update(execution.id, { trigger: { ...input.trigger, cron: '10 * * * *' } })],
  ] as const)('makes up for no start from the time it %s', async (_what, stop, goOn) => {
    execution = (await scheduler.create({ ...input, trigger: { ...input.trigger, cron: '50 14 * * *' } })).execution!;
    await stop();
    await jest.advanceTimersByTimeAsync(24 * 60 * 60_000);
    mockRunFlow.mockClear();
    await goOn();
    await flush();
    expect(mockRunFlow).not.toHaveBeenCalled();
  });

  it('makes up for the start it missed while FLUJO was not there', async () => {
    execution = (await scheduler.create(input)).execution!;
    jest.clearAllTimers();
    jest.setSystemTime(new Date('2026-10-01T13:20:00Z'));
    scheduler = new SchedulerService();
    await scheduler.reconcile();
    await flush();
    expect(rows(execution.id)).toEqual([
      expect.objectContaining({
        status: 'skipped', reason: { kind: 'flujo-closed' }, missed: { count: 1, from: '2026-10-01T13:15:00.000Z', to: '2026-10-01T13:15:00.000Z' },
      }),
      expect.objectContaining({ status: 'completed', cause: { kind: 'schedule-catchup', due: '2026-10-01T13:00:00.000Z' } }),
    ]);
  });

  describe('starts that nothing came of', () => {
    const HOUR = 60 * 60_000;
    const daily = { ...input, trigger: { ...input.trigger, timezone: 'UTC', cron: '0 14 * * *' } };
    const leftOut = () => rows(execution.id).filter(({ status }) => status === 'skipped').map(({ reason, missed }) => [reason?.kind, missed]);
    const passWithoutFlujo = async (hours: number) => {
      jest.clearAllTimers();
      jest.setSystemTime(Date.now() + hours * HOUR);
      scheduler = new SchedulerService();
      await scheduler.reconcile();
      await flush();
    };

    it('says in one line which ones FLUJO was closed for, and says it once', async () => {
      execution = (await scheduler.create({ ...input, trigger: { ...input.trigger, timezone: 'UTC', cron: '*/5 * * * *', catchUp: false } })).execution!;
      await passWithoutFlujo(2);
      expect(leftOut()).toEqual([['flujo-closed', { count: 24, from: '2026-10-01T13:00:00.000Z', to: '2026-10-01T14:55:00.000Z' }]]);
      expect(mockRunFlow).not.toHaveBeenCalled();
      await scheduler.reconcile();
      await flush();
      expect(leftOut()).toHaveLength(1);
    });

    it('still knows what was left out after the automation got a star and another folder', async () => {
      execution = (await scheduler.create({ ...daily, trigger: { ...daily.trigger, catchUp: false } })).execution!;
      await scheduler.update(execution.id, { pausedUntil: '2026-10-02T09:00:00.000Z' });
      await jest.advanceTimersByTimeAsync(4 * HOUR);
      await scheduler.update(execution.id, { favorite: true });
      await scheduler.update(execution.id, { folder: 'Mail' });
      await jest.advanceTimersByTimeAsync(20 * HOUR);
      await flush();
      expect(leftOut()).toEqual([['paused', { count: 1, from: '2026-10-01T14:00:00.000Z', to: '2026-10-01T14:00:00.000Z' }]]);
    });

    it('says nothing when none was missed', async () => {
      execution = (await scheduler.create(daily)).execution!;
      await passWithoutFlujo(1);
      expect(rows(execution.id)).toEqual([]);
    });

    it('leaves out the next start and goes on with the one after it', async () => {
      execution = (await scheduler.create(daily)).execution!;
      const { nextRun } = scheduler.getStatus(execution);
      execution = (await scheduler.update(execution.id, { pausedUntil: rightAfter(nextRun!) })).execution!;
      expect(scheduler.getStatus(execution).nextRun).toBe('2026-10-02T14:00:00.000Z');
      await jest.advanceTimersByTimeAsync(2 * HOUR);
      await flush();
      expect(mockRunFlow).not.toHaveBeenCalled();
      expect(leftOut()).toEqual([['paused', { count: 1, from: '2026-10-01T14:00:00.000Z', to: '2026-10-01T14:00:00.000Z' }]]);
      await jest.advanceTimersByTimeAsync(24 * HOUR);
      await flush();
      expect(mockRunFlow).toHaveBeenCalledTimes(1);
    });

    it.each([['0 14 * * *', 1, '2026-10-01T14:00:00.000Z'], ['0 14,20 * * *', 2, '2026-10-01T20:00:00.000Z']])('starts the one planned for the very time a pause ends: %s', async (cron, leftOutBefore, lastLeftOut) => {
      execution = (await scheduler.create({ ...daily, trigger: { ...daily.trigger, cron, catchUp: false } })).execution!;
      await scheduler.update(execution.id, { pausedUntil: '2026-10-02T14:00:00.000Z' });
      expect(scheduler.getStatus((await scheduler.get(execution.id))!).nextRun).toBe('2026-10-02T14:00:00.000Z');
      await jest.advanceTimersByTimeAsync(26 * HOUR);
      await flush();
      expect(leftOut()).toEqual([['paused', { count: leftOutBefore, from: '2026-10-01T14:00:00.000Z', to: lastLeftOut }]]);
      expect(mockRunFlow).toHaveBeenCalled();
      expect(rows(execution.id).find(({ status }) => status === 'completed')!.firedAt).toMatch(/^2026-10-02T14:00/);
    });

    it('starts the one planned for the moment in which the amount of a month no longer holds it back', async () => {
      execution = (await scheduler.create({ ...daily, trigger: { ...daily.trigger, catchUp: false } })).execution!;
      await scheduler.pauseUntil(new Date('2026-10-01T14:00:00.000Z'));
      await jest.advanceTimersByTimeAsync(2 * HOUR);
      await flush();
      expect(mockRunFlow).toHaveBeenCalledTimes(1);
      expect(leftOut()).toEqual([]);
    });

    it('starts as planned when the person takes that back', async () => {
      execution = (await scheduler.create(daily)).execution!;
      await scheduler.update(execution.id, { pausedUntil: '2026-10-01T14:00:00.000Z' });
      await scheduler.update(execution.id, { pausedUntil: undefined });
      await jest.advanceTimersByTimeAsync(2 * HOUR);
      await flush();
      expect(mockRunFlow).toHaveBeenCalledTimes(1);
      expect(leftOut()).toEqual([]);
    });

    it('says what it slept through, beside the one start it makes up for', async () => {
      execution = (await scheduler.create({ ...input, trigger: { ...input.trigger, timezone: 'UTC', cron: '0 * * * *' } })).execution!;
      jest.setSystemTime(new Date('2026-10-01T16:30:00.000Z'));
      await jest.advanceTimersByTimeAsync(HOUR);
      await flush();
      expect(leftOut()).toEqual([['computer-slept', { count: 3, from: '2026-10-01T14:00:00.000Z', to: '2026-10-01T16:00:00.000Z' }]]);
    });
  });

  it('still admits the first future tick after a normal disable and re-enable', async () => {
    execution = (await scheduler.create(input)).execution!;
    await scheduler.update(execution.id, { enabled: false });
    await scheduler.update(execution.id, { enabled: true });
    await jest.advanceTimersByTimeAsync(216000);
    await flush();
    expect(mockRunFlow).toHaveBeenCalledTimes(1);
    expect(rows(execution.id)[0].status).toBe('completed');
  });

  it.each(['disable', 'pause', 'delete', 'replace'] as const)(
    'does not dispatch a tick waiting for initialization after durable %s', async action => {
      execution = (await scheduler.create({ ...input, enabled: false })).execution!;
      const gate = deferred();
      const normalLoad = jest.mocked(loadItem).getMockImplementation()!;
      jest.mocked(loadItem).mockImplementation(async (key, fallback) => {
        if (key === `planned-execution-state/${execution.id}`) {
          jest.mocked(loadItem).mockImplementation(normalLoad);
          await gate.promise;
        }
        return (mockStore.get(key) ?? fallback) as typeof fallback;
      });
      const enabling = scheduler.update(execution.id, { enabled: true });
      await flush();
      await jest.advanceTimersByTimeAsync(216000);
      const stopping = action === 'pause' ? scheduler.setPaused(true)
        : action === 'delete' ? scheduler.delete(execution.id)
        : scheduler.update(execution.id, action === 'disable' ? { enabled: false } : {
            prompt: 'Replacement check', trigger: { ...input.trigger, catchUp: false },
          });
      await flush();
      gate.resolve();
      await Promise.all([enabling, stopping]);
      await flush();
      expect(mockRunFlow).not.toHaveBeenCalled();
      expect(rows(execution.id)).toHaveLength(0);
    },
  );

  it('runs an occurrence whose place in the schedule could not be saved, names it, and clears that after recovery', async () => {
    execution = (await scheduler.create(input)).execution!;
    jest.mocked(saveItem).mockRejectedValueOnce(new Error('disk unavailable'));
    await jest.advanceTimersByTimeAsync(216000);
    await flush();
    expect(mockRunFlow).toHaveBeenCalledTimes(1);
    expect(scheduler.getStatus(execution).lastTriggerError)
      .toMatch(/2026-10-01T13:00:00.000Z.*disk unavailable/);
    await jest.advanceTimersByTimeAsync(15 * 60 * 1000);
    await flush();
    expect(mockRunFlow).toHaveBeenCalledTimes(2);
    expect(scheduler.getStatus(execution).lastTriggerError).toBeUndefined();
  });
});
