import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import { canonicalRealpath } from '@/utils/realpath';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { isInside } from './internal/confinement';
import { LEFTOVER_PREFIX, mcpbRoot, moveDir, removeTree, sweepMcpbLeftovers } from './mcpb/files';
import { inTurn, isAsBrought, placeOfFolder } from './repositoryFolder';

const log = createLogger('backend/services/mcp/downloadedFolder');

const realPlace = async (folder: string) => {
  const place = await placeOfFolder(folder);
  return canonicalRealpath(place).catch(() => place);
};

const downloadsFolder = () => path.join(getWorkspaceDataDir(), 'mcp-servers');

/** Whether an app stands in a folder of `mcp-servers`, or names it in its command, an argument or anywhere else. */
export async function needsFolder(app: MCPServerConfig, folder: string): Promise<boolean> {
  const real = await realPlace(folder);
  if (app.rootPath && isInside(real, await realPlace(app.rootPath))) return true;
  const inside = path.relative(await realPlace(downloadsFolder()), real).split(path.sep).join('/');
  const settings = JSON.stringify(app).replace(/[\\/]+/g, '/').toLowerCase();
  return settings.split(`mcp-servers/${inside}`.toLowerCase()).slice(1).some((rest) => !/^[\w.-]/.test(rest));
}

/** The folder directly in `mcp-servers` an app stands in. One that only leads elsewhere belongs to the person. */
async function downloadOf(rootPath: string): Promise<string | undefined> {
  const downloads = downloadsFolder();
  const place = await placeOfFolder(rootPath);
  if (!isInside(downloads, place)) return undefined;
  const [name] = path.relative(downloads, place).split(path.sep);
  const area = path.join(downloads, name);
  if (!name || isInside(mcpbRoot(), area)) return undefined;
  const stat = await fs.lstat(area).catch(() => undefined);
  return stat?.isDirectory() ? area : undefined;
}

const isEmpty = async (folder: string) => (await fs.readdir(folder)).length === 0;

/**
 * Removes the repository an app was downloaded to, or the empty folder it left, once no other app needs it. What
 * the person made, chose or changed stays, and so does what an app saved there.
 */
export async function removeDownload(rootPath: string, otherApps: () => Promise<readonly MCPServerConfig[]>): Promise<void> {
  const area = await downloadOf(rootPath);
  if (!area) return;
  const real = await canonicalRealpath(area);
  await inTurn(real, async () => {
    if ((await Promise.all((await otherApps()).map((app) => needsFolder(app, real)))).includes(true)) return;
    if (!await isEmpty(area) && !await isAsBrought(area)) return;
    const leftover = path.join(mcpbRoot(), `${LEFTOVER_PREFIX}${path.basename(area)}-${randomUUID()}`);
    await fs.mkdir(mcpbRoot(), { recursive: true });
    await moveDir(area, leftover);
    await removeTree(leftover).catch((error) => log.warn('The files of a removed app are deleted later', { area, error }));
    for (const copy of [`${area}.flujo-before`, `${area}.flujo-after`]) await removeTree(copy);
  });
  await sweepMcpbLeftovers();
}
