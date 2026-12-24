'use client';

import { useEffect, useId, useRef, useState } from 'react';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Menu,
  MenuItem,
  Snackbar,
  Stack,
  Typography,
} from '@mui/material';
import UndoToast from '@/frontend/components/ui/UndoToast';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { trashService } from '@/frontend/services/trash';
import { ticketEventText } from '@/frontend/utils/ticketText';
import { readTicketEvent } from '@/shared/types/ticket';
import type { TrashEntry } from '@/shared/types/trash';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/trash/TrashActions');

export interface DeletedNotice {
  trashId: string;
  name: string;
  message: string;
}

/** What stands beside "Undo". */
export function DeletedMessage({ name, message }: Pick<DeletedNotice, 'name' | 'message'>) {
  return (
    <>
      <Typography sx={{ fontWeight: 'fontWeightMedium' }}>{name}</Typography>
      <Typography>{message}</Typography>
    </>
  );
}

/** Says what was deleted and offers Undo for each. Render it all the time, also with nothing to say. */
export function TrashUndoToast({
  notices,
  onClose,
  onRestored,
}: {
  notices: readonly DeletedNotice[];
  onClose: (trashId: string) => void;
  onRestored: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const restoring = useRef(new Set<string>());
  const [error, setError] = useState(false);

  const undo = async (trashId: string) => {
    if (restoring.current.has(trashId)) return;
    restoring.current.add(trashId);
    setError(false);
    try {
      await trashService.restore(trashId);
      onClose(trashId);
      await onRestored();
    } catch (cause) {
      log.warn('Failed to restore', cause);
      setError(true);
    } finally {
      restoring.current.delete(trashId);
    }
  };

  return (
    <>
      <UndoToast
        items={notices.map(({ trashId, name, message }) => ({
          id: trashId,
          message: <DeletedMessage name={name} message={message} />,
          onUndo: (id) => void undo(id),
        }))}
        onDismiss={onClose}
      />
      <Snackbar
        open={error}
        autoHideDuration={6000}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        onClose={() => setError(false)}
      >
        <Alert severity="error" onClose={() => setError(false)}>{t('trash.restoreFailed')}</Alert>
      </Snackbar>
    </>
  );
}

/** What was deleted of one kind of thing, or of several that stand in one list: bring it back, or delete it for good. */
export function RecentlyDeletedDialog({ kind, ownerId, open, onClose, onRestored }: {
  kind: string | readonly string[];
  /** Only what belonged to this one thing, like the tasks of one agent. */
  ownerId?: string;
  open: boolean;
  onClose: () => void;
  onRestored: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t('trash.recentlyDeleted')}</DialogTitle>
      <DialogContent><DeletedItems kinds={[kind].flat().join()} ownerId={ownerId} onRestored={onRestored} /></DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}

const listDeleted = async (kinds: string, ownerId?: string) => {
  const found = await Promise.all(kinds.split(',').map(kind => trashService.list(kind, ownerId)));
  return found.flat().sort((a, b) => b.deletedAt - a.deletedAt);
};

function DeletedItems({ kinds, ownerId, onRestored }: { kinds: string; ownerId?: string; onRestored: () => void | Promise<void> }) {
  const { t, formatDate } = useI18n();
  const [items, setItems] = useState<TrashEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let shown = true;
    listDeleted(kinds, ownerId).then(
      entries => { if (shown) setItems(entries); },
      cause => {
        log.warn('Failed to load deleted items', cause);
        if (shown) setError(t('trash.loadFailed'));
      },
    );
    return () => { shown = false; };
  }, [kinds, ownerId, t]);

  const attempt = async (failed: TranslationKey, task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
      await onRestored();
      setItems(await listDeleted(kinds, ownerId));
    } catch (cause) {
      log.warn(failed, cause);
      setError(t(failed));
    } finally {
      setBusy(false);
    }
  };

  const nameOf = (item: TrashEntry) => {
    const event = readTicketEvent(item.ticketEvent);
    return event ? ticketEventText(event, t).title : item.label;
  };

  return (
    <>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {items?.length === 0 && <Typography color="text.secondary">{t('trash.none')}</Typography>}
      <Stack spacing={1.5}>
        {items?.map((item) => (
          <Box
            key={item.id}
            sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'space-between' }}
          >
            <Box sx={{ minWidth: 0, flex: '1 1 200px' }}>
              <Typography sx={{ overflowWrap: 'anywhere' }}>
                {item.counts?.more
                  ? t('trash.labelAndMore', { name: nameOf(item), count: item.counts.more })
                  : nameOf(item)}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {t('trash.keptUntil', { date: formatDate(item.expiresAt, { month: 'long', day: 'numeric' }) })}
              </Typography>
            </Box>
            <Box>
              <Button disabled={busy} onClick={() => void attempt('trash.restoreFailed', () => trashService.restore(item.id))}>
                {t('trash.restore')}
              </Button>
              <Button
                color="error"
                disabled={busy}
                onClick={() => void attempt('trash.deleteFailed', () => trashService.deleteForGood(item.id))}
              >
                {t('trash.deleteForGood')}
              </Button>
            </Box>
          </Box>
        ))}
      </Stack>
    </>
  );
}

/** "Recently deleted" behind a button of its own, for pages without a menu. */
export function RecentlyDeletedMenu({
  kind,
  ownerId,
  onRestored,
}: {
  kind: string;
  ownerId?: string;
  onRestored: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <IconButton
        aria-label={t('trash.more')}
        aria-haspopup="menu"
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={{ width: 44, height: 44 }}
      >
        <MoreVertIcon />
      </IconButton>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => { setAnchor(null); setOpen(true); }}>{t('trash.recentlyDeleted')}</MenuItem>
      </Menu>
      <RecentlyDeletedDialog kind={kind} ownerId={ownerId} open={open} onClose={() => setOpen(false)} onRestored={onRestored} />
    </>
  );
}
