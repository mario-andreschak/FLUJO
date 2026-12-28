import { promises as fs } from 'node:fs';
import { openPersonaWork } from '@/backend/execution/flow/openPersonaWork';
import { deleteWorkflowRunsOf } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { clearChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { forgetFilesOfChat } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { deleteChatUltracode } from '@/backend/services/ultracode/chatUltracode';
import { deleteMeeting } from '@/backend/services/meetings/store';
import { deleteRemoteTasksOf } from '@/backend/services/mcp/remoteTaskStore';
import { ownerRunFiles } from '@/backend/services/originalOwner/store';
import { deleteRunResources } from '@/backend/services/runResources';
import { deleteTasksOf } from '@/backend/services/subflowTasks';
import type { RemoveChatRecord } from '@/shared/types/storageUsage';
import { createLogger } from '@/utils/logger';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { isChat, SETTLED_AFTER_MS } from './leftovers';

const log = createLogger('backend/services/storageCare/chatRecords');

/**
 * Removes what the work of these chats left beside the chats themselves: results and files, helpers, workflows and
 * tasks of apps, how files were before, and whose account worked there. Returns the chats of which something could not be removed; the others are done.
 */
export async function deleteChatRecords(chats: ReadonlySet<string>): Promise<Set<string>> {
  const unfinished = new Set<string>();
  const remove: RemoveChatRecord = async (conversationId, removal) => {
    try {
      await retryTransientFileOperation(removal, { label: 'chat-records-delete' });
    } catch (error) {
      unfinished.add(conversationId);
      log.warn('Could not remove a record of a deleted chat; it is tried again', { conversationId, error });
    }
  };
  const { deleteUltrateamsOfChat } = await import('@/backend/services/ultrateam');
  for (const conversationId of chats) {
    await remove(conversationId, () => deleteRunResources(conversationId));
    await remove(conversationId, () => deleteMeeting(conversationId));
    await remove(conversationId, () => deleteUltrateamsOfChat(conversationId));
    await remove(conversationId, () => forgetFilesOfChat(conversationId));
    await remove(conversationId, async () => { await clearChatGoal(conversationId); });
    await remove(conversationId, () => deleteChatUltracode(conversationId));
  }
  for (const work of await openPersonaWork()) {
    const { conversationId } = work;
    if (!conversationId || !chats.has(conversationId)) continue;
    const { cancelPersonaFlowDispatchById } = await import('@/backend/services/enduringAgents');
    await remove(conversationId, async () => { await cancelPersonaFlowDispatchById({ ...work, reason: 'The chat was deleted.' }); });
  }
  await deleteTasksOf(chats, remove);
  await deleteWorkflowRunsOf(chats, remove);
  await deleteRemoteTasksOf(chats, remove);
  for (const { conversationId, filename } of await ownerRunFiles()) {
    if (chats.has(conversationId)) await remove(conversationId, () => fs.rm(filename, { force: true }));
  }
  return unfinished;
}

/** FLUJO up to 3.51 kept for ever whose account had worked in a chat. */
export async function deleteOwnerRunsWithoutChat(isInTrash: (conversationId: string) => boolean, now = Date.now()): Promise<void> {
  for (const { conversationId, filename } of await ownerRunFiles()) {
    if (isInTrash(conversationId) || await isChat(conversationId)) continue;
    await retryTransientFileOperation(async () => {
      if ((await fs.stat(filename)).mtimeMs < now - SETTLED_AFTER_MS) await fs.rm(filename);
    }, { label: 'chat-records-delete' }).catch(error => log.warn('Could not remove a record of a deleted chat; the next start tries again', { conversationId, error }));
  }
}
