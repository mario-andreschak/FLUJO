import { deleteWorkflowRunsOf } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { deleteMeeting } from '@/backend/services/meetings/store';
import { deleteRemoteTasksOf } from '@/backend/services/mcp/remoteTaskStore';
import { deleteRunResources } from '@/backend/services/runResources';
import { deleteTasksOf } from '@/backend/services/subflowTasks';
import type { RemoveChatRecord } from '@/shared/types/storageUsage';
import { createLogger } from '@/utils/logger';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';

const log = createLogger('backend/services/storageCare/chatRecords');

/**
 * Removes what the work of these chats left beside the chats themselves: results and files, helpers, workflows and
 * tasks of apps. Returns the chats of which something could not be removed; the others are done.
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
  for (const conversationId of chats) {
    await remove(conversationId, () => deleteRunResources(conversationId));
    await remove(conversationId, () => deleteMeeting(conversationId));
  }
  await deleteTasksOf(chats, remove);
  await deleteWorkflowRunsOf(chats, remove);
  await deleteRemoteTasksOf(chats, remove);
  return unfinished;
}
