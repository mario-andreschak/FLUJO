import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { ticketService } from '@/backend/services/ticket';
import { json } from '../_helpers';
import { readJsonBodyOr } from '@/utils/http/jsonBody';

async function POST_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const lock = await assertUnlocked();
  if (lock) return lock;
  const body = await readJsonBodyOr(request, null);
  if (!body || typeof body.undoId !== 'string') {
    return json({ error: 'Expected an Undo id.' }, 400);
  }
  return json(await ticketService.restoreTickets(body.undoId));
}

export const POST = withWorkspaceRoute(POST_handler);
