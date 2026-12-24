import type { TicketEvent } from '@/shared/types/ticket';

/** Something deleted that can still be brought back. */
export interface TrashEntry {
  id: string;
  kind: string;
  itemId: string;
  label: string;
  /** What a ticket of FLUJO's own is about, so the page names it in the reader's language instead of with `label`. Problem reports stay in the ticket itself. */
  ticketEvent?: TicketEvent;
  deletedAt: number;
  expiresAt: number;
  parentId?: string;
  /** `more`: how many others were deleted together with the one the label names. */
  counts?: Record<string, number>;
}
