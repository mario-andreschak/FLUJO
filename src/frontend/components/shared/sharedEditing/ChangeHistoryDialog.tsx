"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItem, ListItemText, Stack,
  Typography,
} from '@mui/material';
import {
  getEditBase, loadHistory, loadHistoryEntry, restoreHistoryEntry,
  type HistoryAction, type HistoryEntry, type HistorySummary, type SharedItemKind,
} from '@/frontend/services/sharedItems';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';

const ACTION_WORDS: Readonly<Record<HistoryAction, TranslationKey>> = {
  created: 'changeHistory.action.created',
  saved: 'changeHistory.action.saved',
  restored: 'changeHistory.action.restored',
  deleted: 'changeHistory.action.deleted',
  'copied-in': 'changeHistory.action.copiedIn',
};

const TITLES: Readonly<Record<SharedItemKind, TranslationKey>> = {
  flow: 'changeHistory.title.flow',
  model: 'changeHistory.title.model',
  'mcp-server': 'changeHistory.title.mcpServer',
};

export interface ChangeHistoryDialogProps {
  readonly open: boolean;
  readonly kind: SharedItemKind;
  readonly itemId: string | null | undefined;
  readonly onClose: () => void;
  /** Called with the item as stored after a restore, so the page can show it. */
  readonly onRestored?: (item: unknown) => void;
  /** The version the open editor started from, if the page knows it better than the registry. */
  readonly baseRevision?: () => string | null;
}

type Listing =
  | { readonly state: 'loading' }
  | { readonly state: 'failed'; readonly message: string }
  | { readonly state: 'ready'; readonly entries: readonly HistorySummary[]; readonly older?: number };

/**
 * Who changed this, when, and what it looked like (#575). Only reachable
 * while multi-user mode is on. Restoring an older version saves it as the
 * newest one; the version it replaces stays in the list, so a restore can be
 * undone the same way. Stored keys never appear here. A restore keeps them,
 * unless the older version uses another address: then the key is entered again.
 */
export default function ChangeHistoryDialog({ open, kind, itemId, onClose, onRestored, baseRevision }: ChangeHistoryDialogProps) {
  const { t, formatDate } = useI18n();
  const when = useCallback((at: number) => {
    try {
      return formatDate(at, { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return '';
    }
  }, [formatDate]);
  const [listing, setListing] = useState<Listing>({ state: 'loading' });
  const [viewing, setViewing] = useState<HistoryEntry | null>(null);
  const [notice, setNotice] = useState<{ severity: 'error' | 'warning' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!open || !itemId) return undefined;
    let cancelled = false;
    void loadHistory(kind, itemId)
      .then(result => {
        if (cancelled) return;
        if (result.error) setListing({ state: 'failed', message: result.error });
        else setListing({ state: 'ready', entries: result.entries, older: result.older });
      })
      .catch(() => {
        if (!cancelled) setListing({ state: 'failed', message: t('changeHistory.unreachable') });
      });
    return () => { cancelled = true; };
  }, [open, kind, itemId, reloadKey, t]);

  const close = () => {
    setViewing(null);
    setNotice(null);
    setListing({ state: 'loading' });
    onClose();
  };

  const showOlder = async (shown: Extract<Listing, { state: 'ready' }>) => {
    if (!itemId) return;
    setBusy(true);
    setNotice(null);
    const result = await loadHistory(kind, itemId, shown.older)
      .catch(() => ({ error: t('changeHistory.unreachable'), entries: [], older: undefined }));
    if (!mounted.current) return;
    setBusy(false);
    if (result.error) setNotice({ severity: 'error', text: result.error });
    else setListing({ state: 'ready', entries: [...shown.entries, ...result.entries], older: result.older });
  };

  const view = useCallback(async (entry: HistorySummary) => {
    if (!itemId) return;
    setBusy(true);
    setNotice(null);
    const result = await loadHistoryEntry(kind, itemId, entry.entryId);
    if (!mounted.current) return;
    setBusy(false);
    if (result.entry) setViewing(result.entry);
    else setNotice({ severity: 'error', text: result.error ?? t('changeHistory.readFailed') });
  }, [itemId, kind, t]);

  const restore = useCallback(async (entry: HistorySummary) => {
    if (!itemId) return;
    setBusy(true);
    setNotice(null);
    const result = await restoreHistoryEntry(kind, itemId, entry.entryId, baseRevision?.() ?? getEditBase(kind, itemId));
    if (!mounted.current) return;
    setBusy(false);
    if (!result.ok) {
      setNotice({ severity: 'error', text: result.hostAccessRequired ? t('mcp.server.hostAccessNeeded', { name: itemId }) : result.error });
      return;
    }
    setViewing(null);
    const restored = t('changeHistory.restored', { when: when(entry.at) });
    setNotice(result.keyNeeded
      ? { severity: 'warning', text: `${restored} ${t('models.modal.apiKeyNeededAgain', { place: result.keyNeeded })}` }
      : { severity: 'success', text: restored });
    setReloadKey(value => value + 1);
    onRestored?.(result.item);
  }, [baseRevision, itemId, kind, onRestored, t, when]);

  const restorable = (entry: HistorySummary) => entry.action !== 'deleted';
  const actionWords = (entry: HistorySummary) => (ACTION_WORDS[entry.action] ? t(ACTION_WORDS[entry.action]) : entry.action);

  return (
    <Dialog open={open} onClose={busy ? undefined : close} maxWidth="md" fullWidth aria-labelledby="change-history-title">
      <DialogTitle id="change-history-title">{t(TITLES[kind])}</DialogTitle>
      {notice && (
        <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'} sx={{ mx: 3, mb: 2, flexShrink: 0 }}>
          {notice.text}
        </Alert>
      )}
      <DialogContent>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">{t('changeHistory.intro')}</Typography>
          {listing.state === 'loading' && <Typography role="status">{t('common.loading')}</Typography>}
          {listing.state === 'failed' && <Alert severity="error">{listing.message}</Alert>}
          {listing.state === 'ready' && listing.entries.length === 0 && (
            <Typography>{t('changeHistory.empty')}</Typography>
          )}
          {listing.state === 'ready' && listing.entries.length > 0 && (
            <List dense aria-label={t('changeHistory.listLabel')}>
              {listing.entries.map((entry, index) => (
                <ListItem key={entry.entryId} divider sx={{ flexWrap: 'wrap', columnGap: 2 }}>
                  <ListItemText
                    primary={index === 0 ? t('changeHistory.newest', { action: actionWords(entry) }) : actionWords(entry)}
                    secondary={`${entry.actor.name}, ${when(entry.at)}`}
                    sx={{ flex: '1 1 200px' }}
                  />
                  <Box sx={{ display: 'flex', gap: 1, ml: 'auto' }}>
                    <Button size="small" disabled={busy} onClick={() => void view(entry)}>{t('changeHistory.view')}</Button>
                    {index > 0 && restorable(entry) && (
                      <Button size="small" variant="outlined" disabled={busy} onClick={() => void restore(entry)}>
                        {t('changeHistory.restore')}
                      </Button>
                    )}
                  </Box>
                </ListItem>
              ))}
            </List>
          )}
          {listing.state === 'ready' && listing.older !== undefined && (
            <Button size="small" sx={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => void showOlder(listing)}>
              {t('changeHistory.showOlder')}
            </Button>
          )}
          {viewing && (
            <Box>
              <Typography variant="subtitle2" component="h3">
                {t('changeHistory.viewing', { name: viewing.actor.name, when: when(viewing.at) })}
              </Typography>
              <Box component="pre" sx={{ maxHeight: 320, overflow: 'auto', p: 1, bgcolor: 'action.hover', fontSize: 12 }}>
                {JSON.stringify(viewing.snapshot, null, 2)}
              </Box>
            </Box>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={close}>{t('common.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
