import { createHash } from 'node:crypto';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { withPersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { PlannedExecution, TriggerFirePayload } from '@/shared/types/plannedExecution';

const KEY = 'scheduler_start_line' as StorageKey;
const LOCK_ID = 'scheduler_start_line';
let mutationTail: Promise<void> = Promise.resolve();

function serializeMutation<T>(mutation: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(mutation, mutation);
  mutationTail = result.then(() => undefined, () => undefined);
  return result;
}

export interface DurableSchedulerStart {
  schemaVersion: 1;
  id: string;
  sequence: number;
  execution: PlannedExecution;
  payload: TriggerFirePayload;
  runId: string;
  bypassOverlap: boolean;
  queuedAt: string;
}

interface SchedulerStartLineFile {
  version: 1;
  nextSequence: number;
  starts: DurableSchedulerStart[];
}

const emptyFile = (): SchedulerStartLineFile => ({
  version: 1,
  nextSequence: 1,
  starts: [],
});

async function loadFile(): Promise<SchedulerStartLineFile> {
  const stored = await loadItem<SchedulerStartLineFile>(KEY, emptyFile());
  if (stored?.version !== 1 || !Array.isArray(stored.starts)) return emptyFile();
  const starts = stored.starts
    .filter((start): start is DurableSchedulerStart => Boolean(
      start
      && start.schemaVersion === 1
      && typeof start.id === 'string'
      && Number.isSafeInteger(start.sequence)
      && typeof start.runId === 'string'
      && typeof start.queuedAt === 'string'
      && start.execution
      && start.payload,
    ))
    .sort((left, right) => left.sequence - right.sequence);
  const nextSequence = Math.max(
    Number.isSafeInteger(stored.nextSequence) ? stored.nextSequence : 1,
    ...starts.map((start) => start.sequence + 1),
  );
  return { version: 1, nextSequence, starts };
}

function startId(execution: PlannedExecution, runId: string): string {
  return `start-${createHash('sha256')
    .update(`${execution.id}\0${execution.generationId ?? execution.createdAt}\0${runId}`)
    .digest('hex')
    .slice(0, 48)}`;
}

export async function enqueueSchedulerStart(input: {
  execution: PlannedExecution;
  payload: TriggerFirePayload;
  runId: string;
  bypassOverlap: boolean;
}): Promise<DurableSchedulerStart> {
  return serializeMutation(bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    const id = startId(input.execution, input.runId);
    const existing = file.starts.find((start) => start.id === id);
    if (existing) return existing;
    const start: DurableSchedulerStart = {
      schemaVersion: 1,
      id,
      sequence: file.nextSequence,
      execution: input.execution,
      payload: input.payload,
      runId: input.runId,
      bypassOverlap: input.bypassOverlap,
      queuedAt: new Date().toISOString(),
    };
    file.nextSequence += 1;
    file.starts.push(start);
    await lock.assertOwned();
    await saveItem(KEY, file);
    return start;
  })));
}

export async function listSchedulerStarts(): Promise<DurableSchedulerStart[]> {
  return (await loadFile()).starts;
}

export async function removeSchedulerStart(id: string): Promise<void> {
  await serializeMutation(bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    const starts = file.starts.filter((start) => start.id !== id);
    if (starts.length === file.starts.length) return;
    await lock.assertOwned();
    await saveItem(KEY, { ...file, starts });
  })));
}
