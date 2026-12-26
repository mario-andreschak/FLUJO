import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { readChatFolder } from '@/backend/services/projects/projectStore';
import { getDataDir } from '@/utils/paths';
import { canonicalRealpath } from '@/utils/realpath';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';
import type { ChatPlace } from './needsApproval';

const isWindows = process.platform === 'win32';
/** `\\server\share`: only looking there already signs in to the other computer. */
const shareOf = (file: string) => (isWindows ? /^[\\/]{2}(?![?.][\\/])[^\\/]+[\\/]+[^\\/]+/.exec(file)?.[0].toLowerCase() : undefined);

/** Follows every link of a path, also when its end does not exist yet, as a program that writes there would. */
async function leadsTo(file: string): Promise<string | undefined> {
  const missing: string[] = [];
  for (let at = file; ;) {
    try {
      return path.join(await canonicalRealpath(at), ...missing);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(fileErrorCode(error) ?? '')) return undefined;
    }
    const target = await fs.readlink(at).catch(() => undefined);
    if (target !== undefined) {
      const beyond = await leadsTo(path.resolve(path.dirname(at), target));
      return beyond && path.join(beyond, ...missing);
    }
    const above = path.dirname(at);
    if (above === at) return undefined;
    missing.unshift(path.basename(at));
    at = above;
  }
}

async function foldersIn(folder: string): Promise<string[] | undefined> {
  try {
    return (await fs.readdir(folder, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map(({ name }) => name);
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes(fileErrorCode(error) ?? '') ? [] : undefined;
  }
}

function ownPort(): string | undefined {
  try {
    return new URL(localOrigin()).port;
  } catch {
    return undefined;
  }
}

/** The folder a chat, or a helper of it, works in, as the disk spells it. */
export async function realFolderOf(conversationId: string, rootConversationId?: string): Promise<string | undefined> {
  const { folder } = await readChatFolder(conversationId, rootConversationId);
  return folder && canonicalRealpath(folder).catch(() => undefined);
}

/** Where a chat, or a helper of it, works on this computer. */
export async function chatPlaceOf(conversationId: string | undefined, rootConversationId?: string): Promise<ChatPlace> {
  const real = conversationId ? await realFolderOf(conversationId, rootConversationId) : undefined;
  const share = real && shareOf(real);
  const isOtherComputer = (file: string) => shareOf(file) !== undefined && shareOf(file) !== share;
  const kept = [...new Set([getDataDir(), getWorkspaceDataDir()])].flatMap((data) => ['db', 'keys', 'mcp-servers'].map((part) => path.join(data, part)));
  return {
    folder: real,
    keptByFlujo: await Promise.all(kept.map(async (folder) => await leadsTo(folder) ?? folder)),
    start: real ?? getWorkspaceDataDir(),
    home: os.homedir(),
    isWindows,
    leadsTo: async (file) => (isOtherComputer(file) ? path.normalize(file) : leadsTo(file)),
    foldersIn: async (folder) => (isOtherComputer(folder) ? undefined : foldersIn(folder)),
    exists: (file) => fs.access(file).then(() => true, () => false),
    ownPort: ownPort(),
  };
}
