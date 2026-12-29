import { readTicketEvent, type CreateTicketInput, type Ticket, type TicketLabelOption, type TicketPage, type TicketPatch, type TicketQuery } from '@/shared/types/ticket';
import { answerOf } from '@/frontend/utils/request';

const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const optional = (key: string, value: unknown) => (str(value) === undefined ? {} : { [key]: value as string });

/**
 * Coerce one API entry into a renderable ticket (#379).
 *
 * The route contract is validated server-side, but the response body is still
 * untrusted at runtime: a stubbed/aborted/older backend (or a test double) can
 * hand back `undefined`, `{}` or partial records. Rendering code indexes
 * `labels` and `status` unconditionally, so normalise here — once — instead of
 * sprinkling optional chaining across every call site. Unusable records (no id)
 * are dropped rather than rendered as blank cards.
 */
export function normalizeTicket(value: unknown): Ticket | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (!str(raw.id)) return null;
  const event = readTicketEvent(raw.event);
  return {
    id: raw.id as string,
    message: typeof raw.message === 'string' ? raw.message : '',
    labels: Array.isArray(raw.labels) ? raw.labels.filter((label): label is string => typeof label === 'string') : [],
    status: raw.status === 'done' ? 'done' : 'open',
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    ...optional('title', raw.title),
    ...optional('conversationId', raw.conversationId),
    ...optional('messageId', raw.messageId),
    ...optional('flowId', raw.flowId),
    ...optional('nodeId', raw.nodeId),
    ...(raw.source === 'agent' || raw.source === 'host' || raw.source === 'person' ? { source: raw.source } : {}),
    ...optional('author', raw.author),
    ...(event ? { event } : {}),
  };
}

/** Coerce a list response into a always-iterable page; `items` defaults to `[]`. */
export function normalizeTicketPage(value: unknown): TicketPage {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<TicketPage>;
  const items = Array.isArray(raw.items)
    ? raw.items.map(normalizeTicket).filter((ticket): ticket is Ticket => ticket !== null)
    : [];
  const labels = Array.isArray(raw.labels)
    ? raw.labels.flatMap((entry): TicketLabelOption[] => {
        if (!entry || typeof entry !== 'object') return [];
        const option = entry as { label?: unknown; event?: unknown };
        if (!str(option.label)) return [];
        return [option.event === true ? { label: option.label as string, event: true } : { label: option.label as string }];
      })
    : undefined;
  return {
    items,
    total: typeof raw.total === 'number' && Number.isFinite(raw.total) ? raw.total : items.length,
    hasMore: raw.hasMore === true,
    ...(labels !== undefined ? { labels } : {}),
  };
}

class TicketService {
  async listTickets(query: TicketQuery = {}): Promise<TicketPage> { const params = new URLSearchParams(); for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value)); return normalizeTicketPage(await answerOf<unknown>(await fetch('/api/tickets?' + params.toString()))); }
  async getTicket(id: string): Promise<Ticket> { return answerOf<Ticket>(await fetch('/api/tickets/' + encodeURIComponent(id))); }
  async createTicket(input: CreateTicketInput): Promise<Ticket> { return answerOf<Ticket>(await fetch('/api/tickets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })); }
  async updateTicket(id: string, patch: TicketPatch): Promise<Ticket> { return answerOf<Ticket>(await fetch('/api/tickets/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })); }
  async deleteTicket(id: string): Promise<{ undoId?: string }> { const body = await answerOf<{ undoId?: unknown }>(await fetch('/api/tickets/' + encodeURIComponent(id), { method: 'DELETE' })); return { undoId: str(body?.undoId) }; }
  async deleteTickets(ids: string[]): Promise<{ deleted: number; errors: number; undoId?: string }> { const body = await answerOf<{ deleted?: unknown; errors?: unknown; undoId?: unknown }>(await fetch('/api/tickets', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) })); return { deleted: typeof body?.deleted === 'number' ? body.deleted : 0, errors: typeof body?.errors === 'number' ? body.errors : 0, undoId: str(body?.undoId) }; }
}

export const ticketService = new TicketService();
