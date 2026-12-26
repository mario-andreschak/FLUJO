'use client';

import SearchIcon from '@mui/icons-material/Search';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputAdornment,
  MenuItem,
  Select,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { ticketService } from '@/frontend/services/ticket';
import { createLogger } from '@/utils/logger';
import { deletedTicketsName, ticketLabelText } from '@/frontend/utils/ticketText';
import type { Ticket, TicketQuery, TicketStatus } from '@/shared/types/ticket';

import { TicketCard, type TicketCardProps } from './TicketCard';
import { TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import { QuietButton } from '@/frontend/components/ui';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

const log = createLogger('frontend/components/Tickets/AllTicketsDialog');

/** As many as the server gives at once. */
const PART = 100;

type StatusFilter = 'all' | TicketStatus;

interface ShownTickets {
  items: Ticket[];
  total: number;
}

/** Reads on after `known` until there are `upTo` tickets or no more. When others came or went meanwhile, all are read again. */
async function readOnAfter(known: ShownTickets, upTo: number, query: TicketQuery): Promise<ShownTickets> {
  const found = new Map(known.items.map((ticket) => [ticket.id, ticket]));
  for (let offset = known.items.length; ; offset += PART) {
    const page = await ticketService.listTickets({ ...query, limit: PART, offset });
    if (known.items.length && page && page.total !== known.total) return readOnAfter(none, upTo, query);
    // Defensive: a degraded/stubbed API may answer without a usable `items`
    // array; the dialog must render empty rather than throw (#379).
    for (const ticket of Array.isArray(page?.items) ? page.items : []) found.set(ticket.id, ticket);
    if (!page?.hasMore) return { items: [...found.values()], total: found.size };
    if (offset + PART >= upTo) return { items: [...found.values()], total: page.total };
  }
}

const none: ShownTickets = { items: [], total: 0 };

export interface AllTicketsDialogProps extends Pick<TicketCardProps, 'onAsk'> {
  open: boolean;
  /** Label filter to start with, from a `/?tickets=<label>` link. */
  initialLabel?: string;
  onClose: () => void;
  onChanged: () => void;
}

/** Full ticket list with search, status/label filters, multi-select and bulk delete. */
export function AllTicketsDialog({ open, initialLabel, onAsk, onClose, onChanged }: AllTicketsDialogProps) {
  const { t, locale } = useI18n();
  const [page, setPage] = useState(none);
  const { items, total } = page;
  const [isReading, setReading] = useState(false);
  const [isSelectingAll, setSelectingAll] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  // A link can open the list already filtered, also when the dialog first mounts open (Home's first load).
  const [label, setLabel] = useState(initialLabel ?? '');
  const [error, setError] = useState<string | null>(null);
  const { notices, showDeleted, hideDeleted, clearDeleted } = useDeletedNotices();

  // Only the newest request may fill the list, and every request reads the
  // filters as they are now: fast typing starts one request per key press, an
  // older answer can arrive last, and a reload after a status change or delete
  // must not bring back an earlier search (#1554).
  const filters = useLatest({ status, search, label, locale, t });
  const latestLoad = useRef(0);
  const shown = useLatest(items);
  const read = useCallback((known: ShownTickets, upTo: number): Promise<Ticket[] | undefined> => {
    const request = ++latestLoad.current;
    const query = filters.current;
    return readOnAfter(known, upTo, {
      ...(query.status === 'all' ? {} : { status: query.status }),
      ...(query.search.trim() ? { search: query.search.trim(), locale: query.locale } : {}),
      ...(query.label ? { label: query.label } : {}),
    }).then((found) => {
      if (request !== latestLoad.current) return undefined;
      setPage(found);
      // A ticket the filter now hides is no longer selected, so it is never
      // deleted unseen (#1554).
      const ids = new Set(found.items.map((ticket) => ticket.id));
      setSelected((current) => current.filter((id) => ids.has(id)));
      setError(null);
      setReading(false);
      return found.items;
    }).catch((loadError) => {
      if (request !== latestLoad.current) return undefined;
      log.warn('Failed to load tickets', loadError);
      if (!known.items.length) setPage(none);
      setError(query.t('tickets.toast.loadFailed'));
      setReading(false);
      return undefined;
    });
  }, [filters]);
  const load = useCallback(() => read(none, Math.max(PART, shown.current.length)), [read, shown]);
  const rest = total - items.length;
  const readOn = (upTo: number) => {
    setReading(true);
    return read(page, upTo);
  };
  const more = () => void readOn(items.length + 1);
  const moreRef = useMoreOnScroll(rest > 0 && !isReading && !error ? more : null);
  const selectAll = async () => {
    setSelectingAll(true);
    const all = rest > 0 ? await readOn(Infinity) : items;
    setSelectingAll(false);
    if (all) setSelected(all.map((ticket) => ticket.id));
  };

  useEffect(() => {
    if (!open) return;
    void read(none, PART);
  }, [open, read, status, search, label, locale]);

  useResetOnChange(open, (isOpen) => {
    if (isOpen) {
      if (initialLabel) setLabel(initialLabel);
      return;
    }
    setSelected([]);
    clearDeleted();
  });

  const labelOptions = useMemo(() => {
    const shownText = new Map<string, string>();
    for (const ticket of items) {
      for (const option of Array.isArray(ticket?.labels) ? ticket.labels : []) {
        if (!shownText.has(option) || ticket.event) shownText.set(option, ticketLabelText(ticket, option, t));
      }
    }
    return [...shownText].sort(([, a], [, b]) => a.localeCompare(b, locale));
  }, [items, locale, t]);

  const removeTickets = async (requested: string[]) => {
    const shown = new Set(items.map((ticket) => ticket.id));
    const ids = requested.filter((id) => shown.has(id));
    if (!ids.length) return;
    try {
      const result = await ticketService.deleteTickets(ids);
      if (result.undoId) showDeleted(deletedTicketsName(items, ids, t), { trashId: result.undoId });
      if (result.errors > 0) setError(t('tickets.toast.actionFailed'));
      setSelected((current) => current.filter((id) => !ids.includes(id)));
      await load();
      onChanged();
    } catch (deleteError) {
      log.warn('Failed to delete tickets', deleteError);
      setError(t('tickets.toast.actionFailed'));
    }
  };

  const toggleStatus = async (ticket: Ticket) => {
    try {
      await ticketService.updateTicket(ticket.id, { status: ticket.status === 'done' ? 'open' : 'done' });
      await load();
      onChanged();
    } catch (updateError) {
      log.warn('Failed to update ticket', updateError);
      setError(t('tickets.toast.actionFailed'));
    }
  };

  const visibleSelected = useMemo(() => {
    const shown = new Set(items.map((ticket) => ticket.id));
    return selected.filter((id) => shown.has(id));
  }, [items, selected]);
  const allSelected = items.length > 0 && visibleSelected.length === total;

  return (
    <>
      <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
        <DialogTitle>{t('tickets.dialog.title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} sx={{ pt: 1 }}>
            {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
            <Typography variant="caption" color="text.secondary">
              {t('tickets.untrustedHint')}
            </Typography>

            <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1 }}>
              <TextField
                size="small"
                sx={{ flex: 1 }}
                placeholder={t('tickets.search.placeholder')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                slotProps={{ htmlInput: { 'aria-label': t('tickets.search.placeholder') }, input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                } }}
              />
              <ToggleButtonGroup
                size="small"
                exclusive
                value={status}
                aria-label={t('tickets.filter.status')}
                onChange={(_event, value) => value && setStatus(value as StatusFilter)}
              >
                <ToggleButton value="all">{t('tickets.filter.all')}</ToggleButton>
                <ToggleButton value="open">{t('tickets.filter.open')}</ToggleButton>
                <ToggleButton value="done">{t('tickets.filter.done')}</ToggleButton>
              </ToggleButtonGroup>
              <FormControl size="small" sx={{ minWidth: 150 }}>
                <Select
                  displayEmpty
                  value={labelOptions.some(([option]) => option === label) ? label : ''}
                  onChange={(event) => setLabel(event.target.value)}
                  inputProps={{ 'aria-label': t('tickets.filter.label') }}
                >
                  <MenuItem value="">{t('tickets.filter.allLabels')}</MenuItem>
                  {labelOptions.map(([option, text]) => (
                    <MenuItem key={option} value={option}>{text}</MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Stack>

            <Stack direction="row" sx={{ gap: 1, alignItems: "center", flexWrap: "wrap" }}>
              <FormControlLabel
                control={
                  <Checkbox
                    size="small"
                    checked={allSelected}
                    indeterminate={isSelectingAll || (visibleSelected.length > 0 && !allSelected)}
                    onChange={(event) => { if (event.target.checked) void selectAll(); else setSelected([]); }}
                  />
                }
                label={t('tickets.bulk.selectAll')}
              />
              {visibleSelected.length > 0 && (
                <>
                  <Typography variant="body2" color="text.secondary">
                    {t('tickets.bulk.selected', { count: visibleSelected.length })}
                  </Typography>
                  <Button size="small" onClick={() => setSelected([])}>{t('tickets.bulk.clear')}</Button>
                </>
              )}
              <Button
                color="error"
                size="small"
                startIcon={<ActionIcon.Delete />}
                disabled={!visibleSelected.length}
                onClick={() => void removeTickets(visibleSelected)}
              >
                {t('tickets.bulk.deleteSelected')}
              </Button>
            </Stack>

            {items.length === 0 ? (
              <Typography variant="body2" color="text.secondary">{t('tickets.dialog.empty')}</Typography>
            ) : (
              items.map((ticket) => (
                <TicketCard
                  key={ticket.id}
                  ticket={ticket}
                  selectable
                  selected={selected.includes(ticket.id)}
                  onToggleSelect={(id) =>
                    setSelected((ids) => (ids.includes(id) ? ids.filter((current) => current !== id) : [...ids, id]))
                  }
                  onToggleStatus={(target) => void toggleStatus(target)}
                  onDelete={(id) => void removeTickets([id])}
                  onAsk={onAsk}
                />
              ))
            )}
            {rest > 0 && (
              <QuietButton ref={moreRef} disabled={isReading} onClick={more}>{t('ui.showMore', { count: rest })}</QuietButton>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </DialogActions>
        <TrashUndoToast
          notices={notices}
          onClose={hideDeleted}
          onRestored={async () => { await load(); onChanged(); }}
        />
      </Dialog>
    </>
  );
}
