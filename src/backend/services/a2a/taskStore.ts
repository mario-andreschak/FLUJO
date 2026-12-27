import { createHash } from 'node:crypto';
import path from 'node:path';
import type { A2AMessage, A2ATask, A2ATaskState } from '@/shared/types/a2a';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItemsWithStats,
  loadCollectionItem,
  runInWriteChain,
  saveCollectionItem,
} from '@/utils/storage/backend';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { readPackedJson, writePackedJson } from '@/utils/storage/packedPages';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/a2a/taskStore');

const A2A_TASKS_COLLECTION = 'a2a_tasks';
const PACK_FINISHED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const PACK_INTERVAL_MS = 60 * 60 * 1000;

/** A task that runs in this process. It ends when its work is done or `controller` is aborted by tasks/cancel. */
export interface LiveA2ATask {
  controller: AbortController;
  /** The task once it is saved as being worked on. */
  started: Promise<A2ATask>;
  finished: Promise<A2ATask>;
}

const globals = globalThis as typeof globalThis & {
  __flujoA2ATasks?: { live: Map<string, LiveA2ATask>; lastPackedAt: number };
};
const registry = () => (globals.__flujoA2ATasks ??= { live: new Map(), lastPackedAt: 0 });

function fileOf(callerId: string, taskId: string): string {
  return `a2a_${createHash('sha256').update(`${callerId}\u0000${taskId}`).digest('hex').slice(0, 56)}`;
}

const liveKey = (callerId: string, taskId: string) => workspaceCacheKey('a2a-task', fileOf(callerId, taskId));

const withTaskLock = <T>(callerId: string, taskId: string, work: () => Promise<T>) =>
  runInWriteChain(`a2a-task:${fileOf(callerId, taskId)}`, work);

type RecoverA2ATask = (task: A2ATask) => Promise<A2ATask | undefined>;

export function isSafeA2ATaskId(taskId: unknown): taskId is string {
  if (typeof taskId !== 'string' || !taskId.trim()) return false;
  try {
    assertSafeCollectionId(taskId);
    return true;
  } catch {
    return false;
  }
}

export function isFinishedA2AState(state: A2ATaskState): boolean {
  return ['completed', 'failed', 'canceled', 'rejected'].includes(state);
}

const packedFile = (id: string) => path.join(getWorkspaceDataDir(), 'db', 'a2a-tasks-finished', `${id}.json.gz`);

/** One after the other, and nobody waits for it. */
async function packFinishedTasks(): Promise<void> {
  const now = Date.now();
  if (now - registry().lastPackedAt < PACK_INTERVAL_MS) return;
  registry().lastPackedAt = now;
  const records = await listCollectionItemsWithStats<A2ATask>(A2A_TASKS_COLLECTION);
  for (const { id, item, mtimeMs } of records) {
    if (!isFinishedA2AState(item.status.state) || now - mtimeMs <= PACK_FINISHED_AFTER_MS) continue;
    try {
      await writePackedJson(packedFile(id), item);
      await deleteCollectionItem(A2A_TASKS_COLLECTION, id);
    } catch (error) {
      log.warn('A finished task is packed later', { id, error });
    }
  }
}

async function load(callerId: string, taskId: string): Promise<A2ATask | null> {
  const id = fileOf(callerId, taskId);
  const open = await loadCollectionItem<A2ATask | null>(A2A_TASKS_COLLECTION, id, null);
  if (open) return open;
  return (await readPackedJson(packedFile(id)) as A2ATask | undefined) ?? null;
}

const save = (callerId: string, task: A2ATask) =>
  saveCollectionItem(A2A_TASKS_COLLECTION, fileOf(callerId, task.id), task);

/** Saves a task. A task that is over keeps its first end; the answer is what is saved then. */
export async function saveA2ATask(task: A2ATask, callerId: string): Promise<A2ATask> {
  const saved = await withTaskLock(callerId, task.id, async () => {
    const current = await load(callerId, task.id);
    if (current && isFinishedA2AState(current.status.state)) return current;
    await save(callerId, task);
    return task;
  });
  void packFinishedTasks().catch(error => log.warn('Finished tasks are packed later', error));
  return saved;
}

/** The saved task. One that nobody works on any more, because FLUJO was restarted, is over with that reason. */
async function loadSettled(callerId: string, taskId: string, recover?: RecoverA2ATask): Promise<A2ATask | null> {
  const task = await load(callerId, taskId);
  if (!task || isFinishedA2AState(task.status.state) || registry().live.has(liveKey(callerId, taskId))) return task;
  const recovered = await recover?.(task);
  if (recovered) {
    await save(callerId, recovered);
    return recovered;
  }
  const message: A2AMessage = {
    kind: 'message',
    messageId: `restart_${Date.now()}`,
    role: 'agent',
    parts: [{ kind: 'text', text: 'FLUJO was restarted before this task was done. Send the message again.' }],
    contextId: task.contextId,
    taskId: task.id,
  };
  const ended: A2ATask = {
    ...task,
    status: { state: 'failed', message, timestamp: new Date().toISOString() },
    history: [...(task.history ?? []), message],
  };
  await save(callerId, ended);
  return ended;
}

export async function getA2ATask(taskId: string, callerId: string, recover?: RecoverA2ATask): Promise<A2ATask | null> {
  if (!isSafeA2ATaskId(taskId)) return null;
  return withTaskLock(callerId, taskId, () => loadSettled(callerId, taskId, recover));
}

export function liveA2ATask(taskId: string, callerId: string): LiveA2ATask | undefined {
  return registry().live.get(liveKey(callerId, taskId));
}

/**
 * Starts a task under an id that is still free; otherwise answers the task that has it, and its run while it lasts.
 * `work` calls `onStarted` once the task is saved as being worked on.
 */
export async function startA2ATask(
  taskId: string,
  callerId: string,
  work: (signal: AbortSignal, onStarted: (task: A2ATask) => void) => Promise<A2ATask>,
  recover?: RecoverA2ATask,
): Promise<{ taken: A2ATask | null; live?: LiveA2ATask }> {
  const key = liveKey(callerId, taskId);
  const controller = new AbortController();
  let begin!: () => void;
  const claimed = new Promise<void>((resolve) => { begin = resolve; });
  let onStarted!: (task: A2ATask) => void;
  const saved = new Promise<A2ATask>((resolve) => { onStarted = resolve; });
  const finished = claimed.then(() => work(controller.signal, onStarted)).finally(() => registry().live.delete(key));
  const live: LiveA2ATask = { controller, started: Promise.race([saved, finished]), finished };
  live.started.catch(() => undefined);
  finished.catch(() => undefined);

  const other = await withTaskLock(callerId, taskId, async () => {
    const running = liveA2ATask(taskId, callerId);
    const taken = await loadSettled(callerId, taskId, recover);
    if (running || taken) return { taken, ...(running ? { live: running } : {}) };
    registry().live.set(key, live);
    return undefined;
  });
  if (other) return other;
  begin();
  return { taken: null, live };
}
