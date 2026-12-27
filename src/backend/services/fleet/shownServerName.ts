import { mcpService } from '@/backend/services/mcp';
import { shownServerNames } from './fleetServerNames';
import { listLinks } from './links';

/** The names the app list shows, by the saved keys of the apps; none when the list cannot be read. */
export async function shownAppNames(): Promise<ReadonlyMap<string, string>> {
  try {
    const [configs, links] = await Promise.all([mcpService.loadServerConfigs(), listLinks()]);
    return Array.isArray(configs) ? shownServerNames(configs, links) : new Map();
  } catch {
    return new Map();
  }
}

/** The name the app list shows for a saved app; its saved key when the list cannot be read. */
export const shownNameOf = async (key: string): Promise<string> => (await shownAppNames()).get(key) ?? key;
