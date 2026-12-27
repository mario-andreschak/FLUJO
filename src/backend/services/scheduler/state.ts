import { saveItem, loadItem, clearItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { PlannedExecutionState } from '@/shared/types/plannedExecution';
import { isTransientFileError, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { createHash } from 'crypto';
import { withPersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';

/**
 * Per-execution mutable trigger state (catch-up timestamp, poll cursors):
 * db/planned-execution-state/<id>.json. Kept separate from the config file so
 * every fire/poll doesn't rewrite db/planned_executions.json.
 */
const stateKey = (executionId: string) =>
  `planned-execution-state/${executionId}` as StorageKey;

export function loadExecutionState(
  executionId: string
): Promise<PlannedExecutionState> {
  return retryTransientFileOperation(
    () => loadItem<PlannedExecutionState>(stateKey(executionId), {}),
    {
      label: 'scheduler-state-read',
      isTransient: error => error instanceof SyntaxError || isTransientFileError(error),
    }
  );
}

export async function saveExecutionState(
  executionId: string,
  state: PlannedExecutionState,
  assertCurrent?: () => Promise<void>,
): Promise<void> {
  await saveItem(stateKey(executionId), state, assertCurrent);
}

/** Serialize read/merge/write updates with schedule cursor advances. */
export async function updateExecutionState(
  executionId: string,
  update: (current: PlannedExecutionState) => PlannedExecutionState,
  assertCurrent?: () => Promise<void>,
): Promise<PlannedExecutionState> {
  const lockId = `scheduler_state_${createHash('sha256').update(executionId).digest('hex').slice(0, 40)}`;
  return withPersonaRuntimeLock(lockId, async (lock) => {
    await assertCurrent?.();
    const updated = update(await loadExecutionState(executionId));
    await saveExecutionState(executionId, updated, async () => {
      await lock.assertOwned();
      await assertCurrent?.();
    });
    return updated;
  });
}

/**
 * Cross-process monotonic schedule cursor advance. Overlapping occurrences may
 * finish admission out of order; an older callback can never move the durable
 * catch-up baseline backwards.
 */
export async function advanceLastScheduledFireAt(
  executionId: string,
  candidate: string,
  assertCurrent?: () => Promise<void>,
): Promise<PlannedExecutionState> {
  const candidateMs = Date.parse(candidate);
  if (!Number.isFinite(candidateMs)) {
    throw new TypeError(`Invalid scheduled occurrence timestamp ${JSON.stringify(candidate)}.`);
  }
  const lockId = `scheduler_state_${createHash('sha256')
    .update(executionId)
    .digest('hex')
    .slice(0, 40)}`;
  return withPersonaRuntimeLock(lockId, async (lock) => {
    const current = await loadExecutionState(executionId);
    const currentMs = current.lastScheduledFireAt
      ? Date.parse(current.lastScheduledFireAt)
      : Number.NEGATIVE_INFINITY;
    if (Number.isFinite(currentMs) && currentMs >= candidateMs) return current;
    const updated = { ...current, lastScheduledFireAt: new Date(candidateMs).toISOString() };
    await lock.assertOwned();
    await saveExecutionState(executionId, updated, async () => {
      await lock.assertOwned();
      if (assertCurrent) await assertCurrent();
      await lock.assertOwned();
    });
    return updated;
  });
}

export async function deleteExecutionState(executionId: string): Promise<void> {
  await clearItem(stateKey(executionId));
}
