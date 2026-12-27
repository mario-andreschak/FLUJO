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
  /** What it belonged to and is listed under, like the agent whose task this was. */
  ownerId?: string;
  /** `more`: how many others were deleted together with the one the label names. `automations`: how many rest until it is back. `starts`: how many starts of it were cleared. `stoppedChats`: in how many chats its work ended. */
  counts?: Record<string, number>;
}

/** What deleting something did, for the sentence beside "Undo". */
export interface DeletedSummary {
  trashId: string;
  /** Chats at work that finish with the copy they started with. */
  runningChats: number;
  /** Chats in which its work ended. What stood there stays. */
  stoppedChats?: number;
  /** How many places need another agent or app before they work again. */
  needsReplacement: number;
  /** The names of the first few of them. */
  needsReplacementNames: string[];
  /** Agents that go on without it. The first few by name. */
  goOnWithout?: { names: string[]; more: number };
  /** Automations that rest until it is back. */
  restingAutomations?: number;
  /** The AI that answers instead of the deleted one from now on, in this many agents and in these automations. */
  standIn?: { name: string; agents: number; automations: { names: string[]; more: number } };
  /** Only this many waiting starts of it were cleared; it is still there itself. */
  waitingStarts?: number;
}

/** What the server knows about it. Only the id is always there. */
export type DeletedAnswer = Pick<DeletedSummary, 'trashId'> & Partial<DeletedSummary>;

/** Carries the summary on routes whose answer to a delete has no body. */
export const DELETED_HEADER = 'X-FLUJO-Deleted';

export const deletedHeaders = (summary: DeletedSummary): Record<string, string> => ({
  [DELETED_HEADER]: encodeURIComponent(JSON.stringify(summary)),
});

export function readDeletedHeader(headers: Headers): DeletedSummary | undefined {
  const value = headers.get(DELETED_HEADER);
  return value ? JSON.parse(decodeURIComponent(value)) as DeletedSummary : undefined;
}
