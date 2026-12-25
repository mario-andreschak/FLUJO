'use client';

import { useEffect, useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { useSearchParams } from 'next/navigation';
import { RecentlyDeletedMenu, TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { lazyOptional } from '@/frontend/lazy';
import { ticketService } from '@/frontend/services/ticket';
import { trashService } from '@/frontend/services/trash';
import { deletedTicketsName } from '@/frontend/utils/ticketText';
import type { Ticket } from '@/shared/types/ticket';
import { createLogger } from '@/utils/logger';
import { TicketCard, type TicketCardProps } from './TicketCard';

const AllTicketsDialog = lazyOptional(() => import('./AllTicketsDialog').then(dialog => dialog.AllTicketsDialog), { name: 'AllTicketsDialog' });

const log = createLogger('frontend/components/Tickets/TicketsSection');

interface OpenTickets {
  newest?: Ticket;
  total: number;
  hasDeleted: boolean;
}

async function readOpenTickets(): Promise<OpenTickets> {
  const page = await ticketService.listTickets({ status: 'open', limit: 1 });
  const items = Array.isArray(page?.items) ? page.items : [];
  const deleted = await trashService.list('ticket').catch((error) => {
    log.warn('Failed to look for deleted tickets', error);
    return [];
  });
  return { newest: items[0], total: Number.isFinite(page?.total) ? page.total : items.length, hasDeleted: deleted.length > 0 };
}

/** Read until there is an answer, and again whenever the person comes back to the page. */
export function useOpenTickets(): Reading<OpenTickets> {
  const reading = useReading('open tickets', readOpenTickets);
  const { readAgain } = reading;
  useEffect(() => {
    const refresh = () => void readAgain();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [readAgain]);
  return reading;
}

/** The newest open ticket of an agent, and the way to all of them. `/?tickets=<label>` opens them all with this label. */
export function TicketsSection({ tickets: { value, failure, readAgain }, onAsk }: Pick<TicketCardProps, 'onAsk'> & {
  tickets: Reading<OpenTickets>;
}) {
  const { t } = useI18n();
  const linked = useSearchParams().get('tickets');
  const [isAllOpen, setAllOpen] = useKeyedState(linked, linked !== null);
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

  return (
    <>
      {(newest || failure !== undefined || isRefused || hasDeleted) && (
        <Section
          title={t('tickets.section.title')}
          action={(
            <>
              <QuietButton onClick={() => setAllOpen(true)}>{t('tickets.section.seeAll', { count: total })}</QuietButton>
              <RecentlyDeletedMenu kind="ticket" onRestored={readAgain} />
            </>
          )}
        >
          {isRefused && <Alert severity="error" onClose={() => setIsRefused(false)}>{t('tickets.toast.actionFailed')}</Alert>}
          {newest
            ? (
              <TicketCard
                ticket={newest}
                onAsk={onAsk}
                onDelete={() => remove(newest)}
                onToggleStatus={() => change(() => ticketService.updateTicket(newest.id, { status: 'done' }))}
              />
            )
            : <Typography color="textSecondary">{t(value ? 'tickets.section.empty' : 'tickets.toast.loadFailed')}</Typography>}
        </Section>
      )}
      <AllTicketsDialog
        open={isAllOpen}
        initialLabel={linked ?? undefined}
        onAsk={(words, chatId) => {
          setAllOpen(false);
          onAsk(words, chatId);
        }}
        onClose={() => setAllOpen(false)}
        onChanged={() => void readAgain()}
      />
      <TrashUndoToast notices={notices} onClose={hideDeleted} onRestored={readAgain} />
    </>
  );
}
