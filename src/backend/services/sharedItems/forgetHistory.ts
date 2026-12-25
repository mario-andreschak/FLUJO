import { readTrashItems } from '@/backend/services/trash';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { listCollectionItemIds, loadItemForBackup } from '@/utils/storage/backend';
import { historyFilePath, historyFiles, removeHistory, removeHistoryFile } from './history';
import { SHARED_ITEM_KINDS, type SharedItemKind } from './kinds';

const log = createLogger('backend/services/sharedItems/forgetHistory');

/** The ids of everything of a kind that is saved. Throws when a file cannot be read, so nothing counts as gone by mistake. */
async function savedIds(kind: SharedItemKind): Promise<string[]> {
  switch (kind) {
    case 'flow': {
      const notMovedYet = await loadItemForBackup<Array<{ id: string }>>(StorageKey.FLOWS, []);
      return [...notMovedYet.map(({ id }) => id), ...await listCollectionItemIds(StorageKey.FLOWS)];
    }
    case 'model':
      return (await loadItemForBackup<Array<{ id: string }>>(StorageKey.MODELS, [])).map(({ id }) => id);
    case 'mcp-server':
      return Object.keys(await loadItemForBackup<Record<string, unknown>>(StorageKey.MCP_SERVERS, {}));
  }
}

/** Forgets who changed a deleted thing, unless there is one under the same id again. */
export async function forgetHistoryOf(kind: SharedItemKind, itemId: string): Promise<void> {
  if (!(await savedIds(kind)).includes(itemId)) await removeHistory(kind, itemId);
}

async function forgetLeftoversOf(kind: SharedItemKind): Promise<void> {
  const files = await historyFiles(kind);
  if (files.length === 0) return;
  const inTrash = async () => (await readTrashItems({ kind })).map(({ itemId }) => itemId);
  // The trash is read before and after: a thing deleted or brought back meanwhile is seen in one of the three places.
  const reachable = [...await inTrash(), ...await savedIds(kind), ...await inTrash()];
  const kept = new Set(reachable.map(itemId => historyFilePath(kind, itemId)));
  for (const file of files) if (!kept.has(file)) await removeHistoryFile(kind, file);
}

/** Removes the histories of things that are neither saved nor in the trash; earlier versions left them behind. */
export async function forgetLeftoverHistories(): Promise<void> {
  for (const kind of SHARED_ITEM_KINDS) {
    await forgetLeftoversOf(kind).catch(error => log.warn(`Could not clear old histories of ${kind} yet`, error));
  }
}
