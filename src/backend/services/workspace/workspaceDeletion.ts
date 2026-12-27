// Deleting a workspace, bringing it back, and removing it for good (docs/architecture/workspace-trash.md).
import { setTimeout as pause } from 'node:timers/promises';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { pauseConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { deletedChatsMoved, restoreConversationsDeletedSince } from '@/backend/execution/flow/conversationTrash';
import { acquireWorkspaceRunBarrier } from '@/backend/execution/flow/runBarrier';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import { recordWorkspaceDeleted } from '@/backend/services/accounts/admin';
import { stopBackups } from '@/backend/services/backups';
import { withoutEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { stopAndDrainPersonaGoalRuntime } from '@/backend/services/enduringAgents/goalRuntime';
import { forgetKeptWorkspace } from '@/backend/services/fleet/keepInStep';
import { mcpService } from '@/backend/services/mcp';
import { pauseInstallations } from '@/backend/services/mcp/appInstallations';
import { stopBringingIn } from '@/backend/services/otherChats';
import { getSchedulerService } from '@/backend/services/scheduler';
import { storedFiles } from '@/backend/services/storageCare/files';
import { TRASH_RETENTION_MS, type TrashEntry } from '@/backend/services/trash';
import { CHANGE_TOPICS } from '@/shared/types/changes';
import { forgetKeyFileCopies } from '@/utils/encryption/keyFileCopies';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import {
  endWorkspaceRetention, forgetEarlierFlujo, getWorkspaceDir, listDeletedWorkspaces, markWorkspaceDeleted, openedByEarlierFlujoAt, removeWorkspace,
  RETENTION_ENDED, runWithWorkspace, unmarkWorkspaceDeleted, workspaceDeletedAt,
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

const isOver = (deletedAt: number, now = Date.now()) => deletedAt + TRASH_RETENTION_MS <= now;

async function wasWrittenBetween(workspace: string, from: number, to: number): Promise<boolean> {
  for await (const { mtimeMs } of storedFiles(getWorkspaceDir(workspace))) if (mtimeMs > from && mtimeMs <= to) return true;
  return false;
}

async function markDeleted(workspace: string, by?: string): Promise<void> {
  await markWorkspaceDeleted(workspace, Date.now(), by);
  if (by) tellChangeEverywhere('people');
  runWithWorkspace(workspace, tellItsPages);
}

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
    await deletedChatsMoved();
  });
  await Promise.all([
    quietly('Stopping the backups of a deleted workspace', stopBackups),
    quietly('Stopping the chats that come into a deleted workspace', stopBringingIn),
    quietly('Stopping the app installations of a deleted workspace', pauseInstallations),
    quietly('Stopping the goals of a deleted workspace', stopAndDrainPersonaGoalRuntime),
    quietly('Closing the apps of a deleted workspace', () => mcpService.disconnectAll('workspace deletion')),
    quietly('Closing the search of a deleted workspace', async () => { undo.push(await pauseConversationSearch()); }),
  ]);
  await quietly('Noting that a deleted workspace is closed', () => forgetEarlierFlujo(workspace));
}

/** Deletes a workspace at once. What works in it stops meanwhile, and its folder stays until its time is over. `by` is the person who does it. */
export async function deleteWorkspace(workspace: string, by?: string): Promise<void> {
  await markDeleted(workspace, by);
  void oneAfterTheOther(line, workspace, () => quietly('Laying a deleted workspace to rest', async () => {
    // An "Undo" that was waiting in the line has taken the mark away.
    await markDeleted(workspace, by);
    if (!wake.has(workspace)) await runWithWorkspace(workspace, () => layToRest(workspace));
  }));
}

async function bringBack(workspace: string, chatsDeletedFrom: number, chatsDeletedUntil?: number): Promise<void> {
  await unmarkWorkspaceDeleted(workspace);
  const wasAtRestHere = wake.has(workspace);
  await runWithWorkspace(workspace, async () => {
    for (const undo of wake.get(workspace) ?? []) await quietly('Waking a workspace that is back', undo);
    wake.delete(workspace);
    await quietly('Bringing back the chats that worked in a workspace', () => restoreConversationsDeletedSince(chatsDeletedFrom, chatsDeletedUntil));
    tellItsPages();
  });
  const { ensureWorkspaceInitialized, startWorkspaceAgain } = await import('@/backend/init');
  void quietly('Starting a workspace that is back', () => (wasAtRestHere ? startWorkspaceAgain : ensureWorkspaceInitialized)(workspace));
}

/** Everything in it is as it was, and what worked goes on. One that is back already, or whose time is over, stays as it is. */
export function restoreWorkspace(workspace: string): Promise<void> {
  return oneAfterTheOther(line, workspace, async () => {
    const deletedAt = await workspaceDeletedAt(workspace);
    if (deletedAt !== undefined && !isOver(deletedAt)) await bringBack(workspace, deletedAt);
  });
}

/** What can still be brought back, the newest first. */
export async function deletedWorkspaces(now = Date.now()): Promise<(TrashEntry & { deletedBy?: string })[]> {
  return (await listDeletedWorkspaces())
    .map(({ name, title, deletedAt, deletedBy }) => ({
      id: `workspace~${name}`, kind: 'workspace' as const, itemId: name, deletedBy, label: title ?? name, deletedAt, expiresAt: deletedAt + TRASH_RETENTION_MS,
    }))
    .filter(({ deletedAt }) => !isOver(deletedAt, now))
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

/** An app that never answers can hold up a start. Then the folder goes with the hourly look. */
const START_ENDS_WITHIN_MS = 30_000;

async function startsEnded(workspace: string): Promise<void> {
  const { workspaceStartsEnded } = await import('@/backend/init');
  const waited = new AbortController();
  await Promise.race([workspaceStartsEnded(workspace), pause(START_ENDS_WITHIN_MS, undefined, { signal: waited.signal }).catch(() => undefined)]);
  waited.abort();
}

async function remove(workspace: string): Promise<void> {
  await quietly('Waiting for the start of a deleted workspace', () => startsEnded(workspace));
  await quietly(`Removing the folder of the deleted workspace "${workspace}" (it is tried again every hour)`, async () => {
    await runWithWorkspace(workspace, () => withoutEarlierFiles(() => removeWorkspace(workspace)));
    await quietly('Removing the copies of its key file', () => forgetKeyFileCopies(workspace));
    await quietly('Forgetting whose workspace it was', () => recordWorkspaceDeleted(workspace));
    await forgetKeptWorkspace(workspace);
  });
}

/**
 * Removes the workspaces whose time under "Recently deleted" is over, unless something was written there since. One that
 * an earlier FLUJO had open is a workspace like any other again.
 */
export async function clearExpiredWorkspaces(now = Date.now()): Promise<void> {
  for (const { name } of await listDeletedWorkspaces()) {
    await oneAfterTheOther(line, name, () => quietly(`Looking after the deleted workspace "${name}"`, async () => {
      const deletedAt = await workspaceDeletedAt(name);
      if (deletedAt === undefined) return;
      const openedAt = await openedByEarlierFlujoAt(name);
      if (openedAt !== undefined) await bringBack(name, deletedAt, openedAt);
      else if (isOver(deletedAt, now)
        && (deletedAt === RETENTION_ENDED || !await wasWrittenBetween(name, now - TRASH_RETENTION_MS, now))) await remove(name);
    }));
  }
}
