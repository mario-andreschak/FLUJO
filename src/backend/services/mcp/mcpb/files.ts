/**
 * Where MCP bundles live and how their folders are removed (#1230).
 *
 * Each version of a bundle gets a folder of its own in `mcp-servers/mcpb` in
 * the selected workspace. One that Windows keeps busy is renamed to `.old-…`
 * and removed by the next removal after {@link LEFTOVER_AGE_MS}; nothing needs
 * a restart. `.staging-…` folders are from earlier versions of FLUJO.
 *
 * This module must not import the MCP service: the service calls
 * {@link removeMcpbServerFiles} once nothing needs a deleted bundle server.
 */
import path from 'path';
import fs from 'fs/promises';
import { randomUUID } from 'crypto';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/mcp/mcpb/files');

export const LEFTOVER_AGE_MS = 10 * 60 * 1000;
const LEFTOVER_PREFIXES = ['.staging-', '.old-'] as const;

export function mcpbRoot(): string {
  return path.join(getWorkspaceDataDir(), 'mcp-servers', 'mcpb');
}

export function mcpbInstallDir(serverName: string): string {
  return path.join(mcpbRoot(), serverName);
}

/** A folder FLUJO made for one bundle: directly inside the bundle root, never the root itself. */
export function isMcpbServerDir(target: string): boolean {
  const relative = path.relative(mcpbRoot(), path.resolve(target));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative) && !relative.includes(path.sep);
}

export async function removeTree(target: string): Promise<void> {
  await retryTransientFileOperation(() => fs.rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }), { label: 'mcp-bundle-remove' });
}

export async function moveDir(from: string, to: string): Promise<void> {
  await retryTransientFileOperation(() => fs.rename(from, to), { label: 'mcp-bundle-move' });
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/** Remove leftovers older than {@link LEFTOVER_AGE_MS}. Never throws. */
export async function sweepMcpbLeftovers(now: number = Date.now()): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(mcpbRoot());
  } catch {
    return;
  }
  await Promise.all(names.filter((name) => LEFTOVER_PREFIXES.some((prefix) => name.startsWith(prefix))).map(async (name) => {
    const target = path.join(mcpbRoot(), name);
    try {
      const stats = await fs.stat(target);
      if (now - stats.mtimeMs >= LEFTOVER_AGE_MS) await removeTree(target);
    } catch (error) {
      log.warn(`Could not remove the old bundle folder ${name}; trying again next time.`, error);
    }
  }));
}

/** Delete a folder FLUJO made for a bundle. Never throws. */
export async function removeMcpbServerFiles(folder: string): Promise<void> {
  if (!isMcpbServerDir(folder)) return;
  const target = path.resolve(folder);
  try {
    await removeTree(target);
  } catch (error) {
    log.warn(`Could not remove ${target} now; it is removed later.`, error);
    await moveDir(target, path.join(mcpbRoot(), `.old-${path.basename(target)}-${randomUUID()}`))
      .catch((renameError: unknown) => log.warn(`The folder is still in use: ${target}`, renameError));
  }
  await sweepMcpbLeftovers();
}
