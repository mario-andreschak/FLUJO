/**
 * Projects: the folders a workspace works in.
 *
 * A workspace is the configuration (models, MCP servers, agents, chats); a
 * project is a plain folder anywhere on disk — usually a Git repository — that
 * those agents work on. Projects are the workspace's `roots` (so every MCP
 * server keeps receiving them), plus `activeProject` stored beside them in
 * `.workspace.json`: the project new chats start in (the sidebar selection).
 *
 * Each chat keeps its own binding `{ project, path }` in a small file beside
 * it (see chatProjectBindings), where `path` is the project's main checkout or
 * one of its Git worktrees. A chat without a binding is pinned to the active
 * project the first time an agent needs its folder, so changing the sidebar
 * selection later never moves an existing chat to another folder. A binding
 * to a removed project is kept on purpose: it marks the chat as bound, so it
 * is never silently re-pinned elsewhere (and it revives if the project is
 * re-added).
 */
import fs from 'fs/promises';
import path from 'path';
import {
  activeProjectOf,
  assertWorkspaceRoots,
  getCurrentWorkspace,
  readWorkspaceMetadata,
  sameFilesystemPath,
  updateWorkspaceMetadata,
  WorkspaceMutationError,
  type WorkspaceMetadata,
} from '@/utils/workspace';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { worktreeContainerFor } from './projectGit';
import {
  isStorableChatId,
  readChatProjectRecord,
  writeChatProjectRecord,
  writeChatProjectRecordIfUnset,
  type ChatProjectBinding,
  type StoredChatProject,
} from './chatProjectBindings';
import { tellConversationIndex } from '@/backend/execution/flow/conversationNews';

export type { ChatProjectBinding } from './chatProjectBindings';

/** Ids of stored chats; only these can keep a folder of their own. */
export function isValidConversationId(value: unknown): value is string {
  return isStorableChatId(value);
}

function rootsOf(metadata: WorkspaceMetadata): string[] {
  return assertWorkspaceRoots(metadata.roots ?? []);
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await fs.stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

export interface ProjectState {
  projects: string[];
  activeProject?: string;
}

/** The current workspace's projects and the one new chats start in. */
export async function loadProjectState(): Promise<ProjectState> {
  const metadata = await readWorkspaceMetadata();
  const projects = rootsOf(metadata);
  return { projects, activeProject: activeProjectOf(metadata, projects) };
}

function requireProject(projects: string[], project: unknown): string {
  const match = typeof project === 'string'
    ? projects.find(root => sameFilesystemPath(root, project))
    : undefined;
  if (!match) throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'That folder is not a project of this workspace.');
  return match;
}

/** Make `project` the one new chats start in. */
export async function setActiveProject(project: unknown): Promise<void> {
  await updateWorkspaceMetadata(getCurrentWorkspace(), current => ({
    ...current,
    activeProject: requireProject(rootsOf(current), project),
  }));
}

/** Add a folder as a project (if it is not one already). New chats start in it from then on, unless `becomesActive` is false. */
export async function addProject(folder: unknown, becomesActive = true): Promise<string> {
  if (typeof folder !== 'string' || !path.isAbsolute(folder.trim()) || !(await isDirectory(folder.trim()))) {
    throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'Choose an existing folder.');
  }
  const resolved = path.normalize(folder.trim());
  let added = resolved;
  await updateWorkspaceMetadata(getCurrentWorkspace(), current => {
    const roots = rootsOf(current);
    const existing = roots.find(root => sameFilesystemPath(root, resolved));
    added = existing ?? resolved;
    return {
      ...current,
      roots: assertWorkspaceRoots(existing ? roots : [...roots, resolved]),
      ...(becomesActive ? { activeProject: added } : {}),
    };
  });
  return added;
}

/** Remove a project from the workspace. The folder itself is never touched. */
export async function removeProject(project: unknown): Promise<void> {
  await updateWorkspaceMetadata(getCurrentWorkspace(), current => {
    const roots = rootsOf(current);
    const target = requireProject(roots, project);
    const remaining = roots.filter(root => root !== target);
    const next: WorkspaceMetadata = { ...current, roots: remaining };
    if (typeof current.activeProject === 'string' && sameFilesystemPath(current.activeProject, target)) {
      delete next.activeProject;
    }
    return next;
  });
}

/**
 * The chat's stored binding, if it still points at a project of this workspace
 * and an existing folder. A vanished worktree falls back to the main checkout.
 */
export async function getChatProject(conversationId: string): Promise<ChatProjectBinding | undefined> {
  return (await readChatBinding(conversationId)).binding;
}

/**
 * The chat's usable binding plus whether it was ever bound. A bound chat whose
 * project is gone has no folder at all rather than the active project's.
 */
export async function readChatBinding(conversationId: string): Promise<{
  /** Whether the chat was ever bound, even to a project that is gone now. */
  stored: StoredChatProject | undefined;
  binding: ChatProjectBinding | undefined;
}> {
  if (!isValidConversationId(conversationId)) return { stored: undefined, binding: undefined };
  const metadata = await readWorkspaceMetadata();
  const stored = await readChatProjectRecord(conversationId, metadata);
  if (!stored || typeof stored === 'string') return { stored, binding: undefined };
  return { stored, binding: await usableBinding(stored, metadata) };
}

/** What a stored choice comes to today: nothing when its project is gone, the project when only its worktree is. */
export async function usableBinding(
  stored: ChatProjectBinding,
  metadata?: WorkspaceMetadata,
): Promise<ChatProjectBinding | undefined> {
  const project = rootsOf(metadata ?? await readWorkspaceMetadata()).find(root => sameFilesystemPath(root, stored.project));
  return project ? { project, path: await isDirectory(stored.path) ? stored.path : project } : undefined;
}

/**
 * Bind a chat to a project folder. Callers verify that `folder` is the project
 * or one of its worktrees (see projectGit.isProjectCheckout) before binding.
 */
export async function bindChatProject(conversationId: string, project: unknown, folder?: string): Promise<ChatProjectBinding> {
  if (!isValidConversationId(conversationId)) {
    throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'Invalid conversation id.');
  }
  const match = requireProject(rootsOf(await readWorkspaceMetadata()), project);
  const bound = { project: match, path: folder ? path.resolve(folder) : match };
  await writeChatProjectRecord(conversationId, bound);
  tellConversationIndex({ type: 'folder:changed', conversationId });
  return bound;
}

/**
 * The chat a conversation works for. Subflow lanes and other child runs get
 * their own conversation ids, but their agents work in the folder of the chat
 * that started them (the chain's root), not in whatever the sidebar selects.
 */
function ownerConversationOf(
  conversationId: string,
  root = getConversationStates().get(conversationId)?.rootConversationId,
): string {
  return root && root !== conversationId && isValidConversationId(root) ? root : conversationId;
}

/**
 * The binding a conversation uses: its own when it has one (also a gone
 * project's, which means "no folder"), else its root chat's. `owner` is the
 * conversation that holds (or will hold) the binding. A run that is still
 * starting names its root chat itself.
 */
export async function readEffectiveChatBinding(conversationId: string, rootConversationId?: string): Promise<{
  owner: string;
  stored: StoredChatProject | undefined;
  binding: ChatProjectBinding | undefined;
}> {
  const own = await readChatBinding(conversationId);
  const owner = own.stored ? conversationId : ownerConversationOf(conversationId, rootConversationId);
  if (owner === conversationId) return { owner, ...own };
  return { owner, ...await readChatBinding(owner) };
}

/**
 * Pin an unbound chat to `project`. The check runs inside the chat's write
 * queue, so a binding the user chose meanwhile is never overwritten by a first
 * use. A project removed meanwhile leaves the chat unbound.
 */
async function pinChatProject(conversationId: string, project: string): Promise<void> {
  await writeChatProjectRecordIfUnset(conversationId, metadata => {
    const match = rootsOf(metadata).find(root => sameFilesystemPath(root, project));
    return match ? { project: match, path: match } : undefined;
  });
}

/** The folder a chat works in now, without pinning it. */
export async function readChatFolder(conversationId: string, rootConversationId?: string): Promise<{
  owner: string;
  stored: StoredChatProject | undefined;
  folder: string | undefined;
}> {
  const { owner, stored, binding } = await readEffectiveChatBinding(conversationId, rootConversationId);
  return { owner, stored, folder: stored ? binding?.path : (await loadProjectState()).activeProject };
}

/**
 * The folder a chat's agents work in: its binding, else the active project —
 * which is then pinned to the chat so later sidebar changes do not move it.
 * A chat whose bound project was removed is never re-pinned elsewhere; it gets
 * no project folder (the data directory) until the user picks one. Undefined
 * when there is no project to use. Child runs (subflow lanes) use their root
 * chat's folder unless they were bound themselves.
 */
export async function resolveConversationProjectDir(conversationId: string): Promise<string | undefined> {
  const { owner, stored, folder } = await readChatFolder(conversationId);
  if (stored || !folder || !isValidConversationId(owner)) return folder;
  try {
    await pinChatProject(owner, folder);
    const pinned = await readChatBinding(owner);
    return pinned.binding?.path ?? (pinned.stored ? undefined : folder);
  } catch {
    return folder;
  }
}

/** The folder `resolveConversationProjectDir` answers, without pinning a chat that is only looked at. */
export async function peekConversationProjectDir(conversationId: string): Promise<string | undefined> {
  return (await readChatFolder(conversationId)).folder;
}

/**
 * The workspace roots MCP servers receive: projects with the active one first,
 * plus each project's `<repo>.worktrees` folder when it exists, so a chat that
 * works in a worktree stays inside the roots when confinement is enabled.
 */
export async function loadWorkspaceProjectRoots(): Promise<string[]> {
  const { projects, activeProject } = await loadProjectState();
  const ordered = activeProject
    ? [activeProject, ...projects.filter(project => project !== activeProject)]
    : projects;
  const roots: string[] = [];
  for (const project of ordered) {
    roots.push(project);
    const container = worktreeContainerFor(project);
    if (await isDirectory(container)) roots.push(container);
  }
  return roots;
}

/** Shipped packages that understand `_meta.flujo.cwd` as their working folder. */
const PROJECT_AWARE_PACKAGES = new Set(['bash', 'filesystem']);

/**
 * Whether a server is a local shipped bash/filesystem server, the only kind
 * that receives a chat's folders with each tool call (`_meta.flujo`).
 */
export function isProjectAwareServer(config: MCPServerConfig | null | undefined): config is MCPServerConfig {
  if (!config || config.transport !== 'stdio' || config.isolation !== undefined || config.trustedHost !== undefined) return false;
  const descriptor = shippedDescriptorForConfig(config);
  return Boolean(descriptor && PROJECT_AWARE_PACKAGES.has(descriptor.packageDirectory));
}

