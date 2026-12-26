import type { DeletedPersonaTasks } from '@/backend/services/enduringAgents';
import type { Persona } from '@/shared/types/enduringAgent';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { forgetHistoryOf } from '@/backend/services/sharedItems/forgetHistory';
import { isSharedItemKind } from '@/backend/services/sharedItems/kinds';
import { readTrashItems, type StoredTrashItem } from './index';

/** Removes what is kept outside the trash entry, once the entry goes for good and no other deleted thing needs it. */
export async function discardExpiredTrashPayload(item: StoredTrashItem): Promise<void> {
  if (item.kind === 'mcp-server') {
    const { releaseServerFiles } = await import('@/backend/services/mcp/serverDeletion');
    await releaseServerFiles(item.payload as MCPServerConfig, item.id);
  }
  if (item.kind === 'flow') {
    const { forgetVersionsOfDeleted } = await import('@/backend/services/flow/flowVersions');
    await forgetVersionsOfDeleted(item);
  }
  const deletedAgain = await readTrashItems({ kind: item.kind, itemId: item.itemId });
  if (deletedAgain.some(({ id }) => id !== item.id)) return;
  if (isSharedItemKind(item.kind)) await forgetHistoryOf(item.kind, item.itemId);
  if (item.kind === 'automation') {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    await getSchedulerService().forgetDeleted(item.payload as PlannedExecution);
  }
  if (item.kind === 'persona') {
    const { erasePersonaFromTrash, forgetUnusedDeletedRoles } = await import('@/backend/services/enduringAgents');
    await erasePersonaFromTrash(item.payload as Persona);
    await forgetUnusedDeletedRoles();
  }
  if (item.kind === 'persona-task') {
    const { forgetDeletedTasks } = await import('@/backend/services/enduringAgents');
    await forgetDeletedTasks(item.payload as DeletedPersonaTasks);
  }
  if (item.kind === 'persona-role') {
    const { forgetDeletedRole } = await import('@/backend/services/enduringAgents');
    await forgetDeletedRole(item.itemId);
  }
  if (item.kind === 'flow') {
    const { flowService } = await import('@/backend/services/flow');
    await flowService.forgetDeleted(item.itemId);
  }
}
