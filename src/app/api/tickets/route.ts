import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { ticketService } from '@/backend/services/ticket';
import { CreateTicketInputSchema } from '@/backend/services/ticket/schema';
import { forReader, json } from './_helpers';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import type { Translator } from '@/frontend/i18n';
import { resolveLocale, type SupportedLocale } from '@/frontend/i18n/locales';
import { ticketLabelText, ticketText } from '@/frontend/utils/ticketText';
import type { Ticket } from '@/shared/types/ticket';
import { refusalOf } from '@/shared/refusal';

/** What the ticket card shows in this language. */
async function shownTexts(locale: SupportedLocale) {
  const { translate } = await import('@/frontend/i18n/messages');
  const t: Translator = (key, values) => translate(locale, key, values);
  return (ticket: Ticket) => {
    const { title, message } = ticketText(ticket, t);
    return [title, message, ...ticket.labels.map((label) => ticketLabelText(ticket, label, t))];
  };
}

async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked({ toRead: true }); if (lock) return lock;
  const { searchParams } = request.nextUrl;
  if (searchParams.get('presence') === '1') {
    const page = await ticketService.listTickets({ status: searchParams.get('status') === 'done' ? 'done' : 'open', limit: 1 });
    return json({ count: page.total });
  }
  const status = searchParams.get('status');
  const limit = Number(searchParams.get('limit') ?? 20);
  const offset = Number(searchParams.get('offset') ?? 0);
  const search = searchParams.get('search');
  const locale = resolveLocale(searchParams.get('locale'));
  const page = await ticketService.listTickets({
    ...(status === 'open' || status === 'done' ? { status } : {}),
    ...(searchParams.get('label') ? { label: searchParams.get('label')! } : {}),
    ...(search ? { search } : {}),
    limit: Number.isFinite(limit) ? limit : 20, offset: Number.isFinite(offset) ? offset : 0,
  }, search && locale ? await shownTexts(locale) : undefined);
  return json({ ...page, items: page.items.map(forReader) });
}

async function POST_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const lock = await assertUnlocked(); if (lock) return lock;
  const body = await readJsonBodyOr(request, null);
  const parsed = CreateTicketInputSchema.safeParse(body);
  if (!parsed.success) return json({ error: 'Invalid ticket input.' }, 400);
  const result = await ticketService.createTicket(parsed.data);
  return result.ticket ? json(forReader(result.ticket), 201) : json(refusalOf(result), 400);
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
