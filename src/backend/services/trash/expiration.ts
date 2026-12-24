import type { Persona } from '@/shared/types/enduringAgent';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { readTrashItems, type StoredTrashItem } from './index';

/** Removes what is kept outside the trash entry, once the entry goes for good and no other deleted thing needs it. */
export async function discardExpiredTrashPayload(item: StoredTrashItem): Promise<void> {
  if (item.kind === 'mcp-server') {
    const { releaseServerFiles } = await import('@/backend/services/mcp/serverDeletion');
    return releaseServerFiles(item.payload as MCPServerConfig, item.id);
  }
  const deletedAgain = await readTrashItems({ kind: item.kind, itemId: item.itemId });
  if (deletedAgain.some(({ id }) => id !== item.id)) return;
  if (item.kind === 'automation') {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    await getSchedulerService().forgetDeleted(item.payload as PlannedExecution);
  }
  if (item.kind === 'flow') {
    const { flowService } = await import('@/backend/services/flow');
    await flowService.forgetDeleted(item.itemId);
  }
  if (item.kind === 'persona') {
    const { erasePersonaFromTrash } = await import('@/backend/services/enduringAgents');
    await erasePersonaFromTrash(item.payload as Persona);
  }
}
