import { bindToCurrentWorkspace } from '@/utils/workspace';
import { withPersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { canonicalJson } from '@/backend/services/enduringAgents/behaviorRevisions';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type {
  PlannedExecution,
  TriggerFirePayload,
} from '@/shared/types/plannedExecution';

const KEY = 'scheduler-file-watch-intents' as StorageKey;
const LOCK_ID = 'scheduler_file_watch_intents';

export interface DurableFileWatchIntent {
  schemaVersion: 1;
  id: string;
  execution: PlannedExecution;
  payload: TriggerFirePayload & { kind: 'file'; deliveryId: string };
  createdAt: string;
  seq?: number;
}

interface DurableFileWatchIntentFile {
  version: 1;
  pending: Record<string, DurableFileWatchIntent>;
}

async function loadFile(): Promise<DurableFileWatchIntentFile> {
  const stored = await loadItem<DurableFileWatchIntentFile>(KEY, {
    version: 1,
    pending: {},
  });
  return {
    version: 1,
    pending: stored?.version === 1 && stored.pending && typeof stored.pending === 'object'
      ? { ...stored.pending }
      : {},
  };
}

/** Persist the process-observed batch before the watcher releases its memory. */
export async function putDurableFileWatchIntent(
  intent: DurableFileWatchIntent,
): Promise<DurableFileWatchIntent> {
  return bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    const existing = file.pending[intent.id];
    if (existing) {
      const { seq: _existingSeq, ...existingRest } = existing;
      const { seq: _intentSeq, ...intentRest } = intent;
      if (canonicalJson(existingRest) !== canonicalJson(intentRest)) {
        throw new Error(`File-watch intent ${intent.id} conflicts.`);
      }
      return existing;
    }
    const nextSeq = Object.values(file.pending).reduce((max, item) => Math.max(max, item.seq ?? 0), 0) + 1;
    const stored: DurableFileWatchIntent = { ...intent, seq: intent.seq ?? nextSeq };
    file.pending[intent.id] = stored;
    await lock.assertOwned();
    await saveItem(KEY, file);
    return stored;
  }))();
}

export async function listDurableFileWatchIntents(): Promise<DurableFileWatchIntent[]> {
  const file = await loadFile();
  return Object.values(file.pending)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || (left.seq ?? 0) - (right.seq ?? 0));
}

export async function removeDurableFileWatchIntent(id: string): Promise<void> {
  await bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    if (!(id in file.pending)) return;
    delete file.pending[id];
    await lock.assertOwned();
    await saveItem(KEY, file);
  }))();
}

export async function removeDurableFileWatchIntentsForExecution(
  executionId: string,
  generationId: string,
): Promise<void> {
  await bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    let changed = false;
    for (const [id, intent] of Object.entries(file.pending)) {
      if (
        intent.execution.id === executionId
        && intent.execution.generationId === generationId
      ) {
        delete file.pending[id];
        changed = true;
      }
    }
    if (!changed) return;
    await lock.assertOwned();
    await saveItem(KEY, file);
  }))();
}

/** Remove pending file deliveries that explicitly target a deleted Persona. */
export async function removeDurableFileWatchIntentsForPersonaId(
  personaId: string,
): Promise<number> {
  EnduringAgentIdSchema.parse(personaId);
  return bindToCurrentWorkspace(() => withPersonaRuntimeLock(LOCK_ID, async (lock) => {
    const file = await loadFile();
    let removed = 0;
    for (const [id, intent] of Object.entries(file.pending)) {
      if (intent.execution.personaId !== personaId) continue;
      delete file.pending[id];
      removed += 1;
    }
    if (removed === 0) return 0;
    await lock.assertOwned();
    await saveItem(KEY, file);
    return removed;
  }))();
}
