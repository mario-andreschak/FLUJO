import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { ticketService } from '@/backend/services/ticket';
import { TicketPatchSchema } from '@/backend/services/ticket/schema';
import { forReader, json } from '../_helpers';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

type RouteContext = { params: Promise<{ id: string }> };

async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked(); if (lock) return lock;
  const ticket = await ticketService.getTicket((await params).id);
  return ticket ? json(forReader(ticket)) : json({ error: 'Ticket not found.' }, 404);
}
async function PATCH_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked(); if (lock) return lock;
  const body = await readJsonBodyOr(request, null);
  const parsed = TicketPatchSchema.safeParse(body);
  if (!parsed.success) return json({ error: 'Invalid ticket update.' }, 400);
  const result = await ticketService.updateTicket((await params).id, parsed.data);
  return result.ticket ? json(forReader(result.ticket)) : json(refusalOf(result), result.error === 'Ticket not found.' ? 404 : 400);
}
async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked(); if (lock) return lock;
  const result = await ticketService.deleteTicket((await params).id);
  return result.success ? json({ undoId: result.undoId }) : json(refusalOf(result), 404);
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
