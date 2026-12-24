import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { ticketService } from '@/backend/services/ticket';
import { CreateTicketInputSchema } from '@/backend/services/ticket/schema';
import { json } from './_helpers';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { resolveLocale, translate, type SupportedLocale, type Translator } from '@/frontend/i18n';
import { ticketLabelText, ticketText } from '@/frontend/utils/ticketText';
import type { Ticket } from '@/shared/types/ticket';

/** What the ticket card shows in this language. */
const shownTexts = (locale: SupportedLocale) => (ticket: Ticket) => {
  const t: Translator = (key, values) => translate(locale, key, values);
  const { title, message } = ticketText(ticket, t);
  return [title, message, ...ticket.labels.map((label) => ticketLabelText(ticket, label, t))];
};

async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked(); if (lock) return lock;
  const { searchParams } = request.nextUrl;
  if (searchParams.get('presence') === '1') {
    const page = await ticketService.listTickets({ status: searchParams.get('status') === 'done' ? 'done' : 'open', limit: 1 });
    return json({ count: page.total });
  }
  const status = searchParams.get('status');
  const limit = Number(searchParams.get('limit') ?? 20);
  const offset = Number(searchParams.get('offset') ?? 0);
  const locale = resolveLocale(searchParams.get('locale'));
  return json(await ticketService.listTickets({
    ...(status === 'open' || status === 'done' ? { status } : {}),
    ...(searchParams.get('label') ? { label: searchParams.get('label')! } : {}),
    ...(searchParams.get('search') ? { search: searchParams.get('search')! } : {}),
    limit: Number.isFinite(limit) ? limit : 20, offset: Number.isFinite(offset) ? offset : 0,
  }, locale ? shownTexts(locale) : undefined));
}

async function POST_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked(); if (lock) return lock;
  const body = await readJsonBodyOr(request, null);
  const parsed = CreateTicketInputSchema.safeParse(body);
  if (!parsed.success) return json({ error: 'Invalid ticket input.' }, 400);
  const result = await ticketService.createTicket(parsed.data);
  return result.success ? json(result.ticket, 201) : json({ error: result.error }, 400);
}

async function DELETE_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked(); if (lock) return lock;
  const body = await readJsonBodyOr(request, null);
  if (!body || !Array.isArray(body.ids) || !body.ids.every((id: unknown) => typeof id === 'string')) {
    return json({ error: 'Expected ticket ids.' }, 400);
  }
  return json(await ticketService.deleteTickets(body.ids));
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
