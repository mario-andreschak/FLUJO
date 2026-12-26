import { readTrashItems } from '@/backend/services/trash';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { mcpService } from '@/backend/services/mcp';
import { RETIREMENT_CHECK_MS, retireServer } from './mcpLeasePool';
import { serverConfigInUse } from './retiringServers';

/** The apps of `names` that are neither saved nor kept for work that began before they were deleted. None while the list cannot be read. */
async function missingApps(names: readonly string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const configs = await mcpService.loadServerConfigs?.();
  return Array.isArray(configs) ? names.filter((name) => !serverConfigInUse(configs, name)) : [];
}

/**
 * Work goes on after a restart with the apps it began with: one that was deleted
 * after `begunAt` comes from the trash and stays until that work has ended.
 * Answers which apps are gone for good.
 */
export async function bringBackDeletedApps(names: readonly string[], begunAt = Infinity): Promise<string[]> {
  const missing = await missingApps(names);
  if (missing.length === 0) return [];
  const { releaseServerFiles } = await import('./serverDeletion');
  const trash = await readTrashItems<MCPServerConfig>({ kind: 'mcp-server' });
  return missing.filter((name) => {
    const deleted = trash.find(({ itemId }) => itemId === name);
    if (!deleted || deleted.deletedAt < begunAt) return true;
    const closeWhenDone = retireServer(mcpService, deleted.payload, () => releaseServerFiles(deleted.payload), deleted.deletedAt);
    setTimeout(() => void closeWhenDone(), RETIREMENT_CHECK_MS).unref();
    return false;
  });
}
