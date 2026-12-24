"use client";

import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, FormControlLabel, Stack, Switch, TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamSettings as Saved } from '@/shared/types/ultrateam';
import FleetConnectionForm from '@/frontend/components/Waves/FleetConnectionForm';

const ENDPOINT = '/api/ultrateam/settings';

/**
 * Outside Ultrateam members (#1706): a builder or the reviewer may be Claude
 * Code or Codex on this computer, with full access to it. Off unless the person
 * switches it on, behind a plain warning, with the folder those members work in.
 * Below: the connection to FACTORY swarm fleets shown in Automations → Teams at work (#1817).
 */
export default function UltrateamSettings() {
  const { t } = useI18n();
  const [saved, setSaved] = useState<Saved | null>(null);
  const [allowed, setAllowed] = useState(false);
  const [folder, setFolder] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const response = await fetch(ENDPOINT, { cache: 'no-store' });
        if (!response?.ok || !live) return;
        const next = await response.json() as Saved;
        setSaved(next);
        setAllowed(next.outsideAllowed);
        setFolder(next.outsideFolder ?? '');
      } catch { /* the switch stays off until the setting can be read */ }
    })();
    return () => { live = false; };
  }, []);

  const save = async () => {
    setStatus('saving');
    try {
      const response = await fetch(ENDPOINT, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ outsideAllowed: allowed, ...(folder.trim() ? { outsideFolder: folder.trim() } : {}) }) });
      if (!response.ok) throw new Error(String(response.status));
      setSaved(await response.json() as Saved);
      setStatus('saved');
    } catch {
      setStatus('failed');
    }
  };

  const changed = saved !== null && (saved.outsideAllowed !== allowed || (saved.outsideFolder ?? '') !== folder.trim());
  return (
    <Box>
      <Stack spacing={1.5}>
        <Alert severity="warning">{t('ultrateam.settings.warning')}</Alert>
        <FormControlLabel control={<Switch checked={allowed} onChange={(event) => setAllowed(event.target.checked)} />} label={t('ultrateam.settings.allow')} />
        <TextField size="small" label={t('ultrateam.settings.folder')} value={folder} disabled={!allowed} onChange={(event) => setFolder(event.target.value)} placeholder="C:\\work\\team" />
        <Box>
          <Button variant="contained" size="small" disabled={!changed || status === 'saving'} onClick={() => { void save(); }}>{t('ultrateam.settings.save')}</Button>
        </Box>
        {status === 'saved' && <Alert severity="success">{t('ultrateam.settings.saved')}</Alert>}
        {status === 'failed' && <Alert severity="error">{t('ultrateam.action.failed', { error: 'save' })}</Alert>}
      </Stack>
      {/* FACTORY swarm fleets (#1817): also here, since "Teams at work" shows only once something is set up. */}
      <FleetConnectionForm fleetIds={[]} onSaved={() => undefined} />
    </Box>
  );
}
