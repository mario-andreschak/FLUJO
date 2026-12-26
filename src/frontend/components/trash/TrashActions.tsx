'use client';

import { useEffect, useRef, useState } from 'react';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import {
  Alert,
  Box,
  Button,
  IconButton,
  Menu,
  MenuItem,
  Snackbar,
  Stack,
  Typography,
} from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { CutText, Reason, Sheet, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { trashService } from '@/frontend/services/trash';
import { reasonOf } from '@/frontend/utils/request';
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
      <CutText lines={2} sx={{ fontWeight: 'fontWeightMedium' }}>{name}</CutText>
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
  onRestored: () => unknown;
}) {
  const { t } = useI18n();
  const restoring = useRef(new Set<string>());
  const [error, setError] = useState<string>();

  const undo = async (trashId: string) => {
    if (restoring.current.has(trashId)) return;
    restoring.current.add(trashId);
    setError(undefined);
    try {
      await trashService.restore(trashId);
      onClose(trashId);
      await onRestored();
    } catch (cause) {
      log.warn('Failed to restore', cause);
      setError(reasonOf(cause));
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
        open={error !== undefined}
        autoHideDuration={6000}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        onClose={() => setError(undefined)}
      >
        <Alert severity="error" onClose={() => setError(undefined)}>{error !== undefined && <Reason says={t('trash.restoreFailed')}>{error}</Reason>}</Alert>
      </Snackbar>
    </>
  );
}

interface Deleted {
  /** One kind of thing, or several that stand in one list. */
  kind: string | readonly string[];
  /** Only what belonged to this one thing, like the tasks of one agent. */
  ownerId?: string;
  onRestored: () => unknown;
}

/** What was deleted: bring it back, or delete it for good. */
export function RecentlyDeletedDialog({ kind, open, onClose, ...deleted }: Deleted & {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={t('trash.recentlyDeleted')} onClose={onClose}>
      <DeletedItems kinds={[kind].flat().join()} {...deleted} />
    </Sheet>
  );
}

const listDeleted = async (kinds: string, ownerId?: string) => {
  const found = await Promise.all(kinds.split(',').map(kind => trashService.list(kind, ownerId)));
  return found.flat().sort((a, b) => b.deletedAt - a.deletedAt);
};

function DeletedItems({ kinds, ownerId, onRestored }: Omit<Deleted, 'kind'> & { kinds: string }) {
  const { t, tp, formatDate } = useI18n();
  const isLookOnly = useIsLookOnly();
  const [items, setItems] = useState<TrashEntry[] | null>(null);
  const [error, setError] = useState<{ says: TranslationKey; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let shown = true;
    listDeleted(kinds, ownerId).then(
      entries => { if (shown) setItems(entries); },
      cause => {
        log.warn('Failed to load deleted items', cause);
        if (shown) setError({ says: 'trash.loadFailed', reason: reasonOf(cause) });
      },
    );
    return () => { shown = false; };
  }, [kinds, ownerId]);

  const attempt = async (says: TranslationKey, task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
      await onRestored();
      setItems(await listDeleted(kinds, ownerId));
    } catch (cause) {
      log.warn('Failed to change what was deleted', cause);
      setError({ says, reason: reasonOf(cause) });
    } finally {
      setBusy(false);
    }
  };

  const nameOf = (item: TrashEntry) => {
    const event = readTicketEvent(item.ticketEvent);
    if (event) return ticketEventText(event, t).title;
    const name = item.label || t('agents.untitled');
    return item.counts?.starts ? tp('trash.startsOf', item.counts.starts, { name }) : name;
  };

  return (
    <>
      {error && <Alert severity="error" sx={{ mb: 2 }}><Reason says={t(error.says)}>{error.reason}</Reason></Alert>}
      {items?.length === 0 && <Typography color="text.secondary">{t('trash.none')}</Typography>}
      <Stack spacing={1.5}>
        {items?.map((item) => (
          <Box
            key={item.id}
            sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'space-between' }}
          >
            <Box sx={{ minWidth: 0, flex: '1 1 200px' }}>
              <CutText lines={2}>
                {item.counts?.more
                  ? t('trash.labelAndMore', { name: nameOf(item), count: item.counts.more })
                  : nameOf(item)}
              </CutText>
              <Typography variant="body2" color="text.secondary">
                {t('trash.keptUntil', { date: formatDate(item.expiresAt, { month: 'long', day: 'numeric' }) })}
              </Typography>
            </Box>
            <Box>
              <Button disabled={busy || isLookOnly} onClick={() => void attempt('trash.restoreFailed', () => trashService.restore(item.id))}>
                {t('trash.restore')}
              </Button>
              <Button
                color="error"
                disabled={busy || isLookOnly}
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
export function RecentlyDeletedMenu(deleted: Deleted) {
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
      <RecentlyDeletedDialog {...deleted} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
