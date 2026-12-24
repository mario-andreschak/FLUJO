'use client';

import { Alert, Badge, Box, Button, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { ticketService } from '@/frontend/services/ticket';
import { deletedTicketsName } from '@/frontend/utils/ticketText';
import { createLogger } from '@/utils/logger';
import type { Ticket } from '@/shared/types/ticket';

import { AllTicketsDialog } from './AllTicketsDialog';
import { TicketCard } from './TicketCard';
import { RecentlyDeletedMenu, TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { trashService } from '@/frontend/services/trash';

const log = createLogger('frontend/components/Tickets/TicketsSection');

/** How many cards the dashboard shows before the "See all" dialog takes over. */
const DASHBOARD_TICKET_LIMIT = 4;

/** Dashboard section listing the newest open agent tickets (issue #379). */
export function TicketsSection() {
  const { t } = useI18n();
  const [items, setItems] = useState<Ticket[]>([]);
  const [total, setTotal] = useState(0);
  const [allOpen, setAllOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { notices, showDeleted, hideDeleted } = useDeletedNotices();
  const [hasDeleted, setHasDeleted] = useState(false);
  // `/?tickets=<label>` opens the full list filtered to that label (#1701: links from run history).
  const [linkedLabel, setLinkedLabel] = useState<string | undefined>();
  const linkRead = useRef(false);

  const load = useCallback(() => ticketService.listTickets({ status: 'open', limit: DASHBOARD_TICKET_LIMIT })
    .then((page) => {
      // The service normalises the payload, but the dashboard must survive a
      // stubbed/degraded API too: never let `items`/`total` become undefined,
      // otherwise the whole home page crashes on `items.map` (#379).
      const list = Array.isArray(page?.items) ? page.items : [];
      setItems(list);
      setTotal(typeof page?.total === 'number' && Number.isFinite(page.total) ? page.total : list.length);
      setError(null);
      if (!linkRead.current) {
        linkRead.current = true;
        const label = new URLSearchParams(window.location.search).get('tickets')?.trim();
        if (label) {
          setLinkedLabel(label);
          setAllOpen(true);
        }
      }
    })
    .catch((loadError) => {
      log.warn('Failed to load tickets', loadError);
      setItems([]);
      setTotal(0);
      setError(t('tickets.toast.loadFailed'));
    })
    .then(() => trashService.list('ticket'))
    .then((entries) => setHasDeleted(entries.length > 0))
    .catch((trashError) => log.warn('Failed to look for deleted tickets', trashError)), [t]);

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

  const removeTicket = async (id: string) => {
    try {
      const result = await ticketService.deleteTicket(id);
      if (result.undoId) showDeleted(deletedTicketsName(items, [id], t), { trashId: result.undoId });
      await load();
    } catch (deleteError) {
      log.warn('Failed to delete ticket', deleteError);
      setError(t('tickets.toast.actionFailed'));
    }
  };

  const markDone = async (ticket: Ticket) => {
    try {
      await ticketService.updateTicket(ticket.id, { status: ticket.status === 'done' ? 'open' : 'done' });
      await load();
    } catch (updateError) {
      log.warn('Failed to update ticket', updateError);
      setError(t('tickets.toast.actionFailed'));
    }
  };

  // Keep the dashboard quiet when there is nothing to hand back to the human,
  // including while the first check runs: most people have no tickets.
  if (total === 0 && !error && !hasDeleted) return null;

  return (
    <Box component="section" sx={{ mt: 3, mb: 3 }}>
      <Stack spacing={1.5}>
        <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "center", gap: 1 }}>
          <Box>
            <Badge badgeContent={total} color="primary">
              <Typography variant="h6" sx={{ pr: 1.5 }}>{t('tickets.section.title')}</Typography>
            </Badge>
            <Typography variant="body2" color="text.secondary">{t('tickets.section.subtitle')}</Typography>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <Button onClick={() => setAllOpen(true)}>{t('tickets.section.seeAll', { count: total })}</Button>
            <RecentlyDeletedMenu kind="ticket" onRestored={load} />
          </Box>
        </Stack>

        {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
        {items.length === 0 ? (
          <Typography variant="body2" color="text.secondary">{t('tickets.section.empty')}</Typography>
        ) : (
          items.map((ticket) => (
            <TicketCard
              key={ticket.id}
              ticket={ticket}
              onDelete={(id) => void removeTicket(id)}
              onToggleStatus={(target) => void markDone(target)}
            />
          ))
        )}
      </Stack>

      <AllTicketsDialog open={allOpen} initialLabel={linkedLabel} onClose={() => setAllOpen(false)} onChanged={() => void load()} />
      <TrashUndoToast notices={notices} onClose={hideDeleted} onRestored={load} />
    </Box>
  );
}

export default TicketsSection;
