import { mcpService } from '@/backend/services/mcp';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { shownServerNames } from './fleetServerNames';
import { listLinks } from './links';

/** The names the app list shows, by the saved keys of the apps; none when the list cannot be read. */
export async function shownAppNames(more: readonly MCPServerConfig[] = []): Promise<ReadonlyMap<string, string>> {
  try {
    const [configs, links] = await Promise.all([mcpService.loadServerConfigs(), listLinks()]);
    if (!Array.isArray(configs)) return new Map();
    const all = [...configs, ...more.filter(app => !configs.some(saved => saved.name === app.name))];
    return shownServerNames(all, links);
  } catch {
    return new Map();
  }
}

/** The name the app list shows for a saved app; its saved key when the list cannot be read. */
export const shownNameOf = async (key: string, app?: MCPServerConfig): Promise<string> =>
  (await shownAppNames(app ? [app] : [])).get(key) ?? app?.givenName ?? key;
