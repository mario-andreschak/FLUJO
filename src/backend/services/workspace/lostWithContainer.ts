import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LostWithContainer } from '@/shared/types/waitingSave';
import { createLogger, LOG_LEVEL } from '@/utils/logger';
import { getDataDir, getInstallMode } from '@/utils/paths';

const announce = createLogger('backend/services/workspace/lostWithContainer', LOG_LEVEL.INFO);
const HOW = 'https://github.com/mario-andreschak/FLUJO/blob/main/docs/start-here/docker.md#keep-what-is-in-an-older-container';

let known: Promise<LostWithContainer | undefined> | undefined;

/** Whether Docker keeps a folder outside of the container: it, or a folder around it, is mounted from there. */
function keptFolders(mounts: string): (folder: string) => boolean {
  const places = mounts.split('\n').filter(line => line && !/ - tmpfs /.test(line)).map(line => line.split(' ')[4]).filter(place => place !== '/');
  return folder => places.some(place => folder === place || folder.startsWith(`${place}/`));
}

async function look(): Promise<LostWithContainer | undefined> {
  if (getInstallMode() !== 'container' || process.env.FLUJO_FLEET_KIND || process.env.FLUJO_WORKER_MODE === '1') return undefined;
  const isKept = keptFolders(await fs.readFile('/proc/self/mountinfo', 'utf8').catch(() => ''));
  const data = getDataDir();
  if (isKept(data)) return undefined;
  return isKept(path.join(data, 'workspaces')) ? 'installation' : 'everything';
}

/** What the next update of the container takes away, because docker-compose.yml, or `docker run`, does not keep it. */
export const lostWithContainer = (): Promise<LostWithContainer | undefined> => known ??= look();

export async function announceLostWithContainer(): Promise<void> {
  const lost = await lostWithContainer();
  if (!lost) return;
  announce.warn(`The next update of this container takes away ${lost === 'everything'
    ? 'all chats, agents, apps and settings' : 'the connections to your other machines, the accounts for rented machines, the sign-in with Google and the start settings'}, `
    + `because Docker does not keep ${getDataDir()}. How to keep it: ${HOW}`);
}
