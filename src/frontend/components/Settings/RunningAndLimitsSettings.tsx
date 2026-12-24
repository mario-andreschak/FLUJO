"use client";

import React, { useCallback, useEffect, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  FormControlLabel,
  Stack,
  Switch,
  Typography,
  Alert,
} from '@mui/material';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import SnapshotStorageSettings from './SnapshotStorageSettings';
import SavedContextValues from './SavedContextValues';
import ToolResultLimitSettings from './ToolResultLimitSettings';

const log = createLogger('frontend/components/Settings/RunningAndLimitsSettings');

type ConsentDecision = 'allow-once' | 'allow-always' | 'deny-always';

interface ConsentEntry {
  serverName: string;
  uri: string;
  decision: ConsentDecision;
  updatedAt: number;
}

interface SettingsGroupProps {
  id: string;
  title: string;
  children: React.ReactNode;
}

interface SettingsToggleProps {
  checked: boolean;
  description: string;
  label: string;
  name: string;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
}

function SettingsGroup({ id, title, children }: SettingsGroupProps) {
  const titleId = `limits-${id}-title`;
  return (
    <Box
      component="section"
      aria-labelledby={titleId}
      sx={{
        border: 1,
        borderColor: 'divider',
        borderRadius: 2,
        p: { xs: 2, sm: 2.5 },
      }}
    >
      <Typography id={titleId} component="h2" variant="h6">
        {title}
      </Typography>
      <Divider sx={{ my: 2 }} />
      <Stack spacing={2.5}>{children}</Stack>
    </Box>
  );
}

function SettingsToggle({
  checked,
  description,
  label,
  name,
  onChange,
}: SettingsToggleProps) {
  return (
    <FormControl fullWidth>
      <FormControlLabel
        control={(
          <Switch
            checked={checked}
            name={name}
            onChange={onChange}
          />
        )}
        label={label}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {description}
      </Typography>
    </FormControl>
  );
}

async function readConsentEntries(): Promise<{ entries?: ConsentEntry[] }> {
  const response = await fetch('/api/mcp/app-consent?manage=true');
  if (!response.ok) throw new Error('Unable to load MCP App consent');
  return await response.json() as { entries?: ConsentEntry[] };
}

function McpAppConsentManager() {
  const { t } = useI18n();
  const [entries, setEntries] = useState<ConsentEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Fetches the consent entries; the list starts loading. */
  const loadEntries = useCallback(() => readConsentEntries()
    .then((data) => {
      setEntries(Array.isArray(data.entries) ? data.entries : []);
      setError(null);
    })
    .catch(() => setError(t('settings.limits.mcpAppConsentLoadFailed')))
    .finally(() => setLoading(false)), [t]);

  useEffect(() => { void loadEntries(); }, [loadEntries]);

  const updateEntry = async (entry: ConsentEntry, decision?: 'allow-always' | 'deny-always') => {
    const key = `${entry.serverName}\u0000${entry.uri}`;
    setBusyKey(key);
    setError(null);
    try {
      const params = new URLSearchParams({ serverName: entry.serverName, uri: entry.uri });
      const response = decision
        ? await fetch('/api/mcp/app-consent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ serverName: entry.serverName, uri: entry.uri, decision }),
          })
        : await fetch(`/api/mcp/app-consent?${params}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Unable to update MCP App consent');
      if (decision) {
        setEntries((current) => current.map((candidate) => (
          candidate.serverName === entry.serverName && candidate.uri === entry.uri
            ? { ...candidate, decision, updatedAt: Date.now() }
            : candidate
        )));
      } else {
        setEntries((current) => current.filter((candidate) => (
          candidate.serverName !== entry.serverName || candidate.uri !== entry.uri
        )));
      }
    } catch {
      setError(t('settings.limits.mcpAppConsentUpdateFailed'));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <Box sx={{ ml: 2, mb: 3, p: 2, border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Typography variant="subtitle2">{t('settings.limits.mcpAppConsentTitle')}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 1.5 }}>
        {t('settings.limits.mcpAppConsentDescription')}
      </Typography>
      {loading && <CircularProgress size={18} aria-label={t('settings.limits.mcpAppConsentLoading')} />}
      {!loading && entries.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          {t('settings.limits.mcpAppConsentEmpty')}
        </Typography>
      )}
      <Stack spacing={1}>
        {entries.map((entry) => {
          const key = `${entry.serverName}\u0000${entry.uri}`;
          const busy = busyKey === key;
          const statusKey = entry.decision === 'deny-always'
            ? 'settings.limits.mcpAppConsentBlocked'
            : entry.decision === 'allow-once'
              ? 'settings.limits.mcpAppConsentAllowedOnce'
              : 'settings.limits.mcpAppConsentAllowed';
          return (
            <Box key={key} sx={{ p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1 }}>
              <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1, alignItems: { sm: 'center' } }}>
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Stack direction="row" sx={{ gap: 1, alignItems: "center" }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{entry.serverName}</Typography>
                    <Chip
                      size="small"
                      color={entry.decision === 'deny-always' ? 'default' : 'success'}
                      label={t(statusKey)}
                    />
                  </Stack>
                  <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                    {entry.uri}
                  </Typography>
                </Box>
                <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap" }}>
                  <Button size="small" disabled={busy || entry.decision === 'allow-always'} onClick={() => { void updateEntry(entry, 'allow-always'); }}>
                    {t('settings.limits.mcpAppConsentAllow')}
                  </Button>
                  <Button size="small" color="inherit" disabled={busy || entry.decision === 'deny-always'} onClick={() => { void updateEntry(entry, 'deny-always'); }}>
                    {t('settings.limits.mcpAppConsentBlock')}
                  </Button>
                  <Button size="small" color="inherit" disabled={busy} onClick={() => { void updateEntry(entry); }}>
                    {t('settings.limits.mcpAppConsentAskAgain')}
                  </Button>
                </Stack>
              </Stack>
            </Box>
          );
        })}
      </Stack>
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
    </Box>
  );
}

/** Running and limits: what happens after a restart, what reaches the AI, when views of apps open, and snapshot storage. */
export default function RunningAndLimitsSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  const requireAppLaunchClick = settings?.mcp?.requireAppLaunchClick === true;

  const setRequireAppLaunchClick = (event: React.ChangeEvent<HTMLInputElement>) => {
    log.debug(`requireAppLaunchClick toggled: ${event.target.checked}`);
    updateSettings({ ...settings, mcp: { ...settings.mcp, requireAppLaunchClick: event.target.checked } });
  };

  return (
    <Box sx={{ p: 2 }}>
      <Stack spacing={3}>
        <SettingsGroup id="after-restart" title={t('settings.limits.group.afterRestart')}>
          <SettingsToggle
            checked={settings?.goOnAfterRestart !== false}
            description={t('settings.limits.goOnAfterRestartDescription')}
            label={t('settings.limits.goOnAfterRestart')}
            name="goOnAfterRestart"
            onChange={(event) => { updateSettings({ ...settings, goOnAfterRestart: event.target.checked }); }}
          />
        </SettingsGroup>

        <SettingsGroup
          id="context-management"
          title={t('settings.limits.group.contextManagement')}
        >
          <ToolResultLimitSettings />
          <SavedContextValues />
        </SettingsGroup>

        <SettingsGroup
          id="mcp-and-apps"
          title={t('settings.limits.group.mcpAndApps')}
        >
          <Box>
            <SettingsToggle
              checked={requireAppLaunchClick}
              description={t('settings.limits.requireAppLaunchClickDescription')}
              label={t('settings.limits.requireAppLaunchClick')}
              name="requireAppLaunchClick"
              onChange={setRequireAppLaunchClick}
            />
            {requireAppLaunchClick && <McpAppConsentManager />}
          </Box>
        </SettingsGroup>

        <SettingsGroup
          id="snapshots-and-recovery"
          title={t('settings.limits.group.snapshotsAndRecovery')}
        >
          <SnapshotStorageSettings />
        </SettingsGroup>
      </Stack>
    </Box>
  );
}
