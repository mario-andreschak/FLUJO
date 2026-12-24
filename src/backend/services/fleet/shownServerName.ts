import { mcpService } from '@/backend/services/mcp';
import { shownServerNames } from './fleetServerNames';
import { listLinks } from './links';

/** The name the app list shows for a saved app; its saved key when the list cannot be read. */
export async function shownNameOf(key: string): Promise<string> {
  try {
    const [configs, links] = await Promise.all([mcpService.loadServerConfigs(), listLinks()]);
    return (Array.isArray(configs) && shownServerNames(configs, links).get(key)) || key;
  } catch {
    return key;
  }
}
