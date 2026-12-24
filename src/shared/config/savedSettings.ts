import { withMigratedFolderAccess } from './mcpFolderAccess';

/**
 * FLUJO up to 3.51 kept these values under `experimental` in the saved
 * settings. They are read from there once and written there with every save, so
 * a FLUJO that goes back to 3.51 finds what the person set, and the other way
 * round.
 */
const KEPT_UNDER_EXPERIMENTAL = [
  { old: 'requireMcpAppLaunchClick', group: 'mcp', name: 'requireAppLaunchClick' },
  { old: 'toolDescriptionMaxChars', group: 'context', name: 'toolDescriptionMaxChars' },
  { old: 'compactionThresholdPercent', group: 'context', name: 'compactionThresholdPercent' },
  { old: 'compactionKeepTokens', group: 'context', name: 'compactionKeepTokens' },
  { old: 'historyKeepRecentMessages', group: 'context', name: 'historyKeepRecentMessages' },
] as const;

type SavedRecord = Record<string, unknown>;

function isRecord(value: unknown): value is SavedRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function groupOf(settings: SavedRecord, group: string): SavedRecord {
  const saved = settings[group];
  return isRecord(saved) ? saved : {};
}

/**
 * The settings as the running code knows them. A saved `experimental` record
 * was written last by whichever version ran last, so it decides its values;
 * switches that no longer exist are left out. Anything that is not a settings
 * object passes through.
 */
export function readSavedSettings<T>(saved: T): T {
  const migrated = withMigratedFolderAccess(saved);
  if (!isRecord(migrated) || !('experimental' in migrated)) return migrated;
  const { experimental, ...settings } = migrated as SavedRecord;
  if (!isRecord(experimental)) return settings as T;
  for (const { old, group, name } of KEPT_UNDER_EXPERIMENTAL) {
    if (experimental[old] !== undefined) {
      settings[group] = { ...groupOf(settings, group), [name]: experimental[old] };
    } else if (name in groupOf(settings, group)) {
      settings[group] = { ...groupOf(settings, group), [name]: undefined };
    }
  }
  return settings as T;
}

/** A saved number of newest messages the way it takes effect: a request always keeps the last two word for word. */
export function newestMessagesInFull(saved: unknown): number | undefined {
  return typeof saved === 'number' && Number.isFinite(saved) ? Math.max(2, Math.floor(saved)) : undefined;
}

/** The settings as they are saved: the running code's shape, plus what 3.51 reads. */
export function settingsToSave<T>(value: T): T {
  const settings = readSavedSettings(value);
  if (!isRecord(settings)) return settings;
  const experimental = Object.fromEntries(KEPT_UNDER_EXPERIMENTAL
    .map(({ old, group, name }) => [old, groupOf(settings, group)[name]])
    .filter(([, saved]) => saved !== undefined));
  return { ...settings, experimental } as T;
}
