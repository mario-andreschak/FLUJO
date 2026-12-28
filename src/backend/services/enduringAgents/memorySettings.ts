/**
 * Memory settings service: cached retrieval and persistence of workspace-scoped memory lifecycle configuration.
 *
 * Issue #452: Candidate lifecycle, auto-consolidation, and conflict surfacing.
 */

import { createLogger } from '@/utils/logger';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { keptSetting } from '@/utils/keptSetting';
import { mergeMemorySettings, type MemorySettings } from '@/shared/types/memorySettings';
import { StorageKey } from '@/shared/types/storage/storage';

const log = createLogger('backend/services/enduringAgents/memorySettings');

const read = async (): Promise<MemorySettings> =>
  mergeMemorySettings(await loadItem<Partial<MemorySettings>>(StorageKey.MEMORY_SETTINGS, {}));

const settings = keptSetting('memory-settings', 60_000, () => read().catch((error) => {
  log.warn('Failed to load memory settings; using defaults.', { error });
  return mergeMemorySettings();
}));

/** The stored settings of this workspace, with the defaults for what is not stored. */
export const getMemorySettings = (): Promise<MemorySettings> => settings.get();

/** Only the fields in `updates` change. Nothing is saved when the stored settings cannot be read. */
export async function setMemorySettings(updates: Partial<MemorySettings>): Promise<void> {
  try {
    await runInWriteChain(StorageKey.MEMORY_SETTINGS, async () => {
      const merged = mergeMemorySettings({ ...await read(), ...updates });
      await saveItem(StorageKey.MEMORY_SETTINGS, merged);
      settings.saved(merged);
    });
    log.info('Memory settings updated.', { updates });
  } catch (error) {
    log.error('Failed to update memory settings.', { error, updates });
    throw error;
  }
}
