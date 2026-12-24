import type { Persona } from '@/shared/types/enduringAgent';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { StoredTrashItem } from './index';

/** Removes what is kept outside the trash entry, once the entry goes for good. */
export async function discardExpiredTrashPayload(item: StoredTrashItem): Promise<void> {
  if (item.kind === 'automation') {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    await getSchedulerService().forgetDeleted(item.payload as PlannedExecution);
  }
  if (item.kind === 'persona') {
    const { erasePersonaFromTrash } = await import('@/backend/services/enduringAgents');
    await erasePersonaFromTrash(item.payload as Persona);
  }
}
