'use client';

import SearchIcon from '@mui/icons-material/Search';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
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
import type { Ticket, TicketStatus } from '@/shared/types/ticket';

import { TicketCard } from './TicketCard';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useLatest } from '@/frontend/hooks/useLatest';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

const log = createLogger('frontend/components/Tickets/AllTicketsDialog');

type StatusFilter = 'all' | TicketStatus;

export interface AllTicketsDialogProps {
  open: boolean;
  /** Label filter to start with, from a `/?tickets=<label>` link. */
  initialLabel?: string;
  onClose: () => void;
  onChanged: () => void;
}

/** Full ticket list with search, status/label filters, multi-select and bulk delete. */
export function AllTicketsDialog({ open, initialLabel, onClose, onChanged }: AllTicketsDialogProps) {
  const { t } = useI18n();
  const [items, setItems] = useState<Ticket[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  // A link can open the list already filtered, also when the dialog first mounts open (Home's first load).
  const [label, setLabel] = useState(initialLabel ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);

  // Only the newest request may fill the list, and every request reads the
  // filters as they are now: fast typing starts one request per key press, an
  // older answer can arrive last, and a reload after a status change or delete
  // must not bring back an earlier search (#1554).
  const filters = useLatest({ status, search, label, t });
  const latestLoad = useRef(0);
  const load = useCallback(() => {
    const request = ++latestLoad.current;
    const query = filters.current;
    return ticketService.listTickets({
      ...(query.status === 'all' ? {} : { status: query.status }),
      ...(query.search.trim() ? { search: query.search.trim() } : {}),
      ...(query.label ? { label: query.label } : {}),
      limit: 100,
    }).then((page) => {
      if (request !== latestLoad.current) return;
      // Defensive: a degraded/stubbed API may answer without a usable `items`
      // array; the dialog must render empty rather than throw (#379).
      const next = Array.isArray(page?.items) ? page.items : [];
      setItems(next);
      // A ticket the filter now hides is no longer selected, so it is never
      // deleted unseen (#1554).
      const shown = new Set(next.map((ticket) => ticket.id));
      setSelected((current) => current.filter((id) => shown.has(id)));
      setError(null);
    }).catch((loadError) => {
      if (request !== latestLoad.current) return;
      log.warn('Failed to load tickets', loadError);
      setItems([]);
      setError(query.t('tickets.toast.loadFailed'));
    });
  }, [filters]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load, status, search, label]);

  useResetOnChange(open, (isOpen) => {
    if (isOpen) {
      if (initialLabel) setLabel(initialLabel);
      return;
    }
    setSelected([]);
    setPendingDelete(null);
  });

  const labelOptions = useMemo(
    () => Array.from(new Set(items.flatMap((ticket) => (Array.isArray(ticket?.labels) ? ticket.labels : []))))
      .sort((a, b) => a.localeCompare(b)),
    [items],
  );

  const confirmDelete = async () => {
    // A search answer may have hidden some of them since Delete was pressed.
    const shown = new Set(items.map((ticket) => ticket.id));
    const ids = (pendingDelete ?? []).filter((id) => shown.has(id));
    setPendingDelete(null);
    if (!ids.length) return;
    try {
      await ticketService.deleteTickets(ids);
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
  const allSelected = items.length > 0 && visibleSelected.length === items.length;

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
                  value={labelOptions.includes(label) ? label : ''}
                  onChange={(event) => setLabel(event.target.value)}
                  inputProps={{ 'aria-label': t('tickets.filter.label') }}
                >
                  <MenuItem value="">{t('tickets.filter.allLabels')}</MenuItem>
                  {labelOptions.map((option) => (
                    <MenuItem key={option} value={option}>{option}</MenuItem>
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
                    indeterminate={visibleSelected.length > 0 && !allSelected}
                    onChange={(event) => setSelected(event.target.checked ? items.map((ticket) => ticket.id) : [])}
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
                onClick={() => setPendingDelete(visibleSelected)}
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
                  onDelete={(id) => setPendingDelete([id])}
                />
              ))
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={pendingDelete !== null} onClose={() => setPendingDelete(null)}>
        <DialogTitle>{t('tickets.confirm.deleteTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('tickets.confirm.deleteBody', { count: pendingDelete?.length ?? 0 })}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPendingDelete(null)}>{t('common.cancel')}</Button>
          <Button color="error" autoFocus onClick={() => void confirmDelete()}>
            {t('tickets.confirm.deleteAction')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

export default AllTicketsDialog;
