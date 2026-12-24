/**
 * Whether a chat's agents can really work in a folder.
 *
 * The shipped bash and filesystem servers use a chat's folder only when it
 * exists and lies inside the folders they may use. With "Folder access" set
 * to "Off" that is the whole computer; under "Auto" the chat's own checkout is
 * always among them. Under "Always" it is the workspace's projects plus their
 * `<repo>.worktrees` folders; a chat folder anywhere else makes the tools
 * refuse relative paths.
 */
import fs from 'fs/promises';
import { WorkspaceMutationError } from '@/utils/workspace';
import { isInside } from '@/backend/services/mcp/internal/confinement';
import { loadMcpFolderAccess } from '@/backend/services/mcp/roots';
import { loadWorkspaceProjectRoots } from './projectStore';

export async function agentsCanWorkIn(folder: string): Promise<boolean> {
  // Under "auto" a project chat's calls are limited to the projects plus the
  // chat's own checkout (see foldersForToolCall), so only "always" can refuse.
  if (await loadMcpFolderAccess() !== 'always') return true;
  const roots = await loadWorkspaceProjectRoots();
  return roots.some(root => isInside(root, folder));
}

/** Refuse a chat folder the agents could not use, saying how to fix it. */
export async function assertAgentsCanWorkIn(folder: string): Promise<void> {
  if (await agentsCanWorkIn(folder)) return;
  throw new WorkspaceMutationError(
    'WORKSPACE_INVALID_ROOTS',
    `Agents cannot work in ${folder}: "Folders apps may use" in Settings limits them to `
      + 'your projects and this folder is outside them. Add it as a project first, or choose "Every folder" there.',
  );
}

export interface ChatFolderUse {
  /** The folder cannot be found: deleted, renamed or on a drive that is not connected. */
  missing: boolean;
  /** False when folder restrictions keep the agents out of this folder. */
  agentsCanWork: boolean;
}

/** What the chat chip must warn about for the folder a chat works in. */
export async function chatFolderUse(folder: string): Promise<ChatFolderUse> {
  const [exists, agentsCanWork] = await Promise.all([
    fs.stat(folder).then(stats => stats.isDirectory(), () => false),
    agentsCanWorkIn(folder),
  ]);
  return { missing: !exists, agentsCanWork };
}
