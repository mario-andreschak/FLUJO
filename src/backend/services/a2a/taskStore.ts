import type { A2ATask } from '@/shared/types/a2a';
import {
  assertSafeCollectionId,
  loadCollectionItem,
  saveCollectionItem,
} from '@/utils/storage/backend';
import { workspaceCacheKey } from '@/utils/workspace';

export const A2A_TASKS_COLLECTION = 'a2a_tasks';

interface LiveA2ATaskRegistry {
  controllers: Map<string, AbortController>;
}

const globals = globalThis as typeof globalThis & {
  __flujoA2ATaskRegistry?: LiveA2ATaskRegistry;
};

function liveRegistry(): LiveA2ATaskRegistry {
  return (globals.__flujoA2ATaskRegistry ??= { controllers: new Map() });
}

function taskKey(taskId: string): string {
  return workspaceCacheKey('a2a-task', taskId);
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

export async function saveA2ATask(task: A2ATask): Promise<A2ATask> {
  assertSafeCollectionId(task.id);
  await saveCollectionItem(A2A_TASKS_COLLECTION, task.id, task);
  return task;
}

export async function getA2ATask(taskId: string): Promise<A2ATask | null> {
  if (!isSafeA2ATaskId(taskId)) return null;
  return loadCollectionItem<A2ATask | null>(A2A_TASKS_COLLECTION, taskId, null);
}

export function registerLiveA2ATask(taskId: string, controller: AbortController): () => void {
  const key = taskKey(taskId);
  liveRegistry().controllers.set(key, controller);
  return () => {
    const current = liveRegistry().controllers.get(key);
    if (current === controller) {
      liveRegistry().controllers.delete(key);
    }
  };
}

export function cancelLiveA2ATask(taskId: string): boolean {
  const controller = liveRegistry().controllers.get(taskKey(taskId));
  if (!controller) return false;
  controller.abort(new Error('Cancelled via A2A tasks/cancel.'));
  liveRegistry().controllers.delete(taskKey(taskId));
  return true;
}
