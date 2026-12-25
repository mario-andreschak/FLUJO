import type { MCPServerConfig } from '@/shared/types/mcp';
import { canonicalRealpath } from '@/utils/realpath';
import { workspaceCacheKey } from '@/utils/workspace';
import { isInside } from './internal/confinement';
import { placeOfFolder } from './repositoryFolder';

/**
 * Folders whose files change right now. An app in one of them does not start: whoever needs it waits until its files are
 * ready. Its settings stay as they are, so the switch says what the person wants all the time.
 */
interface Resting { workspace: string; folder: string; over: Promise<void> }

const host = globalThis as typeof globalThis & { __flujoRestingApps?: Set<Resting> };
const resting = host.__flujoRestingApps ??= new Set();

const spelled = (folder: string) => canonicalRealpath(folder).catch(() => folder);

/** From now on apps in this folder do not start, until the returned function is called. */
export function letAppsRest(folder: string): () => void {
  let end = () => {};
  const rest: Resting = { workspace: workspaceCacheKey(''), folder, over: new Promise(resolve => { end = resolve; }) };
  resting.add(rest);
  return () => { resting.delete(rest); end(); };
}

async function restOf(app: MCPServerConfig | null): Promise<Resting | undefined> {
  const here = [...resting].filter(({ workspace }) => workspace === workspaceCacheKey(''));
  if (!here.length || app?.transport !== 'stdio' || !app.rootPath?.trim()) return undefined;
  const place = await spelled(await placeOfFolder(app.rootPath));
  for (const rest of here) if (isInside(await spelled(rest.folder), place)) return rest;
  return undefined;
}

export const isResting = async (app: MCPServerConfig): Promise<boolean> => await restOf(app) !== undefined;

/** Resolves once the files of an app are ready. `read` gives its settings, and is only asked while some app rests. */
export async function untilFilesAreReady(read: () => Promise<MCPServerConfig | null>): Promise<void> {
  while (resting.size) {
    const rest = await restOf(await read());
    if (!rest) return;
    await rest.over;
  }
}
