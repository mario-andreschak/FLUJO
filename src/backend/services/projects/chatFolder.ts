import path from 'path';
import type { ChatSetup } from '@/shared/types/chatPage';
import { tellConversationIndex } from '@/backend/execution/flow/conversationNews';
import { WorkspaceMutationError, sameFilesystemPath } from '@/utils/workspace';
import { writeChatProjectRecord } from './chatProjectBindings';
import { assertAgentsCanWorkIn } from './projectAccess';
import { knownBranch } from './projectBranches';
import { isProjectCheckout } from './projectGit';
import { bindChatProject, loadProjectState, readEffectiveChatBinding } from './projectStore';

export type ChatFolder = NonNullable<ChatSetup['folder']>;

/** The project whose checkout (main folder or worktree) `folder` is. */
export async function projectOwning(folder: string | undefined): Promise<string> {
  if (!folder || !path.isAbsolute(folder)) {
    throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'A project folder is required.');
  }
  const { projects } = await loadProjectState();
  const direct = projects.find(project => sameFilesystemPath(project, folder));
  if (direct) return direct;
  const owners = await Promise.all(projects.map(async project => (await isProjectCheckout(project, folder)) ? project : null));
  const owner = owners.find((project): project is string => project !== null);
  if (owner) return owner;
  throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'That folder is not a project of this workspace or one of its worktrees.');
}

export async function assertChatCanWorkIn(folder: string): Promise<void> {
  await projectOwning(folder);
  await assertAgentsCanWorkIn(path.resolve(folder));
}

/** The folder the next answer of a chat works in. */
export async function folderOfChat(conversationId: string): Promise<ChatFolder | undefined> {
  const { stored, binding } = await readEffectiveChatBinding(conversationId);
  const project = binding?.project ?? (stored ? undefined : (await loadProjectState()).activeProject);
  if (!project) return undefined;
  const folder = binding?.path ?? project;
  const branch = knownBranch(folder);
  return { path: folder, name: path.basename(project) || project, ...(branch ? { branch } : {}) };
}

export const isSameFolder = (a: ChatSetup['folder'] | null, b: ChatSetup['folder'] | null): boolean =>
  a && b ? sameFilesystemPath(a.path, b.path) : !a && !b;

export async function setFolderOfChat(conversationId: string, folder: ChatFolder | null): Promise<void> {
  if (folder) {
    await bindChatProject(conversationId, await projectOwning(folder.path), folder.path);
    return;
  }
  await writeChatProjectRecord(conversationId, 'none');
  tellConversationIndex({ type: 'folder:changed', conversationId });
}

/** A copy of a chat works where the chat does. One that never got a folder of its own goes on without. */
export async function copyFolderOfChat(from: string, to: string): Promise<void> {
  const { stored, binding } = await readEffectiveChatBinding(from);
  if (binding) await bindChatProject(to, binding.project, binding.path);
  else if (stored === 'none') await setFolderOfChat(to, null);
}
