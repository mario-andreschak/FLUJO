import type { TicketEvent } from './event';

export type TicketStatus = 'open' | 'done';

export interface Ticket {
  id: string;
  message: string;
  labels: string[];
  status: TicketStatus;
  createdAt: number;
  updatedAt: number;
  conversationId?: string;
  messageId?: string;
  flowId?: string;
  nodeId?: string;
  title?: string;
  /** Set only on tickets FLUJO files itself. */
  event?: TicketEvent;
  source?: 'agent' | 'host' | 'person';
  /** The name at the time the ticket was written, so it survives later changes. */
  author?: string;
  /** The account of the person who wrote it, where several people use FLUJO. */
  authorId?: string;
  personaId?: string;
  activityId?: string;
  behaviorRevisionId?: string;
}

export interface CreateTicketInput {
  message: string;
  labels?: string | string[];
  title?: string;
  conversationId?: string;
  messageId?: string;
  flowId?: string;
  nodeId?: string;
  source?: 'agent' | 'host' | 'person';
}

export interface TicketQuery {
  status?: TicketStatus;
  limit?: number;
  offset?: number;
  search?: string;
  /** The language FLUJO's own tickets are read in, so a search finds the words the reader sees. */
  locale?: string;
  label?: string;
}

export interface TicketLabelOption {
  label: string;
  event?: true;
}

export interface TicketPage {
  items: Ticket[];
  total: number;
  hasMore: boolean;
  labels?: TicketLabelOption[];
}

export type TicketPatch = Omit<Partial<Pick<Ticket, 'status' | 'labels' | 'message' | 'title'>>, 'labels'> & { labels?: string | string[] };

const LABEL_ALLOWED = /[^\p{L}\p{N} _\-\.\/:+#]/gu;

/** Normalise agent-provided labels into safe, displayable pills. */
export function normalizeTicketLabels(input: unknown): string[] {
  const entries = typeof input === 'string'
    ? input.split(',')
    : Array.isArray(input) ? input.flatMap((value) => typeof value === 'string' ? value.split(',') : []) : [];
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const entry of entries) {
    const label = entry.replace(LABEL_ALLOWED, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!label || seen.has(label.toLocaleLowerCase())) continue;
    seen.add(label.toLocaleLowerCase());
    labels.push(label);
    if (labels.length === 12) break;
  }
  return labels;
}
