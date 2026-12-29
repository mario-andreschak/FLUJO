'use client';

import { useState } from 'react';
import { Alert, Box } from '@mui/material';
import { useSearchParams } from 'next/navigation';
import { RecentlyDeletedMenu, TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useOnReturn } from '@/frontend/hooks/useOnReturn';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { lazyOptional } from '@/frontend/lazy';
import { ticketService } from '@/frontend/services/ticket';
import { trashService } from '@/frontend/services/trash';
import { deletedTicketsName } from '@/frontend/utils/ticketText';
import type { Ticket } from '@/shared/types/ticket';
import { createLogger } from '@/utils/logger';
import type { TicketCardProps } from './TicketCard';

const AllTicketsDialog = lazyOptional(() => import('./AllTicketsDialog').then(dialog => dialog.AllTicketsDialog), { name: 'AllTicketsDialog' });
const CreateTicketSheet = lazyOptional(() => import('./CreateTicketSheet').then(sheet => sheet.CreateTicketSheet), { name: 'CreateTicketSheet' });
const TicketCard = lazyOptional(() => import('./TicketCard').then(card => card.TicketCard), { name: 'TicketCard' });

const log = createLogger('frontend/components/Tickets/TicketsSection');

interface OpenTickets {
  newest?: Ticket;
  /** Of all tickets, also those that are done: so many are in the list that opens. */
  total: number;
  hasDeleted: boolean;
}

async function readOpenTickets(): Promise<OpenTickets> {
  const [page, all] = await Promise.all([ticketService.listTickets({ status: 'open', limit: 1 }), ticketService.listTickets({ limit: 1 })]);
  const items = Array.isArray(page?.items) ? page.items : [];
  if (items.length > 0) await TicketCard.bring();
  const deleted = await trashService.list('ticket').catch((error) => {
    log.warn('Failed to look for deleted tickets', error);
    return [];
  });
  return { newest: items[0], total: Number.isFinite(all?.total) ? all.total : items.length, hasDeleted: deleted.length > 0 };
}

const TICKET_TOPICS = ['tickets'] as const;

/** Read until there is an answer, and again whenever the person comes back to the page. */
export function useOpenTickets(): Reading<OpenTickets> {
  const reading = useReading('open tickets', readOpenTickets, TICKET_TOPICS);
  useOnReturn(reading.readAgain);
  return reading;
}

/** The newest open ticket, the way to all of them and to a new one. `/?tickets=<label>` opens them all with this label. */
export function TicketsSection({ tickets: { value, failure, readAgain }, isKnownHere, onAsk }: Pick<TicketCardProps, 'onAsk'> & {
  tickets: Reading<OpenTickets>;
  /** The person has used FLUJO before. Nobody needs a ticket on the first visit. */
  isKnownHere: boolean;
}) {
  const { t } = useI18n();
  const linked = useSearchParams().get('tickets');
  const [isAllOpen, setAllOpen] = useKeyedState(linked, linked !== null);
  const [isCreating, setCreating] = useState(false);
  const { newest, total = 0, hasDeleted } = value ?? {};
  const [isRefused, setIsRefused] = useState(false);
  const { notices, showDeleted, hideDeleted } = useDeletedNotices();

  const change = (work: () => Promise<unknown>) => {
    setIsRefused(false);
    void work().then(readAgain).catch((changeError) => {
      log.warn('Failed to change a ticket', changeError);
      setIsRefused(true);
    });
  };
  const remove = (ticket: Ticket) => change(async () => {
    const { undoId } = await ticketService.deleteTicket(ticket.id);
    if (undoId) showDeleted(deletedTicketsName([ticket], [ticket.id], t), { trashId: undoId });
  });

  const actions = (
    <>
      {value && <QuietButton changes onClick={() => setCreating(true)}>{t('tickets.action.create')}</QuietButton>}
      {total > 0 && <QuietButton onClick={() => setAllOpen(true)}>{t('tickets.section.seeAll', { count: total })}</QuietButton>}
      {hasDeleted && <RecentlyDeletedMenu kind="ticket" onRestored={readAgain} />}
    </>
  );
  const isUnread = !value && failure !== undefined;

  return (
    <>
      {newest || isUnread || isRefused ? (
        <Section title={t('tickets.section.title')} action={actions}>
          {isRefused && <Alert severity="error" onClose={() => setIsRefused(false)}>{t('tickets.toast.actionFailed')}</Alert>}
          {newest && (
            <TicketCard
              ticket={newest}
              onAsk={onAsk}
              onDelete={() => remove(newest)}
              onToggleStatus={() => change(() => ticketService.updateTicket(newest.id, { status: 'done' }))}
            />
          )}
          {isUnread && <Alert severity="error">{t('tickets.toast.loadFailed')}</Alert>}
        </Section>
      ) : value && (total > 0 || hasDeleted || isKnownHere) && <Box>{actions}</Box>}
      <AllTicketsDialog
        open={isAllOpen}
        initialLabel={linked ?? undefined}
        onAsk={(attachment, chatId) => {
          setAllOpen(false);
          onAsk(attachment, chatId);
        }}
        onClose={() => setAllOpen(false)}
        onChanged={() => void readAgain()}
      />
      <CreateTicketSheet
        open={isCreating}
        onClose={() => setCreating(false)}
        onCreated={() => void readAgain()}
      />
      <TrashUndoToast notices={notices} onClose={hideDeleted} onRestored={readAgain} />
    </>
  );
}
