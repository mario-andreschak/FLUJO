import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '@/utils/logger';
import { StorageKey } from '@/shared/types/storage';
import type { CreateTicketInput, Ticket, TicketPage, TicketPatch, TicketQuery } from '@/shared/types/ticket';
import { normalizeTicketLabels } from '@/shared/types/ticket';
import { assertSafeCollectionId, deleteCollectionItem, listCollectionItems, loadCollectionItem, loadItem, saveCollectionItem, saveItem } from '@/utils/storage/backend';
import {
  type PersonaRuntimeLock,
  withPersonaRuntimeLock,
} from '@/backend/services/enduringAgents/runtimeLock';
import {
  CreateTicketInputSchema,
  SAFE_TICKET_ID_RE,
  TicketPatchSchema,
  TicketPersonaAttributionSchema,
} from './schema';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';

const log = createLogger('backend/services/ticket');
const TICKETS_COLLECTION = StorageKey.TICKETS;
const CONVERSATIONS_COLLECTION = 'conversations';
const TICKET_TRASH_KEY = 'ticket-trash' as StorageKey;
const TICKET_MUTATION_LOCK_ID = 'ticket-mutations';

interface TicketTrashFile {
  version: 1;
  operations: Array<{
    id: string;
    deletedAt: number;
    tickets: Ticket[];
  }>;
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
  state ??= await loadCollectionItem<unknown>(CONVERSATIONS_COLLECTION, conversationId, null);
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

export class TicketService {
  async listTickets(query: TicketQuery = {}): Promise<TicketPage> {
    const items = (await listCollectionItems<Ticket>(TICKETS_COLLECTION))
      .filter((ticket) => ticket && SAFE_TICKET_ID_RE.test(ticket.id) && typeof ticket.message === 'string')
      .filter((ticket) => !query.status || ticket.status === query.status)
      .filter((ticket) => !query.label || ticket.labels.some((label) => label.toLocaleLowerCase() === query.label!.toLocaleLowerCase()))
      .filter((ticket) => {
        if (!query.search?.trim()) return true;
        const search = query.search.trim().toLocaleLowerCase();
        return [ticket.title, ticket.message, ...ticket.labels].some((value) => value?.toLocaleLowerCase().includes(search));
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    return { items: items.slice(offset, offset + limit), total: items.length, hasMore: offset + limit < items.length };
  }

  async getTicket(id: string): Promise<Ticket | null> {
    try {
      assertSafeCollectionId(id);
      return await loadCollectionItem<Ticket | null>(TICKETS_COLLECTION, id, null);
    } catch {
      return null;
    }
  }

  async createTicket(input: CreateTicketInput): Promise<TicketServiceResponse> {
    const parsed = CreateTicketInputSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: 'Ticket message or context is invalid.' };
    try {
      return await withTicketMutationLock((lock) => this.createUnderLock(lock, parsed.data));
    } catch (error) {
      log.error('Failed to create ticket', error);
      return { success: false, error: 'Failed to create ticket.' };
    }
  }

  private async createUnderLock(lock: PersonaRuntimeLock, data: CreateTicketInput & { labels?: string | string[] }): Promise<TicketServiceResponse> {
    const now = Date.now();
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
  async upsertConversationTicket(input: CreateTicketInput & { conversationId: string; label: string }): Promise<TicketServiceResponse> {
    const parsed = CreateTicketInputSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: 'Ticket message or context is invalid.' };
    try {
      return await withTicketMutationLock(async (lock) => {
        const existing = (await listCollectionItems<Ticket>(TICKETS_COLLECTION)).find((ticket) => ticket
          && SAFE_TICKET_ID_RE.test(ticket.id)
          && ticket.conversationId === input.conversationId
          && Array.isArray(ticket.labels) && ticket.labels.includes(input.label));
        if (!existing) return this.createUnderLock(lock, parsed.data);
        const updated: Ticket = {
          ...existing,
          message: parsed.data.message,
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          status: 'open',
          updatedAt: Date.now(),
        };
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, existing.id, updated);
        return { success: true, ticket: updated };
      });
    } catch (error) {
      log.error('Failed to file a conversation ticket', error);
      return { success: false, error: 'Failed to file the ticket.' };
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
        assertSafeCollectionId(id);
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, id, updated);
        return { success: true, ticket: updated };
      });
    } catch (error) {
      log.error('Failed to update ticket', error);
      return { success: false, error: 'Failed to update ticket.' };
    }
  }

  private async loadTrash(): Promise<TicketTrashFile> {
    const file = await loadItem<TicketTrashFile>(TICKET_TRASH_KEY, { version: 1, operations: [] });
    return {
      version: 1,
      operations: Array.isArray(file.operations) ? file.operations : [],
    };
  }

  private async trashTicketsUnderLock(
    lock: PersonaRuntimeLock,
    ids: string[],
  ): Promise<{ deleted: number; errors: number; undoId?: string }> {
    const tickets: Ticket[] = [];
    let errors = 0;
    for (const id of ids) {
      const ticket = SAFE_TICKET_ID_RE.test(id) ? await this.getTicket(id) : null;
      if (!ticket) {
        errors += 1;
      } else {
        tickets.push(ticket);
      }
    }
    if (tickets.length === 0) return { deleted: 0, errors };
    const undoId = uuidv4();
    const trash = await this.loadTrash();
    trash.operations.push({ id: undoId, deletedAt: Date.now(), tickets });
    await lock.assertOwned();
    await saveItem(TICKET_TRASH_KEY, trash);
    for (const ticket of tickets) {
      await lock.assertOwned();
      await deleteCollectionItem(TICKETS_COLLECTION, ticket.id);
    }
    return { deleted: tickets.length, errors, undoId };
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

  async restoreTickets(undoId: string): Promise<{ restored: number }> {
    if (!SAFE_TICKET_ID_RE.test(undoId)) return { restored: 0 };
    return withTicketMutationLock(async (lock) => {
      const trash = await this.loadTrash();
      const operation = trash.operations.find((candidate) => candidate.id === undoId);
      if (!operation) return { restored: 0 };
      for (const ticket of operation.tickets) {
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, ticket.id, ticket);
      }
      await lock.assertOwned();
      await saveItem(TICKET_TRASH_KEY, {
        ...trash,
        operations: trash.operations.filter((candidate) => candidate.id !== undoId),
      });
      return { restored: operation.tickets.length };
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
        const anonymized = { ...ticket };
        delete anonymized.personaId;
        delete anonymized.activityId;
        delete anonymized.behaviorRevisionId;
        assertSafeCollectionId(ticket.id);
        await lock.assertOwned();
        await saveCollectionItem(TICKETS_COLLECTION, ticket.id, anonymized);
        cleared += 1;
      }
      return cleared;
    });
  }
}

export const ticketService = new TicketService();
