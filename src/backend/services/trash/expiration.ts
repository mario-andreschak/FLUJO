import type { MCPServerConfig } from '@/shared/types/mcp';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { StoredTrashItem } from './index';

/** Removes what is kept outside the trash entry, once the entry goes for good. */
export async function discardExpiredTrashPayload(item: StoredTrashItem): Promise<void> {
  if (item.kind === 'automation') {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    await getSchedulerService().forgetDeleted(item.payload as PlannedExecution);
  }
  if (item.kind === 'flow') {
    const { flowService } = await import('@/backend/services/flow');
    await flowService.forgetDeleted(item.itemId);
  }
  if (item.kind === 'mcp-server') {
    const { mcpService } = await import('@/backend/services/mcp');
    const { forgetDeletedServer } = await import('@/backend/services/mcp/serverConfigUpdate');
    await forgetDeletedServer(mcpService, item.payload as MCPServerConfig);
  }
}
