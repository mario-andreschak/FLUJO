'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  InputAdornment,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import PackageInstallWizard from './PackageInstallWizard';
import { RecentlyDeletedMenu, TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import type { DeletedSummary } from '@/shared/types/trash';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

const log = createLogger('frontend/components/Packages/InstalledPackagesList');

interface InstalledPackage {
  packageName: string;
  packageId?: string;
  version: string;
  newVersion?: string;
  installedAt: string;
  entityCounts: { flows: number; models: number; servers: number; plannedExecutions: number };
}

interface EntityRef {
  kind: string;
  id: string;
  label?: string;
  reason?: string;
}

interface UninstallSummary {
  packageName: string;
  ok: boolean;
  hasErrors: boolean;
  removed: EntityRef[];
  skipped: EntityRef[];
  errors: EntityRef[];
  deleted?: DeletedSummary;
}

/**
 * Installed-packages list (issue #211). Renders the install ledger and offers an
 * Uninstall action that reverses a package install,
 * deleting only entities the install created and preserving adopted ones.
 */
async function readInstalledPackages(failedMessage: (status: number) => string, query = ''): Promise<{ packages: InstalledPackage[] }> {
  const res = await fetch(`/api/packages/installed${query}`);
  if (!res.ok) throw new Error(failedMessage(res.status));
  return (await res.json()) as { packages: InstalledPackage[] };
}

export default function InstalledPackagesList() {
  const { t, tp, formatDate, formatNumber } = useI18n();
  const [packages, setPackages] = useState<InstalledPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState<UninstallSummary | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [updates, setUpdates] = useState<Record<string, InstalledPackage>>({});
  const [updating, setUpdating] = useState<InstalledPackage | null>(null);
  const { notices, showDeleted, hideDeleted } = useDeletedNotices();

  /** Fetches the installed packages; the list starts loading, and load shows it again. */
  const fetchInstalled = useCallback(() => readInstalledPackages((status) => t('packages.installed.loadFailed', { status }))
    .then((data) => {
      setPackages(data.packages ?? []);
      void readInstalledPackages(String, '?updates=1')
        .then((checked) => setUpdates(Object.fromEntries((checked.packages ?? []).filter((pkg) => pkg.newVersion).map((pkg) => [pkg.packageName, pkg]))))
        .catch((err) => log.warn('Could not look for newer package versions', err));
    })
    .catch((err) => {
      log.warn('Failed to load installed packages', err);
      setError(err instanceof Error ? err.message : String(err));
    })
    .finally(() => setLoading(false)), [t]);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    return fetchInstalled();
  }, [fetchInstalled]);

  useEffect(() => {
    void fetchInstalled();
  }, [fetchInstalled]);

  const uninstall = async (packageName: string) => {
    setBusy(true);
    setLastResult(null);
    try {
      const res = await fetch('/api/packages/uninstall', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ packageName }),
      });
      const body = (await res.json()) as UninstallSummary & { error?: string };
      if (!res.ok) throw new Error(body.error ?? t('packages.installed.uninstallFailed', { status: res.status }));
      if (body.hasErrors) setLastResult(body);
      if (body.deleted) showDeleted(packageName, body.deleted);
      await load();
    } catch (err) {
      log.warn('Uninstall failed', err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const filteredPackages = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return packages;
    return packages.filter((p) =>
      `${p.packageName} ${p.version}`.toLowerCase().includes(q),
    );
  }, [packages, searchTerm]);

  return (
    <Box sx={{ maxWidth: { xs: '100%', md: 1100 }, mx: 'auto', mt: 3 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center",  mb: 1 }}>
        <Typography variant="h6">{t('packages.installed.title')}</Typography>
        <Button size="small" startIcon={<ActionIcon.Refresh />} onClick={() => void load()} disabled={loading}>
          {t('packages.installed.refresh')}
        </Button>
        <RecentlyDeletedMenu kind="package" onRestored={load} />
      </Stack>

      {packages.length > 0 && (
        <TextField
          size="small"
          fullWidth
          placeholder={t('packages.installed.search')}
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          slotProps={{ htmlInput: { 'aria-label': t('packages.installed.search') }, input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          } }}
          sx={{ mb: 2 }}
        />
      )}

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {lastResult && (
        <Alert severity={lastResult.hasErrors ? 'warning' : 'success'} sx={{ mb: 2 }} onClose={() => setLastResult(null)}>
          {t('packages.installed.result', {
            name: lastResult.packageName,
            removed: tp('packages.installed.removed', lastResult.removed.length),
            skipped: tp('packages.installed.skipped', lastResult.skipped.length),
            errors: lastResult.hasErrors
              ? tp('packages.installed.errors', lastResult.errors.length)
              : '',
          })}
        </Alert>
      )}

      {loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 3 }}>
          <CircularProgress size={24} />
        </Box>
      ) : packages.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {t('packages.installed.empty')}
        </Typography>
      ) : filteredPackages.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {t('packages.installed.noMatches', { search: searchTerm })}
        </Typography>
      ) : (
        <Stack spacing={1}>
          {filteredPackages.map((pkg) => (
            <Paper key={pkg.packageName} variant="outlined" sx={{ p: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <Box>
                <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                  <Typography variant="subtitle1">{pkg.packageName}</Typography>
                  <Chip label={`v${pkg.version}`} size="small" variant="outlined" />
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  {tp('packages.installed.flows', pkg.entityCounts.flows, { count: formatNumber(pkg.entityCounts.flows) })}
                  {' · '}
                  {tp('packages.installed.models', pkg.entityCounts.models, { count: formatNumber(pkg.entityCounts.models) })}
                  {' · '}
                  {tp('packages.installed.servers', pkg.entityCounts.servers, { count: formatNumber(pkg.entityCounts.servers) })}
                  {' · '}
                  {tp('packages.installed.planned', pkg.entityCounts.plannedExecutions, { count: formatNumber(pkg.entityCounts.plannedExecutions) })}
                  {' · '}
                  {t('packages.installed.installedAt', { date: formatDate(pkg.installedAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
                </Typography>
              </Box>
              {updates[pkg.packageName] && (
                <Button size="small" sx={{ ml: 'auto' }} onClick={() => setUpdating(updates[pkg.packageName])} disabled={busy}>
                  {t('packages.installed.update', { version: updates[pkg.packageName].newVersion ?? '' })}
                </Button>
              )}
              <Button
                color="error"
                size="small"
                startIcon={<ActionIcon.Delete />}
                onClick={() => void uninstall(pkg.packageName)}
                disabled={busy}
              >
                {t('packages.installed.uninstall')}
              </Button>
            </Paper>
          ))}
        </Stack>
      )}

      {updating?.packageId && (
        <PackageInstallWizard
          open
          update
          packageId={updating.packageId}
          packageName={updating.packageName}
          version={updating.newVersion}
          onClose={() => setUpdating(null)}
          onInstalled={() => void load()}
        />
      )}

      <TrashUndoToast notices={notices} onClose={hideDeleted} onRestored={load} />
    </Box>
  );
}
