import type { RunRecord } from '@/shared/types/plannedExecution';
import type { FlowRunEvent } from '@/backend/services/scheduler/flowRunEventBus';
import {
  drainStableTerminalPublications,
  upsertStableRunRecord,
  type StableTerminalPublicationReceipt,
} from '@/backend/services/scheduler/runHistory';

const storage = new Map<string, unknown>();
let failHistoryRead = false;
let failHistoryWrite = false;
let failOutboxAck = false;

jest.mock('@/utils/storage/backend', () => ({
  DamagedFileError: class extends Error {},
  loadItem: jest.fn(async (key: string, defaultValue: unknown) => {
    if (failHistoryRead && key === 'planned-execution-runs/execution_outbox') {
      throw Object.assign(new Error('EBUSY: history momentarily locked'), { code: 'EBUSY' });
    }
    return storage.has(key) ? structuredClone(storage.get(key)) : defaultValue;
  }),
  saveItem: jest.fn(async (key: string, value: unknown) => {
    if (failHistoryWrite && key === 'planned-execution-runs/execution_outbox') {
      failHistoryWrite = false;
      throw new Error('crash after receipt before history');
    }
    if (failOutboxAck && key === 'scheduler-terminal-publication-outbox') {
      failOutboxAck = false;
      throw new Error('crash after publish before receipt ack');
    }
    storage.set(key, structuredClone(value));
  }),
  clearItem: jest.fn(async (key: string) => {
    storage.delete(key);
  }),
  assertSafeCollectionId: jest.fn(),
}));

const lockChains = new Map<string, Promise<unknown>>();
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: <T>(
    id: string,
    task: (lock: { assertOwned(): Promise<void> }) => Promise<T>,
  ): Promise<T> => {
    const previous = lockChains.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => task({ assertOwned: async () => undefined }));
    const settled = run.then(() => undefined, () => undefined);
    lockChains.set(id, settled);
    void settled.finally(() => {
      if (lockChains.get(id) === settled) lockChains.delete(id);
    });
    return run;
  },
}));

const record: RunRecord = {
  runId: 'delivery_run_outbox',
  conversationId: 'conversation_outbox',
  firedAt: '2026-08-09T12:00:00.000Z',
  finishedAt: '2026-08-09T12:00:05.000Z',
  status: 'completed',
  triggerSummary: 'Schedule',
  outputText: 'done',
  personaId: 'persona_outbox',
  activityId: 'activity_outbox',
  behaviorRevisionId: 'revision_outbox',
};

const event: FlowRunEvent = {
  flowId: 'flow_outbox',
  executionId: 'execution_outbox',
  runId: record.runId,
  conversationId: record.conversationId,
  status: 'completed',
  outputText: record.outputText,
  firedBy: 'schedule',
  chainDepth: 0,
  timestamp: record.finishedAt!,
  deliveryId: 'terminal-publication-outbox',
};

const receipt: StableTerminalPublicationReceipt = {
  id: event.deliveryId!,
  executionId: 'execution_outbox',
  runId: record.runId,
  event,
  record,
  createdAt: record.finishedAt!,
};

describe('stable scheduler terminal publication outbox', () => {
  beforeEach(() => {
    storage.clear();
    lockChains.clear();
    failHistoryRead = false;
    failHistoryWrite = false;
    failOutboxAck = false;
  });

  it('repairs and publishes a receipt-before-history crash without a source retry', async () => {
    failHistoryWrite = true;
    await expect(upsertStableRunRecord('execution_outbox', record, receipt))
      .rejects.toThrow('crash after receipt before history');

    expect(storage.has('planned-execution-runs/execution_outbox')).toBe(false);
    expect(storage.get('scheduler-terminal-publication-outbox')).toMatchObject({
      pending: { [receipt.id]: receipt },
    });

    const published: FlowRunEvent[] = [];
    await expect(drainStableTerminalPublications((candidate) => {
      published.push(candidate);
    })).resolves.toBe(1);

    expect(storage.get('planned-execution-runs/execution_outbox')).toEqual([record]);
    expect(published).toEqual([event]);
    expect(storage.get('scheduler-terminal-publication-outbox')).toEqual({
      version: 1,
      pending: {},
    });
  });

  it('replays the same stable identity after publish-before-ack crash', async () => {
    await upsertStableRunRecord('execution_outbox', record, receipt);
    const published: FlowRunEvent[] = [];
    failOutboxAck = true;

    await expect(drainStableTerminalPublications((candidate) => {
      published.push(candidate);
    })).rejects.toThrow('crash after publish before receipt ack');
    await expect(drainStableTerminalPublications((candidate) => {
      published.push(candidate);
    })).resolves.toBe(1);

    expect(published).toHaveLength(2);
    expect(published[0].deliveryId).toBe(event.deliveryId);
    expect(published[1]).toEqual(published[0]);
  });

  it('releases the outbox lock while publishing so a listener can write history and drain its own receipt', async () => {
    await upsertStableRunRecord('execution_outbox', record, receipt);
    const record2: RunRecord = {
      ...record,
      runId: 'delivery_run_nested',
      conversationId: 'conversation_nested',
      finishedAt: '2026-08-09T12:00:06.000Z',
    };
    const event2: FlowRunEvent = {
      ...event,
      executionId: 'execution_nested',
      runId: record2.runId,
      conversationId: record2.conversationId,
      timestamp: record2.finishedAt!,
      deliveryId: 'terminal-publication-nested',
    };
    const receipt2: StableTerminalPublicationReceipt = {
      id: event2.deliveryId!,
      executionId: 'execution_nested',
      runId: record2.runId,
      event: event2,
      record: record2,
      createdAt: record2.finishedAt!,
    };

    const outerPublished: string[] = [];
    const innerPublished: string[] = [];
    const drainPromise = drainStableTerminalPublications(async (candidate) => {
      outerPublished.push(candidate.deliveryId!);
      await upsertStableRunRecord('execution_nested', record2, receipt2);
      await drainStableTerminalPublications((nested) => {
        innerPublished.push(nested.deliveryId!);
      });
    });

    const result = await Promise.race([
      drainPromise,
      new Promise<'deadlocked'>((resolve) => setTimeout(() => resolve('deadlocked'), 300)),
    ]);

    expect(result).toBe(1);
    expect(outerPublished).toEqual([event.deliveryId]);
    expect(innerPublished).toEqual([event2.deliveryId]);
    expect(storage.get('scheduler-terminal-publication-outbox')).toEqual({
      version: 1,
      pending: {},
    });
  });

  it('continues draining later receipts when an earlier receipt fails to publish', async () => {
    const record2: RunRecord = {
      ...record,
      runId: 'delivery_run_second',
      conversationId: 'conversation_second',
      finishedAt: '2026-08-09T12:00:06.000Z',
    };
    const event2: FlowRunEvent = {
      ...event,
      executionId: 'execution_second',
      runId: record2.runId,
      conversationId: record2.conversationId,
      timestamp: record2.finishedAt!,
      deliveryId: 'terminal-publication-second',
    };
    const receipt2: StableTerminalPublicationReceipt = {
      id: event2.deliveryId!,
      executionId: 'execution_second',
      runId: record2.runId,
      event: event2,
      record: record2,
      createdAt: record2.finishedAt!,
    };

    await upsertStableRunRecord('execution_outbox', record, receipt);
    await upsertStableRunRecord('execution_second', record2, receipt2);

    const seen: string[] = [];
    let failFirst = true;
    await expect(drainStableTerminalPublications((candidate) => {
      seen.push(candidate.deliveryId!);
      if (candidate.deliveryId === receipt.id && failFirst) {
        failFirst = false;
        throw new Error('downstream listener failed');
      }
    })).rejects.toThrow('downstream listener failed');

    expect(seen).toEqual([receipt.id, receipt2.id]);
    expect(storage.get('scheduler-terminal-publication-outbox')).toEqual({
      version: 1,
      pending: { [receipt.id]: receipt },
    });

    await expect(drainStableTerminalPublications((candidate) => {
      seen.push(candidate.deliveryId!);
    })).resolves.toBe(1);
    expect(seen).toEqual([receipt.id, receipt2.id, receipt.id]);
    expect(storage.get('scheduler-terminal-publication-outbox')).toEqual({
      version: 1,
      pending: {},
    });
  });

  it('does not overwrite prior history when draining a receipt whose history file is unreadable', async () => {
    const priorRecord: RunRecord = {
      ...record,
      runId: 'prior_run_kept',
      conversationId: 'prior_conv_kept',
    };
    storage.set('planned-execution-runs/execution_outbox', [priorRecord]);
    storage.set('scheduler-terminal-publication-outbox', {
      version: 1,
      pending: { [receipt.id]: receipt },
    });

    failHistoryRead = true;
    const published: string[] = [];
    await expect(drainStableTerminalPublications((candidate) => {
      published.push(candidate.deliveryId!);
    })).rejects.toMatchObject({ code: 'EBUSY' });

    expect(published).toEqual([]);
    expect(storage.get('planned-execution-runs/execution_outbox')).toEqual([priorRecord]);
    expect(storage.get('scheduler-terminal-publication-outbox')).toEqual({
      version: 1,
      pending: { [receipt.id]: receipt },
    });
  });
});
