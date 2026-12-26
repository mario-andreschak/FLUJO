import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { readChatFolder } from '@/backend/services/projects/projectStore';
import { getDataDir } from '@/utils/paths';
import { canonicalRealpath } from '@/utils/realpath';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { createLogger } from '@/utils/logger';
import type { LostFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import type { ChatPlace, TouchedFiles } from './needsApproval';

const log = createLogger('backend/services/approvals/chatPlace');

const isWindows = process.platform === 'win32';
/** `\\server\share`: only looking there already signs in to the other computer. */
const shareOf = (file: string) => (isWindows ? /^[\\/]{2}(?![?.][\\/])[^\\/]+[\\/]+[^\\/]+/.exec(file)?.[0].toLowerCase() : undefined);

/** Follows every link of a path, also when its end does not exist yet, as a program that writes there would. */
export async function leadsTo(file: string): Promise<string | undefined> {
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

/** When nothing can be kept, everything that is there would be gone. */
async function goneForGood(files: TouchedFiles['files']): Promise<LostFiles | undefined> {
  const [{ askEarlierFilesBeforeCall }, { filesNamed }] = await Promise.all([
    import('@/backend/services/earlierFiles/earlierFilesWorker'), import('@/backend/services/earlierFiles/namedFiles'),
  ]);
  const named = (await filesNamed(files)).map(({ file }) => file);
  try {
    return await askEarlierFilesBeforeCall('wouldBeGone', { files: named });
  } catch (error) {
    log.warn('Nobody could say whether FLUJO can bring these files back', error);
    const stats = await Promise.all(named.map((file) => fs.lstat(file).catch(() => undefined)));
    const there = named.filter((_file, index) => stats[index]);
    return there.length > 0 ? { count: there.length, path: there[0], isWhole: there.length === 1 && stats[named.indexOf(there[0])]!.isDirectory() } : undefined;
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
    goneForGood: (files) => goneForGood(files.filter(({ file }) => !isOtherComputer(file))),
    ownPort: ownPort(),
  };
}
