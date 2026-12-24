// Bringing the app list back from a backup.
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { mayStartHostProgram } from '../accounts/hostAccess';
import { launchChangeRefused } from './serverConfigUpdate';
import { withServerConfigTurn } from './serverConfigTurn';

type StoredApps = Record<string, unknown>;

const isStoredApps = (value: unknown): value is StoredApps =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asConfig = (name: string, stored: unknown) =>
  (isStoredApps(stored) ? { transport: 'stdio', ...stored, name } : undefined) as MCPServerConfig | undefined;

/**
 * Replace the app list with the one from a backup. A local app that this person
 * may not add or change stays as it is now, or stays away; the answer names
 * those apps.
 */
export function restoreServerConfigs(data: unknown): Promise<{ keptAsIs: string[] }> {
  return withServerConfigTurn(async () => {
    const keptAsIs: string[] = [];
    if (!isStoredApps(data) || await mayStartHostProgram()) {
      await saveItem(StorageKey.MCP_SERVERS, data);
      return { keptAsIs };
    }
    const saved = await loadItem<StoredApps>(StorageKey.MCP_SERVERS, {});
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
    await saveItem(StorageKey.MCP_SERVERS, Object.fromEntries(next));
    return { keptAsIs };
  });
}
