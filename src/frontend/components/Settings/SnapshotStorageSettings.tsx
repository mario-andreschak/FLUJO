"use client";

import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Collapse,
  Divider,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { NO_SNAPSHOT_LIMIT, type SnapshotRetentionPolicy, type SnapshotStatus } from '@/shared/types/snapshot';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { TranslationValues } from '@/frontend/i18n/core';

type Notice = { key: TranslationKey; values?: TranslationValues } | { text: string };
const DELETE_PHRASE = 'DELETE SNAPSHOTS';

const GIB = 1024 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
type SnapshotPolicyNumberField = 'maxBytes' | 'maxAgeMs' | 'maxCapturesPerRoot';

/** An empty field is no limit. */
const shown = (value: number, unit = 1) => value === NO_SNAPSHOT_LIMIT ? '' : value / unit;

function parsePolicyNumber(value: string, multiplier: number): number | null {
  if (!value) return NO_SNAPSHOT_LIMIT;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const normalized = Math.round(parsed * multiplier);
  return Number.isSafeInteger(normalized) ? normalized : null;
}

function formatBytes(bytes: number) {
  return bytes >= GIB ? `${(bytes / GIB).toFixed(2)} GiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function readSnapshotStatus(): Promise<SnapshotStatus> {
  const response = await fetch('/api/snapshots');
  if (!response.ok) throw new Error(`Snapshot storage answered ${response.status}`);
  return await response.json() as SnapshotStatus;
}

/** Management surface for derived filesystem snapshot history. */
export default function SnapshotStorageSettings() {
  const { t, formatDate } = useI18n();
  const [status, setStatus] = useState<SnapshotStatus | null>(null);
  const [draft, setDraft] = useState<SnapshotRetentionPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  const [message, setMessage] = useState<Notice | null>(null);
  const [showRepositories, setShowRepositories] = useState(false);
  const [confirmation, setConfirmation] = useState('');

  /** Fetches the snapshot status; the page starts loading, and refresh shows it again. */
  const fetchStatus = useCallback(() => readSnapshotStatus()
    .then((next) => {
      setStatus(next);
      setDraft(next.policy);
      setError(null);
    })
    .catch(() => setError({ key: 'settings.snapshots.loadFailed' }))
    .finally(() => setLoading(false)), []);

  const refresh = useCallback(() => {
    setLoading(true);
    return fetchStatus();
  }, [fetchStatus]);

  useEffect(() => { void fetchStatus(); }, [fetchStatus]);

  const savePolicy = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const response = await fetch('/api/snapshots', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { policy: SnapshotRetentionPolicy };
      setDraft(result.policy);
      setMessage({ key: 'settings.snapshots.saved' });
      await refresh();
    } catch {
      setError({ key: 'settings.snapshots.saveFailed' });
    } finally {
      setBusy(false);
    }
  };

  const cleanup = async (action: 'clean-old' | 'delete-all') => {
    setBusy(true);
    try {
      const response = await fetch('/api/snapshots/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(action === 'delete-all' ? { confirmation } : {}),
        }),
      });
      const result = await response.json() as { error?: string; reclaimedBytes?: number };
      if (!response.ok) {
        setError(result.error ? { text: result.error } : { key: 'settings.snapshots.cleanFailed' });
        return;
      }
      setConfirmation('');
      setMessage({
        key: action === 'delete-all' ? 'settings.snapshots.deletedAll' : 'settings.snapshots.cleanedOld',
        values: { size: formatBytes(result.reclaimedBytes || 0) },
      });
      await refresh();
    } catch {
      setError({ key: 'settings.snapshots.cleanFailed' });
    } finally {
      setBusy(false);
    }
  };

  const openSnapshotFolder = async () => {
    setOpeningFolder(true);
    setError(null);
    setMessage(null);
    let failed = false;
    try {
      const response = await fetch('/api/snapshots/open-folder', { method: 'POST' });
      if (!response.ok) throw new Error();
      setMessage({ key: 'settings.snapshots.folderOpened' });
    } catch {
      failed = true;
    } finally {
      await refresh();
      if (failed) setError({ key: 'settings.snapshots.folderFailed' });
      setOpeningFolder(false);
    }
  };

  const setPolicyNumber = (
    field: SnapshotPolicyNumberField,
    value: string,
    multiplier = 1,
  ) => {
    const parsed = parsePolicyNumber(value, multiplier);
    if (draft && parsed !== null) setDraft({ ...draft, [field]: parsed });
  };

  const repositorySummaries = status?.usage.repositories ?? [];
  const captureCount = repositorySummaries.reduce(
    (total, repository) => total + repository.commitCount,
    0,
  );
  const captureDates = repositorySummaries.flatMap(repository => (
    [repository.oldestCaptureAt, repository.newestCaptureAt].filter(
      (value): value is string => Boolean(value),
    )
  )).sort();
  const oldestCaptureAt = captureDates[0];
  const newestCaptureAt = captureDates[captureDates.length - 1];
  const storageBusy = status?.activity.storageBusy ?? Boolean(
    status?.activity.capture
    || status?.activity.cleanup
    || status?.activity.revert
    || status?.activity.migration,
  );

  const show = (notice: Notice) => ('text' in notice ? notice.text : t(notice.key, notice.values));

  return (
    <Box sx={{ p: 2 }}>
      <Typography variant="h6">{t('settings.snapshots.title')}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
        {t('settings.snapshots.description')}
      </Typography>
      {loading && <CircularProgress size={20} />}
      {error && <Alert severity="error" sx={{ mb: 1 }}>{show(error)}</Alert>}
      {message && <Alert severity="success" sx={{ mb: 1 }}>{show(message)}</Alert>}
      {status && draft && (
        <Stack spacing={2}>
          {status.overBudget && (
            <Alert severity="warning">
              {t('settings.snapshots.overBudget')}
            </Alert>
          )}
          {storageBusy && (
            <Alert severity="info">{t('settings.snapshots.busy')}</Alert>
          )}
          <Typography variant="body2">
            {t('settings.snapshots.usage', {
              onDisk: formatBytes(status.usage.onDiskBytes),
              gitObjects: formatBytes(status.usage.logicalBytes),
              repositories: status.usage.repositoryCount,
              captures: captureCount,
            })}
          </Typography>
          {(oldestCaptureAt || newestCaptureAt) && (
            <Typography variant="caption" color="text.secondary">
              {oldestCaptureAt ? t('settings.snapshots.oldest', { date: formatDate(oldestCaptureAt, { dateStyle: 'medium', timeStyle: 'short' }) }) : ''}
              {oldestCaptureAt && newestCaptureAt ? ' · ' : ''}
              {newestCaptureAt ? t('settings.snapshots.newest', { date: formatDate(newestCaptureAt, { dateStyle: 'medium', timeStyle: 'short' }) }) : ''}
            </Typography>
          )}
          {status.localFolderAccessSupported && (
            <Button
              variant="outlined"
              onClick={() => { void openSnapshotFolder(); }}
              disabled={openingFolder || status.activity.localFolderAccess}
            >
              {openingFolder || status.activity.localFolderAccess
                ? t('settings.snapshots.openingFolder')
                : t('settings.snapshots.openFolder')}
            </Button>
          )}
          <Divider />
          <Typography variant="subtitle2">{t('settings.snapshots.retention')}</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <TextField
              label={t('settings.snapshots.maxSize')}
              type="number"
              value={shown(draft.maxBytes, GIB)}
              slotProps={{ htmlInput: { min: 0, step: 0.1 } }}
              onChange={(event) => setPolicyNumber('maxBytes', event.target.value, GIB)}
              fullWidth
            />
            <TextField
              label={t('settings.snapshots.maxAge')}
              type="number"
              value={shown(draft.maxAgeMs, DAY)}
              placeholder={t('settings.snapshots.noLimit')}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: 0, step: 1 } }}
              onChange={(event) => setPolicyNumber('maxAgeMs', event.target.value, DAY)}
              fullWidth
            />
            <TextField
              label={t('settings.snapshots.maxCaptures')}
              type="number"
              value={shown(draft.maxCapturesPerRoot)}
              placeholder={t('settings.snapshots.noLimit')}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: 0, step: 1 } }}
              onChange={(event) => setPolicyNumber('maxCapturesPerRoot', event.target.value)}
              fullWidth
            />
          </Stack>
          <FormControlLabel
            control={<Switch checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />}
            label={t('settings.snapshots.applyLimits')}
          />
          <FormControlLabel
            control={<Switch checked={draft.automaticCleanup} onChange={(event) => setDraft({ ...draft, automaticCleanup: event.target.checked })} />}
            label={t('settings.snapshots.autoClean')}
          />
          <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: "wrap" }}>
            <Button variant="outlined" onClick={() => { void savePolicy(); }} disabled={busy}>{t('settings.snapshots.saveRetention')}</Button>
            <Button color="warning" variant="outlined" onClick={() => { void cleanup('clean-old'); }} disabled={busy || storageBusy}>
              {t('settings.snapshots.cleanOld')}
            </Button>
          </Stack>
          <Button size="small" onClick={() => setShowRepositories((shown) => !shown)}>
            {t(showRepositories ? 'settings.snapshots.hideRepositories' : 'settings.snapshots.showRepositories')}
          </Button>
          <Collapse in={showRepositories}>
            <Stack spacing={1}>
              {repositorySummaries.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  {t('settings.snapshots.noRepositories')}
                </Typography>
              ) : repositorySummaries.map((repository) => (
                <Box key={repository.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1 }}>
                  <Typography variant="body2">{repository.label} · {repository.health}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {t('settings.snapshots.repositoryUsage', { onDisk: formatBytes(repository.onDiskBytes), captures: repository.commitCount })}
                  </Typography>
                </Box>
              ))}
            </Stack>
          </Collapse>
          <Divider />
          <Typography variant="subtitle2">{t('settings.snapshots.deleteAllTitle')}</Typography>
          <Typography variant="body2" color="text.secondary">
            {t('settings.snapshots.deleteAllHelp', { phrase: DELETE_PHRASE })}
          </Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <TextField value={confirmation} onChange={(event) => setConfirmation(event.target.value)} label={t('settings.snapshots.confirmation')} />
            <Button color="error" variant="contained" disabled={busy || storageBusy || confirmation !== DELETE_PHRASE} onClick={() => { void cleanup('delete-all'); }}>
              {t('settings.snapshots.deleteAll')}
            </Button>
          </Stack>
        </Stack>
      )}
    </Box>
  );
}
