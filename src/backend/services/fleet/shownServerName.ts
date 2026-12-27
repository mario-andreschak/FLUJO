import { mcpService } from '@/backend/services/mcp';
import { shownServerDetails, type ShownServerName } from './fleetServerNames';
import { listLinks } from './links';

/** The names the app list shows and their untranslated identities, by saved key. */
export async function shownApps(): Promise<ReadonlyMap<string, ShownServerName>> {
  try {
    const [configs, links] = await Promise.all([mcpService.loadServerConfigs(), listLinks()]);
    return Array.isArray(configs) ? shownServerDetails(configs, links) : new Map();
  } catch {
    return new Map();
  }
}

/** The names the app list shows, by the saved keys of the apps; none when the list cannot be read. */
export async function shownAppNames(): Promise<ReadonlyMap<string, string>> {
  return new Map([...await shownApps()].map(([key, { shownAs }]) => [key, shownAs]));
}

/** The name the app list shows for a saved app; its saved key when the list cannot be read. */
export const shownNameOf = async (key: string): Promise<string> => (await shownApps()).get(key)?.shownAs ?? key;
