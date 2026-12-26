import {
  deleteCollectionItem,
  listCollectionItems,
  loadCollectionItem,
  saveCollectionItem,
} from '@/utils/storage/backend';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { StorageKey } from '@/shared/types/storage';
import type { PlannedExecution, TriggerFirePayload } from '@/shared/types/plannedExecution';
import type { EventSteeringRequest } from './eventSteering';

/**
 * The line of starts: one small file per start in db/scheduler-starts, kept until the start has run. The settings of the
 * automation are never copied here, so a start always runs with what is saved when its turn comes.
 */
export interface SchedulerStart {
  schemaVersion: 1;
  runId: string;
  /** Grows with time, so the starts keep their order across restarts. */
  sequence: number;
  executionId: string;
  generationId: string;
  payload: TriggerFirePayload;
  /** Set for an event a running chat could not take yet; it goes to that chat first. */
  steer?: EventSteeringRequest;
  /** Multi-user mode: who pressed "Run now". Every other start acts for the person who set the automation up. */
  startedBy?: string;
  queuedAt: string;
  /** Written right before the agent starts. Such a start never runs again by itself. */
  startedAt?: string;
  conversationId?: string;
  /** FLUJO ended during the run and the run history says so. The file stays for "Run again". */
  interruptedAt?: string;
  /** Cleared and brought back. What started it does not look at that change again, so it is written down whatever it was. */
  broughtBack?: true;
}

/** What "Clear them" puts in the trash. */
export interface ClearedStarts {
  execution: PlannedExecution;
  starts: SchedulerStart[];
}

const COLLECTION = StorageKey.SCHEDULER_STARTS;
let lastSequence = 0;

export function nextStartSequence(): number {
  lastSequence = Math.max(lastSequence + 1, Date.now() * 1000);
  return lastSequence;
}

const retry = <T>(task: () => Promise<T>) => retryTransientFileOperation(task, { label: 'scheduler-start' });

/** Writes a start down, or answers the one already written under the same run id. */
export function addSchedulerStart(start: SchedulerStart): Promise<SchedulerStart> {
  return retry(async () => {
    const written = await loadCollectionItem<SchedulerStart | null>(COLLECTION, start.runId, null);
    if (written) return written;
    await saveCollectionItem(COLLECTION, start.runId, start);
    return start;
  });
}

export function updateSchedulerStart(start: SchedulerStart): Promise<void> {
  return retry(() => saveCollectionItem(COLLECTION, start.runId, start));
}

export function loadSchedulerStart(runId: string): Promise<SchedulerStart | null> {
  return loadCollectionItem<SchedulerStart | null>(COLLECTION, runId, null);
}

/** All written starts in order. A damaged file costs only its own start; one from a newer FLUJO stays untouched. */
export async function listSchedulerStarts(): Promise<SchedulerStart[]> {
  const starts = (await listCollectionItems<SchedulerStart>(COLLECTION))
    .filter(start => start?.schemaVersion === 1)
    .sort((left, right) => left.sequence - right.sequence);
  lastSequence = Math.max(lastSequence, starts.at(-1)?.sequence ?? 0);
  return starts;
}

export function removeSchedulerStart(runId: string): Promise<void> {
  return retry(() => deleteCollectionItem(COLLECTION, runId));
}
