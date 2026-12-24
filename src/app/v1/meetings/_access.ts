import { NextResponse } from 'next/server';
import { fleetWriteDenied } from '@/app/api/fleet/_access';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { MeetingActionError } from '@/backend/execution/meeting/meetingAccess';
import { assertLocalRequest } from '@/utils/http/localRequest';

/**
 * Seats only the person at this machine may choose: a Persona or an outside A2A agent, and a machine's model or agent
 * by the same rule as "Use here" on the Fleet page, because choosing it adds it to the model list.
 * A seat that starts from a chat repeats what is in it, so the caller must be allowed to read that chat.
 */
export async function participantsDenied(request: Request, participants: unknown): Promise<Response | null> {
  const seats = (Array.isArray(participants) ? participants : [participants])
    .filter((seat): seat is object => seat !== null && typeof seat === 'object');
  if (seats.some((seat) => 'fleet' in seat)) {
    const denied = await fleetWriteDenied(request);
    if (denied) return denied;
  }
  if (seats.some((seat) => 'personaId' in seat || 'a2a' in seat)) {
    const notLocal = assertLocalRequest(request, { strictLoopback: true });
    if (notLocal) return notLocal;
  }
  for (const seat of seats) {
    if (!('conversationId' in seat) || typeof seat.conversationId !== 'string') continue;
    const chat = await loadConversationStateReadOnly(seat.conversationId, undefined, { throwOnReadError: true });
    const notLocal = chat && assertLocalRequest(request, { strictLoopback: isPersonaOwnedConversationState(chat) });
    if (notLocal) return notLocal;
  }
  return null;
}

/** The answer for a meeting action that was refused with a reason the caller can act on, else null. */
export function refusedMeetingAction(error: unknown): NextResponse | null {
  return error instanceof MeetingActionError ? NextResponse.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status }) : null;
}
