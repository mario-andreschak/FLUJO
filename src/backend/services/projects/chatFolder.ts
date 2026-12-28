import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import path from 'path';
import type { ChatSetup } from '@/shared/types/chatPage';
import { tellConversationIndex } from '@/backend/execution/flow/conversationNews';
import { WorkspaceMutationError, sameFilesystemPath } from '@/utils/workspace';
import { removeChatProjectRecord, writeChatProjectRecord, type ChatProjectBinding } from './chatProjectBindings';
import { assertAgentsCanWorkIn } from './projectAccess';
import { lookForBranch } from './lookForBranch';
import { knownBranch } from './projectBranches';
import { canTellCopies, isProjectCheckout } from './projectGit';
import { bindChatProject, loadProjectState, readChatBinding, readEffectiveChatBinding, usableBinding } from './projectStore';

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
  throw new WorkspaceMutationError('folder-not-here', 'That folder is not a project of this workspace or one of its worktrees.');
}

/** This folder as a chat keeps it. Throws when agents cannot work there. */
export async function placeInFolder(folder: string): Promise<ChatProjectBinding> {
  const project = await projectOwning(folder);
  await assertAgentsCanWorkIn(path.resolve(folder));
  return { project, path: path.resolve(folder) };
}

function shownFolder({ project, path: folder }: ChatProjectBinding, chat?: string): ChatFolder {
  const branch = knownBranch(folder);
  if (branch === undefined && chat) lookForBranch(folder, chat);
  return { path: folder, name: path.basename(project) || project, ...(branch ? { branch } : {}) };
}

/** A folder somebody chose, or nothing when it is no project here any more. Throws while Git cannot tell that. `main`: of a separate copy the folder it is a copy of. */
export async function folderToShow(folder: string | null | undefined, which: 'itself' | 'main' = 'itself'): Promise<ChatFolder | undefined> {
  if (!folder) return undefined;
  try {
    const project = await projectOwning(folder);
    return shownFolder({ project, path: which === 'main' ? project : path.resolve(folder) });
  } catch (error) {
    if (!(error instanceof WorkspaceMutationError)) throw error;
    const { projects } = await loadProjectState();
    if ((await Promise.all(projects.map(canTellCopies))).every(Boolean)) return undefined;
    throw new Error('Git cannot tell right now whether this folder is a separate copy of a project.', { cause: error });
  }
}

/** The folder the next answer of a chat works in. `next` is one that was picked and counts from that answer on. */
export async function folderOfChat(conversationId: string, next?: ChatProjectBinding | null): Promise<ChatFolder | undefined> {
  if (next === null) return undefined;
  const binding = next ? await usableBinding(next) : (await readEffectiveChatBinding(conversationId)).binding;
  return binding && shownFolder(binding, conversationId);
}

export const isSameFolder = (a: ChatSetup['folder'] | null, b: ChatSetup['folder'] | null): boolean =>
  a && b ? sameFilesystemPath(a.path, b.path) : !a && !b;

/** `null` is no folder at all. A project that is gone by now stays the choice, and then means no folder too. */
export async function setFolderOfChat(conversationId: string, folder: ChatProjectBinding | null): Promise<void> {
  await writeChatProjectRecord(conversationId, folder ?? 'none');
  tellConversationIndex({ type: 'folder:changed', conversationId });
}

/** Gives a chat its folder together with something else. When that fails, the chat has its former folder again. */
export async function withFolderOfChat(conversationId: string, folder: ChatProjectBinding | null, change: () => Promise<void>): Promise<void> {
  const { stored: former } = await readChatBinding(conversationId);
  await setFolderOfChat(conversationId, folder);
  try {
    await change();
  } catch (error) {
    if (former && former !== 'unreadable') await setFolderOfChat(conversationId, former === 'none' ? null : former).catch(() => undefined);
    throw error;
  }
}

/** For a run that keeps no chat. */
export const forgetFolderOfChat = (conversationId: string): Promise<void> => removeChatProjectRecord(conversationId);

const host = globalThis as typeof globalThis & { __flujoAskerOfWork?: AsyncLocalStorage<string> };
const askingChat = host.__flujoAskerOfWork ??= new AsyncLocalStorage<string>();

export const askerOfWork = (): string | undefined => askingChat.getStore();

/** Work a chat asks for is done in the folder of that chat. `saved`: the chat of that work, when it keeps one. */
export async function inFolderOfAsker<T>(asker: string | undefined, saved: string | undefined, run: (conversationId: string | undefined) => Promise<T>): Promise<T> {
  if (!asker) return run(saved);
  const conversationId = saved ?? randomUUID();
  await copyFolderOfChat(asker, conversationId);
  try {
    return await askingChat.run(askingChat.getStore() ?? asker, () => run(conversationId));
  } finally {
    if (!saved) await forgetFolderOfChat(conversationId);
  }
}

/**
 * A copy of a chat works where the next answer of the chat does: in `next` when a folder was picked for it. A chat that
 * never got a folder of its own goes on without.
 */
export async function copyFolderOfChat(from: string, to: string, next?: ChatProjectBinding | null): Promise<void> {
  if (next !== undefined) return setFolderOfChat(to, next);
  const { stored, binding } = await readEffectiveChatBinding(from);
  if (binding) await bindChatProject(to, binding.project, binding.path);
  else if (stored === 'none') await setFolderOfChat(to, null);
}
