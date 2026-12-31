import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '@/utils/logger';
import { StorageKey } from '@/shared/types/storage';
import type { CreateTicketInput, Ticket, TicketEvent, TicketLabelOption, TicketPage, TicketPatch, TicketQuery } from '@/shared/types/ticket';
import { normalizeTicketLabels, readTicketEvent } from '@/shared/types/ticket';
import { assertSafeCollectionId, deleteCollectionItem, listCollectionItems, loadCollectionItem, readCollectionItems, saveCollectionItem } from '@/utils/storage/backend';
import { collectionIndex } from '@/utils/storage/collectionIndex';
import { loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import {
  type PersonaRuntimeLock,
  withPersonaRuntimeLock,
} from '@/backend/services/enduringAgents/runtimeLock';
import { personOf } from '@/backend/services/accounts/person';
import { putInTrash, readTrashItems, updateTrashItem } from '@/backend/services/trash';
import {
  CreateTicketInputSchema,
  SAFE_TICKET_ID_RE,
  TicketPatchSchema,
  TicketPersonaAttributionSchema,
} from './schema';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { brokenOff, type Refusal } from '@/shared/refusal';

const log = createLogger('backend/services/ticket');
const TICKETS_COLLECTION = StorageKey.TICKETS;
const TICKET_MUTATION_LOCK_ID = 'ticket-mutations';

function withoutPersonaAttribution(ticket: Ticket): Ticket {
  const anonymized = { ...ticket };
  delete anonymized.personaId;
  delete anonymized.activityId;
  delete anonymized.behaviorRevisionId;
  return anonymized;
}

function withTicketMutationLock<T>(
  task: (lock: PersonaRuntimeLock) => Promise<T>,
): Promise<T> {
  return withPersonaRuntimeLock(TICKET_MUTATION_LOCK_ID, task);
}

async function trustedConversationAttribution(conversationId?: string) {
  if (!conversationId) return undefined;

  let state: unknown;
  try {
    state = getConversationStates().get(conversationId);
  } catch (error) {
    log.warn('Failed to inspect live conversation attribution; falling back to storage', error);
  }
  state ??= await loadConversationFileMetadata<Record<string, unknown>>(conversationId);
  if (!state || typeof state !== 'object') return undefined;

  const record = state as Record<string, unknown>;
  if (record.conversationId !== undefined && record.conversationId !== conversationId) return undefined;
  const parsed = TicketPersonaAttributionSchema.safeParse(record.personaAttribution);
  return parsed.success ? parsed.data : undefined;
}

export interface TicketServiceResponse {
  success: boolean;
  error?: string;
  ticket?: Ticket;
}

/** The texts of a ticket a search looks through. */
export type TicketSearchTexts = (ticket: Ticket) => Array<string | undefined>;

const savedTexts: TicketSearchTexts = (ticket) => [ticket.title, ticket.message, ...ticket.labels];

/** What tickets are looked for by, so only those that are wanted are opened. */
const ticketMarks = collectionIndex(TICKETS_COLLECTION, (ticket: Ticket | null) =>
  ticket && SAFE_TICKET_ID_RE.test(ticket.id) && typeof ticket.message === 'string' && Array.isArray(ticket.labels)
    ? {
        status: ticket.status,
        labels: ticket.labels,
        createdAt: ticket.createdAt,
        conversationId: ticket.conversationId,
        ...(readTicketEvent(ticket.event) ? { event: true as const } : {}),
      }
    : undefined);

async function readTickets(ids: string[]): Promise<Ticket[]> {
  const tickets: Ticket[] = [];
  for await (const { item } of readCollectionItems<Ticket>(TICKETS_COLLECTION, ids)) if (item) tickets.push(item);
  return tickets;
}

export class TicketService {
  async listTickets(query: TicketQuery = {}, searchTexts = savedTexts): Promise<TicketPage> {
    const label = query.label?.toLocaleLowerCase();
    const search = query.search?.trim().toLocaleLowerCase();
    const known = [...await ticketMarks.known()];
    const allLabels = new Map<string, boolean>();
    for (const [, mark] of known) {
      for (const own of mark.labels) {
        if (!allLabels.has(own) || mark.event) allLabels.set(own, Boolean(mark.event));
      }
    }
    const labels: TicketLabelOption[] = [...allLabels].map(([value, isEvent]) => (isEvent ? { label: value, event: true } : { label: value }));
    const ids = known
      .filter(([, mark]) => (!query.status || mark.status === query.status) && (!label || mark.labels.some((own) => own.toLocaleLowerCase() === label)))
      .sort(([, left], [, right]) => right.createdAt - left.createdAt)
      .map(([id]) => id);
    const found = search
      ? (await readTickets(ids)).filter((ticket) => searchTexts(ticket).some((text) => text?.toLocaleLowerCase().includes(search)))
      : undefined;
    const total = (found ?? ids).length;
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    return {
      items: found?.slice(offset, offset + limit) ?? await readTickets(ids.slice(offset, offset + limit)),
      total,
      hasMore: offset + limit < total,
      ...(labels.length > 0 ? { labels } : {}),
    };
  }

  async getTicket(id: string): Promise<Ticket | null> {
    try {
      assertSafeCollectionId(id);
      return await loadCollectionItem<Ticket | null>(TICKETS_COLLECTION, id, null);
    } catch {
      return null;
    }
  }

  /** `event` is FLUJO's own account of what happened; what an agent or a request sends never carries one. */
  async createTicket(input: CreateTicketInput, event?: TicketEvent): Promise<TicketServiceResponse> {
    const parsed = CreateTicketInputSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: 'Ticket message or context is invalid.' };
    try {
      return await withTicketMutationLock((lock) => this.createUnderLock(lock, parsed.data, event));
    } catch (error) {
      log.error('Failed to create ticket', error);
      return { success: false, ...brokenOff(error, 'Failed to create ticket.') };
    }
  }

  private async createUnderLock(lock: PersonaRuntimeLock, data: CreateTicketInput, event?: TicketEvent): Promise<TicketServiceResponse> {
    const now = Date.now();
    const person = data.source === 'person' ? await personOf() : undefined;
    const author = data.source === 'agent' && data.flowId
      ? await (await import('@/backend/services/flow')).flowService.getFlow(data.flowId).then(flow => flow?.name, () => undefined)
      : person?.name;
    const ticket: Ticket = {
      id: uuidv4(),
      message: data.message,
      labels: normalizeTicketLabels(data.labels),
      status: 'open',
      createdAt: now,
      updatedAt: now,
      ...(data.title ? { title: data.title } : {}),
      ...(data.conversationId ? { conversationId: data.conversationId } : {}),
      ...(data.messageId ? { messageId: data.messageId } : {}),
      ...(data.flowId ? { flowId: data.flowId } : {}),
      ...(data.nodeId ? { nodeId: data.nodeId } : {}),
      ...(data.source ? { source: data.source } : {}),
      ...(author ? { author } : {}),
      ...(person ? { authorId: person.id } : {}),
      ...(event ? { event } : {}),
    };
    await lock.assertOwned();
    await saveCollectionItem(TICKETS_COLLECTION, ticket.id, ticket);
    return { success: true, ticket };
  }

  /**
   * One ticket per conversation and label: the first call files it, later
   * calls rewrite its message and open it again. Used for the problems a run
   * nobody watched reported (#1701), so repeats never pile up tickets.
   */
  async upsertConversationTicket(
    input: CreateTicketInput & { conversationId: string; label: string },
    event: TicketEvent,
  ): Promise<TicketServiceResponse> {
    const parsed = CreateTicketInputSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: 'Ticket message or context is invalid.' };
    try {
      return await withTicketMutationLock(async (lock) => {
        const known = [...await ticketMarks.checked()].find(([, mark]) =>
          mark.conversationId === input.conversationId && mark.labels.includes(input.label));
        const existing = known && await this.getTicket(known[0]);
        if (!existing) return this.createUnderLock(lock, parsed.data, event);
        const updated: Ticket = {
          ...existing,
          message: parsed.data.message,
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          event,
          status: 'open',
          updatedAt: Date.now(),
        };
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, existing.id, updated);
        return { success: true, ticket: updated };
      });
    } catch (error) {
      log.error('Failed to file a conversation ticket', error);
      return { success: false, ...brokenOff(error, 'Failed to file the ticket.') };
    }
  }

  /**
   * Stamp Persona provenance only from execution-engine-owned conversation
   * context. This method is intentionally not exposed by the REST ticket API.
   */
  async stampPersonaAttributionFromTrustedConversation(
    ticketId: string,
    conversationId: string,
  ): Promise<boolean> {
    if (!SAFE_TICKET_ID_RE.test(ticketId) || !SAFE_TICKET_ID_RE.test(conversationId)) return false;
    return withTicketMutationLock(async (ticketLock) => {
      const personaAttribution = await trustedConversationAttribution(conversationId);
      if (!personaAttribution) return false;

      return withPersonaRuntimeLock(personaAttribution.personaId, async (personaLock) => {
        const { getPersonaDeletionTombstone } = await import('@/backend/services/enduringAgents/store');
        if (await getPersonaDeletionTombstone(personaAttribution.personaId)) return false;

        const ticket = await this.getTicket(ticketId);
        if (!ticket || ticket.conversationId !== conversationId) return false;
        const attributed: Ticket = { ...ticket, ...personaAttribution };
        await personaLock.assertOwned();
        await ticketLock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, ticketId, attributed);
        return true;
      });
    });
  }

  async updateTicket(id: string, patch: TicketPatch): Promise<TicketServiceResponse> {
    if (!SAFE_TICKET_ID_RE.test(id)) return { success: false, error: 'Ticket not found.' };
    const parsed = TicketPatchSchema.safeParse(patch);
    if (!parsed.success) return { success: false, error: 'Ticket update is invalid.' };
    try {
      return await withTicketMutationLock(async (lock) => {
        const ticket = await this.getTicket(id);
        if (!ticket) return { success: false, error: 'Ticket not found.' };
        const { labels, ...patchFields } = parsed.data;
        const updated: Ticket = {
          ...ticket, ...patchFields,
          ...(labels !== undefined ? { labels: normalizeTicketLabels(labels) } : {}),
          updatedAt: Date.now(),
        };
        if (patchFields.message !== undefined || patchFields.title !== undefined) delete updated.event;
        assertSafeCollectionId(id);
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, id, updated);
        return { success: true, ticket: updated };
      });
    } catch (error) {
      log.error('Failed to update ticket', error);
      return { success: false, ...brokenOff(error, 'Failed to update ticket.') };
    }
  }

  private async trashTicketsUnderLock(
    lock: PersonaRuntimeLock,
    ids: string[],
  ): Promise<{ deleted: number; errors: number; undoId?: string }> {
    const tickets = (await Promise.all([...new Set(ids)].map((id) => this.getTicket(id))))
      .filter((ticket): ticket is Ticket => ticket !== null);
    if (tickets.length === 0) return { deleted: 0, errors: ids.length };
    const [first] = tickets;
    await lock.assertOwned();
    const { id: undoId } = await putInTrash({
      kind: 'ticket',
      itemId: first.id,
      label: first.title ?? first.message.trim().split('\n')[0].slice(0, 200),
      ...(first.event ? { ticketEvent: first.event.kind === 'problem-report' ? { ...first.event, reports: [] } : first.event } : {}),
      counts: { more: tickets.length - 1 },
      payload: tickets,
    });
    let deleted = 0;
    for (const ticket of tickets) {
      try {
        await lock.assertOwned();
        await deleteCollectionItem(TICKETS_COLLECTION, ticket.id);
        deleted += 1;
      } catch (error) {
        log.error(`Failed to delete ticket ${ticket.id}`, error);
      }
    }
    return { deleted, errors: ids.length - deleted, undoId };
  }

  async deleteTicket(id: string): Promise<{ success: boolean; error?: string; undoId?: string }> {
    try {
      assertSafeCollectionId(id);
      return await withTicketMutationLock(async (lock) => {
        const result = await this.trashTicketsUnderLock(lock, [id]);
        return result.deleted === 1
          ? { success: true, undoId: result.undoId }
          : { success: false, error: 'Ticket not found.' };
      });
    } catch {
      return { success: false, error: 'Ticket not found.' };
    }
  }

  async deleteTickets(ids: string[]): Promise<{ deleted: number; errors: number; undoId?: string }> {
    return withTicketMutationLock((lock) => this.trashTicketsUnderLock(lock, ids));
  }

  /** Puts deleted tickets back, for the trash. */
  async restoreTickets(tickets: Ticket[]): Promise<void> {
    await withTicketMutationLock(async (lock) => {
      for (const ticket of tickets) {
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, ticket.id, ticket);
      }
    });
  }

  /**
   * Removes only Persona attribution from matching tickets. Ticket content,
   * timestamps, and every other provenance field remain byte-for-byte stable.
   */
  async clearPersonaAttributionByPersonaId(personaId: string): Promise<number> {
    if (!TicketPersonaAttributionSchema.safeParse({ personaId }).success) {
      throw new TypeError('Invalid Persona id.');
    }
    return withTicketMutationLock(async (lock) => {
      const tickets = await listCollectionItems<Ticket>(TICKETS_COLLECTION);
      let cleared = 0;
      for (const ticket of tickets) {
        if (!ticket || ticket.personaId !== personaId || !SAFE_TICKET_ID_RE.test(ticket.id)) continue;
        assertSafeCollectionId(ticket.id);
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, ticket.id, withoutPersonaAttribution(ticket));
        cleared += 1;
      }
      for (const deleted of await readTrashItems<Ticket[]>({ kind: 'ticket' })) {
        if (!deleted.payload.some((ticket) => ticket.personaId === personaId)) continue;
        await updateTrashItem({
          ...deleted,
          payload: deleted.payload.map((ticket) => ticket.personaId === personaId ? withoutPersonaAttribution(ticket) : ticket),
        });
      }
      return cleared;
    });
  }
}

export const ticketService = new TicketService();
