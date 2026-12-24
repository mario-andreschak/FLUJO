import { deleteWorkflowRunsOf } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { deleteRemoteTasksOf } from '@/backend/services/mcp/remoteTaskStore';
import { deleteRunResources } from '@/backend/services/runResources';
import { deleteTasksOf } from '@/backend/services/subflowTasks';

/** What the work of these chats left beside the chats themselves: results and files, helpers, workflows and tasks of apps. */
export async function deleteChatRecords(chats: ReadonlySet<string>): Promise<void> {
  for (const conversationId of chats) await deleteRunResources(conversationId);
  await deleteTasksOf(chats);
  await deleteWorkflowRunsOf(chats);
  await deleteRemoteTasksOf(chats);
}
