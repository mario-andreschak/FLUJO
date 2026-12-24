import { getSchedulerService } from '@/backend/services/scheduler';
import { ticketService } from '@/backend/services/ticket';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { Ticket } from '@/shared/types/ticket';
import { restoreTrashItem, type TrashEntry } from './index';

/** Brings a deleted thing back through the service that owns it. */
export function restoreDeletedEntity(id: string): Promise<TrashEntry | null> {
  return restoreTrashItem<unknown>(id, async (payload, { kind }) => {
    if (kind === 'automation') return getSchedulerService().restore(payload as PlannedExecution);
    if (kind === 'ticket') return ticketService.restoreTickets(payload as Ticket[]);
    throw new Error(`FLUJO cannot restore "${kind}"`);
  });
}
