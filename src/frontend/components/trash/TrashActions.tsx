'use client';

import { useCallback, useState } from 'react';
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
import { useI18n } from '@/frontend/contexts/I18nContext';

export interface DeletedNotice {
  trashId: string;
  message: string;
}

interface TrashEntry {
  id: string;
  kind: string;
  itemId: string;
  label: string;
  deletedAt: number;
  expiresAt: number;
  counts?: Record<string, number>;
}

async function restoreDeleted(id: string): Promise<void> {
  const response = await fetch(`/api/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' });
  if (!response.ok) throw new Error('restore failed');
}

export function TrashUndoToast({
  notice,
  onClose,
  onRestored,
}: {
  notice: DeletedNotice | null;
  onClose: () => void;
  onRestored: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState(false);

  const undo = async () => {
    if (!notice || restoring) return;
    setRestoring(true);
    setError(false);
    try {
      await restoreDeleted(notice.trashId);
      await onRestored();
      onClose();
    } catch {
      setError(true);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <>
      <Snackbar
        open={notice !== null}
        autoHideDuration={10_000}
        onClose={(_event, reason) => {
          if (reason !== 'clickaway') onClose();
        }}
        message={notice?.message ?? ''}
        action={(
          <Button color="inherit" disabled={restoring} onClick={() => void undo()}>
            {t('trash.undo')}
          </Button>
        )}
      />
      <Snackbar open={error} autoHideDuration={6000} onClose={() => setError(false)}>
        <Alert severity="error" onClose={() => setError(false)}>{t('trash.restoreFailed')}</Alert>
      </Snackbar>
    </>
  );
}

export function RecentlyDeletedMenu({
  kind,
  onRestored,
}: {
  kind: string;
  onRestored: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<TrashEntry[]>([]);
  const [error, setError] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(false);
    const response = await fetch(`/api/trash?kind=${encodeURIComponent(kind)}`);
    if (!response.ok) throw new Error('load failed');
    setItems(await response.json() as TrashEntry[]);
  }, [kind]);

  const show = async () => {
    setAnchor(null);
    setOpen(true);
    try {
      await load();
    } catch {
      setError(true);
    }
  };

  const restore = async (id: string) => {
    setRestoringId(id);
    setError(false);
    try {
      await restoreDeleted(id);
      await load();
      await onRestored();
    } catch {
      setError(true);
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <>
      <IconButton aria-label={t('trash.more')} onClick={(event) => setAnchor(event.currentTarget)}>
        <MoreVertIcon />
      </IconButton>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => void show()}>{t('trash.recentlyDeleted')}</MenuItem>
      </Menu>
      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('trash.recentlyDeleted')}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{t('trash.restoreFailed')}</Alert>}
          {items.length === 0 && !error ? (
            <Typography color="text.secondary">{t('trash.none')}</Typography>
          ) : (
            <Stack spacing={1}>
              {items.map((item) => (
                <Box key={item.id} sx={{ display: 'flex', gap: 2, alignItems: 'center', justifyContent: 'space-between' }}>
                  <Typography sx={{ overflowWrap: 'anywhere' }}>{item.label}</Typography>
                  <Button
                    disabled={restoringId !== null}
                    onClick={() => void restore(item.id)}
                  >
                    {t('trash.restore')}
                  </Button>
                </Box>
              ))}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>{t('trash.close')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
