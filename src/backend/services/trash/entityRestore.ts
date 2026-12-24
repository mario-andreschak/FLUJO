import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import type { DeletedModel } from '@/backend/services/model/catalogAdmission';
import { restoreInstalledPackage, type DeletedPackage } from '@/backend/services/packages/installPackage';
import { getSchedulerService } from '@/backend/services/scheduler';
import { ticketService } from '@/backend/services/ticket';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { Ticket } from '@/shared/types/ticket';
import { restoreTrashItem, type TrashEntry } from './index';

/** Brings a deleted thing back through the service that owns it. */
export function restoreDeletedEntity(id: string): Promise<TrashEntry | null> {
  return restoreTrashItem<unknown>(id, async (payload, { kind }) => {
    if (kind === 'automation') return getSchedulerService().restore(payload as PlannedExecution);
    if (kind === 'ticket') return ticketService.restoreTickets(payload as Ticket[]);
    if (kind === 'flow') return flowService.restoreFlow(payload as Flow);
    if (kind === 'mcp-server') return mcpService.restoreServerConfig(payload as MCPServerConfig);
    if (kind === 'model') return modelService.restoreModel(payload as DeletedModel);
    if (kind === 'package') return restoreInstalledPackage(payload as DeletedPackage);
    throw new Error(`FLUJO cannot restore "${kind}"`);
  });
}
