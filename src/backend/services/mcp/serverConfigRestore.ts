// Bringing the app list, and the values apps share, back from a backup.
import isEqual from 'lodash/isEqual';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { mayStartHostProgram } from '../accounts/hostAccess';
import { mergeRestoredVariables } from '@/backend/services/workspace/backupExport';
import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import { appsKeepingSharedValues, launchChangeRefused } from './launchChange';
import { withServerConfigTurn } from './serverConfigTurn';

type StoredApps = Record<string, unknown>;

const isStoredApps = (value: unknown): value is StoredApps =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asConfig = (name: string, stored: unknown) =>
  (isStoredApps(stored) ? { transport: 'stdio', ...stored, name } : undefined) as MCPServerConfig | undefined;

/**
 * The app list once these apps are brought in from elsewhere. A local app that
 * this person may not add or change stays as it is now, or stays away; the
 * answer names those apps.
 */
export async function broughtInApps(saved: StoredApps, data: unknown): Promise<{ apps: unknown; keptAsIs: string[] }> {
  if (!isStoredApps(data)) return { apps: data, keptAsIs: [] };
  const keptAsIs: string[] = [];
  const next: [string, unknown][] = [];
  for (const [name, restored] of Object.entries(data)) {
    const now = Object.prototype.hasOwnProperty.call(saved, name) ? saved[name] : undefined;
    const config = asConfig(name, restored);
    if (!config || !await launchChangeRefused(asConfig(name, now), config)) {
      next.push([name, restored]);
      continue;
    }
    keptAsIs.push(name);
    if (now !== undefined) next.push([name, now]);
  }
  return { apps: Object.fromEntries(next), keptAsIs };
}

/** Replace the app list with the one from a backup. */
export function restoreServerConfigs(data: unknown): Promise<{ keptAsIs: string[] }> {
  return withServerConfigTurn(async () => {
    if (await mayStartHostProgram()) {
      await saveItem(StorageKey.MCP_SERVERS, data);
      return { keptAsIs: [] };
    }
    const { apps, keptAsIs } = await broughtInApps(await loadItem<StoredApps>(StorageKey.MCP_SERVERS, {}), data);
    await saveItem(StorageKey.MCP_SERVERS, apps);
    return { keptAsIs };
  });
}

/**
 * The shared values once a backup is back. A value a local app starts with stays
 * as it is now when this person may not change that app; the answer names those values.
 */
export async function restoredSharedValues(saved: SharedValues, archived: unknown): Promise<{ values: SharedValues; keptAsIs: string[] }> {
  const all = mergeRestoredVariables(saved, archived) as SharedValues;
  if ((await appsKeepingSharedValues(saved, all)).length === 0) return { values: all, keptAsIs: [] };
  const keptAsIs: string[] = [];
  let values = saved;
  for (const [name, value] of Object.entries(all).filter(([name, restored]) => !isEqual(saved[name], restored))) {
    const next = { ...values, [name]: value } as SharedValues;
    if ((await appsKeepingSharedValues(values, next)).length > 0) keptAsIs.push(name);
    else values = next;
  }
  return { values, keptAsIs };
}
