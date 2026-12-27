import fs from 'node:fs/promises';
import path from 'node:path';
import { isInside } from '@/backend/services/mcp/internal/confinement';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { canonicalRealpath } from '@/utils/realpath';
import { getWorkspaceDataDir, type WorkspaceSubtree } from '@/utils/workspace';

/** Which part of each folder of a workspace holds people's files. The rest is what FLUJO itself keeps there. */
const FOR_FILES: Readonly<Record<WorkspaceSubtree, string | null>> = {
  artifacts: '.',
  screenshots: '.',
  recordings: '.',
  userdata: 'personas',
  db: null,
  'mcp-servers': null,
  snapshots: null,
  'browser-profile': null,
  'bash-utils': null,
};

/** The folders of this workspace that hold files for its people and their agents, the general one first. */
export async function ownFolders(): Promise<string[]> {
  const home = getWorkspaceDataDir();
  const folders = Object.entries(FOR_FILES).flatMap(([folder, part]) => part ? [path.join(home, folder, part)] : []);
  await fs.mkdir(folders[0], { recursive: true });
  return folders;
}

/** Where a path really is. The part that does not exist yet hangs on the last folder that does. */
async function realPlace(candidate: string): Promise<string> {
  try {
    return await canonicalRealpath(candidate);
  } catch (error) {
    const parent = path.dirname(candidate);
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT' && await fs.lstat(candidate).then(() => false, () => true);
    if (!isMissing || parent === candidate) throw error;
    return path.join(await realPlace(parent), path.basename(candidate));
  }
}

const placeOrNone = (candidate: string) => path.isAbsolute(candidate) ? realPlace(candidate).catch(() => undefined) : undefined;

/** Those of these paths that lie in one of the folders, also behind links. */
export async function whichAreInFolders(candidates: readonly string[], folders: readonly string[]): Promise<ReadonlySet<string>> {
  const real = (await Promise.all(folders.map(placeOrNone))).filter(folder => folder !== undefined);
  const places = await Promise.all(candidates.map(placeOrNone));
  return new Set(candidates.filter((_, index) => {
    const place = places[index];
    return place !== undefined && real.some(folder => isInside(folder, place));
  }));
}

/** Whether a path lies in one of the folders, also behind links. */
export async function isInFolders(candidate: string, folders: readonly string[]): Promise<boolean> {
  return (await whichAreInFolders([candidate], folders)).has(candidate);
}

/** Whether the person this work is for may look at a folder of the computer: with the right at all of them, else at the workspace's own. */
export async function mayLookAt(folder: string): Promise<boolean> {
  return await mayStartHostProgram() || await isInFolders(folder, await ownFolders());
}
