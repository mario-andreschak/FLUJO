/**
 * Tests for Stage 3 (#78) of the #16 custom-encryption fix: the scheduler's
 * locked-encryption fire guard.
 *
 * While USER encryption is locked, a trigger fire must NOT run the flow (its
 * secrets — ${global:...} bindings and model API keys — are undecryptable).
 * The start waits in line and runs once the keys are back. A poll or URL watch
 * records a `skipped` run instead: it finds the same change again by itself.
 *
 * Storage is mocked in-memory (below the service, so envelope/ring-buffer/state
 * logic runs through real code); runFlow is mocked at the boundary the service
 * lazy-imports; and the encryption lock helper is mocked so we can flip the
 * locked state at will.
 */
import { SchedulerService } from '@/backend/services/scheduler';
import type { RunRecord } from '@/shared/types/plannedExecution';
import { waitUntil } from '../helpers/waitFor';

// --- in-memory storage --------------------------------------------------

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

// --- runFlow mock ---------------------------------------------------------

const runFlowMock = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (...args: unknown[]) => runFlowMock(...args),
}));

// --- encryption lock state (flippable) ------------------------------------

let locked = false;
jest.mock('@/utils/encryption/secure', () => ({
  isEncryptionLocked: jest.fn(async () => locked),
}));

const mockRecordStatisticsEvent = jest.fn();
jest.mock('@/backend/services/statistics', () => ({
  classifySchedulerSkip: jest.fn(() => 'encryption_locked'),
  createStatisticsEvent: jest.fn((event: Record<string, unknown>) => event),
  recordStatisticsEvent: jest.fn((event: Record<string, unknown>) =>
    mockRecordStatisticsEvent(event)
  ),
}));

const completedResult = {
  status: 'completed',
  outputText: 'All done',
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0, byNode: {} },
  messages: [],
  conversationId: 'x',
  sharedState: {},
};

const scheduleInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'Daily digest',
  enabled: true,
  flowId: 'flow-1',
  prompt: 'Summarize the news',
  trigger: { type: 'schedule' as const, cron: '0 9 * * *' },
  ...overrides,
});

const readRuns = (id: string) => (store.get(`planned-execution-runs/${id}`) as RunRecord[]) ?? [];

describe('SchedulerService locked-encryption fire guard (#78)', () => {
  let scheduler: SchedulerService;

  beforeEach(() => {
    store.clear();
    runFlowMock.mockReset();
    runFlowMock.mockResolvedValue(completedResult);
    locked = false;
    mockRecordStatisticsEvent.mockReset();
    scheduler = new SchedulerService();
  });

  it.each(['schedule', 'webhook', 'manual'] as const)('a %s start waits while locked and runs after the unlock', async kind => {
    const { execution } = await scheduler.create(scheduleInput());
    locked = true;

    const waiting = scheduler.fire(execution!, { kind, summary: kind });
    await waitUntil(() => scheduler.getStatus(execution!).waitingStarts === 1);
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(readRuns(execution!.id)).toEqual([]);

    locked = false;
    await scheduler.reconcile();
    expect((await waiting).status).toBe('completed');
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('a poll records a skipped "encryption locked" run and never invokes the flow while locked', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    locked = true;

    const record = await scheduler.fire(execution!, { kind: 'mcp-poll', summary: 'Poll' });

    expect(record.status).toBe('skipped');
    expect(record.error).toBe('encryption locked');
    expect(runFlowMock).not.toHaveBeenCalled();

    const runs = readRuns(execution!.id);
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe('skipped');
    expect(runs[0].error).toBe('encryption locked');
    expect(mockRecordStatisticsEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'scheduler.skip',
      runId: record.runId,
      source: 'schedule',
      plannedExecution: { id: execution!.id, name: execution!.name },
      reason: 'encryption_locked',
    }));
  });

  it('"Run now" says that the start waits instead of failing or hanging', async () => {
    const { execution } = await scheduler.create(scheduleInput());
    locked = true;
    expect(await scheduler.runNow(execution!.id)).toEqual({
      queued: { runId: expect.any(String), queuedAt: expect.any(String) },
    });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('fires normally once unlocked', async () => {
    const { execution } = await scheduler.create(scheduleInput());

    locked = true;
    const skipped = await scheduler.fire(execution!, { kind: 'url-watch', summary: 'Page' });
    expect(skipped.status).toBe('skipped');
    expect(runFlowMock).not.toHaveBeenCalled();

    locked = false;
    const record = await scheduler.fire(execution!, { kind: 'schedule', summary: 'Schedule' });
    expect(record.status).toBe('completed');
    expect(runFlowMock).toHaveBeenCalledTimes(1);
    expect(mockRecordStatisticsEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'scheduler.fire',
      runId: record.runId,
      outcome: 'fired',
      conversationId: record.conversationId,
      plannedExecution: { id: execution!.id, name: execution!.name },
    }));

    const statuses = readRuns(execution!.id).map(r => r.status).sort();
    expect(statuses).toEqual(['completed', 'skipped']);
  });
});
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: async (
    _id: string,
    task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>,
  ) => task({ assertOwned: async () => undefined }),
}));
