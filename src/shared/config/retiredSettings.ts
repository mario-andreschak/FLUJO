import { withMigratedFolderAccess } from './mcpFolderAccess';

/**
 * Switches that #1449 removed from Settings. Their features are on for
 * everyone and fall back by themselves, so a stored value is dropped when the
 * settings are read or saved.
 */
export const RETIRED_EXPERIMENTAL_SETTINGS = [
  'enabled',
  'harnessLabEnabled',
  'showModelsWithoutToolCapabilities',
  'flowBasedGenerator',
  'claudeWarmProcess',
  'codexModelCatalogCache',
  'subflowToolInvocation',
  'subflowDetachedInvocation',
  'subflowSessions',
  'mcpBetaProtocol',
  'mcpListCache',
  'lowLatencySaves',
  'mcpRuntimeHomeIsolation',
  'snapshotsEnabled',
  'compactionEnabled',
  'visualCompactionEnabled',
  'visualCompactionToolResultsOnly',
  'visualCompactionEvaluationMode',
  'claudeSessionResume',
  'autoUnloadOllamaModels',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Return settings without retired switches, with replaced switches carried
 * over to their successors; anything that is not a settings object passes through.
 */
export function withoutRetiredSettings<T>(settings: T): T {
  const migrated = withMigratedFolderAccess(settings);
  if (!isRecord(migrated)) return migrated;
  const experimental = isRecord(migrated.experimental) ? { ...migrated.experimental } : {};
  for (const name of RETIRED_EXPERIMENTAL_SETTINGS) delete experimental[name];
  return { ...migrated, experimental } as T;
}
