"use client";

import { useEffect, useRef, useState } from 'react';
import { Alert, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';

export default function CredentialMigrationRecovery({ workspace, onSettled }: {
  workspace: string; onSettled: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [passphrase, setPassphrase] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  // Another workspace starts with an empty form; its old request no longer counts.
  useResetOnChange(workspace, () => {
    setPassphrase(''); setConfirmed(false); setFailed(false); setBusy(false);
  });
  useEffect(() => {
    ++generation.current;
    return () => { ++generation.current; controller.current?.abort(); controller.current = null; };
  }, [workspace]);
  const recover = async (action: 'resume' | 'rollback') => {
    if (controller.current || !confirmed || passphrase.length < 16) return;
    const request = new AbortController();
    controller.current = request;
    const captured = generation.current;
    setBusy(true); setFailed(false);
    try {
      const response = await fetch(withWorkspaceUrl('/api/credential-migration', workspace), {
        method: 'POST', cache: 'no-store', signal: request.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, recoveryPassphrase: passphrase, confirmMigration: true }),
      });
      const result = await response.json();
      if (!response.ok || result.status !== (action === 'resume' ? 'committed' : 'rolled-back')) {
        throw new Error('Recovery unavailable');
      }
    } catch {
      if (captured === generation.current) setFailed(true);
    } finally {
      if (captured === generation.current) {
        setPassphrase(''); setConfirmed(false); setBusy(false); controller.current = null;
        // Cancellation can leave durable pending writes. Always reread server state;
        // recovery itself never proves the encryption session is unlocked.
        await onSettled();
      }
    }
  };
  const cancel = () => {
    setPassphrase(''); setConfirmed(false);
    controller.current?.abort();
  };
  return <Stack spacing={2}>
    <Alert severity="warning">{t('encryption.recovery.help')}</Alert>
    {failed && <Alert severity="error">{t('encryption.recovery.failed')}</Alert>}
    <Field autoFocus type="password" autoComplete="new-password" disabled={busy}
      label={t('encryption.recovery.passphrase')} help={t('encryption.recovery.minLength')} value={passphrase}
      onChange={event => setPassphrase(event.target.value)} />
    <FormControlLabel control={<Checkbox checked={confirmed} disabled={busy}
      onChange={event => setConfirmed(event.target.checked)} />} label={t('encryption.recovery.confirm')} />
    <Typography>{t('encryption.recovery.rollbackHelp')}</Typography>
    <Stack direction="row" spacing={1}>
      <MainButton disabled={busy || !confirmed || passphrase.length < 16} onClick={() => void recover('resume')}>
        {t('encryption.recovery.resume')}</MainButton>
      <QuietButton disabled={busy || !confirmed || passphrase.length < 16} onClick={() => void recover('rollback')}>
        {t('encryption.recovery.rollback')}</QuietButton>
      {busy && <QuietButton onClick={cancel}>{t('encryption.recovery.cancel')}</QuietButton>}
    </Stack>
  </Stack>;
}
