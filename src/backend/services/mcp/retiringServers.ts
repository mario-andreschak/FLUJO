import type { MCPServerConfig } from '@/shared/types/mcp';
import { readTrashItems, updateTrashItem } from '@/backend/services/trash';
import { namesOfSameApp } from './connectionNames';
import { runtimeKey } from './lifecycleCoordinator';

declare global {
  var __flujo_mcp_retiring_servers: Map<string, MCPServerConfig> | undefined;
}

const retiring = (): Map<string, MCPServerConfig> => (global.__flujo_mcp_retiring_servers ??= new Map());

/** The settings of a deleted app that work begun before still uses. */
export function retiringServerConfig(serverName: string): MCPServerConfig | undefined {
  return retiring().get(runtimeKey(serverName));
}

/** Deleted apps that still need their files: to come back from the trash, or for work begun before. */
export async function deletedServersWithFiles(exceptTrashId?: string): Promise<MCPServerConfig[]> {
  const deleted = (await readTrashItems<MCPServerConfig>({ kind: 'mcp-server' })).filter(({ id }) => id !== exceptTrashId);
  return [...deleted.map(({ payload }) => payload), ...retiring().values()];
}

export const rootsOfDeletedServers = async (): Promise<string[]> =>
  (await deletedServersWithFiles()).flatMap(({ rootPath }) => rootPath ?? []);

export function keepRetiringServer(config: MCPServerConfig): void {
  retiring().set(runtimeKey(config.name), config);
}

/** Keeps a renewed sign-in of a deleted app: for the work that still uses it, and for when it comes back. */
export async function updateRetiringServer(serverName: string, update: Partial<MCPServerConfig>): Promise<boolean> {
  const config = retiringServerConfig(serverName);
  if (!config) return false;
  Object.assign(config, update);
  const [deleted] = await readTrashItems<MCPServerConfig>({ kind: 'mcp-server', itemId: serverName });
  if (deleted) await updateTrashItem({ ...deleted, payload: { ...deleted.payload, ...update } as MCPServerConfig });
  return true;
}

export function forgetRetiringServer(serverName: string): void {
  retiring().delete(runtimeKey(serverName));
}

/** The saved settings of an app, whichever of its names the list has right now. */
export const savedServerConfig = (saved: readonly MCPServerConfig[], serverName: string): MCPServerConfig | undefined =>
  namesOfSameApp(serverName).flatMap((name) => saved.find((config) => config.name === name) ?? [])[0];

/** The settings a call to an app uses: the saved ones, or those of a deleted app that is still at work. */
export const serverConfigInUse = (saved: readonly MCPServerConfig[], serverName: string): MCPServerConfig | undefined =>
  savedServerConfig(saved, serverName) ?? namesOfSameApp(serverName).flatMap((name) => retiringServerConfig(name) ?? [])[0];
