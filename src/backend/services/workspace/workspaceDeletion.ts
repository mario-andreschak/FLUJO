// Deleting a workspace, bringing it back, and removing it for good (docs/architecture/workspace-trash.md).
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { pauseConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { restoreConversationsDeletedSince } from '@/backend/execution/flow/conversationTrash';
import { acquireWorkspaceRunBarrier } from '@/backend/execution/flow/runBarrier';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import { recordWorkspaceDeleted } from '@/backend/services/accounts/admin';
import { stopBackups } from '@/backend/services/backups';
import { stopAndDrainPersonaGoalRuntime } from '@/backend/services/enduringAgents/goalRuntime';
import { forgetKeptWorkspace } from '@/backend/services/fleet/keepInStep';
import { mcpService } from '@/backend/services/mcp';
import { pauseInstallations } from '@/backend/services/mcp/appInstallations';
import { stopBringingIn } from '@/backend/services/otherChats';
import { getSchedulerService } from '@/backend/services/scheduler';
import { TRASH_RETENTION_MS, type TrashEntry } from '@/backend/services/trash';
import { CHANGE_TOPICS } from '@/shared/types/changes';
import { forgetKeyFileCopies } from '@/utils/encryption/keyFileCopies';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import {
  endWorkspaceRetention, listDeletedWorkspaces, markWorkspaceDeleted, removeWorkspace, runWithWorkspace, unmarkWorkspaceDeleted, workspaceDeletedAt,
} from '@/utils/workspace';
import { tellChange, tellChangeEverywhere } from '@/utils/workspaceChanges';

const log = createLogger('backend/services/workspace/workspaceDeletion');

const host = globalThis as typeof globalThis & {
  __flujoRestingWorkspaces?: { line: Map<string, Promise<unknown>>; wake: Map<string, (() => unknown)[]> };
};
/** What is done with one workspace goes one after the other. `wake` undoes what laid it to rest. */
const { line, wake } = host.__flujoRestingWorkspaces ??= { line: new Map(), wake: new Map() };

async function quietly(what: string, task: () => unknown): Promise<void> {
  try {
    await task();
  } catch (error) {
    log.warn(`${what} did not work.`, error);
  }
}

/** Every page that is open in this workspace looks again, and learns whether the workspace is there. */
const tellItsPages = () => CHANGE_TOPICS.forEach(topic => tellChange(topic));

/**
 * Nothing works in the workspace any more. New runs wait before they take anything, and the chats at work go into the
 * trash as they stand, from where they go on when the workspace comes back.
 */
async function layToRest(workspace: string): Promise<void> {
  const undo: (() => unknown)[] = [acquireWorkspaceRunBarrier('deleted-workspace', { force: true })];
  wake.set(workspace, undo);
  const scheduler = getSchedulerService();
  undo.push(() => scheduler.rest(false));
  await quietly('Stopping the automations of a deleted workspace', () => scheduler.rest(true));
  await quietly('Stopping the chats of a deleted workspace', async () => {
    const chats = await openConversationIndex();
    await deleteConversations([...chats.ids()].filter(hasRunHere), 'with-owner-rules', 'helpers-too');
  });
  await Promise.all([
    quietly('Stopping the backups of a deleted workspace', stopBackups),
    quietly('Stopping the chats that come into a deleted workspace', stopBringingIn),
    quietly('Stopping the app installations of a deleted workspace', pauseInstallations),
    quietly('Stopping the goals of a deleted workspace', stopAndDrainPersonaGoalRuntime),
    quietly('Closing the apps of a deleted workspace', () => mcpService.disconnectAll('workspace deletion')),
    quietly('Closing the search of a deleted workspace', async () => { undo.push(await pauseConversationSearch()); }),
  ]);
}

/** Deletes a workspace at once. What works in it stops meanwhile, and its folder stays until its time is over. `by` is the person who does it. */
export async function deleteWorkspace(workspace: string, by?: string): Promise<void> {
  await markWorkspaceDeleted(workspace, Date.now(), by);
  if (by) tellChangeEverywhere('people');
  runWithWorkspace(workspace, tellItsPages);
  void oneAfterTheOther(line, workspace, () => runWithWorkspace(workspace, () => layToRest(workspace)));
}

/** Everything in it is as it was, and what worked goes on. One that is back already stays as it is. */
export function restoreWorkspace(workspace: string): Promise<void> {
  return oneAfterTheOther(line, workspace, async () => {
    const deletedAt = await workspaceDeletedAt(workspace);
    if (deletedAt === undefined) return;
    await unmarkWorkspaceDeleted(workspace);
    await runWithWorkspace(workspace, async () => {
      for (const undo of wake.get(workspace) ?? []) await quietly('Waking a workspace that is back', undo);
      wake.delete(workspace);
      await quietly('Bringing back the chats that worked in a workspace', () => restoreConversationsDeletedSince(deletedAt));
      tellItsPages();
    });
    const { startWorkspaceAgain } = await import('@/backend/init');
    void quietly('Starting a workspace that is back', () => startWorkspaceAgain(workspace));
  });
}

/** What can still be brought back, the newest first. */
export async function deletedWorkspaces(now = Date.now()): Promise<(TrashEntry & { deletedBy?: string })[]> {
  return (await listDeletedWorkspaces())
    .map(({ name, title, deletedAt, deletedBy }) => ({
      id: `workspace~${name}`, kind: 'workspace' as const, itemId: name, deletedBy, label: title ?? name, deletedAt, expiresAt: deletedAt + TRASH_RETENTION_MS,
    }))
    .filter(({ expiresAt }) => expiresAt > now)
    .sort((left, right) => right.deletedAt - left.deletedAt);
}

/** False: it is not under "Recently deleted". A program can still have a file of it open; then the folder goes later. */
export function deleteWorkspaceForGood(workspace: string): Promise<boolean> {
  return oneAfterTheOther(line, workspace, async () => {
    if (await workspaceDeletedAt(workspace) === undefined) return false;
    await endWorkspaceRetention(workspace);
    await remove(workspace);
    return true;
  });
}

async function remove(workspace: string): Promise<void> {
  await quietly(`Removing the folder of the deleted workspace "${workspace}" (it is tried again every hour)`, async () => {
    await removeWorkspace(workspace);
    await quietly('Removing the copies of its key file', () => forgetKeyFileCopies(workspace));
    await quietly('Forgetting whose workspace it was', () => recordWorkspaceDeleted(workspace));
    await forgetKeptWorkspace(workspace);
  });
}

/** Removes the workspaces whose time under "Recently deleted" is over. */
export async function clearExpiredWorkspaces(now = Date.now()): Promise<void> {
  for (const { name } of await listDeletedWorkspaces()) {
    await oneAfterTheOther(line, name, async () => {
      const deletedAt = await workspaceDeletedAt(name);
      if (deletedAt !== undefined && deletedAt + TRASH_RETENTION_MS <= now) await remove(name);
    });
  }
}
