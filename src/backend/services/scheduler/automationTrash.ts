import { bindToCurrentWorkspace } from '@/utils/workspace';
import { withPersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { PlannedExecution } from '@/shared/types/plannedExecution';

const KEY = 'planned-execution-trash' as StorageKey;
const LOCK_ID = 'planned_execution_trash';

export interface TrashedPlannedExecution {
  id: string;
  deletedAt: string;
  execution: PlannedExecution;
}

interface PlannedExecutionTrashFile {
  version: 1;
  operations: TrashedPlannedExecution[];
}

async function loadFile(): Promise<PlannedExecutionTrashFile> {
  const file = await loadItem<PlannedExecutionTrashFile>(KEY, { version: 1, operations: [] });
  return {
    version: 1,
    operations: Array.isArray(file.operations) ? file.operations : [],
  };
}

export async function putTrashedPlannedExecution(
  operation: TrashedPlannedExecution,
): Promise<void> {
  await bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    if (file.operations.some((candidate) => candidate.id === operation.id)) return;
    file.operations.push(operation);
    await lock.assertOwned();
    await saveItem(KEY, file);
  }))();
}

export async function getTrashedPlannedExecution(
  id: string,
): Promise<TrashedPlannedExecution | null> {
  return (await loadFile()).operations.find((operation) => operation.id === id) ?? null;
}

export async function hasTrashedPlannedExecution(executionId: string): Promise<boolean> {
  return (await loadFile()).operations.some((operation) => operation.execution.id === executionId);
}

export async function removeTrashedPlannedExecution(id: string): Promise<void> {
  await bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    const operations = file.operations.filter((operation) => operation.id !== id);
    if (operations.length === file.operations.length) return;
    await lock.assertOwned();
    await saveItem(KEY, { ...file, operations });
  }))();
}
