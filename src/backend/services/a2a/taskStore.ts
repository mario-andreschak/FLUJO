import { createHash } from 'node:crypto';
import type { A2AMessage, A2ATask } from '@/shared/types/a2a';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItemsWithStats,
  loadCollectionItem,
  saveCollectionItem,
} from '@/utils/storage/backend';
import { workspaceCacheKey } from '@/utils/workspace';

export const A2A_TASKS_COLLECTION = 'a2a_tasks';
const MAX_TASK_HISTORY_MESSAGES = 200;
const TERMINAL_TASK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

interface LiveA2ATaskRegistry {
  controllers: Map<string, AbortController>;
  canceling: Set<string>;
  locks: Map<string, Promise<void>>;
  lastPrunedAt: number;
}

const globals = globalThis as typeof globalThis & {
  __flujoA2ATaskRegistry?: LiveA2ATaskRegistry;
};

function liveRegistry(): LiveA2ATaskRegistry {
  const registry = (globals.__flujoA2ATaskRegistry ??= {
    controllers: new Map(),
    canceling: new Set(),
    locks: new Map(),
    lastPrunedAt: 0,
  });
  registry.canceling ??= new Set();
  return registry;
}

function callerTaskId(callerId: string, taskId: string): string {
  return `a2a_${createHash('sha256').update(`${callerId}\u0000${taskId}`).digest('hex').slice(0, 56)}`;
}

function taskKey(callerId: string, taskId: string): string {
  return workspaceCacheKey('a2a-task', callerTaskId(callerId, taskId));
}

async function withTaskLock<T>(callerId: string, taskId: string, work: () => Promise<T>): Promise<T> {
  const key = taskKey(callerId, taskId);
  const previous = liveRegistry().locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  liveRegistry().locks.set(key, queued);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (liveRegistry().locks.get(key) === queued) liveRegistry().locks.delete(key);
  }
}

export function isSafeA2ATaskId(taskId: unknown): taskId is string {
  if (typeof taskId !== 'string' || !taskId.trim()) return false;
  try {
    assertSafeCollectionId(taskId);
    return true;
  } catch {
    return false;
  }
}

function boundedTask(task: A2ATask): A2ATask {
  return task.history && task.history.length > MAX_TASK_HISTORY_MESSAGES
    ? { ...task, history: task.history.slice(-MAX_TASK_HISTORY_MESSAGES) }
    : task;
}

function terminal(state: A2ATask['status']['state']): boolean {
  return ['completed', 'failed', 'canceled', 'rejected'].includes(state);
}

async function pruneExpiredTasks(): Promise<void> {
  const registry = liveRegistry();
  const now = Date.now();
  if (now - registry.lastPrunedAt < PRUNE_INTERVAL_MS) return;
  registry.lastPrunedAt = now;
  const records = await listCollectionItemsWithStats<A2ATask>(A2A_TASKS_COLLECTION);
  await Promise.allSettled(
    records
      .filter(({ item, mtimeMs }) => terminal(item.status.state) && now - mtimeMs > TERMINAL_TASK_RETENTION_MS)
      .map(({ id }) => deleteCollectionItem(A2A_TASKS_COLLECTION, id)),
  );
}

async function loadStoredTask(callerId: string, taskId: string): Promise<A2ATask | null> {
  return loadCollectionItem<A2ATask | null>(
    A2A_TASKS_COLLECTION,
    callerTaskId(callerId, taskId),
    null,
  );
}

export async function saveA2ATask(task: A2ATask, callerId: string): Promise<A2ATask> {
  assertSafeCollectionId(task.id);
  const saved = await withTaskLock(callerId, task.id, async () => {
    const current = await loadStoredTask(callerId, task.id);
    if (current && terminal(current.status.state) && current.status.state !== task.status.state) {
      return current;
    }
    const bounded = boundedTask(task);
    await saveCollectionItem(A2A_TASKS_COLLECTION, callerTaskId(callerId, task.id), bounded);
    return bounded;
  });
  await pruneExpiredTasks();
  return saved;
}

function restartFailure(task: A2ATask): A2ATask {
  const message: A2AMessage = {
    kind: 'message',
    messageId: `restart_${Date.now()}`,
    role: 'agent',
    parts: [{ kind: 'text', text: 'FLUJO restarted before this A2A task finished. Send the message again.' }],
    contextId: task.contextId,
    taskId: task.id,
  };
  return boundedTask({
    ...task,
    status: {
      state: 'failed',
      message,
      timestamp: new Date().toISOString(),
    },
    history: [...(task.history ?? []), message],
  });
}

export async function getA2ATask(
  taskId: string,
  callerId: string,
  options: { healOrphaned?: boolean } = {},
): Promise<A2ATask | null> {
  if (!isSafeA2ATaskId(taskId)) return null;
  return withTaskLock(callerId, taskId, async () => {
    const task = await loadStoredTask(callerId, taskId);
    if (
      !task
      || options.healOrphaned === false
      || !['submitted', 'working'].includes(task.status.state)
      || liveRegistry().controllers.has(taskKey(callerId, taskId))
      || liveRegistry().canceling.has(taskKey(callerId, taskId))
    ) {
      return task;
    }
    const healed = restartFailure(task);
    await saveCollectionItem(A2A_TASKS_COLLECTION, callerTaskId(callerId, taskId), healed);
    return healed;
  });
}

export async function claimA2ATaskTurn(
  taskId: string,
  callerId: string,
  controller: AbortController,
): Promise<{ existingTask: A2ATask | null; unregister: (() => void) | null }> {
  return withTaskLock(callerId, taskId, async () => {
    const key = taskKey(callerId, taskId);
    const registry = liveRegistry();
    let existingTask = await loadStoredTask(callerId, taskId);
    if (
      existingTask
      && ['submitted', 'working'].includes(existingTask.status.state)
      && !registry.controllers.has(key)
    ) {
      existingTask = restartFailure(existingTask);
      await saveCollectionItem(A2A_TASKS_COLLECTION, callerTaskId(callerId, taskId), existingTask);
    }
    if (registry.controllers.has(key)) return { existingTask, unregister: null };
    registry.controllers.set(key, controller);
    return {
      existingTask,
      unregister: () => {
        if (registry.controllers.get(key) === controller) registry.controllers.delete(key);
      },
    };
  });
}

export function claimLiveA2ATask(
  taskId: string,
  callerId: string,
  controller: AbortController,
): (() => void) | null {
  const key = taskKey(callerId, taskId);
  const registry = liveRegistry();
  if (registry.controllers.has(key)) return null;
  registry.controllers.set(key, controller);
  return () => {
    if (registry.controllers.get(key) === controller) registry.controllers.delete(key);
  };
}

export function registerLiveA2ATask(
  taskId: string,
  callerId: string,
  controller: AbortController,
): () => void {
  const key = taskKey(callerId, taskId);
  liveRegistry().controllers.set(key, controller);
  return () => {
    const current = liveRegistry().controllers.get(key);
    if (current === controller) liveRegistry().controllers.delete(key);
  };
}

export function hasLiveA2ATask(taskId: string, callerId: string): boolean {
  return liveRegistry().controllers.has(taskKey(callerId, taskId));
}

export function beginCancelA2ATask(taskId: string, callerId: string): () => void {
  const key = taskKey(callerId, taskId);
  liveRegistry().canceling.add(key);
  return () => liveRegistry().canceling.delete(key);
}

export function cancelLiveA2ATask(taskId: string, callerId: string): boolean {
  const key = taskKey(callerId, taskId);
  const controller = liveRegistry().controllers.get(key);
  if (!controller) return false;
  controller.abort(new Error('Cancelled via A2A tasks/cancel.'));
  return true;
}
