// Settings the model handler reads from the saved Settings blob. Each read is best-effort and falls back to the default.
import { loadItem } from '@/utils/storage/backend';
import { StorageKey, type Settings } from '@/shared/types/storage/storage';
import { createLogger } from '@/utils/logger';
import type { CompactionGlobalSettings } from './resolveEffectiveCompaction';

const log = createLogger('backend/flow/execution/handlers/modelHandlerSettings');

/**
 * Read the summarizing-compaction sizes (issue #248) from the persisted
 * Settings blob. Best-effort: a failed read returns no values, so the
 * documented defaults apply.
 */
export async function getCompactionGlobalSettings(): Promise<CompactionGlobalSettings> {
  try {
    const settings = await loadItem<Settings | undefined>(StorageKey.SPEECH_SETTINGS, undefined);
    const exp = settings?.experimental;
    return {
      compactionBufferTokens: exp?.compactionBufferTokens,
      compactionKeepTokens: exp?.compactionKeepTokens,
      compactionThresholdPercent: exp?.compactionThresholdPercent,
    };
  } catch (err) {
    log.warn('Failed to read compaction settings; using the defaults', { err });
    return {};
  }
}

/**
 * Read the opt-in `toolDescriptionMaxChars` cap from the persisted Settings
 * blob. Best-effort like the flag above: any failure (or a missing value) reads
 * as 0, which leaves every tool description intact and keeps only the lossless
 * trimming tier active.
 */
export async function toolDescriptionCap(): Promise<number> {
  try {
    const settings = await loadItem<Settings | undefined>(StorageKey.SPEECH_SETTINGS, undefined);
    const cap = settings?.experimental?.toolDescriptionMaxChars;
    return typeof cap === 'number' && cap > 0 ? cap : 0;
  } catch (err) {
    log.warn('Failed to read toolDescriptionMaxChars setting; leaving descriptions intact', { err });
    return 0;
  }
}

const DEFAULT_HISTORY_KEEP_RECENT_MESSAGES = 6;

export interface HistoryWireAging {
  /** Messages kept verbatim at the end when old content is shortened. Always >= 2. */
  keepRecentMessages: number;
  /**
   * True only when the user set `historyKeepRecentMessages`. Without it the
   * history sent to the provider is append-only: every request starts with the
   * exact bytes of the previous one, so the provider's prompt cache keeps
   * hitting. Overflow handling does not depend on this switch.
   */
  routine: boolean;
}

/**
 * Read the opt-in `historyKeepRecentMessages` window from persisted Settings
 * (issue #286). Clamped to >= 2 so a tail can never be too small to hold a
 * tool_calls/tool pair verbatim.
 */
export async function historyWireAging(): Promise<HistoryWireAging> {
  try {
    const settings = await loadItem<Settings | undefined>(StorageKey.SPEECH_SETTINGS, undefined);
    const keep = settings?.experimental?.historyKeepRecentMessages;
    if (typeof keep === 'number' && Number.isFinite(keep)) {
      return { keepRecentMessages: Math.max(2, Math.floor(keep)), routine: true };
    }
  } catch (err) {
    log.warn('Failed to read historyKeepRecentMessages setting; history stays append-only', { err });
  }
  return { keepRecentMessages: DEFAULT_HISTORY_KEEP_RECENT_MESSAGES, routine: false };
}
