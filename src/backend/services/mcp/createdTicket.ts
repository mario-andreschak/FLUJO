import { createLogger } from '@/utils/logger';
import { BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import { McpRuntimeAuthorityRetirementError } from './connection';
import { createdTicketIdFromMcpResult } from './trustedToolContext';

const log = createLogger('backend/services/mcp/createdTicket');

/** Notes on a new ticket which agent with memory made it. The ticket exists already, so a failure here is no failure of the call. */
export async function stampCreatedTicket(result: unknown, conversationId: string): Promise<void> {
  const ticketId = createdTicketIdFromMcpResult(result);
  if (!ticketId) return;
  try {
    const { ticketService } = await import('@/backend/services/ticket');
    await ticketService.stampPersonaAttributionFromTrustedConversation(ticketId, conversationId);
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError) throw error;
    log.error(`Failed to stamp trusted ticket attribution for ${ticketId}`, error);
  }
}
