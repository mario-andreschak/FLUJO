'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, Stack, TextField, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FactoryFleetLinks, FactoryFleetSettingsView } from '@/shared/types/factoryFleets';
import { FLEET_CONTROL_URL, OWNER_ACTION_HEADERS } from './useFleetRequests';

/**
 * Where the swarm fleets are (#1817): the fleet server's address, its viewer and control tokens (stored encrypted on
 * this FLUJO's server, never shown again), who changes are made in the name of, and per fleet its model list and
 * GitHub repository. `fleetIds` are the fleets shown now, so their links can be set.
 */
export default function FleetConnectionForm({ fleetIds, onSaved }: { fleetIds: string[]; onSaved: () => void }) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<FactoryFleetSettingsView | null>(null);
  const [url, setUrl] = useState('');
  const [viewerToken, setViewerToken] = useState('');
  const [controlToken, setControlToken] = useState('');
  const [removeControl, setRemoveControl] = useState(false);
  const [by, setBy] = useState('');
  const [links, setLinks] = useState<Record<string, FactoryFleetLinks>>({});
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const apply = (view: FactoryFleetSettingsView) => {
    setSettings(view); setUrl(view.url); setBy(view.by); setLinks(view.fleets); setViewerToken(''); setControlToken(''); setRemoveControl(false);
  };
  useEffect(() => {
    void fetch(`${FLEET_CONTROL_URL}?settings`, { cache: 'no-store' }).then(async (response) => {
      if (response.ok) apply(await response.json() as FactoryFleetSettingsView);
    }).catch(() => {});
  }, []);

  const save = async () => {
    setSaving(true); setResult(null);
    try {
      const response = await fetch(FLEET_CONTROL_URL, {
        method: 'PUT', cache: 'no-store', headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify({ url, by, fleets: links, ...(viewerToken ? { viewerToken } : {}),
          ...(removeControl ? { controlToken: null } : controlToken ? { controlToken } : {}) }),
      });
      const body = await response.json().catch(() => null) as (FactoryFleetSettingsView & { error?: { message?: string } }) | null;
      if (!response.ok || !body || body.error) {
        setResult({ ok: false, message: t('ultrateam.fleet.connection.failed', { message: body?.error?.message ?? `HTTP ${response.status}` }) });
        return;
      }
      apply(body);
      setResult({ ok: true, message: t('ultrateam.fleet.connection.saved') });
      onSaved();
    } catch {
      setResult({ ok: false, message: t('ultrateam.fleet.connection.failed', { message: '' }) });
    } finally {
      setSaving(false);
    }
  };

  const linkField = (fleet: string, field: keyof FactoryFleetLinks, label: string, placeholder: string) => (
    <TextField size="small" label={label} placeholder={placeholder} value={links[fleet]?.[field] ?? ''}
      onChange={(event) => setLinks((all) => ({ ...all, [fleet]: { ...all[fleet], [field]: event.target.value } }))} />
  );
  const fleets = [...new Set([...fleetIds, ...Object.keys(links)])];

  return (
    <Box component="form" data-testid="fleet-connection" onSubmit={(event) => { event.preventDefault(); void save(); }} sx={{ mt: 1 }}>
      <Typography variant="subtitle2">{t('ultrateam.fleet.connection')}</Typography>
      {settings?.source === 'environment' && <Typography variant="caption" color="text.secondary">{t('ultrateam.fleet.connection.fromEnv')}</Typography>}
      <Stack spacing={1} sx={{ mt: 1, maxWidth: 640 }}>
        <TextField size="small" label={t('ultrateam.fleet.connection.url')} placeholder="http://127.0.0.1:4344/v1/fleets" value={url} onChange={(event) => setUrl(event.target.value)} />
        <TextField size="small" type="password" autoComplete="off" label={t('ultrateam.fleet.connection.viewer')} value={viewerToken}
          placeholder={settings?.hasViewerToken ? t('ultrateam.fleet.connection.kept') : ''} onChange={(event) => setViewerToken(event.target.value)} />
        <TextField size="small" type="password" autoComplete="off" label={t('ultrateam.fleet.connection.control')} value={controlToken} disabled={removeControl} helperText={t('ultrateam.fleet.connection.controlHelp')}
          placeholder={settings?.hasControlToken ? t('ultrateam.fleet.connection.kept') : ''} onChange={(event) => setControlToken(event.target.value)} />
        {settings?.hasControlToken && (
          <FormControlLabel control={<Checkbox size="small" checked={removeControl} onChange={(event) => setRemoveControl(event.target.checked)} />}
            label={t('ultrateam.fleet.connection.removeControl')} />
        )}
        <TextField size="small" label={t('ultrateam.fleet.connection.by')} value={by} onChange={(event) => setBy(event.target.value)} slotProps={{ htmlInput: { maxLength: 80 } }} />
        {fleets.map((fleet) => (
          <Stack key={fleet} direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            {linkField(fleet, 'policy', t('ultrateam.fleet.connection.policy', { fleet }), 'policy/velita-swarm')}
            {linkField(fleet, 'repo', t('ultrateam.fleet.connection.repo', { fleet }), 'owner/repository')}
          </Stack>
        ))}
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Button type="submit" size="small" variant="contained" disabled={saving}>{t('ultrateam.fleet.save')}</Button>
          {result && <Alert severity={result.ok ? 'success' : 'error'} sx={{ py: 0 }}>{result.message}</Alert>}
        </Stack>
      </Stack>
    </Box>
  );
}
