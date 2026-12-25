'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { useSearchParams } from 'next/navigation';
import { RecentlyDeletedMenu, TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { ticketService } from '@/frontend/services/ticket';
import { trashService } from '@/frontend/services/trash';
import { deletedTicketsName } from '@/frontend/utils/ticketText';
import type { Ticket } from '@/shared/types/ticket';
import { createLogger } from '@/utils/logger';
import { AllTicketsDialog } from './AllTicketsDialog';
import { TicketCard, type TicketCardProps } from './TicketCard';

const log = createLogger('frontend/components/Tickets/TicketsSection');

/** The newest open ticket of an agent, and the way to all of them. `/?tickets=<label>` opens them all with this label. */
export function TicketsSection({ onAsk }: Pick<TicketCardProps, 'onAsk'>) {
  const { t } = useI18n();
  const linked = useSearchParams().get('tickets');
  const [isAllOpen, setAllOpen] = useKeyedState(linked, linked !== null);
  const [newest, setNewest] = useState<Ticket>();
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const { notices, showDeleted, hideDeleted } = useDeletedNotices();
  const [hasDeleted, setHasDeleted] = useState(false);

  const load = useCallback(() => ticketService.listTickets({ status: 'open', limit: 1 })
    .then((page) => {
      const items = Array.isArray(page?.items) ? page.items : [];
      setNewest(items[0]);
      setTotal(Number.isFinite(page?.total) ? page.total : items.length);
      setError(null);
      return trashService.list('ticket');
    })
    .then((entries) => setHasDeleted(entries.length > 0))
    .catch((loadError) => log.warn('Failed to load tickets', loadError)), []);

  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  const change = (work: () => Promise<unknown>) => void work().then(load).catch((changeError) => {
    log.warn('Failed to change a ticket', changeError);
    setError(t('tickets.toast.actionFailed'));
  });
  const remove = (ticket: Ticket) => change(async () => {
    const { undoId } = await ticketService.deleteTicket(ticket.id);
    if (undoId) showDeleted(deletedTicketsName([ticket], [ticket.id], t), { trashId: undoId });
  });

  return (
    <>
      {(newest || error || hasDeleted) && (
        <Section
          title={t('tickets.section.title')}
          action={(
            <>
              <QuietButton onClick={() => setAllOpen(true)}>{t('tickets.section.seeAll', { count: total })}</QuietButton>
              <RecentlyDeletedMenu kind="ticket" onRestored={load} />
            </>
          )}
        >
          {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
          {newest
            ? (
              <TicketCard
                ticket={newest}
                onAsk={onAsk}
                onDelete={() => remove(newest)}
                onToggleStatus={() => change(() => ticketService.updateTicket(newest.id, { status: 'done' }))}
              />
            )
            : !error && <Typography color="textSecondary">{t('tickets.section.empty')}</Typography>}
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
        onChanged={() => void load()}
      />
      <TrashUndoToast notices={notices} onClose={hideDeleted} onRestored={load} />
    </>
  );
}
